// @vitest-environment node
/**
 * A11: backup and restore keep MySQL and PostgreSQL triggers, and say so when they cannot; Find in
 * Database reads a whole MongoDB collection. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL /
 * UNWALLDB_TEST_PG_URL / UNWALLDB_TEST_MONGO_URL; creates and drops only names starting `unwalldb_r4_`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { readBackup } from '../fixtures/read-backup';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SHARED = 'unwalldb_stress_tmp';
const SRC = 'unwalldb_r4_a11';
const COPY = 'unwalldb_r4_a11_copy';

let dir: string;
let manager: ConnectionManager;
let admin: AdminDiagnosticsService;
let file: string;

function setUp() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-a11-'));
  file = path.join(dir, 'backup.dbbak');
  manager = new ConnectionManager();
  const logger = new HistoryLogger(path.join(dir, 'logs'));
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

const run = async (id: string, sql: string) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;

const backup = async (sessionId: string, database: string) => {
  const result = await admin.createBackup({ sessionId, database, filePath: file });
  expect(result.error).toBeUndefined();
};

const restore = (sessionId: string, database: string, dropExisting = false) =>
  admin.restoreBackup({ sessionId, database, filePath: file, dropExisting, useTransaction: true });

function edit(change: (tables: any[]) => void) {
  const payload = readBackup(file);
  change(payload.tables);
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(payload))));
}

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;

describe.skipIf(!mysqlUrl)('MySQL triggers in backup and restore', () => {
  const USER = 'unwalldb_r4_user';
  let id: string;
  const q = (sql: string) => run(id, sql);
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await q(`DROP DATABASE IF EXISTS ${db}`);
    await q(`DROP USER IF EXISTS ${USER}`);
  };
  const triggers = (db: string) =>
    q(`SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER, ACTION_STATEMENT,
         DEFINER, SQL_MODE FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${db}' ORDER BY TRIGGER_NAME`);
  const data = async (db: string) => [await q(`SELECT * FROM ${db}.t ORDER BY id`), await q(`SELECT * FROM ${db}.audit ORDER BY n`)];

  beforeEach(async () => {
    setUp();
    id = await open('a11-mysql', serverProfile('mysql', mysqlUrl!, SHARED));
    await dropAll();
    for (const db of [SRC, COPY]) await q(`CREATE DATABASE ${db}`);
    await q(`CREATE TABLE ${SRC}.t (id INT PRIMARY KEY, v VARCHAR(40))`);
    await q(`CREATE TABLE ${SRC}.audit (n INT PRIMARY KEY AUTO_INCREMENT, what VARCHAR(40))`);
    await q(`INSERT INTO ${SRC}.t VALUES (1, 'a'), (2, 'b')`);
    // not the default, and without it "|| 'x'" means something else
    await q(`SET sql_mode = 'PIPES_AS_CONCAT'`);
    // named so that alphabetical order is not firing order
    await q(`CREATE TRIGGER ${SRC}.z_first BEFORE INSERT ON ${SRC}.t FOR EACH ROW
      BEGIN SET NEW.v = NEW.v || '-ไทย'; INSERT INTO audit (what) VALUES (NEW.v); END`);
    await q(`CREATE TRIGGER ${SRC}.a_second BEFORE INSERT ON ${SRC}.t FOR EACH ROW FOLLOWS z_first
      SET NEW.v = NEW.v || '!'`);
    await q(`SET sql_mode = DEFAULT`);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('recreates them in another database, after the rows, in firing order', async () => {
    await backup(id, SRC);
    const restored = await restore(id, COPY);
    expect(restored.error).toBeUndefined();
    expect(restored.success).toBe(true);
    expect(restored.note).toMatch(/not views, routines/);
    expect(await triggers(COPY)).toEqual(await triggers(SRC));
    // nothing fired while the rows loaded
    expect(await data(COPY)).toEqual(await data(SRC));
    await q(`INSERT INTO ${COPY}.t VALUES (3, 'c')`);
    expect((await q(`SELECT v FROM ${COPY}.t WHERE id = 3`))[0].v).toBe('c-ไทย!');
    expect((await data(SRC))[1]).toEqual([]);
  });

  it('brings them back when it drops the existing tables', async () => {
    const before = await triggers(SRC);
    await backup(id, SRC);
    expect((await restore(id, SRC, true)).success).toBe(true);
    expect(await triggers(SRC)).toEqual(before);
  });

  it('keeps the data and names a trigger it cannot create', async () => {
    await backup(id, SRC);
    await q(`CREATE TABLE ${COPY}.other (id INT)`);
    await q(`CREATE TRIGGER ${COPY}.z_first BEFORE INSERT ON ${COPY}.other FOR EACH ROW SET NEW.id = 1`);
    const restored = await restore(id, COPY);
    expect(restored.success).toBe(false);
    expect([restored.restoredTables, restored.restoredRows]).toEqual([2, 2]);
    expect(restored.error).toMatch(/z_first on t: .*already exists/);
    expect((await triggers(COPY)).map((t) => t.TRIGGER_NAME)).toEqual(['a_second', 'z_first']);
  });

  it('says so when the definer does not exist', async () => {
    await backup(id, SRC);
    edit((tables) => {
      for (const t of tables) for (const trigger of t.triggers) trigger.definer = 'unwalldb_r4_ghost@localhost';
    });
    const restored = await restore(id, COPY);
    expect(restored.success).toBe(false);
    expect(restored.error).toMatch(/DEFINER unwalldb_r4_ghost@localhost does not exist/);
  });

  it('says why when the account may not create them', async () => {
    await backup(id, SRC);
    await q(`CREATE USER ${USER} IDENTIFIED BY 'unwalldb_r4'`);
    await q(`GRANT ALL ON ${COPY}.* TO ${USER}`);
    const limited = await open('a11-limited', {
      ...serverProfile('mysql', mysqlUrl!, COPY), username: USER, password: 'unwalldb_r4',
    });
    const restored = await restore(limited, COPY);
    expect(restored.success).toBe(false);
    expect([restored.restoredTables, restored.restoredRows]).toEqual([2, 2]);
    // this server logs binary, which is what stops it: not to be blamed on the definer
    expect(restored.error).toMatch(/z_first on t: You do not have the SUPER privilege and binary logging/);
    expect(restored.error).not.toMatch(/DEFINER/);
  });

  it.each([
    'Access denied; you need (at least one of) the SUPER privilege(s) for this operation',
    'Access denied; you need (at least one of) the SUPER or SET_ANY_DEFINER privilege(s) for this operation',
  ])('names the definer when the server refuses it: %s', async (message) => {
    const refusing = { query: async (sql: string) => { if (sql.startsWith('CREATE')) throw new Error(message); return { rows: [] }; } };
    const trigger = { name: 'x', definer: 'root@%', timing: 'BEFORE', event: 'INSERT', body: 'SET @a = 1' };
    await expect((admin as any).createMysqlTrigger(refusing, COPY, 't', trigger)).rejects.toThrow(/cannot set DEFINER root@%/);
  });

  it('restores a file from before triggers were saved, and says it has none', async () => {
    await backup(id, SRC);
    edit((tables) => tables.forEach((t) => delete t.triggers));
    const restored = await restore(id, COPY);
    expect(restored.success).toBe(true);
    expect(restored.note).toMatch(/This file has no triggers/);
    expect(await triggers(COPY)).toEqual([]);
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!pgUrl)('PostgreSQL triggers in backup and restore', () => {
  let id: string;
  let source: string;
  let copy: string;
  const q = (sql: string) => run(source, sql);
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await run(id, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  };
  const triggers = (session: string) =>
    run(session, `SELECT tgname, pg_get_triggerdef(oid) AS def, tgenabled FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`);
  const FUNCTION = `CREATE FUNCTION log_it() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN INSERT INTO public.audit VALUES (NEW.id); RETURN NEW; END $$`;

  beforeEach(async () => {
    setUp();
    id = await open('a11-pg', serverProfile('postgres', pgUrl!, SHARED));
    await dropAll();
    for (const db of [SRC, COPY]) await run(id, `CREATE DATABASE ${db}`);
    source = await open('a11-pg-src', serverProfile('postgres', pgUrl!, SRC));
    copy = await open('a11-pg-copy', serverProfile('postgres', pgUrl!, COPY));
    for (const sql of [
      `CREATE TABLE audit (id INT)`,
      `CREATE TABLE t (id INT PRIMARY KEY)`,
      `INSERT INTO t VALUES (1), (2)`,
      FUNCTION,
      `CREATE TRIGGER on_insert AFTER INSERT ON t FOR EACH ROW WHEN (NEW.id > 0) EXECUTE FUNCTION log_it()`,
      `CREATE TRIGGER off_one BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION log_it()`,
      `ALTER TABLE t DISABLE TRIGGER off_one`,
      `CREATE TRIGGER always_one BEFORE DELETE ON t FOR EACH ROW EXECUTE FUNCTION log_it()`,
      `ALTER TABLE t ENABLE ALWAYS TRIGGER always_one`,
    ]) await q(sql);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  it('brings them back with their state, without firing them', async () => {
    const before = await triggers(source);
    await backup(source, SRC);
    const restored = await restore(source, SRC, true);
    expect(restored.error).toBeUndefined();
    expect(restored.success).toBe(true);
    expect(await triggers(source)).toEqual(before);
    expect(await q('SELECT * FROM audit')).toEqual([]);
  });

  it('keeps the data and names the triggers whose function is missing', async () => {
    await backup(source, SRC);
    const restored = await restore(copy, COPY);
    expect(restored.success).toBe(false);
    expect([restored.restoredTables, restored.restoredRows]).toEqual([2, 2]);
    for (const name of ['on_insert', 'off_one', 'always_one']) {
      expect(restored.error).toMatch(new RegExp(`${name} on (public\\.)?t: .*log_it`));
    }
    expect(await run(copy, 'SELECT id FROM t ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

const mongoUrl = process.env.UNWALLDB_TEST_MONGO_URL;

describe.skipIf(!mongoUrl)('Find in Database on MongoDB', () => {
  let id: string;
  const command = async (cmd: Record<string, unknown>) => (await run(id, JSON.stringify(cmd)))[0];

  beforeEach(async () => {
    setUp();
    id = await open('a11-mongo', { dialect: 'mongodb', host: mongoUrl!, port: 27018, database: SRC });
    await command({ dropDatabase: 1 });
    const documents = Array.from({ length: 10_105 }, (_, i) => ({ _id: `k${i}`, v: i % 2000 === 1500 || i > 10_100 ? 'needle' : 'hay' }));
    await command({ insert: 'many', documents });
  });

  afterEach(async () => {
    await command({ dropDatabase: 1 }).catch(() => {});
    await tearDown();
  });

  it('counts matches in every document and keeps only the sample', async () => {
    const found = await admin.findInDatabase({ sessionId: id, database: SRC, query: 'needle', maxRowsPerTable: 3 });
    expect(found.error).toBeUndefined();
    expect(found.totalMatches).toBe(9);
    expect(found.tableMatches[0].sampleRows).toHaveLength(3);
  });
});
