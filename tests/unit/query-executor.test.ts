// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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

describe('Unit: QueryExecutor & HistoryLogger Integration', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let logFilePath: string;
  let executor: QueryExecutor;
  let sqliteSessionId: string;

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-query-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    logFilePath = path.join(tempDir, 'LogHistory.txt');

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: logFilePath });
    executor = new QueryExecutor(connectionManager, historyLogger);

    // Setup an in-memory SQLite session for tests
    const profile: ConnectionProfile = {
      id: 'mem-sqlite-profile',
      name: 'Memory SQLite DB',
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
  });

  describe('1. SQL Statement Splitting (splitSqlStatements)', () => {
    it('splits single and multiple statements cleanly', () => {
      expect(splitSqlStatements('SELECT 1;')).toEqual(['SELECT 1']);
      expect(splitSqlStatements('SELECT 1; SELECT 2; SELECT 3;')).toEqual([
        'SELECT 1',
        'SELECT 2',
        'SELECT 3',
      ]);
      expect(splitSqlStatements('SELECT 1; SELECT 2')).toEqual([
        'SELECT 1',
        'SELECT 2',
      ]);
    });

    it('ignores semicolons inside single-quoted strings and escaped single quotes', () => {
      const sql1 = "SELECT 'hello; world'; SELECT 2;";
      expect(splitSqlStatements(sql1)).toEqual(["SELECT 'hello; world'", 'SELECT 2']);

      // SQL doubled single quote escape: ''
      const sql2 = "SELECT 'O''Reilly; says; hello'; SELECT 'second; statement';";
      expect(splitSqlStatements(sql2)).toEqual([
        "SELECT 'O''Reilly; says; hello'",
        "SELECT 'second; statement'",
      ]);

      // Backslash escape: \'
      const sql3 = "SELECT 'escaped\\'; quote'; SELECT 42;";
      expect(splitSqlStatements(sql3)).toEqual([
        "SELECT 'escaped\\'; quote'",
        'SELECT 42',
      ]);
    });

    it('ignores semicolons inside double-quoted identifiers and escaped double quotes', () => {
      const sql1 = 'SELECT "my;col", "other;col" FROM "my;table"; SELECT 1;';
      expect(splitSqlStatements(sql1)).toEqual([
        'SELECT "my;col", "other;col" FROM "my;table"',
        'SELECT 1',
      ]);

      const sql2 = 'SELECT "a""b;c" FROM t;';
      expect(splitSqlStatements(sql2)).toEqual(['SELECT "a""b;c" FROM t']);
    });

    it('ignores semicolons inside backtick identifiers', () => {
      const sql = 'SELECT `col;name` FROM `table;name`; SELECT `val;1`;';
      expect(splitSqlStatements(sql)).toEqual([
        'SELECT `col;name` FROM `table;name`',
        'SELECT `val;1`',
      ]);
    });

    it('ignores semicolons inside line comments (-- and #)', () => {
      const sql1 = '-- comment with ; here\nSELECT 1;\n-- another ; comment\nSELECT 2;';
      const result1 = splitSqlStatements(sql1);
      expect(result1.length).toBe(2);
      expect(result1[0]).toContain('SELECT 1');
      expect(result1[1]).toContain('SELECT 2');

      const sql2 = 'SELECT 1; # MySQL hash comment ;\nSELECT 2;';
      const result2 = splitSqlStatements(sql2);
      expect(result2.length).toBe(2);
      expect(result2[0]).toBe('SELECT 1');
      expect(result2[1]).toContain('SELECT 2');
    });

    it('ignores semicolons inside block comments (/* ... */)', () => {
      const sql = '/* block comment with ; semicolons ; */ SELECT 1; /* trailing ; */ SELECT 2;';
      const result = splitSqlStatements(sql);
      expect(result.length).toBe(2);
      expect(result[0]).toContain('SELECT 1');
      expect(result[1]).toContain('SELECT 2');
    });

    it('handles trailing semicolons and empty statements without generating blank statements', () => {
      const sql = ';;; SELECT 1;; ; SELECT 2;; ;';
      expect(splitSqlStatements(sql)).toEqual(['SELECT 1', 'SELECT 2']);
    });

    it('returns empty array for empty or whitespace-only inputs', () => {
      expect(splitSqlStatements('')).toEqual([]);
      expect(splitSqlStatements('   \n\t   ')).toEqual([]);
      expect(splitSqlStatements(';;;  ;;')).toEqual([]);
    });
  });

  describe('2. Sequential Execution & Result Tracking (SQLite In-Memory)', () => {
    it('executes DDL, INSERT, and SELECT in sequential order and tracks results', async () => {
      const ddlAndQuery = `
        CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, role TEXT);
        INSERT INTO users (name, role) VALUES ('Alice', 'admin'), ('Bob', 'editor');
        SELECT id, name, role FROM users ORDER BY id ASC;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: ddlAndQuery,
      });

      expect(response.success).toBe(true);
      expect(response.results.length).toBe(3);

      // Statement 0: CREATE TABLE
      expect(response.results[0].statementIndex).toBe(0);
      expect(response.results[0].sql).toContain('CREATE TABLE');
      expect(response.results[0].rows).toEqual([]);
      expect(response.results[0].executionTimeMs).toBeGreaterThanOrEqual(1);

      // Statement 1: INSERT
      expect(response.results[1].statementIndex).toBe(1);
      expect(response.results[1].sql).toContain('INSERT INTO');
      expect(response.results[1].affectedRows).toBe(2);
      expect(response.results[1].executionTimeMs).toBeGreaterThanOrEqual(1);

      // Statement 2: SELECT
      expect(response.results[2].statementIndex).toBe(2);
      expect(response.results[2].sql).toContain('SELECT id, name, role');
      expect(response.results[2].rows.length).toBe(2);
      expect(response.results[2].rows[0]).toEqual({ id: 1, name: 'Alice', role: 'admin' });
      expect(response.results[2].rows[1]).toEqual({ id: 2, name: 'Bob', role: 'editor' });
      expect(response.results[2].executionTimeMs).toBeGreaterThanOrEqual(1);

      // Total execution time
      expect(response.totalExecutionTimeMs).toBeGreaterThanOrEqual(
        response.results[0].executionTimeMs
      );
    });

    it('extracts column metadata correctly from query rows when fields are omitted', async () => {
      const setup = `
        CREATE TABLE products (sku TEXT, price REAL, in_stock INTEGER);
        INSERT INTO products VALUES ('SKU1', 19.99, 1);
        SELECT sku, price, in_stock FROM products;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: setup,
      });

      expect(response.success).toBe(true);
      const selectResult = response.results[2];
      expect(selectResult.columns).toEqual([
        { name: 'sku' },
        { name: 'price' },
        { name: 'in_stock' },
      ]);
    });

    it('captures affectedRows and insertId on INSERT/UPDATE/DELETE', async () => {
      const setup = `
        CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT);
        INSERT INTO items (title) VALUES ('Item A');
        UPDATE items SET title = 'Item A Updated' WHERE id = 1;
        DELETE FROM items WHERE id = 1;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: setup,
      });

      expect(response.success).toBe(true);
      expect(response.results.length).toBe(4);

      // INSERT
      expect(response.results[1].affectedRows).toBe(1);
      expect(response.results[1].insertId).toBe(1);

      // UPDATE
      expect(response.results[2].affectedRows).toBe(1);

      // DELETE
      expect(response.results[3].affectedRows).toBe(1);
    });
  });

  describe('3. Row Limits & Execution Timing', () => {
    it('enforces row limit when specified', async () => {
      const setup = `
        CREATE TABLE numbers (n INTEGER);
        INSERT INTO numbers VALUES (1), (2), (3), (4), (5), (6), (7), (8), (9), (10);
        SELECT n FROM numbers ORDER BY n ASC;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: setup,
        limit: 4,
      });

      expect(response.success).toBe(true);
      const selectResult = response.results[2];
      expect(selectResult.rows.length).toBe(4);
      expect(selectResult.rows).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
    });

    it('does not truncate when limit is zero or undefined', async () => {
      const setup = `
        CREATE TABLE items_full (id INTEGER PRIMARY KEY, val TEXT);
        INSERT INTO items_full VALUES (1, 'A'), (2, 'B'), (3, 'C');
        SELECT * FROM items_full;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: setup,
        limit: 0,
      });

      expect(response.success).toBe(true);
      const selectResult = response.results[2];
      expect(selectResult.rows.length).toBe(3);
    });

    it('guarantees executionTimeMs >= 1 for each statement and overall totalExecutionTimeMs', async () => {
      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT 1; SELECT 2;',
      });

      expect(response.success).toBe(true);
      expect(response.results[0].executionTimeMs).toBeGreaterThanOrEqual(1);
      expect(response.results[1].executionTimeMs).toBeGreaterThanOrEqual(1);
      expect(response.totalExecutionTimeMs).toBeGreaterThanOrEqual(1);
    });
  });

  describe('4. In-Flight Query Cancellation', () => {
    it('cancels in-flight query sequence and aborts subsequent statements', async () => {
      // Create a mock adapter with simulated delay to test cancellation mid-sequence
      class DelayedMockAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '3.0' };
        }
        async query<T = any>(sql: string): Promise<QueryResult<T>> {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return { rows: [{ val: sql } as any], affectedRows: 1, executionTimeMs: 30 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const delayedManager = new ConnectionManager({
        adapterFactory: () => new DelayedMockAdapter(),
      });
      const prof: ConnectionProfile = {
        id: 'delayed-profile',
        name: 'Delayed DB',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await delayedManager.profileStore.saveProfile(prof);
      const session = await delayedManager.connect(prof.id);

      const delayedExecutor = new QueryExecutor(delayedManager, historyLogger);
      const queryId = 'test-cancel-query-id';

      // Start execution with 3 sequential statements
      const execPromise = delayedExecutor.execute({
        queryId,
        sessionId: session.sessionId,
        sql: 'SELECT 1; SELECT 2; SELECT 3;',
      });

      // Cancel after 10ms (while statement 0 is executing)
      setTimeout(() => {
        const cancelResult = delayedExecutor.cancel(queryId);
        expect(cancelResult).toEqual({ queryId, cancelled: true });
      }, 10);

      const result = await execPromise;
      expect(result.cancelled).toBe(true);
      // Statement 0 completed, but statements 1 and 2 were aborted!
      expect(result.results.length).toBeLessThan(3);

      await delayedManager.disconnectAll();
    });

    it('returns cancelled: false for non-existent or completed queryId', () => {
      const cancelResult = executor.cancel('non-existent-query-id');
      expect(cancelResult).toEqual({
        queryId: 'non-existent-query-id',
        cancelled: false,
      });
    });
  });

  describe('5. Execution History Logging (HistoryLogger Integration)', () => {
    it('logs successful statements to LogHistory.txt with proper status, dialect, and duration', async () => {
      await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'CREATE TABLE log_test (id INT); INSERT INTO log_test VALUES (42);',
      });

      // Wait brief moment for async queue write to flush
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(fs.existsSync(logFilePath)).toBe(true);
      const content = fs.readFileSync(logFilePath, 'utf8');

      expect(content).toContain('[STATUS: SUCCESS]');
      expect(content).toContain('[sqlite]');
      expect(content).toContain('CREATE TABLE log_test');
      expect(content).toContain('INSERT INTO log_test VALUES (42)');
      expect(content).toMatch(/Duration: \d+ms/);
    });

    it('logs failed statements to LogHistory.txt with ERROR status and error message', async () => {
      const badSql = 'SELECT * FROM completely_non_existent_table_xyz;';

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: badSql,
      });

      expect(response.success).toBe(false);
      expect(response.error).toBeDefined();

      // Wait brief moment for async queue write to flush
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(fs.existsSync(logFilePath)).toBe(true);
      const content = fs.readFileSync(logFilePath, 'utf8');

      expect(content).toContain('[STATUS: ERROR]');
      expect(content).toContain('[sqlite]');
      expect(content).toContain('completely_non_existent_table_xyz');
      expect(content).toContain('-- Error:');
    });
  });

  describe('6. MongoDB Raw Command Execution', () => {
    it('handles raw JSON command and unpacks cursor.firstBatch', async () => {
      class MockMongoAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'mongodb' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '7.0' };
        }
        async query<T = any>(commandJson: string): Promise<QueryResult<T>> {
          const cmd = JSON.parse(commandJson);
          if (cmd.find === 'customers') {
            return {
              rows: [
                {
                  cursor: {
                    firstBatch: [
                      { _id: 'cust-1', name: 'John Doe', balance: 500 },
                      { _id: 'cust-2', name: 'Jane Smith', balance: 750 },
                    ],
                  },
                  ok: 1,
                },
              ] as any,
              executionTimeMs: 5,
            };
          }
          return { rows: [{ ok: 1 }] as any, executionTimeMs: 2 };
        }
        async listDatabases(): Promise<string[]> { return ['admin', 'test']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'mongodb', version: '7.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mongoManager = new ConnectionManager({
        adapterFactory: () => new MockMongoAdapter(),
      });
      const prof: ConnectionProfile = {
        id: 'mongo-profile',
        name: 'Mongo Test DB',
        dialect: 'mongodb',
        host: 'localhost',
        port: 27017,
        database: 'test',
      };
      await mongoManager.profileStore.saveProfile(prof);
      const session = await mongoManager.connect(prof.id);

      const mongoExecutor = new QueryExecutor(mongoManager, historyLogger);

      // Execute JSON command
      const response = await mongoExecutor.execute({
        sessionId: session.sessionId,
        sql: '{ "find": "customers" }',
      });

      expect(response.success).toBe(true);
      expect(response.results.length).toBe(1);
      expect(response.results[0].rows).toEqual([
        { _id: 'cust-1', name: 'John Doe', balance: 500 },
        { _id: 'cust-2', name: 'Jane Smith', balance: 750 },
      ]);
      expect(response.results[0].columns).toEqual([
        { name: '_id' },
        { name: 'name' },
        { name: 'balance' },
      ]);
      expect(response.results[0].affectedRows).toBe(2);

      await mongoManager.disconnectAll();
    });

    it('normalizes db.runCommand and db.<coll>.find helper syntax', () => {
      expect(normalizeMongoCommand('{"ping": 1}')).toBe('{"ping": 1}');
      expect(normalizeMongoCommand('db.runCommand({ ping: 1 });')).toBe('{ ping: 1 }');
      expect(normalizeMongoCommand('db.users.find();')).toBe(JSON.stringify({ find: 'users' }));
      expect(normalizeMongoCommand('db.users.find({ "active": true });')).toBe(
        JSON.stringify({ find: 'users', filter: { active: true } })
      );
    });

    it('handles MongoDB command errors cleanly', async () => {
      class ErrorMongoAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'mongodb' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1, serverVersion: '7.0' };
        }
        async query(): Promise<QueryResult<any>> {
          throw new Error('Command failed: MongoServerError: collection does not exist');
        }
        async listDatabases(): Promise<string[]> { return []; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'mongodb', version: '7.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mongoManager = new ConnectionManager({
        adapterFactory: () => new ErrorMongoAdapter(),
      });
      const prof: ConnectionProfile = {
        id: 'mongo-err-profile',
        name: 'Mongo Err DB',
        dialect: 'mongodb',
        host: 'localhost',
        port: 27017,
        database: 'test',
      };
      await mongoManager.profileStore.saveProfile(prof);
      const session = await mongoManager.connect(prof.id);
      const mongoExecutor = new QueryExecutor(mongoManager, historyLogger);

      const response = await mongoExecutor.execute({
        sessionId: session.sessionId,
        sql: '{ "find": "non_existent" }',
      });

      expect(response.success).toBe(false);
      expect(response.error).toContain('collection does not exist');
      expect(response.results[0].error).toContain('collection does not exist');

      await mongoManager.disconnectAll();
    });
  });

  describe('7. Error Handling & Resilience', () => {
    it('returns clean error when session is not found', async () => {
      const response = await executor.execute({
        sessionId: 'non-existent-session-id',
        sql: 'SELECT 1;',
      });

      expect(response.success).toBe(false);
      expect(response.error).toBe('Session not found: non-existent-session-id');
      expect(response.results).toEqual([]);
      expect(response.totalExecutionTimeMs).toBe(0);
    });

    it('stops execution on statement syntax error and returns partial results', async () => {
      const sql = `
        CREATE TABLE test_table (id INT);
        SELECT SYNTAX ERROR HERE;
        INSERT INTO test_table VALUES (1);
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql,
      });

      expect(response.success).toBe(false);
      expect(response.results.length).toBe(2);

      // Statement 0 succeeded
      expect(response.results[0].statementIndex).toBe(0);
      expect(response.results[0].error).toBeUndefined();

      // Statement 1 failed
      expect(response.results[1].statementIndex).toBe(1);
      expect(response.results[1].error).toBeDefined();

      // Statement 2 was NEVER executed
      expect(response.results.find((r) => r.statementIndex === 2)).toBeUndefined();
    });

    it('supports static getInstance and resetInstance for singleton lifecycle', () => {
      QueryExecutor.resetInstance();
      const instance1 = QueryExecutor.getInstance(connectionManager, historyLogger);
      const instance2 = QueryExecutor.getInstance();
      expect(instance1).toBe(instance2);

      QueryExecutor.resetInstance();
      const instance3 = QueryExecutor.getInstance(connectionManager, historyLogger);
      expect(instance3).not.toBe(instance1);
    });
  });
});
