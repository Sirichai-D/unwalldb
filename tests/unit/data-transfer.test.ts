// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DataTransferService,
  mapColumnTypeCrossDialect,
  applyObjectNameCase,
  buildSizeBoundedInsertBatches,
} from '../../src/main/services/transfer/data-transfer-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { TableSchema } from '../../src/shared/types/designer';

vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

describe('Unit: Cross-DBMS Data Transfer Engine (Phase 4 M3)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let tableManager: TableManager;
  let historyLogger: HistoryLogger;
  let transferService: DataTransferService;
  let sourceSessionId: string;
  let targetSessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-transfer-test-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    tableManager = new TableManager(connectionManager, historyLogger);
    transferService = new DataTransferService(connectionManager, tableManager, historyLogger);

    await connectionManager.profileStore.saveProfile({
      id: 'xfer-src',
      name: 'Source DB',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    await connectionManager.profileStore.saveProfile({
      id: 'xfer-dst',
      name: 'Target DB',
      dialect: 'sqlite',
      filePath: ':memory:',
    });

    sourceSessionId = (await connectionManager.connect('xfer-src')).sessionId;
    targetSessionId = (await connectionManager.connect('xfer-dst')).sessionId;

    const srcSess = connectionManager.getSession(sourceSessionId)!;
    await srcSess.adapter.query(
      'CREATE TABLE UserAccounts (UserId INTEGER PRIMARY KEY AUTOINCREMENT, UserName TEXT NOT NULL, Balance REAL);'
    );
    await srcSess.adapter.query(
      "INSERT INTO UserAccounts (UserName, Balance) VALUES ('Alice', 100.5), ('สมหญิง', 250.75);"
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

  describe('1. Canonical Type Mapping & Case Conversion', () => {
    it('maps column types across MySQL, PostgreSQL, and SQLite', () => {
      const boolMysql = { name: 'is_active', type: 'TINYINT', length: 1, notNull: true, primaryKey: false };
      expect(mapColumnTypeCrossDialect(boolMysql, 'mysql', 'postgres').type).toBe('BOOLEAN');
      expect(mapColumnTypeCrossDialect(boolMysql, 'mysql', 'sqlite').type).toBe('INTEGER');

      const jsonPg = { name: 'payload', type: 'JSONB', notNull: false, primaryKey: false };
      expect(mapColumnTypeCrossDialect(jsonPg, 'postgres', 'mysql').type).toBe('JSON');
      expect(mapColumnTypeCrossDialect(jsonPg, 'postgres', 'sqlite').type).toBe('TEXT');

      const dtMysql = { name: 'created_at', type: 'DATETIME', notNull: false, primaryKey: false };
      expect(mapColumnTypeCrossDialect(dtMysql, 'mysql', 'postgres').type).toBe('TIMESTAMP');

      const blobPg = { name: 'raw', type: 'BYTEA', notNull: false, primaryKey: false };
      expect(mapColumnTypeCrossDialect(blobPg, 'postgres', 'mysql').type).toBe('BLOB');
      expect(mapColumnTypeCrossDialect(blobPg, 'postgres', 'sqlite').type).toBe('BLOB');
    });

    it('applies object identifier case conversions', () => {
      expect(applyObjectNameCase('UserAccounts', 'keep')).toBe('UserAccounts');
      expect(applyObjectNameCase('UserAccounts', 'lower')).toBe('useraccounts');
      expect(applyObjectNameCase('UserAccounts', 'upper')).toBe('USERACCOUNTS');
    });
  });

  describe('2. Size-Bounded Extended Insert Batching', () => {
    it('splits multi-tuple extended INSERT statements before exceeding maxStatementSizeKb', () => {
      const rows = Array.from({ length: 12 }, (_, idx) => ({
        id: idx + 1,
        payload: 'A'.repeat(250),
      }));

      const statements = buildSizeBoundedInsertBatches({
        tableName: 'big_rows',
        dialect: 'mysql',
        columns: ['id', 'payload'],
        rows,
        completeInsert: true,
        useExtendedInsert: true,
        maxStatementSizeKb: 1, // ~1024 bytes ceiling
        batchSize: 500,
      });

      expect(statements.length).toBeGreaterThanOrEqual(3);
      for (const stmt of statements) {
        expect(Buffer.byteLength(stmt, 'utf8')).toBeLessThanOrEqual(1024);
        expect(stmt).toContain('INSERT INTO `big_rows` (`id`, `payload`) VALUES');
      }
    });

    it('emits single-row INSERT without column list when useExtendedInsert=false and completeInsert=false', () => {
      const statements = buildSizeBoundedInsertBatches({
        tableName: 'items',
        dialect: 'sqlite',
        columns: ['id', 'name'],
        rows: [
          { id: 1, name: 'One' },
          { id: 2, name: 'Two' },
        ],
        completeInsert: false,
        useExtendedInsert: false,
        maxStatementSizeKb: 64,
      });

      expect(statements).toEqual([
        `INSERT INTO "items" VALUES (1, 'One');`,
        `INSERT INTO "items" VALUES (2, 'Two');`,
      ]);
    });
  });

  describe('3. End-to-End Transfer Service', () => {
    it('transfers schema and rows to another connection with identifier lowercasing', async () => {
      const res = await transferService.transferData({
        sourceSessionId,
        targetType: 'connection',
        targetSessionId,
        convertObjectNameCase: 'lower',
        dropTargetTable: true,
        createTables: true,
        copyRecords: true,
        useExtendedInsert: true,
        maxStatementSizeKb: 64,
      });

      expect(res.success).toBe(true);
      expect(res.tablesTransferred).toBe(1);
      expect(res.rowsTransferred).toBe(2);

      const dstSess = connectionManager.getSession(targetSessionId)!;
      const dstRows = await dstSess.adapter.query<any>(
        'SELECT userid, username, balance FROM useraccounts ORDER BY userid;'
      );
      expect(dstRows.rows).toEqual([
        { userid: 1, username: 'Alice', balance: 100.5 },
        { userid: 2, username: 'สมหญิง', balance: 250.75 },
      ]);
    });

    it('exports transfer script to a target .sql file when targetType="file"', async () => {
      const outSql = path.join(tempDir, 'transfer_out.sql');
      const res = await transferService.transferData({
        sourceSessionId,
        targetType: 'file',
        targetFilePath: outSql,
        convertObjectNameCase: 'upper',
        useTransaction: true,
      });

      expect(res.success).toBe(true);
      expect(res.targetFilePath).toBe(outSql);
      expect(res.rowsTransferred).toBe(2);

      const content = fs.readFileSync(outSql, 'utf8');
      expect(content).toContain('DROP TABLE IF EXISTS "USERACCOUNTS";');
      expect(content).toContain('CREATE TABLE "USERACCOUNTS"');
      expect(content).toContain('INSERT INTO "USERACCOUNTS" ("USERID", "USERNAME", "BALANCE") VALUES');
      expect(content).toContain('สมหญิง');
      expect(content).toContain('COMMIT;');
    });
  });

  describe('4. ENUM/SET Mapping & Wide MySQL Schema DDL', () => {
    it('preserves multi-value ENUM on mysql->mysql and maps ENUM to VARCHAR(255)/TEXT cross-dialect', () => {
      const enumCol = {
        name: 'status',
        type: 'ENUM',
        length: "'active','split','cancelled'",
        notNull: true,
        primaryKey: false,
        autoIncrement: false,
      };

      const mysqlSame = mapColumnTypeCrossDialect(enumCol, 'mysql', 'mysql');
      expect(mysqlSame.type).toBe('ENUM');
      expect(mysqlSame.length).toBe("'active','split','cancelled'");

      const pgMapped = mapColumnTypeCrossDialect(enumCol, 'mysql', 'postgres');
      expect(pgMapped.type).toBe('VARCHAR');
      expect(pgMapped.length).toBe(255);

      const sqliteMapped = mapColumnTypeCrossDialect(enumCol, 'mysql', 'sqlite');
      expect(sqliteMapped.type).toBe('TEXT');
      expect(sqliteMapped.length).toBeUndefined();
    });

    it('generates valid MySQL DDL for a wide >20,000-char schema by promoting oversized VARCHAR columns to TEXT', () => {
      const wideCols = [
        {
          name: 'id',
          type: 'INT',
          notNull: true,
          primaryKey: true,
          autoIncrement: true,
        },
        ...Array.from({ length: 12 }, (_, idx) => ({
          name: `wide_col_${idx + 1}`,
          type: 'VARCHAR',
          length: 4000,
          notNull: false,
          primaryKey: false,
          autoIncrement: false,
          defaultValue: '',
        })),
      ];

      const wideSchema: TableSchema = {
        database: 'sample_db',
        tableName: 'wide_table_234',
        columns: wideCols,
        indexes: [],
        foreignKeys: [],
        charset: 'utf8mb4',
      };

      const ddl = generateTableDDLDiff('mysql', null, wideSchema);
      expect(ddl.sql).toContain('CREATE TABLE `wide_table_234`');
      expect(ddl.sql).toContain('TEXT');
    });
  });

  describe('5. Live Progress, Operation Logs & MySQL SHOW CREATE TABLE', () => {
    it('emits live DataTransferProgress events, returns logs, and persists logFilePath', async () => {
      const events: any[] = [];
      const logPath = path.join(tempDir, 'logs', 'transfer-op.log');

      const res = await transferService.transferData({
        sourceSessionId,
        targetType: 'connection',
        targetSessionId,
        logFilePath: logPath,
        onProgress: (p) => events.push(p),
      });

      expect(res.success).toBe(true);
      expect(res.logs && res.logs.length).toBeGreaterThan(0);
      expect(res.logFilePath).toBeDefined();
      expect(path.basename(res.logFilePath!)).toMatch(/^transfer-op_\d{4}-\d{2}-\d{2}_\d{6}\.log$/);
      expect(fs.existsSync(res.logFilePath!)).toBe(true);
      const diskLog = fs.readFileSync(res.logFilePath!, 'utf8');
      expect(diskLog).toContain('Starting transfer');
      expect(diskLog).toContain('Finished UserAccounts (2 row(s))');
      expect(diskLog).toMatch(/Transfer completed:.*\(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\)/);
      expect(res.logs!.some((l) => /copied \d+/.test(l))).toBe(false);

      const phases = events.map((e) => e.phase);
      expect(phases).toContain('starting');
      expect(phases).toContain('table_ddl');
      expect(phases).toContain('copying_rows');
      expect(events.some((e) => e.phase === 'copying_rows' && e.transferredRows > 0)).toBe(true);
      expect(phases[phases.length - 1]).toBe('completed');
      expect(events[events.length - 1].percent).toBe(100);
    });

    it('uses SHOW CREATE TABLE directly for MySQL -> MySQL when convertObjectNameCase is keep', async () => {
      const executedTargetSql: string[] = [];
      const showCreateSql =
        "CREATE TABLE `orders` (`id` int NOT NULL AUTO_INCREMENT, `status` enum('active','split') NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3";

      const srcAdapter: any = {
        dialect: 'mysql',
        query: vi.fn(async (sql: string) => {
          if (sql.startsWith('SHOW FULL TABLES')) return { rows: [{ Tables_in_src: 'orders' }] };
          if (sql.startsWith('SHOW CREATE TABLE')) return { rows: [{ Table: 'orders', 'Create Table': showCreateSql }] };
          if (sql.startsWith('SELECT COUNT(*)')) return { rows: [{ cnt: 1 }] };
          return { rows: [] };
        }),
        streamQuery: vi.fn(async (_sql: string, onBatch: (rows: any[], columns: string[]) => unknown) => {
          await onBatch([{ id: 1, status: 'active' }], ['id', 'status']);
        }),
      };
      const dstAdapter: any = {
        dialect: 'mysql',
        query: vi.fn(async (sql: string) => {
          executedTargetSql.push(sql);
          return { rows: [] };
        }),
      };

      const spyGetSession = vi.spyOn(connectionManager, 'getSession').mockImplementation((sid: string) => {
        if (sid === 'mock-mysql-src') {
          return {
            id: sid,
            profileId: sid,
            profile: { id: sid, name: 'MySQL Src', dialect: 'mysql', host: 'localhost', database: 'src_db' },
            adapter: srcAdapter,
            serverInfo: { dialect: 'mysql', version: '8.0' },
            databases: ['src_db'],
          };
        }
        if (sid === 'mock-mysql-dst') {
          return {
            id: sid,
            profileId: sid,
            profile: { id: sid, name: 'MySQL Dst', dialect: 'mysql', host: 'localhost', database: 'dst_db' },
            adapter: dstAdapter,
            serverInfo: { dialect: 'mysql', version: '8.0' },
            databases: ['dst_db'],
          };
        }
        return undefined;
      });

      const spySchema = vi.spyOn(tableManager, 'getTableSchema').mockResolvedValue({
        database: 'src_db',
        tableName: 'orders',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true, autoIncrement: true },
          { name: 'status', type: 'ENUM', length: "'active','split'", notNull: true, primaryKey: false, autoIncrement: false },
        ],
        indexes: [],
        foreignKeys: [],
      });

      try {
        const res = await transferService.transferData({
          sourceSessionId: 'mock-mysql-src',
          sourceDatabase: 'src_db',
          targetType: 'connection',
          targetSessionId: 'mock-mysql-dst',
          targetDatabase: 'dst_db',
          tables: ['orders'],
          convertObjectNameCase: 'keep',
          dropTargetTable: true,
          createTables: true,
          copyRecords: true,
        });

        expect(res.success).toBe(true);
        expect(executedTargetSql.some((s) => s.includes(showCreateSql))).toBe(true);
        expect(res.logs?.some((l) => l.includes('SHOW CREATE TABLE'))).toBe(true);
      } finally {
        spyGetSession.mockRestore();
        spySchema.mockRestore();
      }
    });
  });
});
