// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import {
  SqlDumpService,
} from '../../src/main/services/dump/sql-dump-service';
import {
  SqlBatchExecutor,
  createStreamingSqlSplitter,
} from '../../src/main/services/dump/sql-batch-executor';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

describe('Unit: Streaming SQL Dump & Execute Batch Engine (Phase 4 M1-M2)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let tableManager: TableManager;
  let historyLogger: HistoryLogger;
  let dumpService: SqlDumpService;
  let batchExecutor: SqlBatchExecutor;
  let sourceSessionId: string;
  let targetSessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-dump-test-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    tableManager = new TableManager(connectionManager, historyLogger);
    dumpService = new SqlDumpService(connectionManager, tableManager, historyLogger);
    batchExecutor = new SqlBatchExecutor(connectionManager, historyLogger);

    await connectionManager.profileStore.saveProfile({
      id: 'src-sqlite',
      name: 'Source SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    await connectionManager.profileStore.saveProfile({
      id: 'dst-sqlite',
      name: 'Target SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    });

    sourceSessionId = (await connectionManager.connect('src-sqlite')).sessionId;
    targetSessionId = (await connectionManager.connect('dst-sqlite')).sessionId;

    const srcSess = connectionManager.getSession(sourceSessionId)!;
    await srcSess.adapter.query(
      'CREATE TABLE departments (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);'
    );
    await srcSess.adapter.query(
      'CREATE TABLE employees (id INTEGER PRIMARY KEY AUTOINCREMENT, dept_id INTEGER, full_name TEXT, note TEXT, FOREIGN KEY (dept_id) REFERENCES departments(id));'
    );
    await srcSess.adapter.query("INSERT INTO departments (name) VALUES ('Engineering'), ('ฝ่ายไอที');");
    await srcSess.adapter.query(
      "INSERT INTO employees (dept_id, full_name, note) VALUES (1, 'Alice', 'semi;colon test'), (2, 'สมชาย', 'line1\n-- not comment');"
    );
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  // ==========================================================================
  // 1. Streaming SQL Statement Splitter
  // ==========================================================================
  describe('1. createStreamingSqlSplitter chunk-boundary safety', () => {
    it('splits SQL accurately even when chunks split tokens (--, /* */, escaped quotes) mid-boundary', async () => {
      const sql = [
        "INSERT INTO t VALUES ('hello; -- inside string', 'it''s; ok');",
        '/* block ; comment /* nested-text ; */',
        "SELECT 42 AS num; -- trailing line comment ; ignored\nSELECT 'ไทย;Unicode';",
      ].join('\n');

      const emitted: string[] = [];
      const splitter = createStreamingSqlSplitter((stmt) => {
        emitted.push(stmt);
      });

      // Stream 3 characters at a time to aggressively stress boundary splits
      for (let i = 0; i < sql.length; i += 3) {
        await splitter.feed(sql.slice(i, i + 3));
      }
      await splitter.flush();

      expect(emitted).toHaveLength(3);
      expect(emitted[0]).toContain("'hello; -- inside string'");
      expect(emitted[0]).toContain("'it''s; ok'");
      expect(emitted[1]).toContain('SELECT 42 AS num');
      expect(emitted[2]).toContain("SELECT 'ไทย;Unicode'");
    });
  });

  // ==========================================================================
  // 2. SqlDumpService (Structure Only, Structure + Data, Job Control)
  // ==========================================================================
  describe('2. SqlDumpService', () => {
    it('dumps structure_only without INSERT statements and includes DROP TABLE / FK toggle', async () => {
      const outPath = path.join(tempDir, 'schema_only.sql');
      const res = await dumpService.dumpSql({
        sessionId: sourceSessionId,
        mode: 'structure_only',
        filePath: outPath,
        includeDropTable: true,
        disableForeignKeyChecks: true,
      });

      expect(res.success).toBe(true);
      expect(res.tableCount).toBe(2);
      expect(res.rowCount).toBe(0);

      const dumpText = fs.readFileSync(outPath, 'utf8');
      expect(dumpText).toContain('PRAGMA foreign_keys = OFF;');
      expect(dumpText).toContain('DROP TABLE IF EXISTS "departments";');
      expect(dumpText).toContain('CREATE TABLE "departments"');
      expect(dumpText).toContain('CREATE TABLE "employees"');
      expect(dumpText).not.toContain('INSERT INTO');
      expect(dumpText).toContain('PRAGMA foreign_keys = ON;');
    });

    it('dumps structure_and_data in batches including Thai Unicode and special characters', async () => {
      const outPath = path.join(tempDir, 'full_dump.sql');
      const progressEvents: number[] = [];

      const res = await dumpService.dumpSql({
        sessionId: sourceSessionId,
        mode: 'structure_and_data',
        filePath: outPath,
        batchSize: 1,
        onProgress: (p) => progressEvents.push(p.transferredRows),
      });

      expect(res.success).toBe(true);
      expect(res.tableCount).toBe(2);
      expect(res.rowCount).toBe(4);
      expect(progressEvents.length).toBeGreaterThan(0);

      const dumpText = fs.readFileSync(outPath, 'utf8');
      expect(dumpText).toContain('INSERT INTO "departments"');
      expect(dumpText).toContain('ฝ่ายไอที');
      expect(dumpText).toContain('สมชาย');
      expect(dumpText).toContain("'semi;colon test'");
    });

    it('supports pause, resume, and cancel job controls', async () => {
      const outPath = path.join(tempDir, 'cancelled_dump.sql');
      const jobId = 'job-cancel-test';

      // rows are streamed, on a connection of the dump's own
      const stream = SQLiteAdapter.prototype.streamQuery;
      const spy = vi.spyOn(SQLiteAdapter.prototype, 'streamQuery').mockImplementation(async function (this: SQLiteAdapter, sql, onBatch, options) {
        dumpService.controlJob(jobId, 'pause');
        setTimeout(() => dumpService.controlJob(jobId, 'cancel'), 15);
        return stream.call(this, sql, onBatch, options);
      });

      const res = await dumpService.dumpSql({
        jobId,
        sessionId: sourceSessionId,
        mode: 'structure_and_data',
        filePath: outPath,
        batchSize: 1,
      });

      expect(res.success).toBe(false);
      expect(res.cancelled).toBe(true);
      spy.mockRestore();
    });
  });

  // ==========================================================================
  // 3. SqlBatchExecutor & Round-Trip Restoration
  // ==========================================================================
  describe('3. SqlBatchExecutor & Full Dump -> Execute Round-Trip', () => {
    it('executes dumped .sql file into a second SQLite database with 100% schema & row parity', async () => {
      const dumpPath = path.join(tempDir, 'roundtrip.sql');
      const dumpRes = await dumpService.dumpSql({
        sessionId: sourceSessionId,
        mode: 'structure_and_data',
        filePath: dumpPath,
        batchSize: 2,
      });
      expect(dumpRes.success).toBe(true);

      const execRes = await batchExecutor.executeSqlFile({
        sessionId: targetSessionId,
        filePath: dumpPath,
        useTransaction: true,
        continueOnError: false,
      });

      expect(execRes.success).toBe(true);
      expect(execRes.failedStatements).toBe(0);

      const dstSess = connectionManager.getSession(targetSessionId)!;
      const depts = await dstSess.adapter.query<any>('SELECT name FROM departments ORDER BY id;');
      const emps = await dstSess.adapter.query<any>(
        'SELECT full_name, note FROM employees ORDER BY id;'
      );

      expect(depts.rows).toEqual([{ name: 'Engineering' }, { name: 'ฝ่ายไอที' }]);
      expect(emps.rows).toEqual([
        { full_name: 'Alice', note: 'semi;colon test' },
        { full_name: 'สมชาย', note: 'line1\n-- not comment' },
      ]);
    });

    it('rolls back entire transaction when useTransaction=true and continueOnError=false', async () => {
      const sqlFile = path.join(tempDir, 'rollback_test.sql');
      fs.writeFileSync(
        sqlFile,
        [
          'CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);',
          "INSERT INTO items (id, label) VALUES (1, 'first');",
          'INSERT INTO non_existent_table VALUES (99);',
        ].join('\n'),
        'utf8'
      );

      const execRes = await batchExecutor.executeSqlFile({
        sessionId: targetSessionId,
        filePath: sqlFile,
        useTransaction: true,
        continueOnError: false,
      });

      expect(execRes.success).toBe(false);
      expect(execRes.failedStatements).toBe(1);
      expect(execRes.executedStatements).toBe(3);

      const dstSess = connectionManager.getSession(targetSessionId)!;
      await expect(dstSess.adapter.query('SELECT * FROM items;')).rejects.toThrow();
    });

    it('continues executing remaining statements when continueOnError=true', async () => {
      const sqlFile = path.join(tempDir, 'continue_test.sql');
      fs.writeFileSync(
        sqlFile,
        [
          'CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT);',
          'INSERT INTO broken_table VALUES (1);',
          "INSERT INTO logs (id, msg) VALUES (1, 'survived');",
        ].join('\n'),
        'utf8'
      );

      const execRes = await batchExecutor.executeSqlFile({
        sessionId: targetSessionId,
        filePath: sqlFile,
        useTransaction: false,
        continueOnError: true,
      });

      expect(execRes.success).toBe(false);
      expect(execRes.executedStatements).toBe(3);
      expect(execRes.succeededStatements).toBe(2);
      expect(execRes.failedStatements).toBe(1);

      const dstSess = connectionManager.getSession(targetSessionId)!;
      const rows = await dstSess.adapter.query<any>('SELECT msg FROM logs;');
      expect(rows.rows).toEqual([{ msg: 'survived' }]);
    });
  });
});
