// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';

// Mock electron dialog for headless unit testing
vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

import { dialog } from 'electron';
import {
  ServerObjectsService,
  buildAggregationPipeline,
} from '../../src/main/services/objects/server-objects-service';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type {
  ConnectionProfile,
  DatabaseDialect,
  IDatabaseAdapter,
  QueryResult,
} from '../../src/shared/types/connection';
import type { AggregationStage } from '../../src/shared/types/server-objects';

function createMockSession(
  connectionManager: ConnectionManager,
  sessionId: string,
  dialect: DatabaseDialect,
  queryImpl: (sql: string) => Promise<QueryResult>,
  extraAdapterProps: Record<string, any> = {}
) {
  const adapter: IDatabaseAdapter & Record<string, any> = Object.assign(new EventEmitter(), {
    dialect,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    ping: vi.fn(async () => true),
    testConnection: vi.fn(async () => ({ success: true, latencyMs: 1 })),
    getServerInfo: vi.fn(async () => ({ version: '1.0.0', dialect })),
    listDatabases: vi.fn(async () => ['test_db']),
    getStatus: vi.fn(() => 'CONNECTED' as const),
    startKeepalive: vi.fn(),
    stopKeepalive: vi.fn(),
    query: vi.fn(queryImpl),
    ...extraAdapterProps,
  });

  const profile: ConnectionProfile = {
    id: `profile-${sessionId}`,
    name: `Mock ${dialect}`,
    dialect,
    database: 'test_db',
  };

  // Register directly in ConnectionManager's internal sessions map for unit testing
  (connectionManager as any).sessions.set(sessionId, {
    sessionId,
    profileId: profile.id,
    profile,
    adapter,
    status: 'CONNECTED',
    databases: ['test_db'],
  });

  return adapter;
}

describe('Unit: ServerObjectsService & QueryExecutor Extensions', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let objectsService: ServerObjectsService;
  let queryExecutor: QueryExecutor;
  let sqliteSessionId: string;

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-objects-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    vi.clearAllMocks();

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    objectsService = new ServerObjectsService(connectionManager, historyLogger);
    queryExecutor = new QueryExecutor(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'mem-sqlite-objects',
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
    } catch {
      // Ignore cleanup errors
    }
  });

  // ==========================================================================
  // 1. Views (DDL + Real SQLite Execution)
  // ==========================================================================
  describe('1. Views Designer & Execution', () => {
    it('generates MySQL and PostgreSQL View DDL with OR REPLACE and CHECK OPTION', async () => {
      const mysqlDdl = await objectsService.generateViewDDL('mysql', {
        name: 'active_users',
        database: 'app_db',
        selectSql: 'SELECT id, email FROM users WHERE active = 1;',
        orReplace: true,
        checkOption: 'CASCADED',
      });
      expect(mysqlDdl.success).toBe(true);
      expect(mysqlDdl.sql).toContain('CREATE OR REPLACE VIEW `app_db`.`active_users` AS');
      expect(mysqlDdl.sql).toContain('SELECT id, email FROM users WHERE active = 1');
      expect(mysqlDdl.sql).toContain('WITH CASCADED CHECK OPTION');

      const pgDdl = await objectsService.generateViewDDL('postgres', {
        name: 'active_users',
        selectSql: 'SELECT id, email FROM users WHERE active = true',
        orReplace: true,
        checkOption: 'LOCAL',
      });
      expect(pgDdl.success).toBe(true);
      expect(pgDdl.sql).toContain('CREATE OR REPLACE VIEW "active_users" AS');
      expect(pgDdl.sql).toContain('WITH LOCAL CHECK OPTION');
    });

    it('emits DROP VIEW IF EXISTS + CREATE VIEW for SQLite when orReplace is true', async () => {
      const sqliteDdl = await objectsService.generateViewDDL('sqlite', {
        name: 'v_users',
        selectSql: 'SELECT id, name FROM users',
        orReplace: true,
      });
      expect(sqliteDdl.success).toBe(true);
      expect(sqliteDdl.sql).toContain('DROP VIEW IF EXISTS "v_users";');
      expect(sqliteDdl.sql).toContain('CREATE VIEW "v_users" AS');
    });

    it('creates, replaces, queries, and drops a real View in SQLite', async () => {
      await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: `
          CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, active INTEGER);
          INSERT INTO users (name, active) VALUES ('Alice', 1), ('Bob', 0);
        `,
      });

      const createRes = await objectsService.applyView(sqliteSessionId, {
        name: 'v_active_users',
        selectSql: 'SELECT id, name FROM users WHERE active = 1',
        orReplace: false,
      });
      expect(createRes.success).toBe(true);

      const q1 = await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM v_active_users;',
      });
      expect(q1.results[0].rows).toEqual([{ id: 1, name: 'Alice' }]);

      // Replace view with orReplace: true
      const replaceRes = await objectsService.applyView(sqliteSessionId, {
        name: 'v_active_users',
        selectSql: 'SELECT id, name FROM users ORDER BY id DESC',
        orReplace: true,
      });
      expect(replaceRes.success).toBe(true);

      const q2 = await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT * FROM v_active_users;',
      });
      expect(q2.results[0].rows.length).toBe(2);
      expect(q2.results[0].rows[0].name).toBe('Bob');

      // Drop view
      const dropRes = await objectsService.dropObject(sqliteSessionId, 'view', 'v_active_users');
      expect(dropRes.success).toBe(true);
      expect(dropRes.sqlExecuted).toBe('DROP VIEW IF EXISTS "v_active_users";');
    });
  });

  // ==========================================================================
  // 2. Stored Procedures & Functions
  // ==========================================================================
  describe('2. Stored Procedures & Functions', () => {
    it('generates MySQL procedure & function DDL with parameters, DETERMINISTIC, and SQL SECURITY', async () => {
      const procDdl = await objectsService.generateRoutineDDL('mysql', {
        kind: 'procedure',
        name: 'get_user_orders',
        database: 'shop',
        parameters: [
          { mode: 'IN', name: 'user_id', type: 'INT' },
          { mode: 'OUT', name: 'total_count', type: 'INT' },
        ],
        bodySql: 'SELECT COUNT(*) INTO total_count FROM orders WHERE user_id = user_id;',
        deterministic: false,
        security: 'DEFINER',
      });
      expect(procDdl.success).toBe(true);
      expect(procDdl.sql).toContain('CREATE DEFINER=CURRENT_USER PROCEDURE `shop`.`get_user_orders`');
      expect(procDdl.sql).toContain('IN `user_id` INT, OUT `total_count` INT');
      expect(procDdl.sql).toContain('SQL SECURITY DEFINER');

      const fnDdl = await objectsService.generateRoutineDDL('mysql', {
        kind: 'function',
        name: 'calc_tax',
        parameters: [{ mode: 'IN', name: 'amount', type: 'DECIMAL(10,2)' }],
        returnType: 'DECIMAL(10,2)',
        bodySql: 'RETURN amount * 0.07;',
        deterministic: true,
        security: 'INVOKER',
      });
      expect(fnDdl.success).toBe(true);
      expect(fnDdl.sql).toContain('CREATE DEFINER=CURRENT_USER FUNCTION `calc_tax`');
      expect(fnDdl.sql).toContain('RETURNS DECIMAL(10,2)');
      expect(fnDdl.sql).toContain('DETERMINISTIC');
      expect(fnDdl.sql).toContain('SQL SECURITY INVOKER');
    });

    it('generates PostgreSQL function DDL with plpgsql', async () => {
      const pgDdl = await objectsService.generateRoutineDDL('postgres', {
        kind: 'function',
        name: 'add_nums',
        parameters: [
          { mode: 'IN', name: 'a', type: 'INTEGER' },
          { mode: 'IN', name: 'b', type: 'INTEGER' },
        ],
        returnType: 'INTEGER',
        bodySql: 'RETURN a + b;',
        orReplace: true,
        security: 'INVOKER',
      });
      expect(pgDdl.success).toBe(true);
      expect(pgDdl.sql).toContain('CREATE OR REPLACE FUNCTION "add_nums"(IN "a" INTEGER, IN "b" INTEGER)');
      expect(pgDdl.sql).toContain('RETURNS INTEGER');
      expect(pgDdl.sql).toContain('LANGUAGE plpgsql');
      expect(pgDdl.sql).toContain('AS $$');
    });

    it('executes procedures (CALL) and functions (SELECT) against MySQL/Postgres sessions', async () => {
      const executedSqls: string[] = [];
      createMockSession(connectionManager, 'mysql-sess', 'mysql', async (sql) => {
        executedSqls.push(sql);
        return { rows: [{ result: 42 }], fields: [{ name: 'result' }] };
      });

      const procRes = await objectsService.executeRoutine({
        sessionId: 'mysql-sess',
        kind: 'procedure',
        name: 'sync_data',
        args: ['daily', 100, true],
      });
      expect(procRes.success).toBe(true);
      expect(procRes.sqlExecuted).toBe("CALL `sync_data`('daily', 100, TRUE);");

      const fnRes = await objectsService.executeRoutine({
        sessionId: 'mysql-sess',
        kind: 'function',
        name: 'calc_score',
        args: [21, 2],
      });
      expect(fnRes.success).toBe(true);
      expect(fnRes.sqlExecuted).toBe('SELECT `calc_score`(21, 2) AS result;');
      expect(fnRes.rows).toEqual([{ result: 42 }]);
      expect(executedSqls.length).toBe(2);
    });
  });

  // ==========================================================================
  // 3. Triggers (DDL + Real SQLite Execution)
  // ==========================================================================
  describe('3. Triggers Designer & Execution', () => {
    it('generates Trigger DDL for MySQL, PostgreSQL, and SQLite', async () => {
      const mysqlTrig = await objectsService.generateTriggerDDL('mysql', {
        name: 'trg_audit',
        tableName: 'orders',
        timing: 'AFTER',
        event: 'INSERT',
        bodySql: 'INSERT INTO audit_log(action) VALUES ("insert");',
      });
      expect(mysqlTrig.success).toBe(true);
      expect(mysqlTrig.sql).toContain('CREATE TRIGGER `trg_audit`');
      expect(mysqlTrig.sql).toContain('AFTER INSERT ON `orders`');
      expect(mysqlTrig.sql).toContain('FOR EACH ROW');

      const pgTrig = await objectsService.generateTriggerDDL('postgres', {
        name: 'trg_audit',
        tableName: 'orders',
        timing: 'BEFORE',
        event: 'UPDATE',
        bodySql: 'fn_audit_orders',
      });
      expect(pgTrig.success).toBe(true);
      expect(pgTrig.sql).toContain('CREATE TRIGGER "trg_audit"');
      expect(pgTrig.sql).toContain('BEFORE UPDATE ON "orders"');
      expect(pgTrig.sql).toContain('EXECUTE FUNCTION fn_audit_orders();');
    });

    it('creates and fires a real AFTER INSERT trigger in SQLite', async () => {
      await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: `
          CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT);
          CREATE TABLE audit_log (id INTEGER PRIMARY KEY, msg TEXT);
        `,
      });

      const applyRes = await objectsService.applyTrigger(sqliteSessionId, {
        name: 'trg_items_insert',
        tableName: 'items',
        timing: 'AFTER',
        event: 'INSERT',
        bodySql: "INSERT INTO audit_log (msg) VALUES ('added:' || NEW.title);",
      });
      expect(applyRes.success).toBe(true);

      await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: "INSERT INTO items (title) VALUES ('Notebook');",
      });

      const auditRes = await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: 'SELECT msg FROM audit_log;',
      });
      expect(auditRes.results[0].rows).toEqual([{ msg: 'added:Notebook' }]);

      const dropRes = await objectsService.dropObject(sqliteSessionId, 'trigger', 'trg_items_insert');
      expect(dropRes.success).toBe(true);
    });
  });

  // ==========================================================================
  // 4. MySQL Scheduled Events
  // ==========================================================================
  describe('4. MySQL Scheduled Events', () => {
    it('generates valid MySQL Event DDL and rejects non-MySQL dialects', async () => {
      const mysqlEvent = await objectsService.generateEventDDL('mysql', {
        name: 'cleanup_sessions',
        database: 'app_db',
        scheduleType: 'EVERY',
        scheduleValue: '1 DAY',
        status: 'ENABLE',
        preserve: true,
        bodySql: 'DELETE FROM sessions WHERE expires_at < NOW();',
      });
      expect(mysqlEvent.success).toBe(true);
      expect(mysqlEvent.sql).toContain('CREATE EVENT `app_db`.`cleanup_sessions`');
      expect(mysqlEvent.sql).toContain('ON SCHEDULE EVERY 1 DAY');
      expect(mysqlEvent.sql).toContain('ON COMPLETION PRESERVE');
      expect(mysqlEvent.sql).toContain('ENABLE');

      const pgEvent = await objectsService.generateEventDDL('postgres', {
        name: 'cleanup_sessions',
        scheduleType: 'EVERY',
        scheduleValue: '1 DAY',
        bodySql: 'DELETE FROM sessions;',
      });
      expect(pgEvent.success).toBe(false);
      expect(pgEvent.error).toContain('only supported for MySQL');
    });
  });

  // ==========================================================================
  // 5. MongoDB Aggregation Pipeline
  // ==========================================================================
  describe('5. MongoDB Aggregation Pipeline', () => {
    const sampleStages: AggregationStage[] = [
      { id: 's1', operator: '$match', expressionJson: '{"status": "paid"}', enabled: true },
      {
        id: 's2',
        operator: '$group',
        expressionJson: '{"_id": "$customerId", "total": {"$sum": "$amount"}}',
        enabled: true,
      },
      { id: 's3', operator: '$project', expressionJson: '{"total": 1}', enabled: false },
      { id: 's4', operator: '$sort', expressionJson: '{"total": -1}', enabled: true },
      { id: 's5', operator: '$limit', expressionJson: '5', enabled: true },
      {
        id: 's6',
        operator: '$lookup',
        expressionJson: '{"from": "customers", "localField": "_id", "foreignField": "_id", "as": "customer"}',
        enabled: true,
      },
    ];

    it('builds full pipeline and supports upToStageIndex preview while skipping disabled stages', () => {
      const previewUpTo1 = buildAggregationPipeline(sampleStages, 1);
      expect(previewUpTo1).toEqual([
        { $match: { status: 'paid' } },
        { $group: { _id: '$customerId', total: { $sum: '$amount' } } },
      ]);

      const full = buildAggregationPipeline(sampleStages);
      expect(full).toEqual([
        { $match: { status: 'paid' } },
        { $group: { _id: '$customerId', total: { $sum: '$amount' } } },
        { $sort: { total: -1 } },
        { $limit: 5 },
        {
          $lookup: {
            from: 'customers',
            localField: '_id',
            foreignField: '_id',
            as: 'customer',
          },
        },
      ]);
    });

    it('rejects invalid JSON or invalid $limit in buildAggregationPipeline', () => {
      expect(() =>
        buildAggregationPipeline([{ id: '1', operator: '$match', expressionJson: '{bad json' }])
      ).toThrow(/invalid JSON/i);

      expect(() =>
        buildAggregationPipeline([{ id: '2', operator: '$limit', expressionJson: '-5' }])
      ).toThrow(/positive integer/i);
    });

    it('runs aggregation against MongoDB adapter.db.collection().aggregate().toArray()', async () => {
      const toArrayMock = vi.fn(async () => [{ _id: 'c1', total: 250 }]);
      const aggregateMock = vi.fn(() => ({ toArray: toArrayMock }));
      const collectionMock = vi.fn(() => ({ aggregate: aggregateMock }));

      createMockSession(
        connectionManager,
        'mongo-sess',
        'mongodb',
        async () => ({ rows: [], fields: [] }),
        { db: { collection: collectionMock } }
      );

      const res = await objectsService.runAggregation({
        sessionId: 'mongo-sess',
        collection: 'orders',
        stages: sampleStages,
        upToStageIndex: 1,
        limit: 50,
      });

      expect(res.success).toBe(true);
      expect(res.stageCount).toBe(3); // $match, $group, plus fallback $limit: 50
      expect(res.pipeline).toEqual([
        { $match: { status: 'paid' } },
        { $group: { _id: '$customerId', total: { $sum: '$amount' } } },
        { $limit: 50 },
      ]);
      expect(res.rows).toEqual([{ _id: 'c1', total: 250 }]);
      expect(collectionMock).toHaveBeenCalledWith('orders');
    });

    it('returns clean fallback error when runAggregation is called on a non-MongoDB session', async () => {
      const res = await objectsService.runAggregation({
        sessionId: sqliteSessionId,
        collection: 'orders',
        stages: sampleStages,
      });
      expect(res.success).toBe(false);
      expect(res.error).toContain('only supported for MongoDB');
    });
  });

  // ==========================================================================
  // 6. QueryExecutor.explain() — Full Table Scan Detection
  // ==========================================================================
  describe('6. QueryExecutor.explain() & Full Table Scan Detection', () => {
    it('detects SQLite SCAN as full table scan and SEARCH USING INDEX as indexed', async () => {
      await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: `
          CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT, price REAL);
          INSERT INTO products (sku, price) VALUES ('SKU-1', 10.5), ('SKU-2', 20.0);
        `,
      });

      // Without index -> SCAN products -> hasFullTableScan = true
      const scanPlan = await queryExecutor.explain({
        sessionId: sqliteSessionId,
        sql: "/* lead comment */\nSELECT * FROM products WHERE sku = 'SKU-1';",
      });
      expect(scanPlan.success).toBe(true);
      expect(scanPlan.dialect).toBe('sqlite');
      expect(scanPlan.hasFullTableScan).toBe(true);
      expect(scanPlan.warnings[0]).toContain('Full table scan detected');
      expect(scanPlan.nodes.some((n) => n.isFullScan)).toBe(true);

      // Add index -> SEARCH products USING INDEX -> hasFullTableScan = false
      await queryExecutor.execute({
        sessionId: sqliteSessionId,
        sql: 'CREATE INDEX idx_products_sku ON products(sku);',
      });

      const indexPlan = await queryExecutor.explain({
        sessionId: sqliteSessionId,
        sql: "SELECT * FROM products WHERE sku = 'SKU-1';",
      });
      expect(indexPlan.success).toBe(true);
      expect(indexPlan.hasFullTableScan).toBe(false);
      expect(indexPlan.warnings).toEqual([]);
      expect(indexPlan.nodes.some((n) => !n.isFullScan)).toBe(true);
    });

    it('detects MySQL ALL, Postgres Seq Scan, and MongoDB COLLSCAN', async () => {
      createMockSession(connectionManager, 'mysql-exp', 'mysql', async () => ({
        rows: [{ id: 1, select_type: 'SIMPLE', table: 'users', type: 'ALL', rows: 1200, Extra: 'Using where' }],
        fields: [],
      }));
      const mysqlRes = await queryExecutor.explain({ sessionId: 'mysql-exp', sql: 'SELECT * FROM users' });
      expect(mysqlRes.success).toBe(true);
      expect(mysqlRes.hasFullTableScan).toBe(true);
      expect(mysqlRes.nodes[0].target).toBe('users');

      createMockSession(connectionManager, 'pg-exp', 'postgres', async () => ({
        rows: [{ 'QUERY PLAN': 'Seq Scan on orders  (cost=0.00..22.50 rows=1250 width=64)' }],
        fields: [],
      }));
      const pgRes = await queryExecutor.explain({ sessionId: 'pg-exp', sql: 'SELECT * FROM orders' });
      expect(pgRes.success).toBe(true);
      expect(pgRes.hasFullTableScan).toBe(true);
      expect(pgRes.nodes[0].cost).toBe(22.5);
      expect(pgRes.nodes[0].rows).toBe(1250);

      createMockSession(connectionManager, 'mongo-exp', 'mongodb', async () => ({
        rows: [
          {
            queryPlanner: {
              namespace: 'app.users',
              winningPlan: { stage: 'COLLSCAN', filter: { email: { $eq: 'a@b.com' } } },
            },
          },
        ],
        fields: [],
      }));
      const mongoRes = await queryExecutor.explain({
        sessionId: 'mongo-exp',
        sql: 'db.users.find({"email": "a@b.com"})',
      });
      expect(mongoRes.success).toBe(true);
      expect(mongoRes.hasFullTableScan).toBe(true);
      expect(mongoRes.nodes[0].operation).toBe('COLLSCAN');
    });

    it('rejects invalid sessionId and DDL statements in explain()', async () => {
      const invalidSess = await queryExecutor.explain({ sessionId: 'missing', sql: 'SELECT 1' });
      expect(invalidSess.success).toBe(false);
      expect(invalidSess.error).toContain('Session not found');

      const ddlGuard = await queryExecutor.explain({
        sessionId: sqliteSessionId,
        sql: 'DROP TABLE users;',
      });
      expect(ddlGuard.success).toBe(false);
      expect(ddlGuard.error).toContain('only supports DML/query');
    });
  });

  // ==========================================================================
  // 7. Open / Save .sql File
  // ==========================================================================
  describe('7. QueryExecutor Open & Save .sql File', () => {
    it('saves .sql file headlessly (creating parent dirs) and opens it while stripping UTF-8 BOM', async () => {
      const targetPath = path.join(tempDir, 'nested', 'scripts', 'test.sql');
      const saveRes = await queryExecutor.saveSqlFile({
        filePath: targetPath,
        content: 'SELECT * FROM users;',
      });
      expect(saveRes.success).toBe(true);
      expect(saveRes.filePath).toBe(targetPath);
      expect(saveRes.fileSizeBytes).toBe(Buffer.byteLength('SELECT * FROM users;', 'utf8'));

      // Prepend UTF-8 BOM to verify openSqlFile strips it
      fs.writeFileSync(targetPath, '\uFEFFSELECT * FROM users;', 'utf8');

      const openRes = await queryExecutor.openSqlFile(targetPath);
      expect(openRes.success).toBe(true);
      expect(openRes.filePath).toBe(targetPath);
      expect(openRes.content).toBe('SELECT * FROM users;');
    });

    it('uses Electron dialog when filePath is omitted and handles cancellation', async () => {
      const dialogPath = path.join(tempDir, 'dialog-query.sql');

      vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({
        canceled: false,
        filePath: dialogPath,
      } as any);

      const saveRes = await queryExecutor.saveSqlFile({
        content: 'SELECT 42;',
        defaultFileName: 'my-query.sql',
      });
      expect(saveRes.success).toBe(true);
      expect(saveRes.filePath).toBe(dialogPath);
      expect(fs.readFileSync(dialogPath, 'utf8')).toBe('SELECT 42;');

      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
        canceled: true,
        filePaths: [],
      } as any);

      const cancelOpen = await queryExecutor.openSqlFile();
      expect(cancelOpen.success).toBe(false);
      expect(cancelOpen.cancelled).toBe(true);
    });
  });
});
