// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import {
  QueryExecutor,
  splitSqlStatements,
  normalizeMongoCommand,
} from '../../src/main/services/query/query-executor';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type {
  ConnectionProfile,
  IDatabaseAdapter,
  QueryResult,
  ConnectionStatus,
  ServerInfo,
  ConnectionTestResult,
} from '../../src/shared/types/connection';

describe('Challenger 2 Empirical Stress & Adversarial Suite', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let logFilePath: string;
  let executor: QueryExecutor;
  let sqliteSessionId: string;

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-challenger2-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    logFilePath = path.join(tempDir, 'LogHistory.txt');

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: logFilePath });
    executor = new QueryExecutor(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'challenger2-sqlite-profile',
      name: 'Challenger2 SQLite DB',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.profileStore.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sqliteSessionId = connResult.sessionId;
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    QueryExecutor.resetInstance();

    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    vi.restoreAllMocks();
  });

  // =========================================================================
  // FOCUS 1: CANCELLATION RACE CONDITIONS
  // =========================================================================
  describe('Focus 1: Cancellation Race Conditions', () => {
    it('1.1 Cancel non-existent queryId returns { cancelled: false } without side-effects', () => {
      const res = executor.cancel('completely-fake-id-999');
      expect(res).toEqual({ queryId: 'completely-fake-id-999', cancelled: false });
    });

    it('1.2 Cancel already completed queryId returns { cancelled: false } and leaves registry empty', async () => {
      const queryId = 'query-to-complete-fast';
      const execRes = await executor.execute({
        queryId,
        sessionId: sqliteSessionId,
        sql: 'SELECT 1;',
      });
      expect(execRes.success).toBe(true);

      const cancelRes = executor.cancel(queryId);
      expect(cancelRes).toEqual({ queryId, cancelled: false });
    });

    it('1.3 Cancel before execute begins returns { cancelled: false } and subsequent execute runs cleanly', async () => {
      const preAllocatedId = 'pre-allocated-query-123';
      // Calling cancel before execute is even invoked
      const cancelBefore = executor.cancel(preAllocatedId);
      expect(cancelBefore).toEqual({ queryId: preAllocatedId, cancelled: false });

      // Execute afterwards
      const execRes = await executor.execute({
        queryId: preAllocatedId,
        sessionId: sqliteSessionId,
        sql: 'SELECT 42 AS answer;',
      });

      expect(execRes.success).toBe(true);
      expect(execRes.results[0].rows[0]).toEqual({ answer: 42 });
      expect(execRes.cancelled).toBeUndefined();
    });

    it('1.4 Cancel during single statement execution marks response cancelled: true', async () => {
      class DelayedSingleAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(_sql: string): Promise<QueryResult<T>> {
          await new Promise((r) => setTimeout(r, 60));
          return { rows: [{ v: 1 } as any], affectedRows: 1, executionTimeMs: 60 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new DelayedSingleAdapter() });
      const p: ConnectionProfile = { id: 'p-delay', name: 'Delayed DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const delayedExec = new QueryExecutor(mgr, historyLogger);

      const qId = 'single-stmt-cancel';
      const execPromise = delayedExec.execute({
        queryId: qId,
        sessionId: s.sessionId,
        sql: 'SELECT 1;',
      });

      // Cancel mid-execution (20ms in, query takes 60ms)
      await new Promise((r) => setTimeout(r, 20));
      const cancelResult = delayedExec.cancel(qId);
      expect(cancelResult).toEqual({ queryId: qId, cancelled: true });

      const response = await execPromise;
      expect(response.cancelled).toBe(true);
      expect(response.results.length).toBe(1);

      await mgr.disconnectAll();
    });

    it('1.5 Cancel during multi-statement sequence aborts remaining statements immediately', async () => {
      const executedStatements: string[] = [];

      class SequenceTrackingAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(sql: string): Promise<QueryResult<T>> {
          executedStatements.push(sql);
          await new Promise((r) => setTimeout(r, 40));
          return { rows: [{ executed: sql } as any], affectedRows: 1, executionTimeMs: 40 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new SequenceTrackingAdapter() });
      const p: ConnectionProfile = { id: 'p-seq', name: 'Seq DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const delayedExec = new QueryExecutor(mgr, historyLogger);

      const qId = 'seq-stmt-cancel';
      const execPromise = delayedExec.execute({
        queryId: qId,
        sessionId: s.sessionId,
        sql: 'SELECT 1; SELECT 2; SELECT 3; SELECT 4; SELECT 5;',
      });

      // Cancel while statement 0 is executing (after 15ms)
      await new Promise((r) => setTimeout(r, 15));
      const cancelResult = delayedExec.cancel(qId);
      expect(cancelResult).toEqual({ queryId: qId, cancelled: true });

      const response = await execPromise;
      expect(response.cancelled).toBe(true);
      // Statement 0 ran, but statements 1, 2, 3, 4 were never executed!
      expect(executedStatements.length).toBe(1);
      expect(executedStatements[0]).toBe('SELECT 1');
      expect(response.results.length).toBe(1);

      await mgr.disconnectAll();
    });

    it('1.6 Multiple concurrent queries with interleaved cancellations maintain strict isolation', async () => {
      class ConcurrentMockAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(sql: string): Promise<QueryResult<T>> {
          await new Promise((r) => setTimeout(r, 25));
          return { rows: [{ val: sql } as any], affectedRows: 1, executionTimeMs: 25 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new ConcurrentMockAdapter() });
      const p: ConnectionProfile = { id: 'p-conc', name: 'Concurrent DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const concExec = new QueryExecutor(mgr, historyLogger);

      const TOTAL_QUERIES = 20;
      const queryPromises: Promise<any>[] = [];
      const queryIds: string[] = [];

      for (let i = 0; i < TOTAL_QUERIES; i++) {
        const qId = `conc-query-${i}`;
        queryIds.push(qId);
        queryPromises.push(
          concExec.execute({
            queryId: qId,
            sessionId: s.sessionId,
            sql: 'SELECT 1; SELECT 2; SELECT 3; SELECT 4;',
          })
        );
      }

      // Interleave cancellations: cancel all even queries after 35ms (during stmt 1)
      await new Promise((r) => setTimeout(r, 35));
      for (let i = 0; i < TOTAL_QUERIES; i += 2) {
        const cRes = concExec.cancel(queryIds[i]);
        expect(cRes.cancelled).toBe(true);
      }

      // Concurrently attempt to cancel a random non-existent query
      const nonExistent = concExec.cancel('non-existent-during-load');
      expect(nonExistent.cancelled).toBe(false);

      const results = await Promise.all(queryPromises);

      // Verify outcomes
      for (let i = 0; i < TOTAL_QUERIES; i++) {
        const res = results[i];
        if (i % 2 === 0) {
          // Even queries were cancelled
          expect(res.cancelled).toBe(true);
          expect(res.results.length).toBeLessThan(4);
        } else {
          // Odd queries ran to completion
          expect(res.cancelled).toBeFalsy();
          expect(res.results.length).toBe(4);
          expect(res.success).toBe(true);
        }
      }

      await mgr.disconnectAll();
    });

    it('1.7 Repeated cancellations of the same queryId remain safe and idempotent', async () => {
      class LongAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(_sql: string): Promise<QueryResult<T>> {
          await new Promise((r) => setTimeout(r, 50));
          return { rows: [], affectedRows: 0, executionTimeMs: 50 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new LongAdapter() });
      const p: ConnectionProfile = { id: 'p-long', name: 'Long DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const longExec = new QueryExecutor(mgr, historyLogger);

      const qId = 'multi-cancel-id';
      const execPromise = longExec.execute({
        queryId: qId,
        sessionId: s.sessionId,
        sql: 'SELECT 1; SELECT 2;',
      });

      // Call cancel 3 times while running
      expect(longExec.cancel(qId)).toEqual({ queryId: qId, cancelled: true });
      expect(longExec.cancel(qId)).toEqual({ queryId: qId, cancelled: true });
      expect(longExec.cancel(qId)).toEqual({ queryId: qId, cancelled: true });

      const res = await execPromise;
      expect(res.cancelled).toBe(true);

      // Now query has finished, calling cancel again must return false
      expect(longExec.cancel(qId)).toEqual({ queryId: qId, cancelled: false });

      await mgr.disconnectAll();
    });

    it('1.8 Cancel during statement execution when statement throws an error', async () => {
      class ErrorOnDelayAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(_sql: string): Promise<QueryResult<T>> {
          await new Promise((r) => setTimeout(r, 40));
          throw new Error('Connection aborted by peer');
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new ErrorOnDelayAdapter() });
      const p: ConnectionProfile = { id: 'p-err-delay', name: 'Err Delay DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const errExec = new QueryExecutor(mgr, historyLogger);

      const qId = 'cancel-with-error-id';
      const execPromise = errExec.execute({
        queryId: qId,
        sessionId: s.sessionId,
        sql: 'SELECT 1;',
      });

      // Cancel while statement is running
      await new Promise((r) => setTimeout(r, 10));
      const cancelRes = errExec.cancel(qId);
      expect(cancelRes.cancelled).toBe(true);

      const response = await execPromise;
      expect(response.success).toBe(false);
      expect(response.cancelled).toBe(true);
      expect(response.error).toContain('Connection aborted by peer');

      await mgr.disconnectAll();
    });

    it('1.9 Pre-execution cancellation race: cancel called before execute is invoked cannot preempt statement 0', async () => {
      const qId = 'early-cancel-test';
      // Caller attempts to cancel before calling execute
      const earlyCancel = executor.cancel(qId);
      expect(earlyCancel).toEqual({ queryId: qId, cancelled: false });

      // When execute runs, statement 0 will execute because activeQueries had no prior knowledge of qId
      let executed = false;
      class TrackingAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(_sql: string): Promise<QueryResult<T>> {
          executed = true;
          return { rows: [{ ok: 1 } as any], affectedRows: 1, executionTimeMs: 1 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new TrackingAdapter() });
      const p: ConnectionProfile = { id: 'p-track', name: 'Track DB', dialect: 'sqlite', filePath: ':memory:' };
      await mgr.profileStore.saveProfile(p);
      const s = await mgr.connect(p.id);
      const trackExec = new QueryExecutor(mgr, historyLogger);

      const res = await trackExec.execute({
        queryId: qId,
        sessionId: s.sessionId,
        sql: 'SELECT 1;',
      });

      expect(executed).toBe(true);
      expect(res.success).toBe(true);
      expect(res.cancelled).toBeUndefined();

      await mgr.disconnectAll();
    });
  });

  // =========================================================================
  // FOCUS 2: HISTORY LOGGER INTEGRATION UNDER LOAD & FORMATTING COMPLIANCE
  // =========================================================================
  describe('Focus 2: HistoryLogger Integration Under Load & Formatting Compliance', () => {
    it('2.1 Concurrent queries write to LogHistory.txt without interleaved lines or data loss', async () => {
      // Setup table in SQLite
      await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'CREATE TABLE stress_log (id INT, val TEXT);',
      });

      const NUM_CONCURRENT = 30;
      const tasks: Promise<any>[] = [];

      for (let i = 0; i < NUM_CONCURRENT; i++) {
        tasks.push(
          executor.execute({
            sessionId: sqliteSessionId,
            sql: `INSERT INTO stress_log VALUES (${i}, 'val_${i}'); SELECT * FROM stress_log WHERE id = ${i};`,
          })
        );
      }

      await Promise.all(tasks);

      // Wait 100ms for async file queue to flush
      await new Promise((r) => setTimeout(r, 100));

      expect(fs.existsSync(logFilePath)).toBe(true);
      const fileContent = fs.readFileSync(logFilePath, 'utf8');
      const lines = fileContent.split('\n').filter((l) => l.trim().length > 0);

      // 1 CREATE TABLE + 30 INSERTs + 30 SELECTs = 61 entries
      expect(lines.length).toBe(1 + NUM_CONCURRENT * 2);

      // Verify every single line strictly matches the expected single-line specification
      const logPattern = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[.+?\] \[sqlite\] \[STATUS: SUCCESS\] \(Duration: \d+ms\) .+$/;
      for (const line of lines) {
        expect(logPattern.test(line)).toBe(true);
      }
    });

    it('2.2 Compliance: Format contains [STATUS: SUCCESS/ERROR], duration >= 0, and single-line format for multiline inputs', async () => {
      // Multiline query with internal newlines and tabs
      const multilineSql = `
        SELECT
          1 AS a,
          'line1\nline2' AS b
        FROM
          (SELECT 1);
      `;

      await executor.execute({
        sessionId: sqliteSessionId,
        sql: multilineSql,
      });

      // Query that causes SQL syntax error
      await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT BROKEN SYNTAX\nFROM NOWHERE;',
      });

      await new Promise((r) => setTimeout(r, 50));

      const fileContent = fs.readFileSync(logFilePath, 'utf8');
      const lines = fileContent.split('\n').filter((l) => l.trim().length > 0);

      expect(lines.length).toBe(2);

      // Line 1: Success
      const successLine = lines[0];
      expect(successLine).toContain('[STATUS: SUCCESS]');
      expect(successLine).toMatch(/\(Duration: \d+ms\)/);
      // Duration must be >= 0
      const durationMatch = successLine.match(/\(Duration: (\d+)ms\)/);
      expect(Number(durationMatch![1])).toBeGreaterThanOrEqual(0);
      // Must not contain unescaped newline
      expect(successLine.includes('\n')).toBe(false);
      expect(successLine.includes('\r')).toBe(false);

      // Line 2: Error
      const errorLine = lines[1];
      expect(errorLine).toContain('[STATUS: ERROR]');
      expect(errorLine).toContain('-- Error:');
      expect(errorLine.includes('\n')).toBe(false);
      expect(errorLine.includes('\r')).toBe(false);
    });

    it('2.3 Direct HistoryLogger formatting safeguards negative, non-finite durations to >= 0', () => {
      const entryNeg = historyLogger.formatEntry({
        sessionOrProfile: 'test-session',
        dialect: 'sqlite',
        status: 'SUCCESS',
        durationMs: -45,
        sqlOrCommand: 'SELECT 1;',
      });
      expect(entryNeg).toContain('(Duration: 0ms)');

      const entryNaN = historyLogger.formatEntry({
        sessionOrProfile: 'test-session',
        dialect: 'sqlite',
        status: 'SUCCESS',
        durationMs: NaN,
        sqlOrCommand: 'SELECT 1;',
      });
      expect(entryNaN).toContain('(Duration: 0ms)');

      const entryUndefined = historyLogger.formatEntry({
        sessionOrProfile: 'test-session',
        dialect: 'sqlite',
        status: 'SUCCESS',
        durationMs: undefined,
        sqlOrCommand: 'SELECT 1;',
      });
      expect(entryUndefined).toContain('(Duration: 0ms)');
    });

    it('2.4 Direct heavy concurrent logger writes queue cleanly without race conditions', async () => {
      const WRITE_COUNT = 60;
      const writePromises: Promise<void>[] = [];

      for (let i = 0; i < WRITE_COUNT; i++) {
        if (i % 2 === 0) {
          writePromises.push(
            historyLogger.logSuccess(`session_${i}`, 'sqlite', i, `SELECT 'success_${i}';`)
          );
        } else {
          writePromises.push(
            historyLogger.logError(`session_${i}`, 'sqlite', i, `SELECT 'fail_${i}';`, `Simulated error ${i}`)
          );
        }
      }

      await Promise.all(writePromises);

      const logs = await historyLogger.readRecentLogs(100);
      expect(logs.length).toBe(WRITE_COUNT);

      // Verify alternating SUCCESS / ERROR entries
      for (let i = 0; i < WRITE_COUNT; i++) {
        const found = logs.find((l) => l.includes(`session_${i}`));
        expect(found).toBeDefined();
        if (i % 2 === 0) {
          expect(found).toContain('[STATUS: SUCCESS]');
        } else {
          expect(found).toContain('[STATUS: ERROR]');
          expect(found).toContain(`Simulated error ${i}`);
        }
      }
    });
  });

  // =========================================================================
  // FOCUS 3: ROW LIMITS
  // =========================================================================
  describe('Focus 3: Row Limits Stress-Testing', () => {
    beforeEach(async () => {
      // Populate numbers 1..10
      await executor.execute({
        sessionId: sqliteSessionId,
        sql: `
          CREATE TABLE test_limits (n INT, label TEXT);
          INSERT INTO test_limits VALUES
            (1, 'one'), (2, 'two'), (3, 'three'), (4, 'four'), (5, 'five'),
            (6, 'six'), (7, 'seven'), (8, 'eight'), (9, 'nine'), (10, 'ten');
        `,
      });
    });

    it('3.1 limit: 0 returns ALL rows (unlimited, no truncation)', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: 0,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(10);
    });

    it('3.2 limit: 1 returns exactly 1 row', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: 1,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(1);
      expect(res.results[0].rows[0]).toEqual({ n: 1, label: 'one' });
    });

    it('3.3 limit: negative returns ALL rows without negative slicing errors', async () => {
      const res1 = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: -1,
      });
      expect(res1.success).toBe(true);
      expect(res1.results[0].rows.length).toBe(10);

      const res2 = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: -50,
      });
      expect(res2.success).toBe(true);
      expect(res2.results[0].rows.length).toBe(10);
    });

    it('3.4 limit: greater than row count returns all existing rows without error', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: 100,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(10);
      expect(res.results[0].rows[9]).toEqual({ n: 10, label: 'ten' });
    });

    it('3.5 limit: exact match row count returns all rows', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits ORDER BY n ASC;',
        limit: 10,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(10);
    });

    it('3.6 limit: 1 on an empty table returns empty array without index errors', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM test_limits WHERE n > 999;',
        limit: 1,
      });

      expect(res.success).toBe(true);
      expect(res.results[0].rows.length).toBe(0);
      expect(res.results[0].rows).toEqual([]);
    });

    it('3.7 limit applies consistently across each statement in a multi-statement query', async () => {
      const res = await executor.execute({
        sessionId: sqliteSessionId,
        sql: `
          SELECT * FROM test_limits WHERE n <= 5 ORDER BY n ASC;
          SELECT * FROM test_limits WHERE n > 5 ORDER BY n ASC;
        `,
        limit: 2,
      });

      expect(res.success).toBe(true);
      expect(res.results.length).toBe(2);

      // Statement 0 (had 5 rows) -> truncated to 2
      expect(res.results[0].rows.length).toBe(2);
      expect(res.results[0].rows).toEqual([
        { n: 1, label: 'one' },
        { n: 2, label: 'two' },
      ]);

      // Statement 1 (had 5 rows) -> truncated to 2
      expect(res.results[1].rows.length).toBe(2);
      expect(res.results[1].rows).toEqual([
        { n: 6, label: 'six' },
        { n: 7, label: 'seven' },
      ]);
    });
  });

  // =========================================================================
  // FOCUS 4: ADVERSARIAL EDGE CASES & RESOURCE INTEGRITY
  // =========================================================================
  describe('Focus 4: Adversarial Edge Cases & Resource Integrity', () => {
    it('4.1 Statement splitting with tricky literals and comments', () => {
      // Semicolons inside quotes, comments, and identifiers
      const complexSql = `
        SELECT 'val;1', "col;name", \`tbl;prop\` FROM t;
        -- Comment with ; and quotes ' ; " ;
        SELECT 2;
        /* Block comment with ;;;
           multiline ;;; */
        SELECT 'O''Reilly; escaped quote;';
      `;
      const stmts = splitSqlStatements(complexSql);
      expect(stmts.length).toBe(3);
      expect(stmts[0]).toContain("SELECT 'val;1'");
      expect(stmts[1]).toContain('SELECT 2');
      expect(stmts[2]).toContain("SELECT 'O''Reilly; escaped quote;'");
    });

    it('4.2 Pure comments or semicolons without SQL produce empty statements array safely', () => {
      expect(splitSqlStatements('; ; ;')).toEqual([]);
      expect(splitSqlStatements('-- just comment without semicolon')).toEqual([]);
      expect(splitSqlStatements('/* comment */')).toEqual([]);
      expect(splitSqlStatements('-- comment 1;\n-- comment 2;')).toEqual([]);
      expect(splitSqlStatements('/* block 1 */; /* block 2 */')).toEqual([]);
    });

    it('4.3 Active query registry cleans up on session failure or error', async () => {
      const badSessionId = 'invalid-session-999';
      const qId = 'failed-query-id';

      const res = await executor.execute({
        queryId: qId,
        sessionId: badSessionId,
        sql: 'SELECT 1;',
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain('Session not found');

      // Registry must be cleaned up in finally block
      const cancelRes = executor.cancel(qId);
      expect(cancelRes.cancelled).toBe(false);
    });

    it('4.4 MongoDB command normalization handles invalid JSON with braces gracefully or returns raw trimmed command', () => {
      // With matching braces but invalid JSON inside filter
      const brokenMongoFilter = 'db.users.find({ not: valid, json: here });';
      const normalizedWithBraces = normalizeMongoCommand(brokenMongoFilter);
      expect(normalizedWithBraces).toBe(JSON.stringify({ find: 'users' }));

      // Unmatched braces returns raw trimmed text safely
      const unclosedBrace = 'db.users.find({ broken;';
      expect(normalizeMongoCommand(unclosedBrace)).toBe('db.users.find({ broken;');
    });
  });
});
