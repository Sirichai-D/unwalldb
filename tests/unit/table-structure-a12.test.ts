// @vitest-environment node
/**
 * A12: index prefixes, primary key order, PostgreSQL expression defaults, indexes and generated
 * columns survive a read and a re-create, and a changed definition produces DDL. Needs throwaway
 * servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and drops only `unwalldb_r4_*`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import { formatPostgresColumn } from '../../src/shared/ddl/postgres-table-ddl';
import type { TableColumnDefinition, TableSchema } from '../../src/shared/types/designer';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const SHARED = 'unwalldb_stress_tmp';
const SRC = 'unwalldb_r4_a12';
const COPY = 'unwalldb_r4_a12_copy';

describe('PostgreSQL typed defaults', () => {
  const column = (defaultValue: string): TableColumnDefinition => ({
    name: 'c', type: 'TEXT', notNull: false, primaryKey: false, defaultValue,
  });

  it.each(['annull', 'is not null', 'call now()', 'current_timestamp note', '5', 'true', 'user'])(
    'quotes the text %s',
    (value) => expect(formatPostgresColumn(column(value))).toContain(`DEFAULT '${value}'`)
  );

  it.each(['NULL', 'CURRENT_TIMESTAMP(3)', 'CURRENT_DATE', 'now()', 'gen_random_uuid()', "(1 + 2)", "'x'::text"])(
    'leaves %s as SQL',
    (value) => expect(formatPostgresColumn(column(value))).toContain(`DEFAULT ${value}`)
  );
});

let dir: string;
let manager: ConnectionManager;
let tables: TableManager;
let sync: StructureDataSyncService;

function setUp() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-a12-'));
  manager = new ConnectionManager();
  const logger = new HistoryLogger(path.join(dir, 'logs'));
  tables = new TableManager(manager, logger);
  sync = new StructureDataSyncService(manager, tables, logger);
}

async function tearDown() {
  await manager.disconnectAll();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function open(id: string, dialect: string, url: string, database: string) {
  const u = new URL(url);
  await manager.saveProfile({
    id, name: id, dialect, database, host: u.hostname, port: Number(u.port),
    username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  } as any);
  return (await manager.connect(id)).sessionId;
}

const run = async (id: string, sql: string) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;
const apply = async (id: string, statements: string[]) => {
  for (const sql of statements) await run(id, sql);
};
const clone = (schema: TableSchema): TableSchema => structuredClone(schema);

const compare = async (source: string, target: string, sourceDatabase: string, targetDatabase: string) => {
  const result = await sync.compareStructure({
    sourceSessionId: source, sourceDatabase, targetSessionId: target, targetDatabase,
  });
  expect(result.error).toBeUndefined();
  return result;
};

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;

describe.skipIf(!mysqlUrl)('MySQL structure', () => {
  let id: string;
  const q = (sql: string) => run(id, sql);
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await q(`DROP DATABASE IF EXISTS ${db}`);
  };
  const ddl = async (db: string) => String((await q(`SHOW CREATE TABLE ${db}.t`))[0]['Create Table']);
  const read = (db = SRC) => tables.getTableSchema(id, db, 't');
  const alter = async (change: (schema: TableSchema) => void) => {
    const original = await read();
    const current = clone(original);
    change(current);
    const { statements } = generateTableDDLDiff('mysql', original, current);
    await q(`USE ${SRC}`);
    await apply(id, statements);
    return statements;
  };

  beforeEach(async () => {
    setUp();
    id = await open('a12-mysql', 'mysql', mysqlUrl!, SHARED);
    await dropAll();
    for (const db of [SRC, COPY]) await q(`CREATE DATABASE ${db}`);
    await q(`CREATE TABLE ${SRC}.p (id INT PRIMARY KEY)`);
    await q(`CREATE TABLE ${SRC}.t (a INT NOT NULL, name VARCHAR(100) NOT NULL, note TEXT, pid INT,
      area GEOMETRY NOT NULL SRID 0,
      PRIMARY KEY (name(10), a), KEY by_note (note(20), a DESC) COMMENT 'why', SPATIAL KEY by_area (area),
      KEY by_pid (pid), CONSTRAINT to_p FOREIGN KEY (pid) REFERENCES ${SRC}.p (id))`);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('re-creates prefixes, key order and the spatial index', async () => {
    const schema = await read();
    await q(`USE ${COPY}`);
    await q(`CREATE TABLE p (id INT PRIMARY KEY)`);
    await apply(id, generateTableDDLDiff('mysql', null, schema).statements);
    const copy = await ddl(COPY);
    for (const part of ['PRIMARY KEY (`name`(10),`a`)', 'KEY `by_note` (`note`(20),`a` DESC) COMMENT \'why\'', 'SPATIAL KEY `by_area` (`area`)']) {
      expect(await ddl(SRC)).toContain(part);
      expect(copy).toContain(part);
    }
  });

  it('produces no DDL for an unchanged table', async () => {
    expect(await alter(() => {})).toEqual([]);
  });

  it('applies a changed ON DELETE, a changed index and a new key order', async () => {
    await alter((schema) => {
      schema.foreignKeys[0].onDelete = 'CASCADE';
      schema.indexes.find((i) => i.name === 'by_pid')!.columns.push({ name: 'a', order: 'ASC' });
      for (const c of schema.columns.filter((x) => x.primaryKey)) c.primaryKeyOrder = c.name === 'a' ? 1 : 2;
    });
    const after = await ddl(SRC);
    expect(after).toContain('ON DELETE CASCADE');
    expect(after).toContain('KEY `by_pid` (`pid`,`a`)');
    expect(after).toContain('PRIMARY KEY (`a`,`name`(10))');
  });

  it('is not "identical" to a table that differs only in a prefix or an ON DELETE rule', async () => {
    await q(`CREATE TABLE ${COPY}.p (id INT PRIMARY KEY)`);
    await q(`CREATE TABLE ${COPY}.t LIKE ${SRC}.t`);
    await q(`ALTER TABLE ${COPY}.t ADD CONSTRAINT to_p FOREIGN KEY (pid) REFERENCES ${COPY}.p (id)`);
    const status = async () => (await compare(id, id, SRC, COPY)).items.find((i) => i.tableName === 't')!.status;
    expect(await status()).toBe('identical');
    await q(`ALTER TABLE ${COPY}.t DROP INDEX by_note, ADD KEY by_note (note(30), a DESC)`);
    expect(await status()).toBe('modified');
    await q(`ALTER TABLE ${COPY}.t DROP INDEX by_note, ADD KEY by_note (note(20), a DESC)`);
    await q(`ALTER TABLE ${COPY}.t DROP FOREIGN KEY to_p`);
    await q(`ALTER TABLE ${COPY}.t ADD CONSTRAINT to_p FOREIGN KEY (pid) REFERENCES ${COPY}.p (id) ON DELETE CASCADE`);
    expect(await status()).toBe('modified');
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!pgUrl)('PostgreSQL structure', () => {
  let admin: string;
  let id: string;
  let copy: string;
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await run(admin, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  };
  const describeTable = async (session: string, table = 'public.t') => [
    await run(session, `SELECT attname, format_type(atttypid, atttypmod) AS type, attnotnull, attgenerated::text AS generated,
        pg_get_expr(adbin, adrelid) AS def
      FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
      WHERE attrelid = '${table}'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`),
    await run(session, `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index WHERE indrelid = '${table}'::regclass ORDER BY 1`),
  ];
  const SETUP = [
    `CREATE TYPE "Mood" AS ENUM ('ok')`,
    `CREATE SCHEMA app`,
    `CREATE TABLE p (id INT PRIMARY KEY)`,
    `CREATE TABLE t (a INT, b INT, pid INT, name TEXT DEFAULT 'annull', uid UUID DEFAULT gen_random_uuid(),
       soon TIMESTAMPTZ DEFAULT (now() + interval '1 day'), day DATE DEFAULT CURRENT_DATE, mood "Mood" DEFAULT 'ok',
       doc JSONB, total INT GENERATED ALWAYS AS (a * 2) STORED, PRIMARY KEY (b, a),
       CONSTRAINT to_p FOREIGN KEY (pid) REFERENCES p (id))`,
    `CREATE INDEX part ON t (name) WHERE a > 0`,
    `CREATE UNIQUE INDEX expr ON t (lower(name), (a + b) DESC NULLS LAST)`,
    `CREATE INDEX gin ON t USING gin (doc jsonb_path_ops)`,
    `CREATE TABLE app.u (n INT)`,
    `CREATE INDEX n_idx ON app.u (n)`,
  ];

  beforeEach(async () => {
    setUp();
    admin = await open('a12-pg', 'postgres', pgUrl!, SHARED);
    await dropAll();
    for (const db of [SRC, COPY]) await run(admin, `CREATE DATABASE ${db}`);
    id = await open('a12-pg-src', 'postgres', pgUrl!, SRC);
    copy = await open('a12-pg-copy', 'postgres', pgUrl!, COPY);
    await apply(id, SETUP);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('re-creates defaults, indexes, key order and the generated column', async () => {
    const schema = await tables.getTableSchema(id, SRC, 't');
    await apply(copy, SETUP.slice(0, 3));
    await apply(copy, generateTableDDLDiff('postgres', null, schema).statements);
    expect(await describeTable(copy)).toEqual(await describeTable(id));
    expect(schema.columns.find((c) => c.name === 'total')!.generated).toBe(true);
  });

  it('applies a changed ON DELETE and a changed index, and nothing for an unchanged table', async () => {
    const original = await tables.getTableSchema(id, SRC, 't');
    expect(generateTableDDLDiff('postgres', original, clone(original)).statements).toEqual([]);
    const current = clone(original);
    current.foreignKeys[0].onDelete = 'CASCADE';
    current.indexes.find((i) => i.name === 'part')!.partialPredicate = '(a > 1)';
    await apply(id, generateTableDDLDiff('postgres', original, current).statements);
    const after = await tables.getTableSchema(id, SRC, 't');
    expect(after.foreignKeys[0].onDelete).toBe('CASCADE');
    expect(after.indexes.find((i) => i.name === 'part')!.partialPredicate).toBe('(a > 1)');
  });

  it('rebuilds a changed index in another schema', async () => {
    const original = await tables.getTableSchema(id, SRC, 'app.u');
    const current = clone(original);
    current.indexes[0].columns[0].order = 'DESC';
    await apply(id, generateTableDDLDiff('postgres', original, current).statements);
    expect(String((await describeTable(id, 'app.u'))[1][0].def)).toContain('(n DESC)');
  });

  it('is not "identical" to a table with another predicate', async () => {
    await apply(copy, SETUP);
    const status = async () => (await compare(id, copy, SRC, COPY)).items.find((i) => i.tableName === 't')!.status;
    expect(await status()).toBe('identical');
    await apply(copy, ['DROP INDEX part', 'CREATE INDEX part ON t (name) WHERE a > 5']);
    expect(await status()).toBe('modified');
  });
});

describe.skipIf(!mysqlUrl || !pgUrl)('a generated column through Transfer and Sync', () => {
  const ids: Record<string, string> = {};
  let transfer: DataTransferService;
  const SIDES = [
    ['mysqlSource', 'mysql', SRC], ['mysqlTarget', 'mysql', COPY], ['pgSource', 'postgres', SRC], ['pgTarget', 'postgres', COPY],
  ] as const;
  const dropAll = async () => {
    for (const db of [SRC, COPY]) {
      await run(ids.mysqlAdmin, `DROP DATABASE IF EXISTS ${db}`);
      await run(ids.pgAdmin, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    }
  };

  beforeEach(async () => {
    setUp();
    transfer = new DataTransferService(manager, tables, new HistoryLogger(path.join(dir, 'logs')));
    ids.mysqlAdmin = await open('a12-t-mysql', 'mysql', mysqlUrl!, SHARED);
    ids.pgAdmin = await open('a12-t-pg', 'postgres', pgUrl!, SHARED);
    await dropAll();
    for (const db of [SRC, COPY]) {
      await run(ids.mysqlAdmin, `CREATE DATABASE ${db}`);
      await run(ids.pgAdmin, `CREATE DATABASE ${db}`);
    }
    for (const [key, dialect, db] of SIDES) {
      ids[key] = await open(`a12-t-${key}`, dialect, dialect === 'mysql' ? mysqlUrl! : pgUrl!, db);
    }
    await run(ids.mysqlSource, `CREATE TABLE ${SRC}.t (id INT PRIMARY KEY, name VARCHAR(20),
      up VARCHAR(20) GENERATED ALWAYS AS (upper(\`name\`)) STORED)`);
    await run(ids.mysqlSource, `INSERT INTO ${SRC}.t (id, name) VALUES (1, 'a')`);
    await run(ids.pgSource, `CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(20),
      up TEXT GENERATED ALWAYS AS (upper(name::text)) STORED)`);
    await run(ids.pgSource, `INSERT INTO t (id, name) VALUES (1, 'a')`);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('pg -> pg with upper-case names copies a generated column as a plain one', async () => {
    const result = await transfer.transferData({
      sourceSessionId: ids.pgSource, sourceDatabase: SRC, targetType: 'connection', targetSessionId: ids.pgTarget,
      targetDatabase: COPY, tables: ['t'], createTables: true, dropTargetTable: true, copyRecords: true,
      convertObjectNameCase: 'upper',
    });
    expect(result.errors).toEqual([]);
    expect(await run(ids.pgTarget, 'SELECT * FROM "T"')).toEqual([{ ID: 1, NAME: 'a', UP: 'A' }]);
  });

  it('mysql -> pg keeps a default PostgreSQL cannot run as text', async () => {
    await run(ids.mysqlSource, `CREATE TABLE ${SRC}.d (id INT PRIMARY KEY, u VARCHAR(36) DEFAULT (uuid()),
      c VARCHAR(30) DEFAULT 'call(me)', at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    const synced = await compare(ids.mysqlSource, ids.pgTarget, SRC, COPY);
    await apply(ids.pgTarget, synced.items.find((i) => i.tableName === 'd')!.ddlStatements);
    const moved = await transfer.transferData({
      sourceSessionId: ids.mysqlSource, sourceDatabase: SRC, targetType: 'connection', targetSessionId: ids.pgTarget,
      targetDatabase: COPY, tables: ['d'], createTables: true, dropTargetTable: true, copyRecords: true,
    });
    expect(moved.errors).toEqual([]);
  });

  const move = async (source: string, target: string) => {
    const result = await transfer.transferData({
      sourceSessionId: ids[source], sourceDatabase: SRC, targetType: 'connection', targetSessionId: ids[target],
      targetDatabase: COPY, tables: ['t'], createTables: true, dropTargetTable: true, copyRecords: true,
    });
    expect(result.errors).toEqual([]);
    const table = target === 'mysqlTarget' ? `${COPY}.t` : 't';
    expect(await run(ids[target], `SELECT * FROM ${table}`)).toEqual([{ id: 1, name: 'a', up: 'A' }]);
    return tables.getTableSchema(ids[target], COPY, 't');
  };

  it('pg -> pg keeps it generated', async () => {
    const schema = await move('pgSource', 'pgTarget');
    expect(schema.columns.find((c) => c.name === 'up')!.generated).toBe(true);
  });

  it.each([['mysqlSource', 'pgTarget'], ['pgSource', 'mysqlTarget']])('%s -> %s copies its values', async (from, to) => {
    const schema = await move(from, to);
    expect(schema.columns.find((c) => c.name === 'up')!.generated).toBeFalsy();
  });

  it.each([['mysqlSource', 'pgTarget'], ['pgSource', 'mysqlTarget']])(
    'sync %s -> %s creates the table without the foreign expression',
    async (from, to) => {
      const result = await compare(ids[from], ids[to], SRC, COPY);
      const statements = result.items.find((i) => i.tableName === 't')!.ddlStatements;
      expect(statements.join('\n')).not.toMatch(/GENERATED/);
      await apply(ids[to], statements);
    }
  );
});

describe('SQLite changed definitions', () => {
  const schema: TableSchema = {
    database: 'main', tableName: 't',
    columns: [{ name: 'a', type: 'INTEGER', notNull: false, primaryKey: false }],
    indexes: [{ name: 'i', type: 'NORMAL', columns: [{ name: 'a', order: 'ASC' }] }],
    foreignKeys: [{ name: 'f', columns: ['a'], referencedTable: 'p', referencedColumns: ['id'] }],
  };

  it('rebuilds a changed index and says a foreign key rule needs a new table', () => {
    const current = structuredClone(schema);
    current.indexes[0].type = 'UNIQUE';
    current.foreignKeys[0].onDelete = 'CASCADE';
    const { statements, warnings } = generateTableDDLDiff('sqlite', schema, current);
    expect(statements[0]).toBe('DROP INDEX IF EXISTS "i";');
    expect(statements[1]).toContain('CREATE UNIQUE INDEX');
    expect(warnings).toEqual([expect.stringContaining('Foreign keys')]);
  });
});
