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

describe('Empirical Adversarial Challenges: QueryExecutor & Statement Parser', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let logFilePath: string;
  let executor: QueryExecutor;
  let sqliteSessionId: string;

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-chal-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    logFilePath = path.join(tempDir, 'LogHistory.txt');

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: logFilePath });
    executor = new QueryExecutor(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'mem-sqlite-chal-profile',
      name: 'Memory SQLite Challenger',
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

  // =========================================================================
  // 1. Stress-Testing: splitSqlStatements
  // =========================================================================
  describe('Dimension 1: splitSqlStatements Stress Testing', () => {
    it('handles complex nested strings with escaped semicolons and backslashes', () => {
      // 1. Escaped single quote via backslash: \'
      const sql1 = "SELECT 'text \\';\\' more'; SELECT 2;";
      expect(splitSqlStatements(sql1)).toEqual(["SELECT 'text \\';\\' more'", "SELECT 2"]);

      // 2. Doubled single quote escape: ''
      const sql2 = "SELECT 'a''b;c''d'; SELECT 'second; statement';";
      expect(splitSqlStatements(sql2)).toEqual([
        "SELECT 'a''b;c''d'",
        "SELECT 'second; statement'",
      ]);

      // 3. Trailing backslash before quote: '\\'
      const sql3 = "SELECT 'path\\\\'; SELECT 2;";
      expect(splitSqlStatements(sql3)).toEqual(["SELECT 'path\\\\'", "SELECT 2"]);

      // 4. Multiple backslashes with escaped quote: '\\\''
      const sql4 = "SELECT 'path\\\\\\''; SELECT 3;";
      expect(splitSqlStatements(sql4)).toEqual(["SELECT 'path\\\\\\\''", "SELECT 3"]);

      // 5. Empty string literals and single quote edge cases
      const sql5 = "SELECT '', ';', '''';";
      expect(splitSqlStatements(sql5)).toEqual(["SELECT '', ';', ''''"]);
    });

    it('handles double quotes and backticks with internal semicolons', () => {
      // Doubled double quote escape
      const sql1 = 'SELECT "my;""col""", "normal" FROM "t;1"; SELECT 2;';
      expect(splitSqlStatements(sql1)).toEqual([
        'SELECT "my;""col""", "normal" FROM "t;1"',
        'SELECT 2',
      ]);

      // Backslash inside double quote
      const sql2 = 'SELECT "col;\\"name\\"" FROM t; SELECT 2;';
      expect(splitSqlStatements(sql2)).toEqual([
        'SELECT "col;\\"name\\"" FROM t',
        'SELECT 2',
      ]);

      // Backticks with doubled backtick
      const sql3 = 'SELECT `col;``name``` FROM `tbl;1`; SELECT 2;';
      expect(splitSqlStatements(sql3)).toEqual([
        'SELECT `col;``name``` FROM `tbl;1`',
        'SELECT 2',
      ]);

      // Intertwined quote styles
      const sql4 = `SELECT 'a"b;c' AS "d'e;f", \`g"h;'i;j\` FROM t;`;
      expect(splitSqlStatements(sql4)).toEqual([
        `SELECT 'a"b;c' AS "d'e;f", \`g"h;'i;j\` FROM t`,
      ]);
    });

    it('handles line comments (-- and #) with CRLF and semicolon variations', () => {
      // Line comment at start of query with semicolon
      const sql1 = '-- initial comment with ; here\nSELECT 1;';
      expect(splitSqlStatements(sql1)).toEqual(['-- initial comment with ; here\nSELECT 1']);

      // Line comment with CRLF
      const sql2 = '-- comment with ; \r\nSELECT 1;\r\n-- comment 2;\r\nSELECT 2;';
      const result2 = splitSqlStatements(sql2);
      expect(result2.length).toBe(2);
      expect(result2[0]).toContain('SELECT 1');
      expect(result2[1]).toContain('SELECT 2');

      // Hash comment at start, middle, and end
      const sql3 = '# hash comment with ;\nSELECT 1; # middle comment;\nSELECT 2;';
      const result3 = splitSqlStatements(sql3);
      expect(result3.length).toBe(2);
      expect(result3[0]).toContain('SELECT 1');
      expect(result3[1]).toContain('SELECT 2');

      // Comment characters inside string literals (must NOT be treated as comments)
      const sql4 = "SELECT '-- not a comment; /* nor this */' FROM t; SELECT 1;";
      expect(splitSqlStatements(sql4)).toEqual([
        "SELECT '-- not a comment; /* nor this */' FROM t",
        'SELECT 1',
      ]);

      // Comment with single quote inside
      const sql5 = "-- User's query with ; semicolon\nSELECT 1;";
      expect(splitSqlStatements(sql5)).toEqual(["-- User's query with ; semicolon\nSELECT 1"]);
    });

    it('handles block comments (/* ... */) and unclosed comments', () => {
      // Block comment containing semicolons and quotes
      const sql1 = "/* comment with 'single', \"double\", and ; */ SELECT 1;";
      expect(splitSqlStatements(sql1)).toEqual([
        "/* comment with 'single', \"double\", and ; */ SELECT 1",
      ]);

      // Multiline block comment with CRLF
      const sql2 = "/* multiline\r\ncomment; with ;\r\n*/ SELECT 1;\r\nSELECT 2;";
      const result2 = splitSqlStatements(sql2);
      expect(result2.length).toBe(2);
      expect(result2[0]).toContain('SELECT 1');
      expect(result2[1]).toContain('SELECT 2');

      // Unclosed block comment containing semicolons
      const sql3 = "/* unclosed comment with ; semicolon and SELECT 1;";
      expect(splitSqlStatements(sql3)).toEqual([
        "/* unclosed comment with ; semicolon and SELECT 1;",
      ]);

      // Unclosed single quote containing semicolons
      const sql4 = "SELECT 'unclosed string with ; semicolon";
      expect(splitSqlStatements(sql4)).toEqual([
        "SELECT 'unclosed string with ; semicolon",
      ]);
    });

    it('handles multiple consecutive semicolons and edge whitespace', () => {
      const sql = ';;;\n\r\t   SELECT 1;; ; ; SELECT 2;;;\n\t';
      expect(splitSqlStatements(sql)).toEqual(['SELECT 1', 'SELECT 2']);
    });
  });

  // =========================================================================
  // 2. Stress-Testing: normalizeMongoCommand
  // =========================================================================
  describe('Dimension 2: normalizeMongoCommand Stress Testing', () => {
    it('handles raw JSON commands with various spacing and CRLF', () => {
      const json1 = '{"ping": 1}';
      expect(normalizeMongoCommand(json1)).toBe('{"ping": 1}');

      const json2 = '   {\r\n  "find": "users",\r\n  "filter": { "age": { "$gt": 21 } }\r\n}   ';
      expect(normalizeMongoCommand(json2)).toBe(
        '{\r\n  "find": "users",\r\n  "filter": { "age": { "$gt": 21 } }\r\n}'
      );
    });

    it('handles db.runCommand with single-line, multi-line, and trailing semicolons', () => {
      expect(normalizeMongoCommand('db.runCommand({ ping: 1 });')).toBe('{ ping: 1 }');
      expect(normalizeMongoCommand('db.runCommand({ "ping": 1 })')).toBe('{ "ping": 1 }');

      const multiline = `db.runCommand(
        {
          "collStats": "orders"
        }
      );`;
      expect(normalizeMongoCommand(multiline)).toBe('{\n          "collStats": "orders"\n        }');
    });

    it('handles db.<coll>.find with various argument forms', () => {
      // No arguments
      expect(normalizeMongoCommand('db.users.find();')).toBe(JSON.stringify({ find: 'users' }));
      expect(normalizeMongoCommand('db.users.find()')).toBe(JSON.stringify({ find: 'users' }));
      expect(normalizeMongoCommand('db.orders_2026.find()')).toBe(JSON.stringify({ find: 'orders_2026' }));

      // Empty object argument
      expect(normalizeMongoCommand('db.items.find({});')).toBe(
        JSON.stringify({ find: 'items', filter: {} })
      );

      // JSON filter
      expect(normalizeMongoCommand('db.users.find({ "status": "active" });')).toBe(
        JSON.stringify({ find: 'users', filter: { status: 'active' } })
      );

      // Filter with nested objects
      expect(
        normalizeMongoCommand('db.users.find({ "age": { "$gte": 18 }, "role": "admin" });')
      ).toBe(
        JSON.stringify({
          find: 'users',
          filter: { age: { $gte: 18 }, role: 'admin' },
        })
      );
    });

    it('returns raw text unchanged for unsupported commands', () => {
      expect(normalizeMongoCommand('db.users.countDocuments()')).toBe('db.users.countDocuments()');
      expect(normalizeMongoCommand('show dbs')).toBe('show dbs');
      expect(normalizeMongoCommand('SELECT * FROM users;')).toBe('SELECT * FROM users;');
    });
  });

  // =========================================================================
  // 3. Empirical Bug Demonstrations & Edge Cases
  // =========================================================================
  describe('Dimension 3: Empirical Findings & Failure Modes', () => {
    it('[FINDING 1 RESOLVED] Trailing / pure comments are NOT treated as statements and execute cleanly on SQLite', async () => {
      // 1. splitSqlStatements does NOT emit comment-only statements
      const splitResult = splitSqlStatements('SELECT 1 AS num; -- trailing note');
      expect(splitResult).toEqual(['SELECT 1 AS num']);

      // Pure comments alone produce empty array
      expect(splitSqlStatements('-- just a comment')).toEqual([]);
      expect(splitSqlStatements('/* block comment */')).toEqual([]);
      expect(splitSqlStatements('# hash comment')).toEqual([]);

      // 2. QueryExecutor executes cleanly on SQLite without ERR_INVALID_STATE
      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT 1 AS num; -- trailing note',
      });

      expect(response.success).toBe(true);
      expect(response.error).toBeUndefined();
      expect(response.results.length).toBe(1);
      expect(response.results[0].rows).toEqual([{ num: 1 }]);
    });

    it('[FINDING 2 RESOLVED] Raw JSON command with trailing semicolon strips semicolon and JSON.parse succeeds', () => {
      const rawWithSemi = '{ "find": "users" };';
      const normalized = normalizeMongoCommand(rawWithSemi);

      // normalizeMongoCommand strips trailing semicolon
      expect(normalized).toBe('{ "find": "users" }');

      // Passing this to MongoAdapter.query will invoke JSON.parse and succeed without throwing
      const parsed = JSON.parse(normalized);
      expect(parsed).toEqual({ find: 'users' });

      // Multiple trailing semicolons and trailing whitespace
      const multiSemi = '{\n  "ping": 1\n}  ;;;  ';
      const normMulti = normalizeMongoCommand(multiSemi);
      expect(normMulti).toBe('{\n  "ping": 1\n}');
      expect(JSON.parse(normMulti)).toEqual({ ping: 1 });
    });

    it('[FINDING 3 RESOLVED] Queries with leading comments correctly return rows in SQLiteAdapter', async () => {
      // Query starts with a block comment
      const sql = '/* comment */ SELECT 1 AS x;';
      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql,
      });

      expect(response.success).toBe(true);
      expect(response.results.length).toBe(1);
      expect(response.results[0].rows).toEqual([{ x: 1 }]);
      // Verify original SQL (without statement delimiter) was preserved in the statement result
      expect(response.results[0].sql).toBe('/* comment */ SELECT 1 AS x');

      // Also test with leading line comment
      const sqlLineComment = '-- some comment\nSELECT 2 AS y;';
      const response2 = await executor.execute({
        sessionId: sqliteSessionId,
        sql: sqlLineComment,
      });
      expect(response2.success).toBe(true);
      expect(response2.results[0].rows).toEqual([{ y: 2 }]);
      expect(response2.results[0].sql).toBe('-- some comment\nSELECT 2 AS y');
    });

    it('handles whitespace-only or semicolon-only input cleanly', async () => {
      const res1 = await executor.execute({
        sessionId: sqliteSessionId,
        sql: '   \n\t  ;;;   ;;   ',
      });
      expect(res1.success).toBe(true);
      expect(res1.results).toEqual([]);
      expect(res1.totalExecutionTimeMs).toBe(0);
    });

    it('enforces limit strictly on SELECT queries and sets affectedRows', async () => {
      const setup = `
        CREATE TABLE lim_test (v INT);
        INSERT INTO lim_test VALUES (1), (2), (3), (4), (5);
        SELECT v FROM lim_test ORDER BY v ASC;
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql: setup,
        limit: 2,
      });

      expect(response.success).toBe(true);
      const selectResult = response.results[2];
      expect(selectResult.rows.length).toBe(2);
      expect(selectResult.rows).toEqual([{ v: 1 }, { v: 2 }]);
    });

    it('aborts subsequent statements on failure and returns partial results with error metadata', async () => {
      const sql = `
        CREATE TABLE err_test (id INT PRIMARY KEY);
        INSERT INTO err_test VALUES (1);
        INSERT INTO err_test VALUES (1); -- Duplicate primary key error!
        INSERT INTO err_test VALUES (2); -- Should NEVER execute
      `;

      const response = await executor.execute({
        sessionId: sqliteSessionId,
        sql,
      });

      expect(response.success).toBe(false);
      expect(response.results.length).toBe(3);
      expect(response.results[0].error).toBeUndefined();
      expect(response.results[1].error).toBeUndefined();
      expect(response.results[2].error).toBeDefined();
      expect(response.results[2].statementIndex).toBe(2);
      expect(response.error).toBeDefined();

      // Ensure statement 3 was not executed
      expect(response.results.length).toBe(3);
    });

    it('handles in-flight cancellation mid-sequence', async () => {
      const queryId = 'pre-cancelled-query-id';

      class DelayCheckAdapter extends EventEmitter implements IDatabaseAdapter {
        readonly dialect = 'sqlite' as const;
        async connect(): Promise<void> {}
        async disconnect(): Promise<void> {}
        async ping(): Promise<boolean> { return true; }
        async testConnection(): Promise<ConnectionTestResult> {
          return { success: true, latencyMs: 1 };
        }
        async query(): Promise<QueryResult<any>> {
          await new Promise((r) => setTimeout(r, 20));
          return { rows: [{ ok: 1 }] as any, executionTimeMs: 20 };
        }
        async listDatabases(): Promise<string[]> { return ['main']; }
        async getServerInfo(): Promise<ServerInfo> { return { dialect: 'sqlite', version: '3.0' }; }
        getStatus(): ConnectionStatus { return 'CONNECTED'; }
        startKeepalive(): void {}
        stopKeepalive(): void {}
      }

      const mgr = new ConnectionManager({ adapterFactory: () => new DelayCheckAdapter() });
      const prof: ConnectionProfile = {
        id: 'delay-prof',
        name: 'Delay Prof',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await mgr.profileStore.saveProfile(prof);
      const sess = await mgr.connect(prof.id);
      const exec = new QueryExecutor(mgr, historyLogger);

      const promise = exec.execute({
        queryId,
        sessionId: sess.sessionId,
        sql: 'SELECT 1; SELECT 2; SELECT 3;',
      });

      // Cancel mid-execution
      const cancelRes = exec.cancel(queryId);
      expect(cancelRes.cancelled).toBe(true);

      const result = await promise;
      expect(result.cancelled).toBe(true);
      expect(result.results.length).toBeLessThan(3);

      await mgr.disconnectAll();
    });
  });
});
