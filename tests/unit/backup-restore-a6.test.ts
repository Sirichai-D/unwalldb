// @vitest-environment node
/**
 * A6: a backup restored into an empty database gives the same structure and the same rows, and a
 * failed restore says what it changed. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL /
 * UNWALLDB_TEST_PG_URL / UNWALLDB_TEST_MONGO_URL; creates and drops only names starting `unwalldb_r3_a6`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { readBackup } from '../fixtures/read-backup';
import { BSON, MongoClient } from 'mongodb';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SHARED = 'unwalldb_stress_tmp';
const SRC = 'unwalldb_r3_a6';
const COPY = 'unwalldb_r3_a6_copy';

let dir: string;
let manager: ConnectionManager;
let logger: HistoryLogger;
let admin: AdminDiagnosticsService;
let file: string;

function setUp() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-a6-'));
  file = path.join(dir, 'backup.dbbak');
  manager = new ConnectionManager();
  logger = new HistoryLogger(path.join(dir, 'logs'));
  admin = new AdminDiagnosticsService(manager, new TableManager(manager, logger), logger);
}

async function tearDown() {
  await manager.disconnectAll();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function open(id: string, profile: Record<string, unknown>) {
  await manager.saveProfile({ id, name: id, ...profile } as any);
  return (await manager.connect(id)).sessionId;
}

const serverProfile = (dialect: string, url: string, database: string) => {
  const u = new URL(url);
  return {
    dialect, database, host: u.hostname, port: Number(u.port),
    username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  };
};

const run = async (id: string, sql: string, params?: any[]) =>
  (await manager.getSession(id)!.adapter.query<any>(sql, params)).rows;

const backup = async (sessionId: string, database: string) => {
  const result = await admin.createBackup({ sessionId, database, filePath: file });
  expect(result.error).toBeUndefined();
  return result;
};

const restore = (sessionId: string, database: string, dropExisting = false) =>
  admin.restoreBackup({ sessionId, database, filePath: file, dropExisting, useTransaction: true });

/** Adds a row the server will refuse, so the restore fails part way */
function spoil(table: string) {
  const payload = readBackup(file);
  const entry = payload.tables.find((t: any) => t.name === table);
  entry.rows.push({ ...entry.rows[0] });
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(payload))));
}

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;

describe.skipIf(!mysqlUrl)('MySQL backup and restore', () => {
  let id: string;
  const q = (sql: string) => run(id, sql);
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await q(`DROP DATABASE IF EXISTS ${db}`);
  };
  const ddl = async (db: string, table: string) =>
    String((await q(`SHOW CREATE TABLE ${db}.${table}`))[0]['Create Table']).replace(/ AUTO_INCREMENT=\d+/, '');
  const data = async (db: string) => [
    await q(`SELECT * FROM ${db}.z_parent ORDER BY id`),
    await q(
      `SELECT id, parent_id, price, total, HEX(bin) AS bin, CAST(doc AS CHAR) AS doc, HEX(spot) AS spot
       FROM ${db}.a_child ORDER BY id`
    ),
  ];

  beforeEach(async () => {
    setUp();
    id = await open('a6-mysql', serverProfile('mysql', mysqlUrl!, SHARED));
    await dropAll();
    for (const db of [SRC, COPY]) await q(`CREATE DATABASE ${db}`);
    await q(`CREATE TABLE ${SRC}.z_parent (id INT PRIMARY KEY)`);
    // sorts before its parent, so restoring it first needs the foreign key checks off
    await q(`CREATE TABLE ${SRC}.a_child (
      id INT PRIMARY KEY AUTO_INCREMENT, parent_id INT, price INT, total INT AS (price * 2) STORED,
      bin VARBINARY(8), doc JSON, spot POINT,
      KEY by_price (price), FOREIGN KEY (parent_id) REFERENCES ${SRC}.z_parent (id))`);
    await q(`INSERT INTO ${SRC}.z_parent VALUES (1)`);
    await q(`INSERT INTO ${SRC}.a_child (parent_id, price, bin, doc, spot)
      VALUES (1, 5, X'00ff10', '"text"', ST_GeomFromText('POINT(1 2)', 4326)), (NULL, 6, NULL, '[1,{"a":null}]', NULL)`);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('restores the same structure and rows into an empty database', async () => {
    await backup(id, SRC);
    const restored = await restore(id, COPY);
    expect(restored.error).toBeUndefined();
    expect([restored.restoredTables, restored.restoredRows]).toEqual([2, 3]);
    for (const table of ['z_parent', 'a_child']) expect(await ddl(COPY, table)).toBe(await ddl(SRC, table));
    expect(await data(COPY)).toEqual(await data(SRC));
  });

  it('says what stays changed when it fails part way', async () => {
    await backup(id, SRC);
    spoil('z_parent'); // the last table: a_child is complete by then
    const restored = await restore(id, SRC, true);
    expect(restored.success).toBe(false);
    expect([restored.restoredTables, restored.restoredRows]).toEqual([1, 2]);
    expect(restored.error).toMatch(/Duplicate entry/);
    expect(restored.error).toMatch(/dropped: a_child, z_parent/);
    expect(restored.error).toMatch(/failed at table z_parent/);
    expect(restored.error).toMatch(/MySQL cannot roll back/);
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!pgUrl)('PostgreSQL backup and restore', () => {
  let id: string;
  let other: string;
  const q = (sql: string, params?: any[]) => run(other, sql, params);
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await run(id, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  };
  const TABLES = ['public.z_parent', 'public.a_child', 'app.items'];
  const describeTables = async (session: string) => {
    const out: any[] = [];
    for (const table of TABLES) {
      out.push(
        await run(session,
          `SELECT attname, format_type(atttypid, atttypmod) AS type, attnotnull, attidentity::text AS identity,
             attgenerated::text AS generated, pg_get_expr(adbin, adrelid) AS def,
             col_description(attrelid, attnum) AS comment
           FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
           WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [table]),
        await run(session,
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
           WHERE conrelid = $1::regclass AND contype <> 'n' ORDER BY conname`, [table]),
        await run(session,
          `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index WHERE indrelid = $1::regclass ORDER BY 1`, [table]),
        await run(session, `SELECT t::text AS row FROM ${table} t ORDER BY 1`)
      );
    }
    return out;
  };

  beforeEach(async () => {
    setUp();
    id = await open('a6-pg', serverProfile('postgres', pgUrl!, SHARED));
    await dropAll();
    for (const db of [SRC, COPY]) await run(id, `CREATE DATABASE ${db}`);
    other = await open('a6-pg-src', serverProfile('postgres', pgUrl!, SRC));
    for (const sql of [
      `CREATE SCHEMA app`,
      `CREATE TYPE app."Mood" AS ENUM ('ok', 'it''s bad')`,
      `CREATE TABLE z_parent (a INT, b INT, PRIMARY KEY (b, a))`,
      `CREATE TABLE a_child (
         id SERIAL PRIMARY KEY, pa INT, pb INT, name VARCHAR(12) NOT NULL DEFAULT 'x',
         uid UUID DEFAULT gen_random_uuid(), price NUMERIC(10,2) CHECK (price > 0),
         double NUMERIC GENERATED ALWAYS AS (price * 2) STORED, nums INT[], bin BYTEA, doc JSONB,
         at TIMESTAMPTZ DEFAULT now(), iso TEXT,
         CONSTRAINT child_fk FOREIGN KEY (pa, pb) REFERENCES z_parent (a, b) ON DELETE CASCADE)`,
      `CREATE INDEX child_cheap ON a_child (lower(name)) WHERE price < 10`,
      `COMMENT ON COLUMN a_child.name IS 'the name'`,
      `CREATE TABLE app.items (n INT GENERATED ALWAYS AS IDENTITY, mood app."Mood", moods app."Mood"[])`,
      `INSERT INTO z_parent VALUES (1, 2)`,
      `INSERT INTO a_child (pa, pb, price, nums, bin, doc, iso)
         VALUES (1, 2, 4.50, '{1,NULL,3}', '\\x00ff10', '[1,"a"]', '2024-01-05T03:04:05Z'), (NULL, NULL, 20, NULL, NULL, NULL, NULL)`,
      `INSERT INTO app.items (mood, moods) VALUES ('it''s bad', '{ok}'), ('ok', NULL)`,
    ]) await q(sql);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('restores the same structure and rows into an empty database, and keeps counting', async () => {
    await backup(other, SRC);
    const copy = await open('a6-pg-copy', serverProfile('postgres', pgUrl!, COPY));
    const restored = await restore(copy, COPY);
    expect(restored.error).toBeUndefined();
    expect([restored.restoredTables, restored.restoredRows]).toEqual([3, 5]);
    expect(await describeTables(copy)).toEqual(await describeTables(other));
    await run(copy, `INSERT INTO a_child (price) VALUES (1)`);
    await run(copy, `INSERT INTO app.items (mood) VALUES ('ok')`);
    expect(await run(copy, `SELECT max(id) AS n FROM a_child UNION ALL SELECT max(n) FROM app.items`))
      .toEqual([{ n: 3 }, { n: 3 }]);
  });

  it('drops and restores tables that reference each other', async () => {
    const before = await describeTables(other);
    await backup(other, SRC);
    const restored = await restore(other, SRC, true);
    expect(restored.error).toBeUndefined();
    expect(await describeTables(other)).toEqual(before);
  });

  it('leaves the old tables as they were when it fails', async () => {
    await backup(other, SRC);
    spoil('z_parent');
    await q(`UPDATE a_child SET name = 'newer'`);
    const before = await describeTables(other);
    const restored = await restore(other, SRC, true);
    expect(restored.success).toBe(false);
    expect(restored.error).toMatch(/duplicate key/);
    expect([restored.restoredTables, restored.restoredRows]).toEqual([0, 0]);
    expect(await describeTables(other)).toEqual(before);
  });
});

describe('SQLite backup and restore', () => {
  let source: string;
  let target: string;

  beforeEach(async () => {
    setUp();
    source = await open('a6-lite', { dialect: 'sqlite', filePath: path.join(dir, 'a.db') });
    target = await open('a6-lite-copy', { dialect: 'sqlite', filePath: path.join(dir, 'b.db') });
    for (const sql of [
      'CREATE TABLE z_parent (id INTEGER PRIMARY KEY)',
      'CREATE TABLE a_child (id INTEGER PRIMARY KEY, p INTEGER REFERENCES z_parent(id), bin BLOB, n INT, twice INT AS (n * 2) STORED, hits INT DEFAULT 0)',
      'CREATE INDEX a_child_n ON a_child (n)',
      'CREATE TRIGGER a_child_hit AFTER INSERT ON a_child BEGIN UPDATE a_child SET hits = hits + 1 WHERE id = new.id; END',
      'INSERT INTO z_parent VALUES (1)',
      "INSERT INTO a_child (p, bin, n) VALUES (1, X'00ff10', 4), (NULL, NULL, 9007199254740993)",
      'PRAGMA foreign_keys = ON',
    ]) await run(source, sql);
    await run(target, 'PRAGMA foreign_keys = ON');
  });

  afterEach(tearDown);

  const schema = (id: string) =>
    run(id, "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name");
  const data = (id: string) => run(id, 'SELECT id, p, hex(bin) AS bin, CAST(n AS TEXT) AS n, hits FROM a_child ORDER BY id');

  it('restores indexes, triggers and values without firing the triggers', async () => {
    await backup(source, 'main');
    const restored = await restore(target, 'main');
    expect(restored.error).toBeUndefined();
    expect(await schema(target)).toEqual(await schema(source));
    expect(await data(target)).toEqual(await data(source));
    expect(await run(target, 'PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  });
});

const mongoUrl = process.env.UNWALLDB_TEST_MONGO_URL;

describe.skipIf(!mongoUrl)('MongoDB backup, restore and export', () => {
  let source: string;
  let target: string;
  const command = async (id: string, cmd: Record<string, unknown>) => (await run(id, JSON.stringify(cmd)))[0];
  const connect = (id: string, database: string) =>
    open(id, { dialect: 'mongodb', host: mongoUrl!, port: 27018, database });
  const indexes = async (id: string) =>
    (await command(id, { listIndexes: 'many' })).cursor.firstBatch.map((i: any) => [i.name, i.key, i.unique]);
  const count = async (id: string, name: string) => (await command(id, { count: name })).n;

  beforeEach(async () => {
    setUp();
    source = await connect('a6-mongo', SRC);
    target = await connect('a6-mongo-copy', COPY);
    for (const id of [source, target]) await command(id, { dropDatabase: 1 });
    const documents = Array.from({ length: 10_105 }, (_, i) => ({ _id: `k${i}`, n: i }));
    await command(source, { insert: 'many', documents });
    await command(source, { createIndexes: 'many', indexes: [{ key: { n: -1 }, name: 'by_n', unique: true }] });
    await command(source, { create: 'empty', validator: { n: { $gte: 0 } }, collation: { locale: 'th' } });
    await command(source, { create: 'a_view', viewOn: 'many', pipeline: [] });
  });

  afterEach(async () => {
    for (const id of [source, target]) await command(id, { dropDatabase: 1 }).catch(() => {});
    await tearDown();
  });

  it('backs up every document and restores collections and indexes', async () => {
    const made = await backup(source, SRC);
    expect([made.tableCount, made.totalRows]).toEqual([2, 10_105]);
    // through the source's own connection: the chosen database is the one written to
    const restored = await restore(source, COPY);
    expect(restored.error).toBeUndefined();
    expect(await count(target, 'many')).toBe(10_105);
    expect(await indexes(target)).toEqual(await indexes(source));
    const names = (await command(target, { listCollections: 1 })).cursor.firstBatch.map((c: any) => c.name);
    expect(names.sort()).toEqual(['empty', 'many']);
  });

  const options = async (id: string) =>
    (await command(id, { listCollections: 1, filter: { name: 'empty' } })).cursor.firstBatch[0].options;

  it('keeps the options of a collection', async () => {
    await backup(source, SRC);
    expect((await restore(target, COPY)).error).toBeUndefined();
    expect(await options(target)).toEqual(await options(source));
  });

  it('restores more than one insert command can carry', async () => {
    const client = await MongoClient.connect(mongoUrl!);
    try {
      const big = Array.from({ length: 1000 }, (_, i) => ({ _id: i as any, text: 'x'.repeat(20_000) }));
      await client.db(SRC).collection('big').insertMany(big);
      await backup(source, SRC);
      expect((await restore(target, COPY)).error).toBeUndefined();
      expect(await count(target, 'big')).toBe(1000);
    } finally {
      await client.close();
    }
  });

  it('restores a file from before documents kept their types', async () => {
    const payload = {
      version: 1, dialect: 'mongodb', database: SRC, createdAt: new Date().toISOString(),
      tables: [{ name: 'old', ddl: '', rows: [{ _id: 'a', when: '2024-01-05T03:04:05.000Z' }] }],
    };
    fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(payload))));
    expect((await restore(target, COPY)).error).toBeUndefined();
    expect((await command(target, { find: 'old' })).cursor.firstBatch).toEqual(payload.tables[0].rows);
  });

  it('restores values with their types', async () => {
    const client = await MongoClient.connect(mongoUrl!);
    try {
      const typed = (database: string) => client.db(database).collection('typed');
      await typed(SRC).insertOne({
        _id: new BSON.ObjectId(),
        at: new Date('2024-01-05T03:04:05.123Z'),
        int: new BSON.Int32(7),
        whole: new BSON.Double(1),
        long: BSON.Long.fromString('9007199254740993'),
        price: BSON.Decimal128.fromString('12.50'),
        bin: new BSON.Binary(Buffer.from([0, 255, 16])),
        nested: [{ id: new BSON.ObjectId() }],
      });
      const read = async (database: string) =>
        BSON.EJSON.stringify(await typed(database).find({}, { promoteValues: false }).toArray(), { relaxed: false });
      await backup(source, SRC);
      expect((await restore(target, COPY)).error).toBeUndefined();
      expect(await read(COPY)).toBe(await read(SRC));
    } finally {
      await client.close();
    }
  });

  it('writes nothing through a read-only profile', async () => {
    await backup(source, SRC);
    await command(target, { create: 'many' });
    const readOnly = await open('a6-mongo-ro', { dialect: 'mongodb', host: mongoUrl!, port: 27018, database: COPY, readOnly: true });
    const restored = await restore(readOnly, COPY);
    expect(restored.error).toMatch(/Read-Only/);
    expect(await count(target, 'many')).toBe(0);
  });

  it('reports documents the server refused', async () => {
    await backup(source, SRC);
    await command(target, { insert: 'many', documents: [{ _id: 'k7', n: -1 }] });
    const restored = await restore(target, COPY);
    expect(restored.success).toBe(false);
    expect(restored.error).toMatch(/duplicate key/);
    expect(restored.restoredRows).toBe(await count(target, 'many') - 1);
  });

  it('exports every document', async () => {
    const out = path.join(dir, 'out.json');
    const exported = await new ExportWizardService(manager, logger).exportData({
      sessionId: source, database: SRC, format: 'json', tables: [{ tableName: 'many' }], filePath: out,
    } as any);
    expect(exported.success, JSON.stringify(exported)).toBe(true);
    expect(exported.totalRowsExported).toBe(10_105);
  });
});
