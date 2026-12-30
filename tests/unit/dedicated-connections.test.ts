// @vitest-environment node
/**
 * Dedicated (editor / one-off job) connections on MySQL and PostgreSQL. Needs throwaway servers in
 * UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and drops the MySQL databases `unwalldb_r2_a`
 * and `unwalldb_r2_b` and the table `unwalldb_r2_ded` in unwalldb_stress_tmp.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const DB = 'unwalldb_stress_tmp';
const T = 'unwalldb_r2_ded';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Resolves to true once `check` holds, false after 3 s */
const eventually = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 60; i++) {
    if (await check()) return true;
    await sleep(50);
  }
  return false;
};

const TARGETS = {
  mysql: {
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    id: 'SELECT CONNECTION_ID() AS id',
    alive: (id: number) => `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE id = ${id}`,
    running: (id: number) =>
      `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE id = ${id} AND command <> 'Sleep'`,
    sleep: 'SELECT SLEEP(5) AS s',
  },
  postgres: {
    url: process.env.UNWALLDB_TEST_PG_URL,
    id: 'SELECT pg_backend_pid() AS id',
    alive: (id: number) => `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE pid = ${id}`,
    running: (id: number) => `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE pid = ${id} AND state = 'active'`,
    sleep: 'SELECT pg_sleep(5)',
  },
} as const;

for (const dialect of ['mysql', 'postgres'] as const) {
  const target = TARGETS[dialect];

  describe.skipIf(!target.url)(`dedicated connections (${dialect})`, () => {
    let manager: ConnectionManager;
    let sessionId: string;
    const shared = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    const editor = async (editorId: string, database?: string) =>
      (await manager.getEditorSession(sessionId, editorId, database)).adapter;
    const count = async (sql: string) => Number((await shared(sql)).rows[0].n);
    const serverId = async (adapter: { query: (sql: string) => Promise<any> }) =>
      Number((await adapter.query(target.id)).rows[0].id);

    beforeEach(async () => {
      manager = new ConnectionManager();
      const u = new URL(target.url!);
      await manager.saveProfile({
        id: `r2-ded-${dialect}`,
        name: `r2-ded-${dialect}`,
        dialect,
        host: u.hostname,
        port: Number(u.port),
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: DB,
      });
      sessionId = (await manager.connect(`r2-ded-${dialect}`)).sessionId;
      await shared(`DROP TABLE IF EXISTS ${T}`);
      await shared(`CREATE TABLE ${T} (id INT PRIMARY KEY, v INT)`);
      await shared(`INSERT INTO ${T} VALUES (1, 10)`);
    });

    afterEach(async () => {
      // dedicated connections first: an open transaction would block the DROP
      await manager.disconnect(sessionId);
      sessionId = (await manager.connect(`r2-ded-${dialect}`)).sessionId;
      await shared(`DROP TABLE IF EXISTS ${T}`);
      if (dialect === 'mysql') {
        await shared('DROP DATABASE IF EXISTS unwalldb_r2_a');
        await shared('DROP DATABASE IF EXISTS unwalldb_r2_b');
      }
      await manager.disconnectAll();
    });

    it('gives each editor its own connection and keeps it between calls', async () => {
      const [a, b] = await Promise.all([editor('a'), editor('b')]);
      const idA = await serverId(a);
      expect(await serverId(await editor('a'))).toBe(idA);
      expect(await serverId(b)).not.toBe(idA);
      expect(await serverId(manager.getSession(sessionId)!.adapter)).not.toBe(idA);
    });

    it('opens one connection for concurrent first calls', async () => {
      const [a, b] = await Promise.all([editor('a'), editor('a')]);
      expect(a).toBe(b);
    });

    it('returns values the same way the shared connection does', async () => {
      const sql =
        dialect === 'mysql'
          ? "SELECT CAST(9007199254740993 AS SIGNED) AS i, CAST(1.50 AS DECIMAL(10,2)) AS d, CAST('2024-01-02 03:04:05' AS DATETIME) AS t"
          : "SELECT 9007199254740993::bigint AS i, 1.50::numeric AS d, '2024-01-02 03:04:05+00'::timestamptz AS t";
      const rows = (await (await editor('a')).query(sql)).rows;
      expect(rows).toEqual((await shared(sql)).rows);
      expect(rows[0].i).toBe('9007199254740993');
    });

    it('keeps a transaction and temp table on the editor while the shared connection is used', async () => {
      const a = await editor('a');
      await a.query('CREATE TEMPORARY TABLE unwalldb_r2_tmp (x INT)');
      await a.query('INSERT INTO unwalldb_r2_tmp VALUES (1)');
      await a.query('BEGIN');
      await a.query(`UPDATE ${T} SET v = 99 WHERE id = 1`);
      for (let i = 0; i < 3; i++) expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
      expect((await a.query(`SELECT v FROM ${T}`)).rows[0].v).toBe(99);
      expect((await a.query('SELECT x FROM unwalldb_r2_tmp')).rows).toEqual([{ x: 1 }]);
      await a.query('ROLLBACK');
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
    });

    it('release mid-transaction rolls back and frees the row lock', async () => {
      const a = await editor('a');
      await a.query('BEGIN');
      await a.query(`UPDATE ${T} SET v = 99 WHERE id = 1`);
      await manager.releaseEditorSession(sessionId, 'a');
      const start = Date.now();
      await shared(`UPDATE ${T} SET v = v + 1 WHERE id = 1`);
      expect(Date.now() - start).toBeLessThan(2000);
      expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(11);
      await expect(a.query('SELECT 1')).rejects.toThrow(/closed/i);
    });

    it('cancels a running statement on the server', async () => {
      const a = await editor('a');
      const id = await serverId(a);
      const start = Date.now();
      // MySQL resolves a killed SLEEP() with 1, PostgreSQL rejects
      const running = a.queryWithCancelToken!(target.sleep, undefined, 'q1').catch((e) => e);
      expect(await eventually(async () => (await count(target.running(id))) === 1)).toBe(true);
      expect(await a.cancelQuery!('q1')).toBe(true);
      await running;
      expect(Date.now() - start).toBeLessThan(2000);
      expect(await count(target.running(id))).toBe(0);
    });

    it('release during a running statement stops it and gives the caller an error', async () => {
      const a = await editor('a');
      const id = await serverId(a);
      const running = a.query(target.sleep).then(
        () => 'resolved',
        () => 'rejected'
      );
      expect(await eventually(async () => (await count(target.running(id))) === 1)).toBe(true);
      await manager.releaseEditorSession(sessionId, 'a');
      expect(await running).toBe('rejected');
      expect(await eventually(async () => (await count(target.alive(id))) === 0)).toBe(true);
    });

    it('a connection killed by the server is reported as closed and replaced on the next request', async () => {
      const a: any = await editor('a');
      const id = await serverId(a);
      await shared(dialect === 'mysql' ? `KILL ${id}` : `SELECT pg_terminate_backend(${id})`);
      expect(await eventually(async () => a.closed)).toBe(true);
      await expect(a.query('SELECT 1')).rejects.toThrow();
      expect(await serverId(await editor('a'))).not.toBe(id);
    });

    it('disconnect closes editor and job connections, including one still opening', async () => {
      const ids = [await serverId(await editor('a')), await serverId(await editor('b'))];
      const opening = manager.getEditorSession(sessionId, 'c');
      let finish!: () => void;
      let jobId = 0;
      const job = manager.withDedicatedSession(sessionId, undefined, async (s) => {
        jobId = await serverId(s.adapter);
        await new Promise<void>((r) => (finish = r));
      });
      expect(await eventually(async () => jobId > 0)).toBe(true);
      await manager.disconnect(sessionId);
      const late = (await opening).adapter as any;
      expect(late.closed).toBe(true);
      finish();
      await job;
      sessionId = (await manager.connect(`r2-ded-${dialect}`)).sessionId;
      for (const id of [...ids, jobId]) {
        expect(await eventually(async () => (await count(target.alive(id))) === 0)).toBe(true);
      }
    });

    it('withDedicatedSession closes the connection even when the job throws', async () => {
      let id = 0;
      await expect(
        manager.withDedicatedSession(sessionId, undefined, async (s) => {
          id = await serverId(s.adapter);
          throw new Error('job failed');
        })
      ).rejects.toThrow('job failed');
      expect(await eventually(async () => (await count(target.alive(id))) === 0)).toBe(true);
    });

    if (dialect === 'mysql') {
      it('keeps the editor database when another tab changes the shared one, across database arguments', async () => {
        await shared('CREATE DATABASE IF NOT EXISTS unwalldb_r2_a');
        await shared('CREATE DATABASE IF NOT EXISTS unwalldb_r2_b');
        const a = await editor('a');
        const current = async () => (await a.query('SELECT DATABASE() AS d')).rows[0].d;
        expect(await current()).toBe(DB);
        await a.query('USE unwalldb_r2_a');
        await shared('USE unwalldb_r2_b');
        expect(await current()).toBe('unwalldb_r2_a');
        // the caller switches with USE; a different argument keeps the same connection
        expect(await editor('a', 'unwalldb_r2_b')).toBe(a);
        expect(await current()).toBe('unwalldb_r2_a');
        // a new editor without a database starts in the profile's, not the shared connection's
        expect((await (await editor('b')).query('SELECT DATABASE() AS d')).rows[0].d).toBe(DB);
      });
    } else {
      it('reopens on a different database, rolling back', async () => {
        const a = await editor('a');
        await a.query('BEGIN');
        await a.query(`UPDATE ${T} SET v = 99 WHERE id = 1`);
        expect(await editor('a', DB)).toBe(a);
        const other = await editor('a', 'postgres');
        expect(other).not.toBe(a);
        expect((await other.query('SELECT current_database() AS d')).rows[0].d).toBe('postgres');
        expect((await shared(`SELECT v FROM ${T}`)).rows[0].v).toBe(10);
      });
    }
  });
}

describe('dedicated connections (adapters without them)', () => {
  it('SQLite gets the shared session and release is a no-op', async () => {
    const manager = new ConnectionManager();
    await manager.saveProfile({ id: 'r2-ded-sqlite', name: 'r2-ded-sqlite', dialect: 'sqlite', database: ':memory:' });
    const { sessionId } = await manager.connect('r2-ded-sqlite');
    const shared = manager.getSession(sessionId)!.adapter;
    expect((await manager.getEditorSession(sessionId, 'a')).adapter).toBe(shared);
    await manager.releaseEditorSession(sessionId, 'a');
    expect(await manager.withDedicatedSession(sessionId, undefined, async (s) => s.adapter)).toBe(shared);
    expect((await shared.query('SELECT 1 AS x')).rows).toEqual([{ x: 1 }]);
    await manager.disconnectAll();
  });
});
