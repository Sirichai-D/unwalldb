// @vitest-environment node
/**
 * F7: a SQL dump carries views and triggers. SQLite uses temp files; MySQL and PostgreSQL need
 * throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL and create and drop only
 * `unwalldb_r5_f7*`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));

import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;
const pgUrl = process.env.UNWALLDB_TEST_PG_URL;
const SRC = 'unwalldb_r5_f7_src';
const COPY = 'unwalldb_r5_f7_copy';
const OTHER = 'unwalldb_r5_f7_other';
const USER = 'unwalldb_r5_f7_user';

let dir: string;
let file: string;
let manager: ConnectionManager;
let dump: SqlDumpService;
let batch: SqlBatchExecutor;
const ids: Record<string, string> = {};

async function setUp() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-f7-'));
  file = path.join(dir, 'dump.sql');
  manager = new ConnectionManager();
  const logger = new HistoryLogger(path.join(dir, 'logs'));
  dump = new SqlDumpService(manager, new TableManager(manager, logger), logger);
  batch = new SqlBatchExecutor(manager, logger);
}

async function tearDown() {
  await manager.disconnectAll();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function open(key: string, profile: Record<string, unknown>) {
  await manager.saveProfile({ id: `f7-${key}`, name: `f7-${key}`, ...profile } as any);
  ids[key] = (await manager.connect(`f7-${key}`)).sessionId;
}
const openUrl = (key: string, dialect: string, url: string, database: string, extra = {}) => {
  const u = new URL(url);
  return open(key, {
    dialect, database, host: u.hostname, port: Number(u.port),
    username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), ...extra,
  });
};
const run = async (key: string, sql: string) => (await manager.getSession(ids[key])!.adapter.query<any>(sql)).rows;
const apply = async (key: string, statements: string[]) => {
  for (const sql of statements) await run(key, sql);
};
const count = async (key: string, table: string) => Number((await run(key, `SELECT COUNT(*) AS n FROM ${table}`))[0].n);

async function dumpSource(database: string | undefined, extra: Record<string, unknown> = {}) {
  const result = await dump.dumpSql({
    sessionId: ids.src, database, mode: 'structure_and_data', filePath: file, ...extra,
  } as any);
  expect(result.error).toBeUndefined();
  return fs.readFileSync(file, 'utf8');
}
async function restore(database?: string) {
  const result = await batch.executeSqlFile({ sessionId: ids.copy, database, filePath: file });
  expect(result.success, JSON.stringify(result)).toBe(true);
}

describe('SQLite dump with views and triggers', () => {
  beforeEach(async () => {
    await setUp();
    await open('src', { dialect: 'sqlite', database: path.join(dir, 'src.db') });
    await open('copy', { dialect: 'sqlite', database: path.join(dir, 'copy.db') });
    await apply('src', [
      'CREATE TABLE items (id INTEGER PRIMARY KEY, qty INTEGER)',
      'CREATE TABLE audit (id INTEGER PRIMARY KEY, item INTEGER)',
      `CREATE TRIGGER items_ai AFTER INSERT ON items BEGIN
         INSERT INTO audit (item) VALUES (new.id);
         UPDATE items SET qty = coalesce(new.qty, 1) WHERE id = new.id;
       END`,
      'INSERT INTO items (qty) VALUES (5), (6)',
      'CREATE VIEW z_view AS SELECT id, qty FROM items',
      'CREATE VIEW a_view AS SELECT count(*) AS n FROM z_view',
      'CREATE VIEW c_view AS SELECT 1 AS one -- note\n',
      `CREATE TRIGGER view_ins INSTEAD OF INSERT ON z_view BEGIN INSERT INTO items (qty) VALUES (new.qty); END`,
    ]);
  });
  afterEach(tearDown);

  const worksAsBefore = async () => {
    expect(await run('copy', 'SELECT n FROM a_view')).toEqual([{ n: 2 }]);
    expect(await count('copy', 'audit')).toBe(2);
    await run('copy', 'INSERT INTO z_view (qty) VALUES (9)');
    expect(await count('copy', 'items')).toBe(3);
    expect(await count('copy', 'audit')).toBe(3);
  };

  it('restores views and triggers, over itself too', async () => {
    await dumpSource(undefined);
    await restore();
    await restore();
    await worksAsBefore();
  });

  it('has them in a structure-only dump', async () => {
    const text = await dumpSource(undefined, { mode: 'structure_only' });
    expect(text).toMatch(/CREATE VIEW a_view/);
    expect(text).toMatch(/CREATE TRIGGER items_ai/);
  });

  it('writes a picked view as a view', async () => {
    await dumpSource(undefined, { tables: ['items', 'audit', 'z_view'] });
    await restore();
    expect(await run('copy', `SELECT type FROM sqlite_master WHERE name = 'z_view'`)).toEqual([{ type: 'view' }]);
    expect(await run('copy', `SELECT name FROM sqlite_master WHERE name = 'a_view'`)).toEqual([]);
  });

  it('dumps a view on its own, over an existing one', async () => {
    await dumpSource(undefined);
    await restore();
    await dumpSource(undefined, { tables: ['z_view'], includeDropTable: true });
    await restore();
    await worksAsBefore();
  });
});

describe.skipIf(!mysqlUrl)('MySQL dump with views and triggers', () => {
  const dropAll = async () => {
    for (const db of [SRC, COPY, OTHER]) await run('admin', `DROP DATABASE IF EXISTS ${db}`);
    await run('admin', `DROP USER IF EXISTS ${USER}`);
  };

  beforeEach(async () => {
    await setUp();
    await openUrl('admin', 'mysql', mysqlUrl!, 'unwalldb_stress_tmp');
    await dropAll();
    for (const db of [SRC, COPY]) await run('admin', `CREATE DATABASE ${db}`);
    await openUrl('src', 'mysql', mysqlUrl!, SRC);
    await openUrl('copy', 'mysql', mysqlUrl!, COPY);
    await apply('src', [
      'CREATE TABLE items (id INT AUTO_INCREMENT PRIMARY KEY, qty INT)',
      'CREATE TABLE audit (id INT AUTO_INCREMENT PRIMARY KEY, item INT)',
      'CREATE TRIGGER items_ai AFTER INSERT ON items FOR EACH ROW INSERT INTO audit (item) VALUES (NEW.id)',
      'CREATE TRIGGER items_bi BEFORE INSERT ON items FOR EACH ROW IF NEW.qty IS NULL THEN SET NEW.qty = 1; END IF',
      'INSERT INTO items (qty) VALUES (5), (6)',
      'CREATE VIEW z_view AS SELECT id, qty FROM items',
      'CREATE VIEW a_view AS SELECT COUNT(*) AS n FROM z_view',
    ]);
    // parses only with the sql_mode it is created in
    const job = await manager.openJobSession(ids.src, SRC);
    await job.session.adapter.query(`SET SESSION sql_mode = 'ANSI_QUOTES'`);
    await job.session.adapter.query('CREATE TRIGGER items_bu BEFORE UPDATE ON items FOR EACH ROW SET NEW."qty" = NEW."qty" + 1');
    await job.close();
  });
  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  const worksAsBefore = async () => {
    expect(Number((await run('copy', 'SELECT n FROM a_view'))[0].n)).toBe(2);
    expect(await count('copy', 'audit')).toBe(2);
    await run('copy', 'INSERT INTO items (qty) VALUES (NULL)');
    expect(await count('copy', 'audit')).toBe(3);
    await run('copy', 'UPDATE items SET qty = 10 WHERE id = 3');
    expect((await run('copy', 'SELECT qty FROM items WHERE id = 3'))[0].qty).toBe(11);
  };

  it('restores views and triggers once the source database is gone', async () => {
    const text = await dumpSource(SRC);
    expect(text).not.toContain(SRC + '`.');
    await run('admin', `DROP DATABASE ${SRC}`);
    await restore(COPY);
    await worksAsBefore();
  });

  it('restores twice with DROP TABLE and in a structure-only dump', async () => {
    await dumpSource(SRC, { includeDropTable: true });
    await restore(COPY);
    await restore(COPY);
    await worksAsBefore();
    const text = await dumpSource(SRC, { mode: 'structure_only' });
    expect(text).toMatch(/VIEW `a_view`/);
    expect(text).toMatch(/TRIGGER `items_ai`/);
  });

  it('writes a picked view as a view', async () => {
    await dumpSource(SRC, { tables: ['items', 'audit', 'z_view'] });
    await restore(COPY);
    const rows = await run('copy', `SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = '${COPY}' AND TABLE_NAME LIKE '%view' ORDER BY 1`);
    expect(rows).toEqual([{ name: 'z_view', type: 'VIEW' }]);
  });

  it('dumps a view on its own, over an existing one', async () => {
    await dumpSource(SRC);
    await restore(COPY);
    await dumpSource(SRC, { tables: ['z_view'], includeDropTable: true });
    await restore(COPY);
    await worksAsBefore();
  });

  it('creates a view that also reads another database in the target, not in the source', async () => {
    await apply('admin', [
      `DROP DATABASE IF EXISTS ${OTHER}`,
      `CREATE DATABASE ${OTHER}`,
      `CREATE TABLE ${OTHER}.names (id INT)`,
      `INSERT INTO ${OTHER}.names VALUES (1)`,
    ]);
    await run('src', `CREATE VIEW m_view AS SELECT i.qty FROM items i JOIN ${OTHER}.names o ON o.id = i.id`);
    await dumpSource(SRC);
    await restore(COPY);
    expect(await run('admin', `SELECT COUNT(*) AS n FROM information_schema.VIEWS WHERE TABLE_SCHEMA = '${COPY}' AND TABLE_NAME = 'm_view'`))
      .toEqual([{ n: '1' }]);
  });

  it('fails, naming the view, when the account may not read it', async () => {
    await apply('admin', [`CREATE USER ${USER} IDENTIFIED BY 'unwalldb_test'`, `GRANT SELECT ON ${SRC}.* TO ${USER}`]);
    const u = new URL(mysqlUrl!);
    u.username = USER;
    u.password = 'unwalldb_test';
    await openUrl('limited', 'mysql', u.toString(), SRC);
    const result = await dump.dumpSql({ sessionId: ids.limited, database: SRC, mode: 'structure_only', filePath: file });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/View [az]_view/);
  });
});

describe.skipIf(!pgUrl)('PostgreSQL dump with views and triggers', () => {
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await run('admin', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  };

  beforeEach(async () => {
    await setUp();
    await openUrl('admin', 'postgres', pgUrl!, 'unwalldb_stress_tmp');
    await dropAll();
    for (const db of [SRC, COPY]) await run('admin', `CREATE DATABASE ${db}`);
    await openUrl('src', 'postgres', pgUrl!, SRC);
    await openUrl('copy', 'postgres', pgUrl!, COPY);
    await apply('src', [
      'CREATE SCHEMA app',
      'CREATE SCHEMA fn',
      'CREATE TABLE app.items (id SERIAL PRIMARY KEY, qty INT)',
      'CREATE TABLE audit (id SERIAL PRIMARY KEY, item INT)',
      `CREATE FUNCTION fn.log_item() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN INSERT INTO public.audit (item) VALUES (NEW.id); RETURN NEW; END $$`,
      `CREATE FUNCTION fn.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'boom'; END $$`,
      'CREATE TRIGGER items_ai AFTER INSERT ON app.items FOR EACH ROW EXECUTE FUNCTION fn.log_item()',
      'CREATE TRIGGER items_off BEFORE INSERT ON app.items FOR EACH ROW EXECUTE FUNCTION fn.boom()',
      'ALTER TABLE app.items DISABLE TRIGGER items_off',
      'INSERT INTO app.items (qty) VALUES (5), (6)',
      'CREATE VIEW app.z_view AS SELECT id, qty FROM app.items',
      'CREATE VIEW a_view AS SELECT count(*)::int AS n FROM app.z_view',
      `CREATE FUNCTION fn.ins_view() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN INSERT INTO app.items (qty) VALUES (NEW.qty); RETURN NEW; END $$`,
      'CREATE TRIGGER view_ins INSTEAD OF INSERT ON app.z_view FOR EACH ROW EXECUTE FUNCTION fn.ins_view()',
    ]);
  });
  afterEach(async () => {
    await dropAll().catch(() => {});
    await tearDown();
  });

  const worksAsBefore = async () => {
    expect(await run('copy', 'SELECT n FROM a_view')).toEqual([{ n: 2 }]);
    expect(await count('copy', 'audit')).toBe(2);
    await run('copy', 'INSERT INTO app.z_view (qty) VALUES (9)');
    expect(await count('copy', 'app.items')).toBe(3);
    expect(await count('copy', 'audit')).toBe(3);
  };

  it('restores views, trigger functions and triggers into an empty database', async () => {
    await dumpSource(SRC);
    await restore(COPY);
    await worksAsBefore();
  });

  it('restores over itself with DROP TABLE', async () => {
    await dumpSource(SRC, { includeDropTable: true });
    await restore(COPY);
    await restore(COPY);
    await worksAsBefore();
  });

  it('has them in a structure-only dump', async () => {
    const text = await dumpSource(SRC, { mode: 'structure_only' });
    expect(text).toMatch(/VIEW "public"\."a_view"/);
    expect(text).toMatch(/FUNCTION fn\.log_item/);
    expect(text).toMatch(/TRIGGER items_ai/);
  });

  it('writes a picked view as a view', async () => {
    await dumpSource(SRC, { tables: ['app.items', 'audit', 'app.z_view'] });
    await restore(COPY);
    expect(await run('copy', `SELECT relkind FROM pg_class WHERE oid = 'app.z_view'::regclass`)).toEqual([{ relkind: 'v' }]);
    expect(await run('copy', `SELECT to_regclass('public.a_view') AS v`)).toEqual([{ v: null }]);
  });

  it('dumps a view on its own, over an existing one', async () => {
    await dumpSource(SRC);
    await restore(COPY);
    await run('copy', 'DROP VIEW a_view');
    await dumpSource(SRC, { tables: ['app.z_view'], includeDropTable: true });
    await restore(COPY);
    await run('copy', 'CREATE VIEW a_view AS SELECT count(*)::int AS n FROM app.z_view');
    await worksAsBefore();
  });
});
