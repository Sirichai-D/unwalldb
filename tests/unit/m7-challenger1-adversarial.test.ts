// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Adversarial Challenger: Quick Table Operations Suite', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_challenger_logs');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sqliteSessionId: string;

  beforeEach(async () => {
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    tableManager = new TableManager(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'sqlite-adv-prof',
      name: 'SQLite Challenger Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sqliteSessionId = connResult.sessionId;
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. SQL Injection & Identifier Escaping
  // =========================================================================
  describe('Dimension 1: SQL Injection & Identifier Escaping', () => {
    it('attempts to duplicate Unicode table names (e.g. Thai ตารางทดสอบ)', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;

      // Unicode table (Thai)
      await session.adapter.query(`CREATE TABLE "ตารางทดสอบ" (id INTEGER PRIMARY KEY, "ชื่อ" TEXT);`);
      await session.adapter.query(`INSERT INTO "ตารางทดสอบ" (id, "ชื่อ") VALUES (1, 'ทดสอบข้อมูล');`);

      const resUnicode = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'ตารางทดสอบ',
        targetTable: 'ตารางสำเนา',
        mode: 'structure_and_data',
      });

      // EMPIRICAL VERIFICATION: This reveals whether the SQLite DDL regex handles Unicode table names
      expect(resUnicode.success, `Duplicate Unicode table error: ${resUnicode.error}`).toBe(true);
    });

    it('attempts to duplicate table names containing spaces', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query(`CREATE TABLE "table with spaces" (id INTEGER PRIMARY KEY, note TEXT);`);
      await session.adapter.query(`INSERT INTO "table with spaces" (id, note) VALUES (1, 'space text');`);

      const resSpace = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'table with spaces',
        targetTable: 'target space table',
        mode: 'structure_and_data',
      });

      expect(resSpace.success, `Duplicate table with spaces error: ${resSpace.error}`).toBe(true);
    });

    it('attempts to duplicate table names containing hyphens', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query(`CREATE TABLE "user-data-tbl" (id INTEGER PRIMARY KEY);`);

      const resDash = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'user-data-tbl',
        targetTable: 'user-data-backup',
        mode: 'structure_only',
      });

      expect(resDash.success, `Duplicate table with dash error: ${resDash.error}`).toBe(true);
    });

    it('neutralizes malicious SQL injection strings in table names without executing payload', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query(`CREATE TABLE canary (id INT);`);
      await session.adapter.query(`INSERT INTO canary (id) VALUES (42);`);

      await session.adapter.query(`CREATE TABLE victim (id INT);`);

      // Attempt injection via targetTable
      const injectionTarget = 'victim_clone"; DROP TABLE canary; --';
      const res = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'victim',
        targetTable: injectionTarget,
        mode: 'structure_only',
      });
      expect(res.success).toBe(true);

      // Target table should be quoted safely as "victim_clone""; DROP TABLE canary; --"
      // If properly quoted, canary table MUST STILL EXIST!
      const canaryCheck = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM canary;');
      expect(canaryCheck.rows[0].c).toBe(1);

      // The cloned table exists with escaped name
      const injectedTblCheck = await session.adapter.query<any>(
        `SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name = ?;`,
        [injectionTarget]
      );
      expect(injectedTblCheck.rows[0].c).toBe(1);
    });

    it('neutralizes SQL injection in Truncate Table', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query(`CREATE TABLE canary_trunc (id INT);`);
      await session.adapter.query(`INSERT INTO canary_trunc (id) VALUES (99);`);

      const maliciousName = 'victim"; DROP TABLE canary_trunc; --';
      await session.adapter.query(`CREATE TABLE "${maliciousName.replace(/"/g, '""')}" (id INT);`);

      const res = await tableManager.truncateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: maliciousName,
      });

      expect(res.success).toBe(true);

      // Verify canary still exists
      const canaryCheck = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM canary_trunc;');
      expect(canaryCheck.rows[0].c).toBe(1);
    });

    it('neutralizes SQL injection and Unicode in Table Maintenance', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query(`CREATE TABLE "ตาราง_maintenance" (id INT);`);

      const resUnicode = await tableManager.maintainTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'ตาราง_maintenance',
        operation: 'ANALYZE',
      });
      expect(resUnicode.success).toBe(true);
      expect(resUnicode.resultRows[0].status).toBe('OK');

      const injectionTbl = 'canary"; DROP TABLE "ตาราง_maintenance"; --';
      const resInj = await tableManager.maintainTable({
        sessionId: sqliteSessionId,
        database: '',
        table: injectionTbl,
        operation: 'ANALYZE',
      });
      expect(resInj).toBeDefined();
      // Should not drop table
      const tblCheck = await session.adapter.query<any>(
        `SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name = 'ตาราง_maintenance';`
      );
      expect(tblCheck.rows[0].c).toBe(1);
    });
  });

  // =========================================================================
  // 2. Duplicate Table Stress: Complex Schemas, Indexes, Constraints
  // =========================================================================
  describe('Dimension 2: Duplicate Table Stress (Complex Schemas)', () => {
    it('duplicates complex table with composite PK, check constraints, default values, and indexes', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;

      await session.adapter.query(`
        CREATE TABLE complex_master (
          tenant_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          email TEXT NOT NULL,
          age INTEGER CHECK (age >= 0 AND age <= 150),
          role TEXT DEFAULT 'standard',
          data_payload TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tenant_id, user_id)
        );
      `);

      await session.adapter.query(`CREATE UNIQUE INDEX idx_complex_email ON complex_master (email);`);
      await session.adapter.query(`CREATE INDEX idx_complex_role_age ON complex_master (role, age);`);

      // Seed 10 rows
      for (let i = 1; i <= 10; i++) {
        await session.adapter.query(`
          INSERT INTO complex_master (tenant_id, user_id, email, age, role, data_payload)
          VALUES (1, ${i}, 'user${i}@unwalldb.com', ${20 + i}, ${i % 2 === 0 ? "'admin'" : "'standard'"}, 'payload_${i}');
        `);
      }

      // Test Structure Only
      const resStruct = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'complex_master',
        targetTable: 'complex_struct_clone',
        mode: 'structure_only',
      });
      expect(resStruct.success, `Structure duplicate failed: ${resStruct.error}`).toBe(true);
      expect(resStruct.affectedRows).toBe(0);

      // Verify row count is 0
      const countStruct = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM complex_struct_clone;');
      expect(countStruct.rows[0].c).toBe(0);

      // Verify CHECK constraint is active in clone: age > 150 should throw
      await expect(
        session.adapter.query(`INSERT INTO complex_struct_clone (tenant_id, user_id, email, age) VALUES (1, 999, 'bad@age.com', 999);`)
      ).rejects.toThrow();

      // Verify composite PK constraint is active in clone: duplicate (tenant_id, user_id) should throw
      await session.adapter.query(`INSERT INTO complex_struct_clone (tenant_id, user_id, email, age) VALUES (1, 1, 'ok@ok.com', 25);`);
      await expect(
        session.adapter.query(`INSERT INTO complex_struct_clone (tenant_id, user_id, email, age) VALUES (1, 1, 'dup@ok.com', 30);`)
      ).rejects.toThrow();

      // Verify indexes were cloned
      const idxList = await session.adapter.query<any>(
        `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = 'complex_struct_clone';`
      );
      const indexNames = idxList.rows.map((r: any) => r.name);
      expect(indexNames.some((n: string) => n.includes('idx_complex_email'))).toBe(true);
      expect(indexNames.some((n: string) => n.includes('idx_complex_role_age'))).toBe(true);

      // Test Structure and Data
      const resFull = await tableManager.duplicateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'complex_master',
        targetTable: 'complex_full_clone',
        mode: 'structure_and_data',
      });
      expect(resFull.success).toBe(true);
      expect(resFull.affectedRows).toBe(10);

      const countFull = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM complex_full_clone;');
      expect(countFull.rows[0].c).toBe(10);

      // Compare all records
      const origRows = await session.adapter.query<any>('SELECT * FROM complex_master ORDER BY tenant_id, user_id;');
      const cloneRows = await session.adapter.query<any>('SELECT * FROM complex_full_clone ORDER BY tenant_id, user_id;');
      expect(cloneRows.rows).toEqual(origRows.rows);
    });

    it('duplicates PostgreSQL syntax accurately with mock adapter', async () => {
      let executedSql = '';
      const mockSession = {
        profile: { dialect: 'postgres' as const, database: 'pgtest' },
        adapter: {
          disconnect: vi.fn(),
          query: vi.fn().mockImplementation(async (sql: string) => {
            executedSql = sql;
            return { rows: [], affectedRows: 5 };
          }),
        },
      };
      (connectionManager as any).sessions = new Map([['mock-pg-session', mockSession]]);

      const res = await tableManager.duplicateTable({
        sessionId: 'mock-pg-session',
        database: 'pgtest',
        table: 'users',
        targetTable: 'users_pg_clone',
        mode: 'structure_and_data',
      });

      expect(res.success).toBe(true);
      expect(executedSql).toContain('INSERT INTO "users_pg_clone" SELECT * FROM "users";');
      expect(res.sqlExecuted).toContain('CREATE TABLE "users_pg_clone" (LIKE "users" INCLUDING ALL);');
    });

    it('duplicates MySQL syntax accurately with mock adapter', async () => {
      let executedSql = '';
      const mockSession = {
        profile: { dialect: 'mysql' as const, database: 'mydb' },
        adapter: {
          disconnect: vi.fn(),
          query: vi.fn().mockImplementation(async (sql: string) => {
            executedSql = sql;
            return { rows: [], affectedRows: 12 };
          }),
        },
      };
      (connectionManager as any).sessions = new Map([['mock-mysql-session', mockSession]]);

      const res = await tableManager.duplicateTable({
        sessionId: 'mock-mysql-session',
        database: 'mydb',
        table: 'customers',
        targetTable: 'customers_backup',
        mode: 'structure_and_data',
      });

      expect(res.success).toBe(true);
      expect(executedSql).toContain('INSERT INTO `customers_backup` SELECT * FROM `customers`;');
      expect(res.sqlExecuted).toContain('CREATE TABLE `customers_backup` LIKE `customers`;');
    });
  });

  // =========================================================================
  // 3. Truncate Table FK State Restoration
  // =========================================================================
  describe('Dimension 3: Truncate Table FK State Restoration', () => {
    it('always restores PRAGMA foreign_keys to ON in SQLite when truncate succeeds with bypass', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query('PRAGMA foreign_keys = ON;');

      // Create parent and child table
      await session.adapter.query(`
        CREATE TABLE parent_tbl (
          id INTEGER PRIMARY KEY,
          val TEXT
        );
      `);
      await session.adapter.query(`
        CREATE TABLE child_tbl (
          id INTEGER PRIMARY KEY,
          parent_id INTEGER,
          FOREIGN KEY (parent_id) REFERENCES parent_tbl(id)
        );
      `);

      await session.adapter.query(`INSERT INTO parent_tbl (id, val) VALUES (1, 'p1');`);
      await session.adapter.query(`INSERT INTO child_tbl (id, parent_id) VALUES (10, 1);`);

      // Without bypass, deleting parent_tbl MUST fail
      await expect(
        session.adapter.query(`DELETE FROM parent_tbl;`)
      ).rejects.toThrow(/FOREIGN KEY/i);

      // Now truncate with bypassForeignKeyChecks: true
      const res = await tableManager.truncateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'parent_tbl',
        bypassForeignKeyChecks: true,
      });

      expect(res.success).toBe(true);

      // Parent table must now be empty
      const parentCount = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM parent_tbl;');
      expect(parentCount.rows[0].c).toBe(0);

      // Child table remains intact
      const childCount = await session.adapter.query<any>('SELECT COUNT(*) AS c FROM child_tbl;');
      expect(childCount.rows[0].c).toBe(1);

      // CRITICAL CHECK: PRAGMA foreign_keys MUST BE RESTORED TO ON (1)
      const fkCheck = await session.adapter.query<any>('PRAGMA foreign_keys;');
      const fkState = Number(fkCheck.rows[0]?.foreign_keys ?? fkCheck.rows[0]?.['foreign_keys'] ?? 0);
      expect(fkState).toBe(1);

      // Verify FK constraint is active again: inserting invalid foreign key must fail!
      await expect(
        session.adapter.query(`INSERT INTO child_tbl (id, parent_id) VALUES (20, 999);`)
      ).rejects.toThrow(/FOREIGN KEY/i);
    });

    it('always restores PRAGMA foreign_keys to ON even when truncate THROWS an error in SQLite', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      await session.adapter.query('PRAGMA foreign_keys = ON;');

      // Spy on session.adapter.query: let PRAGMA foreign_keys = OFF pass, but throw on DELETE
      const originalQuery = session.adapter.query.bind(session.adapter);
      vi.spyOn(session.adapter, 'query').mockImplementation(async (sql: string, params?: any[]) => {
        if (typeof sql === 'string' && sql.startsWith('DELETE FROM "locked_table"')) {
          throw new Error('Disk I/O error or table is locked!');
        }
        return originalQuery(sql, params);
      });

      const res = await tableManager.truncateTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'locked_table',
        bypassForeignKeyChecks: true,
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain('Disk I/O error or table is locked!');

      // CRITICAL CHECK: PRAGMA foreign_keys MUST STILL BE RESTORED TO ON (1)
      const fkCheck = await originalQuery('PRAGMA foreign_keys;');
      const fkState = Number(fkCheck.rows[0]?.foreign_keys ?? 0);
      expect(fkState).toBe(1);
    });

    it('always restores FOREIGN_KEY_CHECKS to 1 in MySQL even when query throws', async () => {
      const executedCommands: string[] = [];
      const mockSession = {
        profile: { dialect: 'mysql' as const, database: 'mydb' },
        adapter: {
          disconnect: vi.fn(),
          query: vi.fn().mockImplementation(async (sql: string) => {
            executedCommands.push(sql);
            if (sql.startsWith('TRUNCATE TABLE')) {
              throw new Error('Table does not exist or deadlock');
            }
            return { rows: [], affectedRows: 0 };
          }),
        },
      };
      (connectionManager as any).sessions = new Map([['mock-mysql-session', mockSession]]);

      const res = await tableManager.truncateTable({
        sessionId: 'mock-mysql-session',
        database: 'mydb',
        table: 'orders',
        bypassForeignKeyChecks: true,
      });

      expect(res.success).toBe(false);
      expect(executedCommands).toContain('SET FOREIGN_KEY_CHECKS = 0;');
      expect(executedCommands).toContain('SET FOREIGN_KEY_CHECKS = 1;');
      // Verify finally ran after truncate threw
      expect(executedCommands.indexOf('SET FOREIGN_KEY_CHECKS = 1;')).toBeGreaterThan(
        executedCommands.indexOf('SET FOREIGN_KEY_CHECKS = 0;')
      );
    });
  });

  // =========================================================================
  // 4. Maintenance Unsupported Operations
  // =========================================================================
  describe('Dimension 4: Maintenance Unsupported Operations', () => {
    it('gracefully handles unsupported operations for SQLite without crashing', async () => {
      const res = await tableManager.maintainTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'users',
        operation: 'REPAIR',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows.length).toBe(1);
      expect(res.resultRows[0].status).toBe('UNSUPPORTED');
      expect(res.resultRows[0].Msg_type).toBe('warning');
      expect(res.resultRows[0].message).toContain('SQLite does not support REPAIR');
    });

    it('gracefully handles unsupported operations for PostgreSQL (CHECK, OPTIMIZE, REPAIR)', async () => {
      const mockSession = {
        profile: { dialect: 'postgres' as const, database: 'pgdb' },
        adapter: { disconnect: vi.fn(), query: vi.fn() },
      };
      (connectionManager as any).sessions = new Map([['pg-sess', mockSession]]);

      const ops: ('CHECK' | 'OPTIMIZE' | 'REPAIR')[] = ['CHECK', 'OPTIMIZE', 'REPAIR'];
      for (const op of ops) {
        const res = await tableManager.maintainTable({
          sessionId: 'pg-sess',
          database: 'pgdb',
          table: 'items',
          operation: op,
        });

        expect(res.success).toBe(true);
        expect(res.resultRows[0].status).toBe('UNSUPPORTED');
        expect(res.resultRows[0].Table).toBe('pgdb.items');
        expect(res.resultRows[0].Op).toBe(op.toLowerCase());
      }
    });

    it('gracefully handles unsupported operations for MySQL (VACUUM)', async () => {
      const mockSession = {
        profile: { dialect: 'mysql' as const, database: 'mysqldb' },
        adapter: { disconnect: vi.fn(), query: vi.fn() },
      };
      (connectionManager as any).sessions = new Map([['mysql-sess', mockSession]]);

      const res = await tableManager.maintainTable({
        sessionId: 'mysql-sess',
        database: 'mysqldb',
        table: 'logs',
        operation: 'VACUUM',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('UNSUPPORTED');
      expect(res.resultRows[0].Msg_text).toContain('Not supported in MySQL');
    });

    it('gracefully handles unsupported operations for MongoDB (REPAIR, VACUUM)', async () => {
      const mockSession = {
        profile: { dialect: 'mongodb' as const, database: 'testdb' },
        adapter: { disconnect: vi.fn(), query: vi.fn() },
      };
      (connectionManager as any).sessions = new Map([['mongo-sess', mockSession]]);

      const resRepair = await tableManager.maintainTable({
        sessionId: 'mongo-sess',
        database: 'testdb',
        table: 'docs',
        operation: 'REPAIR',
      });
      expect(resRepair.success).toBe(true);
      expect(resRepair.resultRows[0].status).toBe('UNSUPPORTED');

      const resVacuum = await tableManager.maintainTable({
        sessionId: 'mongo-sess',
        database: 'testdb',
        table: 'docs',
        operation: 'VACUUM',
      });
      expect(resVacuum.success).toBe(true);
      expect(resVacuum.resultRows[0].status).toBe('UNSUPPORTED');
    });

    it('gracefully returns error when database query fails during maintenance', async () => {
      const session = connectionManager.getSession(sqliteSessionId)!;
      vi.spyOn(session.adapter, 'query').mockRejectedValueOnce(new Error('Corrupt disk block'));

      const res = await tableManager.maintainTable({
        sessionId: sqliteSessionId,
        database: '',
        table: 'any_tbl',
        operation: 'VACUUM',
      });

      expect(res.success).toBe(false);
      expect(res.resultRows[0].status).toBe('ERROR');
      expect(res.resultRows[0].message).toContain('Corrupt disk block');
    });
  });
});
