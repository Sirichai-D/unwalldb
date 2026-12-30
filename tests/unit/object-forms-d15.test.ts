// @vitest-environment node
/**
 * D15: SQLite view "Or replace" and view editing keep the view and its INSTEAD OF triggers.
 * The PostgreSQL case needs a throwaway server in UNWALLDB_TEST_PG_URL.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

import { ServerObjectsService } from '../../src/main/services/objects/server-objects-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d15-'));
const manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: path.join(tmp, 'store') }) });
const service = new ServerObjectsService(manager, new HistoryLogger(path.join(tmp, 'logs')));
afterAll(async () => {
  await manager.disconnectAll();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('D15 SQLite view replace', () => {
  let sessionId: string;
  let count = 0;
  const run = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
  const replace = (name: string, selectSql: string) =>
    service.applyView(sessionId, { name, database: 'main', selectSql, orReplace: true });
  const triggers = async () => (await run("SELECT name FROM sqlite_master WHERE type = 'trigger'")).rows.map((r) => r.name);

  beforeEach(async () => {
    const file = path.join(tmp, `v${++count}.db`);
    fs.writeFileSync(file, '');
    const id = await manager.profileStore.saveProfile({ name: `d15-${count}`, dialect: 'sqlite', filePath: file } as ConnectionProfile);
    ({ sessionId } = await manager.connect(id));
    await run('CREATE TABLE t (n INTEGER)');
    await run('CREATE VIEW v AS SELECT n FROM t');
    // spelled with another letter case than the view
    await run('CREATE TRIGGER v_ins INSTEAD OF INSERT ON V BEGIN INSERT INTO t VALUES (NEW.n); END');
  });

  it('keeps the view and its trigger when the new one fails', async () => {
    const res = await replace('v', 'SELECT FROM WHERE');
    expect(res.success).toBe(false);
    await run('INSERT INTO v VALUES (1)');
    expect((await run('SELECT n FROM v')).rows).toHaveLength(1);
  });

  it('keeps the trigger when the view is replaced, whatever the letter case', async () => {
    expect((await replace('V', 'SELECT n FROM t WHERE n > 0')).error).toBeUndefined();
    expect(await triggers()).toEqual(['v_ins']);
  });

  it('keeps the trigger when the view is saved from its definition', async () => {
    const [view] = (await service.getObjectDefinitions(sessionId, 'view', 'v', 'main')).definitions;
    expect((await service.saveObjectDefinition(sessionId, view, view.ddl)).error).toBeUndefined();
    expect(await triggers()).toEqual(['v_ins']);
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;
describe.skipIf(!pgUrl)('D15 PostgreSQL picked schema', () => {
  const schema = 'unwalldb_r4_d15';
  const name = 'unwalldb_r4_d15_v';
  const database = pgUrl ? new URL(pgUrl).pathname.slice(1) : '';
  let sessionId: string;
  const run = (sql: string) => manager.getSessionFor(sessionId, database)!.adapter.query<any>(sql);
  beforeAll(async () => {
    const u = new URL(pgUrl!);
    const id = await manager.profileStore.saveProfile(
      { name: 'd15-pg', dialect: 'postgres', host: u.hostname, port: Number(u.port), username: u.username, database } as ConnectionProfile,
      u.password
    );
    ({ sessionId } = await manager.connect(id, u.password));
    await run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await run(`CREATE SCHEMA ${schema}`);
    await run(`CREATE OR REPLACE VIEW public.${name} AS SELECT 1 AS n`);
  });
  afterAll(async () => {
    await run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await run(`DROP VIEW IF EXISTS public.${name}`);
  });

  // what the picker sends: schema.name. Guards that the public object of the same name is left alone
  it('creates, runs and drops in that schema only', async () => {
    const full = `${schema}.${name}`;
    expect((await service.applyView(sessionId, { name: full, database, selectSql: 'SELECT 2 AS n' })).error).toBeUndefined();
    await service.applyRoutine(sessionId, {
      kind: 'function', name: full, database, parameters: [], returnType: 'int', bodySql: 'RETURN 3;',
    });
    const exec = await service.executeRoutine({ sessionId, database, kind: 'function', name: full, args: [] });
    expect(Object.values(exec.rows[0])[0]).toBe(3);
    expect((await service.dropObject(sessionId, 'view', full, database)).error).toBeUndefined();
    expect((await run(`SELECT n FROM public.${name}`)).rows[0].n).toBe(1);
  });
});
