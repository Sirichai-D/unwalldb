// @vitest-environment node
/**
 * D6: the New View / Routine / Trigger forms create what they say.
 * MySQL and PostgreSQL need throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

import { ServerObjectsService } from '../../src/main/services/objects/server-objects-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';
import type { RoutineDefinition, TriggerDefinition } from '../../src/shared/types/server-objects';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d6f-'));
const manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: path.join(tmp, 'store') }) });
const service = new ServerObjectsService(manager, new HistoryLogger(path.join(tmp, 'logs')));
afterAll(async () => {
  await manager.disconnectAll();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function open(url: string, dialect: 'mysql' | 'postgres', database: string) {
  const u = new URL(url);
  const id = await manager.profileStore.saveProfile(
    { name: `d6f-${Math.random()}`, dialect, host: u.hostname, port: Number(u.port), username: u.username, database } as ConnectionProfile,
    u.password
  );
  const { sessionId } = await manager.connect(id, u.password);
  return { sessionId, run: (sql: string) => manager.getSessionFor(sessionId, database)!.adapter.query<any>(sql) };
}
const ok = async (result: Promise<{ error?: string }>) => expect((await result).error).toBeUndefined();

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;
describe.skipIf(!mysqlUrl)('D6 forms on MySQL', () => {
  const database = 'unwalldb_r4_d6f';
  let db: Awaited<ReturnType<typeof open>>;
  let root: Awaited<ReturnType<typeof open>>;
  const routine = (over: Partial<RoutineDefinition>): RoutineDefinition => ({
    kind: 'procedure',
    name: 'p',
    database,
    parameters: [],
    bodySql: 'SELECT 1 AS x;',
    orReplace: true,
    ...over,
  });
  const trigger = (bodySql: string): TriggerDefinition => ({
    name: 'tr',
    tableName: 't',
    database,
    timing: 'BEFORE',
    event: 'INSERT',
    bodySql,
    orReplace: true,
  });
  beforeAll(async () => {
    root = await open(mysqlUrl!, 'mysql', 'mysql');
    await root.run(`DROP DATABASE IF EXISTS ${database}`);
    await root.run(`CREATE DATABASE ${database}`);
    db = await open(mysqlUrl!, 'mysql', database);
    await db.run('CREATE TABLE t (n INT)');
  });
  afterAll(async () => {
    await root.run(`DROP DATABASE IF EXISTS ${database}`);
  });

  it('"Or replace" creates and then replaces a procedure, keeping it when the new one fails', async () => {
    await ok(service.applyRoutine(db.sessionId, routine({})));
    await ok(service.applyRoutine(db.sessionId, routine({ bodySql: 'SELECT 2 AS x;' })));
    const bad = await service.applyRoutine(db.sessionId, routine({ bodySql: 'nonsense here;' }));
    expect(bad.success).toBe(false);
    const [row] = (await db.run('SHOW CREATE PROCEDURE p')).rows;
    expect(row['Create Procedure']).toContain('SELECT 2 AS x');
  });

  it('creates a function with parameters', async () => {
    await ok(
      service.applyRoutine(
        db.sessionId,
        routine({
          kind: 'function',
          name: 'f',
          orReplace: false,
          deterministic: true,
          parameters: [{ mode: 'IN', name: 'a', type: 'INT' }],
          returnType: 'INT',
          bodySql: 'RETURN a + 1;',
        })
      )
    );
    expect(Number((await db.run('SELECT f(1) AS c')).rows[0].c)).toBe(2);
  });

  it('"Or replace" replaces a trigger', async () => {
    await ok(service.applyTrigger(db.sessionId, trigger('SET NEW.n = NEW.n + 1;')));
    await ok(service.applyTrigger(db.sessionId, trigger('SET NEW.n = NEW.n + 10;')));
    await db.run('INSERT INTO t VALUES (1)');
    expect((await db.run('SELECT n FROM t')).rows[0].n).toBe(11);
  });

  it('does not drop a trigger of the same name on another table', async () => {
    await db.run('CREATE TABLE other (n INT)');
    const res = await service.applyTrigger(db.sessionId, { ...trigger('SET NEW.n = 0;'), tableName: 'other' });
    expect(res.error).toContain('already exists on table "t"');
    const [row] = (await db.run('SHOW CREATE TRIGGER tr')).rows;
    expect(row['SQL Original Statement']).toContain('NEW.n + 10');
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;
describe.skipIf(!pgUrl)('D6 forms on PostgreSQL', () => {
  const schema = 'unwalldb_r4_d6f';
  const database = pgUrl ? new URL(pgUrl).pathname.slice(1) : '';
  let db: Awaited<ReturnType<typeof open>>;
  beforeAll(async () => {
    db = await open(pgUrl!, 'postgres', database);
    await db.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.run(`CREATE SCHEMA ${schema}`);
    await db.run(`CREATE TABLE ${schema}.t (n int)`);
    for (const [fn, add] of [['add1', 1], ['add10', 10]]) {
      await db.run(`CREATE FUNCTION ${schema}.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.n := NEW.n + ${add}; RETURN NEW; END $$`);
    }
  });
  afterAll(async () => {
    await db.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  });

  it('creates and drops a view in the schema of its name', async () => {
    const def = { name: `${schema}.v`, database, selectSql: `SELECT n FROM ${schema}.t`, orReplace: true };
    await ok(service.applyView(db.sessionId, def));
    await db.run(`SELECT n FROM ${schema}.v`);
    await ok(service.dropObject(db.sessionId, 'view', def.name, database));
    await expect(db.run(`SELECT n FROM ${schema}.v`)).rejects.toThrow();
  });

  it('creates a function in the schema of its name', async () => {
    await ok(
      service.applyRoutine(db.sessionId, {
        kind: 'function',
        name: `${schema}.f`,
        database,
        parameters: [{ mode: 'IN', name: 'a', type: 'int' }],
        returnType: 'int',
        bodySql: 'RETURN a + 1;',
      })
    );
    expect((await db.run(`SELECT ${schema}.f(1) AS c`)).rows[0].c).toBe(2);
  });

  it('creates a trigger and "Or replace" replaces it', async () => {
    const def = (fn: string): TriggerDefinition => ({
      name: `${schema}.tr`,
      tableName: `${schema}.t`,
      database,
      timing: 'BEFORE',
      event: 'INSERT',
      bodySql: `${schema}.${fn}`,
      orReplace: true,
    });
    await ok(service.applyTrigger(db.sessionId, def('add1')));
    await ok(service.applyTrigger(db.sessionId, def('add10')));
    await db.run(`INSERT INTO ${schema}.t VALUES (1)`);
    expect((await db.run(`SELECT n FROM ${schema}.t`)).rows[0].n).toBe(11);
    const names = await db.run(`SELECT tgname FROM pg_trigger WHERE tgrelid = '${schema}.t'::regclass AND NOT tgisinternal`);
    expect(names.rows.map((r) => r.tgname)).toEqual(['tr']);
  });
});

describe('D6 forms on SQLite', () => {
  it('creates a trigger and "Or replace" replaces it', async () => {
    const file = path.join(tmp, 'f.db');
    fs.writeFileSync(file, '');
    const id = await manager.profileStore.saveProfile({ name: 'd6f-lite', dialect: 'sqlite', filePath: file } as ConnectionProfile);
    const { sessionId } = await manager.connect(id);
    const run = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    await run('CREATE TABLE t (n INTEGER)');
    await run('CREATE TABLE log (n INTEGER)');
    const def = (add: number): TriggerDefinition => ({
      name: 'tr',
      tableName: 't',
      database: 'main',
      timing: 'AFTER',
      event: 'INSERT',
      bodySql: `INSERT INTO log VALUES (NEW.n + ${add});`,
      orReplace: true,
    });
    await ok(service.applyTrigger(sessionId, def(1)));
    await ok(service.applyTrigger(sessionId, def(10)));
    await run('INSERT INTO t VALUES (1)');
    expect((await run('SELECT n FROM log')).rows.map((r) => Number(r.n))).toEqual([11]);
  });
});
