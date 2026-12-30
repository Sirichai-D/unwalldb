// @vitest-environment node
/**
 * 2.3: Cancel of a grid load on real servers. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL /
 * UNWALLDB_TEST_PG_URL; creates and drops the view `unwalldb_slow_view` in unwalldb_stress_tmp.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

const DB = 'unwalldb_stress_tmp';
const VIEW = 'unwalldb_slow_view';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const TARGETS = {
  mysql: {
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    view: `CREATE VIEW ${VIEW} AS SELECT 1 AS id, SLEEP(8) AS s`,
    // the statement itself, not this look at the list
    running: `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE info LIKE '%${VIEW}%' AND info NOT LIKE '%processlist%'`,
    slow: 'SELECT SLEEP(1.5) AS s',
  },
  postgres: {
    url: process.env.UNWALLDB_TEST_PG_URL,
    view: `CREATE VIEW ${VIEW} AS SELECT 1 AS id, pg_sleep(8)::text AS s`,
    running: `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%${VIEW}%' AND query NOT LIKE '%pg_stat_activity%'`,
    slow: 'SELECT pg_sleep(1.5)',
  },
} as const;

for (const dialect of ['mysql', 'postgres'] as const) {
  const target = TARGETS[dialect];

  describe.skipIf(!target.url)(`cancel a grid load (${dialect})`, () => {
    const manager = new ConnectionManager();
    const watcher = new ConnectionManager();
    const tables = new TableManager(manager, { append: () => {} } as any);
    let sessionId: string;
    let readOnlyId: string;
    let watchId: string;
    const watch = (sql: string) => watcher.getSession(watchId)!.adapter.query<any>(sql);
    const isRunning = async () => Number((await watch(target.running)).rows[0].n) > 0;
    const until = async (state: boolean, ms = 3000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if ((await isRunning()) === state) return true;
      return false;
    };
    // a filter, so that the count reads the view too
    const load = (id: string, queryId: string) =>
      tables.queryTableData({
        sessionId: id, database: DB, table: VIEW, queryId,
        filters: [{ column: 's', operator: 'IS NOT NULL', value: '' }],
      });

    beforeAll(async () => {
      const u = new URL(target.url!);
      const open = async (m: ConnectionManager, id: string, readOnly = false) => {
        await m.saveProfile({
          id, name: id, dialect, host: u.hostname, port: Number(u.port), readOnly, database: DB,
          username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
        });
        return (await m.connect(id)).sessionId;
      };
      watchId = await open(watcher, `cancel-watch-${dialect}`);
      await watch(`DROP VIEW IF EXISTS ${VIEW}`);
      await watch(target.view);
      sessionId = await open(manager, `cancel-${dialect}`);
      readOnlyId = await open(manager, `cancel-ro-${dialect}`, true);
    });
    afterAll(async () => {
      try {
        await watch(`DROP VIEW IF EXISTS ${VIEW}`);
      } finally {
        await Promise.all([manager.disconnectAll(), watcher.disconnectAll()]);
      }
    });

    it.each([['a normal', () => sessionId], ['a read-only', () => readOnlyId]])(
      'stops the statement on the server, on %s connection, which stays usable',
      async (_kind, id) => {
        const outcome = load(id(), 'q').catch((e) => e.message);
        expect(await until(true)).toBe(true);
        const start = Date.now();
        expect(tables.cancelLoad('q')).toBe(true);

        expect(await outcome).toBe('Cancelled by user');
        expect(Date.now() - start).toBeLessThan(2000);
        expect(await until(false, 1000)).toBe(true);
        const next = await manager.getSessionFor(id(), DB)!.adapter.query<any>('SELECT 7 AS n');
        expect(Number(next.rows[0].n)).toBe(7);
      }
    );

    it('a cancel that reaches the server late does not hit the next statement', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const pool = adapter.pool;
      const real = pool.query.bind(pool);
      // the statement is over by the time the cancel goes out
      const late = vi.spyOn(pool, 'query').mockImplementation(async (...args: any[]) => {
        if (/KILL QUERY|pg_cancel_backend/.test(String(args[0]))) await sleep(500);
        return real(...args);
      });
      try {
        const short = target.slow.replace('1.5', '0.3');
        const first = adapter.queryWithCancelToken(short, [], 'late').catch(() => {});
        await sleep(150);
        const cancel = adapter.cancelQuery('late');
        await first;
        // the same connection on MySQL; on PostgreSQL whichever the pool hands out
        const next = await adapter.queryWithCancelToken(target.slow, [], 'next').then((r: any) => r.rows, (e: Error) => e.message);
        await cancel;
        expect(next).toHaveLength(1);
        // a killed SLEEP() answers 1
        if (dialect === 'mysql') expect(Number(next[0].s)).toBe(0);
      } finally {
        late.mockRestore();
      }
    });

    it.runIf(dialect === 'mysql')('a statement cancelled while it waits its turn never starts', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const before = adapter.query(target.slow);
      const waiting = adapter.queryWithCancelToken(`SELECT * FROM ${VIEW}`, [], 'waiting').catch((e: Error) => e.message);
      expect(await adapter.cancelQuery('waiting')).toBe(true);
      await before;
      expect(await waiting).toBe('Query cancelled');
      expect(await isRunning()).toBe(false);
    });

    it.runIf(dialect === 'mysql')('statements that share a queryId all run, and one cancel stops them all', async () => {
      const adapter = manager.getSession(sessionId)!.adapter as any;
      const both = (sql: string) =>
        [1, 2].map(() => adapter.queryWithCancelToken(sql, [], 'same').then((r: any) => Number(r.rows[0].s), (e: Error) => e.message));
      expect(await Promise.all(both('SELECT SLEEP(0.1) AS s'))).toEqual([0, 0]);

      const slow = both('SELECT SLEEP(5) AS s');
      await sleep(300);
      expect(await adapter.cancelQuery('same')).toBe(true);
      // a killed SLEEP() answers 1
      expect(await Promise.all(slow)).toEqual([1, 'Query cancelled']);
    });
  });
}
