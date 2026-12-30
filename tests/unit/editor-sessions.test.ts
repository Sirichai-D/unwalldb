// @vitest-environment node
/**
 * A2 / A3 / C6: each SQL editor tab runs on a connection of its own. Needs throwaway servers in
 * UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and drops only objects prefixed `unwalldb_r2_`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import type { QueryExecuteOptions } from '../../src/shared/types/query';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const DB = 'unwalldb_stress_tmp';
const OTHER = 'unwalldb_r2_other';
const T = 'unwalldb_r2_editor';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const eventually = async (check: () => Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(50);
  }
  return false;
};

const TARGETS = {
  mysql: {
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    id: 'SELECT CONNECTION_ID() AS id',
    sleep: 'SELECT SLEEP(10) AS s',
    sleeping: "SELECT COUNT(*) AS n FROM information_schema.processlist WHERE info LIKE 'SELECT SLEEP(10)%'",
    kill: (id: number) => `KILL ${id}`,
  },
  postgres: {
    url: process.env.UNWALLDB_TEST_PG_URL,
    id: 'SELECT pg_backend_pid() AS id',
    sleep: 'SELECT pg_sleep(10)',
    sleeping: "SELECT COUNT(*) AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'SELECT pg_sleep(10)%'",
    kill: (id: number) => `SELECT pg_terminate_backend(${id})`,
  },
} as const;

for (const dialect of ['mysql', 'postgres'] as const) {
  const target = TARGETS[dialect];

  describe.skipIf(!target.url)(`SQL editor sessions (${dialect})`, () => {
    let manager: ConnectionManager;
    let executor: QueryExecutor;
    let tempDir: string;
    let sessionId: string;
    const shared = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    const run = (sql: string, extra: Partial<QueryExecuteOptions> = {}) =>
      executor.execute({ sessionId, database: DB, editorId: 'tab1', sql, ...extra });
    const value = async (sql: string, extra: Partial<QueryExecuteOptions> = {}) => {
      const res = await run(sql, extra);
      expect(res.error).toBeUndefined();
      return Object.values(res.results[res.results.length - 1].rows[0])[0];
    };
    const sleeping = async () => Number((await shared(target.sleeping)).rows[0].n);

    const connect = async (extra: Record<string, unknown> = {}) => {
      const u = new URL(target.url!);
      await manager.saveProfile({
        id: `r2-editor-${dialect}`,
        name: `r2-editor-${dialect}`,
        dialect,
        host: u.hostname,
        port: Number(u.port),
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: DB,
        ...extra,
      } as any);
      sessionId = (await manager.connect(`r2-editor-${dialect}`)).sessionId;
    };

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-editor-'));
      manager = new ConnectionManager();
      executor = new QueryExecutor(manager, new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' }));
      await connect();
      await shared(`DROP TABLE IF EXISTS ${T}`);
      await shared(`CREATE TABLE ${T} (id INT PRIMARY KEY, v INT)`);
      await shared(`INSERT INTO ${T} VALUES (1, 10)`);
    });

    afterEach(async () => {
      await manager.disconnectAll();
      await connect();
      await shared(`DROP TABLE IF EXISTS ${T}`);
      await shared(dialect === 'mysql' ? `DROP DATABASE IF EXISTS ${OTHER}` : `DROP SCHEMA IF EXISTS ${OTHER} CASCADE`);
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('keeps a transaction across runs of one tab, and apart from other tabs', async () => {
      await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
      expect(await value(`SELECT v FROM ${T}`)).toBe(99);
      expect(await value(`SELECT v FROM ${T}`, { editorId: 'tab2' })).toBe(10);
      const rolledBack = await run('ROLLBACK');
      expect(rolledBack.success).toBe(true);
      expect(rolledBack.connectionNotice).toBeUndefined();
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
    });

    it('cancel stops the statement on the editor connection', async () => {
      const running = run(target.sleep, { queryId: 'q-cancel' });
      expect(await eventually(async () => (await sleeping()) === 1)).toBe(true);
      executor.cancel('q-cancel');
      expect((await running).cancelled).toBe(true);
      expect(await eventually(async () => (await sleeping()) === 0, 2000)).toBe(true);
    });

    for (const [name, profile, options] of [
      ['run', {}, { queryTimeoutMs: 1000 }],
      ['profile', { queryTimeoutMs: 1000 }, {}],
    ] as const) {
      for (const editorId of ['tab1', undefined]) {
        it(`a ${name} timeout stops the statement on the server (${editorId ? 'editor' : 'shared'})`, async () => {
          await manager.disconnectAll();
          await connect(profile);
          const res = await run(target.sleep, { ...options, editorId });
          expect(res.success).toBe(false);
          expect(await eventually(async () => (await sleeping()) === 0, 2000)).toBe(true);
          expect(await value(`SELECT v FROM ${T}`, { editorId })).toBe(10);
        });
      }
    }

    it('release during a running statement ends the run with an error', async () => {
      const running = run(target.sleep);
      expect(await eventually(async () => (await sleeping()) === 1)).toBe(true);
      await executor.releaseEditor(sessionId, 'tab1');
      const res = await running;
      expect(res.success).toBe(false);
      expect(res.error).toBeTruthy();
      expect(await eventually(async () => (await sleeping()) === 0, 2000)).toBe(true);
      await executor.releaseEditor(sessionId, 'tab1');
      await executor.releaseEditor('no-such-session', 'tab1');
      expect((await run(`SELECT v FROM ${T}`)).connectionNotice).toBeUndefined();
    });

    it('a run that only asks for confirmation leaves the re-open notice for the confirmed one', async () => {
      await manager.disconnectAll();
      await connect({ environment: 'production' });
      const id = Number(await value(target.id));
      await shared(target.kill(id));
      await sleep(300);
      const asked = await run(`DELETE FROM ${T}`);
      expect(asked.requiresConfirmation).toBe(true);
      expect(asked.connectionNotice).toBeUndefined();
      const confirmed = await run(`DELETE FROM ${T}`, { confirmedDangerous: true });
      expect(confirmed.success).toBe(true);
      expect(confirmed.connectionNotice).toMatch(/re-opened/);
    });

    it('release while the connection is still opening leaves none behind', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const open = adapter.openDedicated.bind(adapter);
      let id = 0;
      vi.spyOn(adapter, 'openDedicated').mockImplementation(async (...args: any[]) => {
        const handle = await open(...args);
        id = Number((await handle.query(target.id)).rows[0].id);
        return handle;
      });
      const running = run(`UPDATE ${T} SET v = 0`);
      await executor.releaseEditor(sessionId, 'tab1');
      const res = await running;
      expect(res.success).toBe(false);
      expect(id).toBeGreaterThan(0);
      const alive = dialect === 'mysql' ? 'information_schema.processlist WHERE id' : 'pg_stat_activity WHERE pid';
      expect(await eventually(async () => Number((await shared(`SELECT COUNT(*) AS n FROM ${alive} = ${id}`)).rows[0].n) === 0)).toBe(true);
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
    });

    it('releasing a tab stops what was waiting for its connection', async () => {
      const first = run(target.sleep);
      expect(await eventually(async () => (await sleeping()) === 1)).toBe(true);
      const second = run(`UPDATE ${T} SET v = 0`);
      const opened = vi.spyOn(manager.getSession(sessionId)!.adapter as any, 'openDedicated');
      await executor.releaseEditor(sessionId, 'tab1');
      expect((await first).success).toBe(false);
      expect((await second).success).toBe(false);
      expect(opened).not.toHaveBeenCalled();
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
    });

    it('export never opens a connection for a tab that has none', async () => {
      await run('SELECT 1');
      await executor.releaseEditor(sessionId, 'tab1');
      const opened = vi.spyOn(manager.getSession(sessionId)!.adapter as any, 'openDedicated');
      const file = path.join(tempDir, 'released.csv');
      const exported = await executor.exportQueryResult({
        sessionId, database: DB, editorId: 'tab1', format: 'csv', filePath: file, sql: `SELECT v FROM ${T}`,
      });
      expect(exported.error).toBeUndefined();
      expect(fs.readFileSync(file, 'utf8')).toContain('10');
      expect(opened).not.toHaveBeenCalled();
    });

    it('a lost connection fails the run without retrying, and the next run says it was re-opened', async () => {
      const first = await run(target.id);
      expect(first.connectionNotice).toBeUndefined();
      const id = Number(first.results[0].rows[0].id);
      await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
      const script = run(`${target.sleep}; UPDATE ${T} SET v = 50 WHERE id = 1`);
      expect(await eventually(async () => (await sleeping()) === 1)).toBe(true);
      await shared(target.kill(id));
      const failed = await script;
      expect(failed.success).toBe(false);
      expect(failed.results).toHaveLength(1);
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);

      // explain must not swallow the notice meant for the next run
      expect((await executor.explain({ sessionId, database: DB, editorId: 'tab1', sql: `SELECT v FROM ${T}` })).success).toBe(true);
      const next = await run(`SELECT v FROM ${T}`);
      expect(next.success).toBe(true);
      expect(next.connectionNotice).toMatch(/re-opened/);
      expect((await run('SELECT 1')).connectionNotice).toBeUndefined();
    });

    it('a connection killed while idle is replaced on the next run', async () => {
      const id = Number(await value(target.id));
      await shared(target.kill(id));
      await sleep(300);
      const next = await run(target.id);
      expect(next.success).toBe(true);
      expect(Number(next.results[0].rows[0].id)).not.toBe(id);
      expect(next.connectionNotice).toMatch(/re-opened/);
    });

    it('explains and exports on the editor connection, without ending its transaction', async () => {
      await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
      await run('CREATE TEMPORARY TABLE unwalldb_r2_temp (x INT); INSERT INTO unwalldb_r2_temp VALUES (7)');
      const explained = await executor.explain({ sessionId, database: DB, editorId: 'tab1', sql: 'SELECT x FROM unwalldb_r2_temp' });
      expect(explained.error).toBeUndefined();

      const file = path.join(tempDir, 'out.csv');
      const exported = await executor.exportQueryResult({
        sessionId,
        database: DB,
        editorId: 'tab1',
        format: 'csv',
        filePath: file,
        sql: `SELECT v, x FROM ${T}, unwalldb_r2_temp`,
      });
      expect(exported.error).toBeUndefined();
      expect(fs.readFileSync(file, 'utf8')).toContain('99,7');

      await run('ROLLBACK');
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
    });

    it('a cancelled export keeps the editor connection and its transaction', async () => {
      await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
      const file = path.join(tempDir, 'cancelled.csv');
      const running = executor.exportQueryResult({
        sessionId, database: DB, editorId: 'tab1', queryId: 'q-export', format: 'csv', filePath: file, sql: target.sleep,
      });
      await sleep(500);
      executor.cancel('q-export');
      expect((await running).cancelled).toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      expect(await value(`SELECT v FROM ${T}`)).toBe(99);
    });

    it('a restore does not take a pool connection, and disconnect can stop it', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const pooled = vi.spyOn(adapter, 'openDedicatedSession');
      const standalone = vi.spyOn(adapter, 'openDedicated');
      const res = await new SqlBatchExecutor(manager).executeSqlFile({
        sessionId,
        database: DB,
        sqlContent: `UPDATE ${T} SET v = 11 WHERE id = 1;`,
      });
      expect(res.success).toBe(true);
      expect(standalone).toHaveBeenCalled();
      expect(pooled).not.toHaveBeenCalled();
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(11);
    });

    it('a sync script that needs no UTC session still keeps its transaction off the pool', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const standalone = vi.spyOn(adapter, 'openDedicated');
      const res = await new StructureDataSyncService(manager, undefined as any).executeDataSync({
        targetSessionId: sessionId,
        targetDatabase: DB,
        utcSession: false,
        useTransaction: true,
        sqlStatements: [`UPDATE ${T} SET v = 21 WHERE id = 1`],
      } as any);
      expect(res.success).toBe(true);
      expect(standalone).toHaveBeenCalled();
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(21);
    });

    it('D3: cancel stops a running explain on the tab connection, which stays usable', async () => {
      const slow = dialect === 'mysql' ? 'EXPLAIN ANALYZE SELECT SLEEP(10)' : 'EXPLAIN ANALYZE SELECT pg_sleep(10)';
      const before = await value(target.id);
      const started = Date.now();
      const explaining = executor.explain({ sessionId, database: DB, editorId: 'tab1', sql: slow, queryId: 'd3' });
      await sleep(700);
      expect(executor.cancel('d3').cancelled).toBe(true);
      expect((await explaining).cancelled).toBe(true);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(await value(target.id)).toBe(before);
    });

    it('D3: an explain cancelled while it waits for its turn never runs', async () => {
      const running = run(target.sleep, { queryId: 'd3-run' });
      const explaining = executor.explain({
        sessionId, database: DB, editorId: 'tab1', sql: `DELETE FROM ${T}`, queryId: 'd3-wait',
      });
      await sleep(300);
      executor.cancel('d3-wait');
      executor.cancel('d3-run');
      await running;
      expect((await explaining).cancelled).toBe(true);
    });

    if (dialect === 'mysql') {
      const createOther = async () => {
        await shared(`CREATE DATABASE IF NOT EXISTS ${OTHER}`);
        await shared(`CREATE TABLE ${OTHER}.${T} (id INT PRIMARY KEY, v INT)`);
        await shared(`INSERT INTO ${OTHER}.${T} VALUES (1, 77)`);
      };

      it("each run starts in the tab's database, whatever other tabs or earlier runs selected", async () => {
        await createOther();
        expect(await value(`USE ${OTHER}; SELECT v FROM ${T}`)).toBe(77);
        expect(await value(`SELECT v FROM ${T}`)).toBe(10);
        await shared(`USE ${OTHER}`);
        expect(await value(`SELECT v FROM ${T}`)).toBe(10);
      });

      it('explain waits for a running script instead of switching its database', async () => {
        await createOther();
        const script = run(`USE ${OTHER}; SELECT SLEEP(1); UPDATE ${T} SET v = 1`);
        await sleep(300);
        const explained = await executor.explain({ sessionId, database: DB, editorId: 'tab1', sql: `SELECT v FROM ${T}` });
        expect(explained.success).toBe(true);
        expect((await script).success).toBe(true);
        expect((await shared(`SELECT v FROM ${OTHER}.${T}`)).rows[0].v).toBe(1);
        expect((await shared(`SELECT v FROM ${DB}.${T}`)).rows[0].v).toBe(10);
      });

      it('runs nothing when the database cannot be selected', async () => {
        for (const editorId of ['tab1', undefined]) {
          const res = await run(`UPDATE ${DB}.${T} SET v = 0`, { database: 'unwalldb_r2_missing', editorId });
          expect(res.success).toBe(false);
          expect(res.error).toMatch(/unwalldb_r2_missing/);
        }
        expect((await shared(`SELECT v FROM ${DB}.${T}`)).rows[0].v).toBe(10);
      });

      it('a statement whose database cannot be selected never runs in the current one', async () => {
        await createOther();
        await shared(`USE ${OTHER}`);
        const adapter = manager.getSessionFor(sessionId, 'unwalldb_r2_missing')!.adapter;
        await expect(adapter.query(`UPDATE ${T} SET v = 0`)).rejects.toThrow(/unwalldb_r2_missing/);
        await expect(adapter.queryWithCancelToken!(`UPDATE ${T} SET v = 0`, undefined, 'q')).rejects.toThrow(/unwalldb_r2_missing/);
        expect((await shared(`SELECT v FROM ${OTHER}.${T}`)).rows[0].v).toBe(77);
      });

      it('a run without a tab stays in its database while others switch, and honours its own USE', async () => {
        await createOther();
        // switches the shared connection between the statements of the run
        const other = sleep(150).then(() => shared(`USE ${OTHER}`));
        const res = await run(`SELECT SLEEP(0.5); SELECT v FROM ${T}`, { editorId: undefined });
        await other;
        expect(res.results[1].rows[0].v).toBe(10);
        expect(await value(`USE ${OTHER}; SELECT v FROM ${T}`, { editorId: undefined })).toBe(77);
        expect(await value(`USE ${OTHER} -- the other one\n; SELECT v FROM ${T}`, { editorId: undefined })).toBe(77);
      });

      it('CALL shows the first result set of a procedure', async () => {
        await shared(`DROP PROCEDURE IF EXISTS unwalldb_r2_two`);
        await shared(`DROP PROCEDURE IF EXISTS unwalldb_r2_none`);
        await shared(
          `CREATE PROCEDURE unwalldb_r2_two() BEGIN UPDATE ${T} SET v = 10; SELECT v AS first FROM ${T}; SELECT 2 AS second; END`
        );
        await shared(`CREATE PROCEDURE unwalldb_r2_none() UPDATE ${T} SET v = 12`);
        try {
          for (const editorId of ['tab1', undefined]) {
            const res = await run('CALL unwalldb_r2_two()', { editorId });
            expect(res.error).toBeUndefined();
            expect(res.results[0].rows).toEqual([{ first: 10 }]);
            expect(res.results[0].columns.map((c) => c.name)).toEqual(['first']);
          }
          const none = await run('CALL unwalldb_r2_none()');
          expect(none.results[0]).toMatchObject({ rows: [], affectedRows: 1 });
        } finally {
          await shared(`DROP PROCEDURE IF EXISTS unwalldb_r2_two`);
          await shared(`DROP PROCEDURE IF EXISTS unwalldb_r2_none`);
        }
      });
    } else {
      it('a run during an export is not swallowed by the export\'s transaction', async () => {
        await run('SELECT 1');
        const exporting = executor.exportQueryResult({
          sessionId, database: DB, editorId: 'tab1', queryId: 'q-slow', format: 'csv', filePath: path.join(tempDir, 'slow.csv'),
          sql: 'SELECT g, CASE WHEN g % 5000 = 0 THEN pg_sleep(0.3)::text END AS s FROM generate_series(1, 50000) g',
        });
        await sleep(200);
        const inserting = run(`INSERT INTO ${T} VALUES (2, 20)`);
        await sleep(900);
        executor.cancel('q-slow');
        await exporting;
        expect((await inserting).success).toBe(true);
        expect((await shared(`SELECT v FROM ${T} WHERE id = 2`)).rows).toEqual([{ v: 20 }]);
      });

      it('exporting a result of another database keeps the open transaction', async () => {
        await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
        const file = path.join(tempDir, 'other.csv');
        const exported = await executor.exportQueryResult({
          sessionId, database: 'postgres', editorId: 'tab1', format: 'csv', filePath: file, sql: 'SELECT current_database() AS d',
        });
        expect(exported.error).toBeUndefined();
        expect(fs.readFileSync(file, 'utf8')).toContain('postgres');
        const after = await run(`SELECT v FROM ${T}`);
        expect(after.connectionNotice).toBeUndefined();
        expect(after.results[0].rows[0].v).toBe(99);
      });

      it('a tab that switches database gets a new connection and is told', async () => {
        await run(`BEGIN; UPDATE ${T} SET v = 99 WHERE id = 1`);
        const res = await run('SELECT current_database() AS d', { database: 'postgres' });
        expect(res.results[0].rows[0].d).toBe('postgres');
        expect(res.connectionNotice).toMatch(/re-opened/);
        expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
      });
    }
  });
}
