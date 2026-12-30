// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';

// Hoisted mocks for mysql2/promise and pg
const mockMysqlState = vi.hoisted(() => ({
  createPoolCalls: [] as any[],
  poolQuery: vi.fn(),
  poolEnd: vi.fn(async () => {}),
  getConnection: vi.fn(),
}));

const mockPgState = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  poolConnect: vi.fn(),
  poolEnd: vi.fn(async () => {}),
}));

vi.mock('mysql2/promise', () => ({
  default: {
    createPool: vi.fn((opts: any) => {
      mockMysqlState.createPoolCalls.push(opts);
      return {
        query: mockMysqlState.poolQuery,
        getConnection: mockMysqlState.getConnection,
        end: mockMysqlState.poolEnd,
        on: vi.fn(),
      };
    }),
  },
}));

vi.mock('pg', () => ({
  default: {
    Pool: vi.fn(function () {
      return {
        query: mockPgState.poolQuery,
        connect: mockPgState.poolConnect,
        end: mockPgState.poolEnd,
        on: vi.fn(),
      };
    }),
  },
}));

import {
  QueryExecutor,
  applySafeSelectLimit,
} from '../../src/main/services/query/query-executor';
import { MySQLAdapter } from '../../src/main/services/connection/adapters/mysql-adapter';
import { PostgresAdapter } from '../../src/main/services/connection/adapters/postgres-adapter';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: Phase 1 Stability (Safe Limits, Pinned MySQL Pool, Server-Side Cancel)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let executor: QueryExecutor;

  beforeEach(() => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-phase1-stab-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    vi.clearAllMocks();
    mockMysqlState.createPoolCalls.length = 0;

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    executor = new QueryExecutor(connectionManager, historyLogger);
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    QueryExecutor.resetInstance();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  // ==========================================================================
  // 1. applySafeSelectLimit
  // ==========================================================================
  describe('1. applySafeSelectLimit', () => {
    it('appends LIMIT (maxRows + 1) to SELECT and WITH queries without top-level LIMIT', () => {
      const res1 = applySafeSelectLimit('SELECT * FROM users;', 'mysql', 1000);
      expect(res1).toEqual({ sql: 'SELECT * FROM users LIMIT 1001', applied: true });

      const res2 = applySafeSelectLimit('/* comment */\nWITH cte AS (SELECT 1) SELECT * FROM cte', 'postgres', 500);
      expect(res2.applied).toBe(true);
      expect(res2.sql.endsWith('LIMIT 501')).toBe(true);

      // Subquery LIMIT or string literal LIMIT should NOT block top-level LIMIT injection
      const subRes = applySafeSelectLimit(
        "SELECT * FROM (SELECT id FROM items LIMIT 5) sub WHERE note != 'LIMIT 10'",
        'sqlite',
        100
      );
      expect(subRes.applied).toBe(true);
      expect(subRes.sql.endsWith('LIMIT 101')).toBe(true);
    });

    it('does not modify queries with top-level LIMIT, FETCH, INTO OUTFILE, FOR UPDATE, mutations, or mongodb', () => {
      expect(applySafeSelectLimit('SELECT * FROM users LIMIT 10', 'mysql', 1000).applied).toBe(false);
      expect(applySafeSelectLimit('SELECT * FROM users FETCH FIRST 5 ROWS ONLY', 'postgres', 1000).applied).toBe(false);
      expect(applySafeSelectLimit('SELECT * FROM users FOR UPDATE', 'mysql', 1000).applied).toBe(false);
      expect(applySafeSelectLimit("SELECT * FROM users INTO OUTFILE '/tmp/u.csv'", 'mysql', 1000).applied).toBe(false);
      expect(applySafeSelectLimit('UPDATE users SET active = 1', 'mysql', 1000).applied).toBe(false);
      expect(applySafeSelectLimit('SELECT * FROM users', 'mongodb', 1000).applied).toBe(false);
      expect(applySafeSelectLimit('SELECT * FROM users', 'mysql', 0).applied).toBe(false);
    });
  });

  // ==========================================================================
  // 2. QueryExecutor Truncation & Server-Side Cancel Dispatch
  // ==========================================================================
  describe('2. QueryExecutor Truncation & Cancel Dispatch', () => {
    it('truncates SQLite SELECT results using defaultRowLimit and marks truncated/appliedLimit', async () => {
      const profile: ConnectionProfile = {
        id: 'mem-sqlite-p1',
        name: 'Memory SQLite',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await connectionManager.profileStore.saveProfile(profile);
      const { sessionId } = await connectionManager.connect(profile.id);

      await executor.execute({
        sessionId,
        sql: `
          CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);
          INSERT INTO items (val) VALUES ('a'), ('b'), ('c'), ('d'), ('e');
        `,
      });

      const res = await executor.execute({
        sessionId,
        sql: 'SELECT * FROM items;',
        defaultRowLimit: 3,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(3);
      expect(res.results[0].truncated).toBe(true);
      expect(res.results[0].appliedLimit).toBe(3);
    });

    it('dispatches adapter.cancelQuery(queryId) when cancel() is called on an in-flight query', async () => {
      let resolveQuery!: (val: any) => void;
      const cancelQueryMock = vi.fn(async () => true);
      const mockAdapter: any = Object.assign(new EventEmitter(), {
        dialect: 'mysql',
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        ping: vi.fn(async () => true),
        testConnection: vi.fn(async () => ({ success: true, latencyMs: 1 })),
        getServerInfo: vi.fn(async () => ({ version: '8.0.0', dialect: 'mysql' })),
        listDatabases: vi.fn(async () => ['test_db']),
        getStatus: vi.fn(() => 'CONNECTED'),
        startKeepalive: vi.fn(),
        stopKeepalive: vi.fn(),
        query: vi.fn(async () => ({ rows: [], fields: [] })),
        queryWithCancelToken: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveQuery = resolve;
            })
        ),
        cancelQuery: cancelQueryMock,
      });

      (connectionManager as any).sessions.set('inflight-sess', {
        id: 'inflight-sess',
        sessionId: 'inflight-sess',
        profileId: 'p-inflight',
        profile: { id: 'p-inflight', name: 'Mock MySQL', dialect: 'mysql', host: 'localhost' },
        adapter: mockAdapter,
        status: 'CONNECTED',
        databases: ['test_db'],
      });

      const queryId = 'q-cancel-123';
      const execPromise = executor.execute({
        queryId,
        sessionId: 'inflight-sess',
        sql: 'SELECT SLEEP(10);',
      });

      // Wait a microtask for queryWithCancelToken to be entered
      await Promise.resolve();
      const cancelRes = executor.cancel(queryId);
      expect(cancelRes).toEqual({ queryId, cancelled: true });
      expect(cancelQueryMock).toHaveBeenCalledWith(queryId);

      resolveQuery({ rows: [], fields: [] });
      const execRes = await execPromise;
      expect(execRes.cancelled).toBe(true);
    });
  });

  // ==========================================================================
  // 3. MySQLAdapter Pool, Pinned Session, KILL QUERY, and Read-Only Retry
  // ==========================================================================
  describe('3. MySQLAdapter Pool, KILL QUERY & Read-Only Reconnect Retry', () => {
    it('configures pool with supportBigNumbers/bigNumberStrings, pins sessionConnection, executes KILL QUERY, and retries read-only SELECT on transient drop', async () => {
      const makeConn = (threadId: number, queryImpl: (sql: string, params?: any[]) => Promise<any>) => ({
        threadId,
        query: vi.fn(queryImpl),
        release: vi.fn(),
        destroy: vi.fn(),
        on: vi.fn(),
      });

      let selectAttempts = 0;
      const conn1 = makeConn(101, async (sql) => {
        if (sql.includes('SHOW VARIABLES')) return [[{ Variable_name: 'version', Value: '8.0.36' }], []];
        if (sql.startsWith('USE ')) return [{ affectedRows: 0 }, []];
        if (sql.startsWith('SELECT * FROM big_table')) {
          selectAttempts++;
          const err: any = new Error('Connection lost');
          err.code = 'PROTOCOL_CONNECTION_LOST';
          throw err;
        }
        return [[], []];
      });

      const conn2 = makeConn(202, async (sql) => {
        if (sql.startsWith('USE ')) return [{ affectedRows: 0 }, []];
        if (sql.startsWith('SELECT * FROM big_table')) {
          selectAttempts++;
          return [[{ id: '9007199254740993' }], [{ name: 'id', columnType: 8 }]];
        }
        if (sql.startsWith('INSERT INTO')) {
          const err: any = new Error('Connection lost');
          err.code = 'ECONNRESET';
          throw err;
        }
        return [[], []];
      });

      mockMysqlState.getConnection
        .mockResolvedValueOnce(conn1)
        .mockResolvedValueOnce(conn2);
      mockMysqlState.poolQuery.mockResolvedValue([[{ ok: 1 }], []]);

      const adapter = new MySQLAdapter();
      await adapter.connect(
        {
          id: 'my-pool-test',
          name: 'MySQL Pool',
          dialect: 'mysql',
          host: 'localhost',
          port: 3307,
          username: 'root',
          database: 'app_db',
        },
        'secret'
      );

      expect(mockMysqlState.createPoolCalls[0]).toMatchObject({
        waitForConnections: true,
        connectionLimit: 8,
        enableKeepAlive: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
      });

      // USE db updates activeDatabase on pinned sessionConnection
      await adapter.query('USE `analytics_db`;');
      expect((await adapter.getServerInfo()).currentDatabase).toBe('analytics_db');

      // Transient drop on SELECT destroys conn1, acquires conn2, re-runs USE analytics_db, and retries SELECT once
      const res = await adapter.queryWithCancelToken('SELECT * FROM big_table', undefined, 'q-mysql-1');
      expect(selectAttempts).toBe(2);
      expect(conn1.destroy).toHaveBeenCalled();
      expect(conn2.query).toHaveBeenCalledWith('USE `analytics_db`;');
      expect(res.rows[0].id).toBe('9007199254740993');

      // Non-read-only INSERT must NOT retry on transient drop
      await expect(adapter.query('INSERT INTO logs VALUES (1)')).rejects.toThrow('Connection lost');

      // Verify cancelQuery runs KILL QUERY ? on auxiliary pool while query is in-flight
      let releaseSlow!: () => void;
      const conn3 = makeConn(303, async (sql) => {
        if (sql.startsWith('USE ')) return [{ affectedRows: 0 }, []];
        await new Promise<void>((r) => { releaseSlow = r; });
        return [[], []];
      });
      mockMysqlState.getConnection.mockResolvedValueOnce(conn3);

      const slowPromise = adapter.queryWithCancelToken('SELECT SLEEP(5)', undefined, 'q-kill-303');
      // Wait for conn3.query to be invoked (after USE analytics_db)
      await vi.waitFor(() => expect(conn3.query).toHaveBeenCalledWith('SELECT SLEEP(5)', undefined));

      const killed = await adapter.cancelQuery('q-kill-303');
      expect(killed).toBe(true);
      expect(mockMysqlState.poolQuery).toHaveBeenCalledWith('KILL QUERY ?', [303]);

      releaseSlow();
      await slowPromise;
      await adapter.disconnect();
      expect(mockMysqlState.poolEnd).toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // 4. PostgresAdapter.cancelQuery (pg_cancel_backend)
  // ==========================================================================
  describe('4. PostgresAdapter.cancelQuery (pg_cancel_backend)', () => {
    it('tracks backend processID in queryWithCancelToken and invokes pg_cancel_backend on cancelQuery', async () => {
      let releasePg!: () => void;
      const mockClient = {
        processID: 9876,
        query: vi.fn(async (sql: string) => {
          if (sql.includes('SELECT version()')) return { rows: [{ version: 'PostgreSQL 16.2' }] };
          if (sql.includes('server_encoding')) return { rows: [{ server_encoding: 'UTF8', client_encoding: 'UTF8' }] };
          await new Promise<void>((r) => { releasePg = r; });
          return { rows: [{ ok: 1 }], fields: [], rowCount: 1 };
        }),
        release: vi.fn(),
      };

      mockPgState.poolConnect.mockResolvedValue(mockClient);
      mockPgState.poolQuery.mockResolvedValue({ rows: [{ cancelled: true }] });

      const adapter = new PostgresAdapter();
      await adapter.connect(
        { id: 'pg-cancel-test', name: 'PG', dialect: 'postgres', host: 'localhost', port: 5432 },
        'pgpass'
      );

      const slowPg = adapter.queryWithCancelToken('SELECT pg_sleep(10)', undefined, 'q-pg-1');
      await vi.waitFor(() => expect(mockClient.query).toHaveBeenCalledWith('SELECT pg_sleep(10)', undefined));

      const cancelled = await adapter.cancelQuery('q-pg-1');
      expect(cancelled).toBe(true);
      expect(mockPgState.poolQuery).toHaveBeenCalledWith('SELECT pg_cancel_backend($1) AS cancelled', [9876]);

      releasePg();
      await slowPg;
      expect(mockClient.release).toHaveBeenCalled();
      expect(await adapter.cancelQuery('q-pg-1')).toBe(false);
    });
  });
});
