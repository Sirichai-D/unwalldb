// @vitest-environment node
/**
 * Which SQL tabs hold an open transaction, as the server says. MySQL and PostgreSQL need throwaway
 * servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and drops only `unwalldb_r8_tx`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { QueryExecutor } from '../../src/main/services/query/query-executor';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const DB = 'unwalldb_r8_tx';
let tempDir: string;
let manager: ConnectionManager;
let logger: HistoryLogger;
let executor: QueryExecutor;
let sessionId: string;

const setUp = (options: ConstructorParameters<typeof ConnectionManager>[0] = {}) => {
  manager = new ConnectionManager(options);
  logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
  executor = new QueryExecutor(manager, logger);
};
const connect = async (profile: Record<string, unknown>) => {
  await manager.saveProfile({ id: 'r8-tx', name: 'r8-tx', ...profile } as any);
  sessionId = (await manager.connect('r8-tx')).sessionId;
};
const run = (sql: string, editorId = 'tab1') => executor.execute({ sessionId, editorId, sql });
const open = () => manager.openTransactions(sessionId);

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-tx-'));
});
afterEach(async () => {
  await manager.disconnectAll();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

for (const [dialect, url, sleep] of [
  ['mysql', process.env.UNWALLDB_TEST_MYSQL_URL, 'SELECT SLEEP(3)'],
  ['postgres', process.env.UNWALLDB_TEST_PG_URL, 'SELECT pg_sleep(3)'],
] as const) {
  describe.skipIf(!url)(`open transactions (${dialect})`, () => {
    const at = (database: string, extra = {}) => {
      const u = new URL(url!);
      return {
        dialect,
        host: u.hostname,
        port: Number(u.port),
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database,
        ...extra,
      };
    };
    const admin = async (...statements: string[]) => {
      await connect(at(dialect === 'mysql' ? 'mysql' : 'postgres'));
      for (const sql of statements) await manager.getSession(sessionId)!.adapter.query(sql);
      await manager.disconnect(sessionId);
    };

    beforeEach(async () => {
      setUp();
      await admin(`DROP DATABASE IF EXISTS ${DB}`, `CREATE DATABASE ${DB}`);
      await connect(at(DB));
      await manager.getSession(sessionId)!.adapter.query('CREATE TABLE t (id INT PRIMARY KEY, v INT)');
      await manager.getSession(sessionId)!.adapter.query('INSERT INTO t VALUES (1, 10)');
    });
    afterEach(async () => {
      await manager.disconnectAll();
      await admin(`DROP DATABASE IF EXISTS ${DB}`);
    });

    it('names the tab from BEGIN to COMMIT or ROLLBACK, and no other', async () => {
      expect(await open()).toEqual({ editorIds: [], shared: false });
      await run('SELECT * FROM t', 'tab2');
      for (const end of ['COMMIT', 'ROLLBACK']) {
        await run('BEGIN');
        await run('UPDATE t SET v = 11 WHERE id = 1');
        expect(await open()).toEqual({ editorIds: ['tab1'], shared: false });
        await run(end);
        expect(await open()).toEqual({ editorIds: [], shared: false });
      }
    });

    it('still counts after a failed statement, and asking neither ends it nor is logged', async () => {
      await run('BEGIN; UPDATE t SET v = 11 WHERE id = 1');
      const failed = await run('SELECT nope FROM t');
      expect(failed.success).toBe(false);
      const before = await logger.readRecentLogs(1000);
      expect(before.length).toBeGreaterThan(0);
      expect((await open()).editorIds).toEqual(['tab1']);
      expect((await open()).editorIds).toEqual(['tab1']);
      expect(await logger.readRecentLogs(1000)).toEqual(before);
      await run('ROLLBACK');
      expect((await open()).editorIds).toEqual([]);
    });

    it('is seen on a Read-Only connection', async () => {
      await manager.disconnect(sessionId);
      await connect(at(DB, { readOnly: true }));
      expect((await run('SELECT v FROM t')).success).toBe(true);
      expect((await open()).editorIds).toEqual([]);
      expect((await run('BEGIN')).success).toBe(true);
      expect((await open()).editorIds).toEqual(['tab1']);
    });

    it('does not wait behind a running statement', async () => {
      await run('BEGIN');
      const running = run(sleep);
      await new Promise((r) => setTimeout(r, 300));
      const start = performance.now();
      expect((await open()).editorIds).toEqual([]);
      expect(performance.now() - start).toBeLessThan(1000);
      await running;
      expect((await open()).editorIds).toEqual(['tab1']);
    });

    if (dialect === 'mysql') {
      it('follows autocommit=0', async () => {
        await run('SET autocommit=0');
        expect((await open()).editorIds).toEqual([]);
        await run('UPDATE t SET v = 12 WHERE id = 1');
        expect((await open()).editorIds).toEqual(['tab1']);
        await run('COMMIT');
        expect((await open()).editorIds).toEqual([]);
      });
    }
  });
}

describe('open transactions (sqlite)', () => {
  it('is known for the connection, which every tab shares', async () => {
    setUp();
    await connect({ dialect: 'sqlite', filePath: path.join(tempDir, 'a.db') });
    await run('CREATE TABLE t (id INT)');
    expect(await open()).toEqual({ editorIds: [], shared: false });
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)', 'tab2');
    expect(await open()).toEqual({ editorIds: [], shared: true });
    await run('COMMIT');
    expect(await open()).toEqual({ editorIds: [], shared: false });
  });
});

describe('open transactions (any server)', () => {
  const handle = (answer: () => Promise<boolean>) => ({ closed: false, hasOpenTransaction: answer, close: async () => {} });
  const fake = async (answers: (() => Promise<boolean>)[]) => {
    setUp({
      adapterFactory: () =>
        ({
          on: () => {},
          connect: async () => {},
          ping: async () => true,
          disconnect: async () => {},
          getServerInfo: async () => ({ version: '1', dialect: 'mysql' }),
          listDatabases: async () => [],
          openDedicated: async () => handle(answers.shift()!),
        }) as any,
    });
    await connect({ dialect: 'mysql', host: 'h', port: 1 });
  };

  it('gives up on a server that does not answer, and on one that fails', async () => {
    await fake([() => new Promise(() => {}), async () => Promise.reject(new Error('gone')), async () => true]);
    for (const tab of ['silent', 'failing', 'open']) await manager.getEditorSession(sessionId, tab);
    const start = performance.now();
    expect(await open()).toEqual({ editorIds: ['open'], shared: false });
    expect(performance.now() - start).toBeLessThan(4000);
  });

  it('has nothing to say about an unknown session', async () => {
    setUp();
    expect(await manager.openTransactions('no-such-session')).toEqual({ editorIds: [], shared: false });
  });
});
