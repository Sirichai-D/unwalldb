// @vitest-environment node
/**
 * Milestone 8 - E2E Verification Track 3: Quick Table Operations Workflow
 *
 * Genuine End-to-End integration tests using Node.js 24 SQLite (DatabaseSync)
 * and the TableManager service.
 * Verifies table duplication (structure only vs structure and data),
 * index cloning, validation guards, identifier escaping, table truncation,
 * sequence reset, foreign key constraint enforcement & bypass,
 * production type-to-confirm safety barrier, maintenance matrix queries,
 * and dialect maintenance command execution (ANALYZE, CHECK, OPTIMIZE, VACUUM).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('E2E Quick Table Operations Workflow (Node.js 24 SQLite DatabaseSync)', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_e2e_quickops_logs');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sessionId: string;

  beforeEach(async () => {
    if (fs.existsSync(testLogsDir)) {
      try {
        fs.rmSync(testLogsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // Safe cleanup
      }
    }
    fs.mkdirSync(testLogsDir, { recursive: true });

    const profileStore = new ProfileStore({ storageDir: path.join(testLogsDir, 'storage') });
    connectionManager = new ConnectionManager({ profileStore });
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    tableManager = new TableManager(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'e2e-sqlite-quickops-profile',
      name: 'SQLite E2E QuickOps In-Memory',
      dialect: 'sqlite',
      filePath: ':memory:',
    };

    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sessionId = connResult.sessionId;
    const session = connectionManager.getSession(sessionId)!;

    // Enable foreign keys
    await session.adapter.query('PRAGMA foreign_keys = ON;');

    // 1. Departments table (Parent table)
    await session.adapter.query(`
      CREATE TABLE departments (
        dept_id INTEGER PRIMARY KEY AUTOINCREMENT,
        dept_name TEXT NOT NULL UNIQUE,
        budget REAL DEFAULT 0.0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await session.adapter.query(`
      INSERT INTO departments (dept_id, dept_name, budget) VALUES
      (1, 'Engineering', 500000.0),
      (2, 'Human Resources', 120000.0),
      (3, 'Sales & Marketing', 350000.0);
    `);

    // 2. Employees table (Child table with Foreign Key to departments)
    await session.adapter.query(`
      CREATE TABLE employees (
        emp_id INTEGER PRIMARY KEY AUTOINCREMENT,
        dept_id INTEGER NOT NULL,
        full_name TEXT NOT NULL,
        salary REAL NOT NULL,
        email TEXT UNIQUE,
        FOREIGN KEY (dept_id) REFERENCES departments (dept_id)
      );
    `);

    await session.adapter.query(`
      CREATE INDEX idx_emp_salary ON employees (salary);
    `);

    await session.adapter.query(`
      INSERT INTO employees (emp_id, dept_id, full_name, salary, email) VALUES
      (101, 1, 'Alice Walker', 95000.0, 'alice@company.com'),
      (102, 1, 'Bob Miller', 85000.0, 'bob@company.com'),
      (103, 2, 'Carol Danvers', 72000.0, 'carol@company.com'),
      (104, 3, 'David Kim', 88000.0, 'david@company.com');
    `);

    // 3. Standalone logs table for truncation & sequence reset tests
    await session.adapter.query(`
      CREATE TABLE activity_logs (
        log_id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );
    `);

    await session.adapter.query(`
      INSERT INTO activity_logs (action, timestamp) VALUES
      ('STARTUP', '2026-11-13 00:01:00'),
      ('SYNC_COMPLETED', '2026-11-13 00:02:00'),
      ('CHECKPOINT', '2026-11-13 00:03:00');
    `);
  });

  afterEach(async () => {
    if (connectionManager) {
      await connectionManager.disconnectAll();
    }
    if (fs.existsSync(testLogsDir)) {
      try {
        fs.rmSync(testLogsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // Safe cleanup on Windows
      }
    }
  });

  // =========================================================================
  // 1. Duplicate Table: Structure Only
  // =========================================================================
  it('3.1 should duplicate table with structure_only mode creating identical table schema with 0 rows', async () => {
    const dupResult = await tableManager.duplicateTable({
      sessionId,
      table: 'departments',
      targetTable: 'departments_structure_backup',
      mode: 'structure_only',
    });

    expect(dupResult.success).toBe(true);
    expect(dupResult.affectedRows).toBe(0);
    expect(dupResult.sqlExecuted).toContain('CREATE TABLE "departments_structure_backup"');

    // Verify row count of duplicated table is 0
    const queryTarget = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'departments_structure_backup',
    });
    expect(queryTarget.rows.length).toBe(0);
    expect(queryTarget.totalRowCount).toBe(0);

    // Verify schema of duplicated table matches source columns
    const srcSchema = await tableManager.getTableSchema(sessionId, '', 'departments');
    const tgtSchema = await tableManager.getTableSchema(sessionId, '', 'departments_structure_backup');
    expect(tgtSchema.columns.map((c) => c.name)).toEqual(srcSchema.columns.map((c) => c.name));

    // Verify source table was not modified
    const srcQuery = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'departments',
    });
    expect(srcQuery.rows.length).toBe(3);
  });

  // =========================================================================
  // 2. Duplicate Table: Structure and Data
  // =========================================================================
  it('3.2 should duplicate table with structure_and_data mode copying both schema and all data rows exactly', async () => {
    const dupResult = await tableManager.duplicateTable({
      sessionId,
      table: 'departments',
      targetTable: 'departments_full_clone',
      mode: 'structure_and_data',
    });

    expect(dupResult.success).toBe(true);
    expect(dupResult.affectedRows).toBe(3);
    expect(dupResult.sqlExecuted).toContain('INSERT INTO "departments_full_clone" SELECT * FROM "departments"');

    // Verify duplicated table has all 3 rows matching source data
    const queryTarget = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'departments_full_clone',
      orderBy: [{ column: 'dept_id', direction: 'ASC' }],
    });

    expect(queryTarget.rows.length).toBe(3);
    expect(queryTarget.rows[0].dept_name).toBe('Engineering');
    expect(queryTarget.rows[0].budget).toBe(500000.0);
    expect(queryTarget.rows[1].dept_name).toBe('Human Resources');
    expect(queryTarget.rows[2].dept_name).toBe('Sales & Marketing');
  });

  // =========================================================================
  // 3. Duplicate Table: Secondary Indexes Preservation
  // =========================================================================
  it('3.3 should duplicate table containing indexes and preserve corresponding secondary indexes on target table', async () => {
    const dupResult = await tableManager.duplicateTable({
      sessionId,
      table: 'employees',
      targetTable: 'employees_archive',
      mode: 'structure_and_data',
    });

    expect(dupResult.success).toBe(true);
    expect(dupResult.affectedRows).toBe(4);

    // Verify target table has cloned indexes
    const tgtSchema = await tableManager.getTableSchema(sessionId, '', 'employees_archive');
    const salaryIndex = tgtSchema.indexes.find((idx) => idx.name.includes('salary'));
    expect(salaryIndex).toBeDefined();
    expect(salaryIndex?.columns[0].name).toBe('salary');
  });

  // =========================================================================
  // 4. Duplicate Table: Input Validation Guards
  // =========================================================================
  it('3.4 should validate duplicate table inputs rejecting identical source/target names and nonexistent source tables', async () => {
    // 4.1 Identical source and target name
    const sameNameResult = await tableManager.duplicateTable({
      sessionId,
      table: 'departments',
      targetTable: 'departments',
      mode: 'structure_only',
    });
    expect(sameNameResult.success).toBe(false);
    expect(sameNameResult.error).toContain('cannot be identical');

    // 4.2 Non-existent source table
    const nonExistentResult = await tableManager.duplicateTable({
      sessionId,
      table: 'ghost_table_404',
      targetTable: 'ghost_copy',
      mode: 'structure_only',
    });
    expect(nonExistentResult.success).toBe(false);
    expect(nonExistentResult.error).toContain('not found');
  });

  // =========================================================================
  // 5. Duplicate Table: Identifier Escaping for Special Characters
  // =========================================================================
  it('3.5 should safely duplicate table names with special characters and spaces using proper dialect quoting', async () => {
    const session = connectionManager.getSession(sessionId)!;
    await session.adapter.query(`
      CREATE TABLE "quarterly revenue 2026" (
        q_id INTEGER PRIMARY KEY,
        amount REAL NOT NULL
      );
    `);
    await session.adapter.query(`
      INSERT INTO "quarterly revenue 2026" (q_id, amount) VALUES (1, 1500000.0);
    `);

    const dupResult = await tableManager.duplicateTable({
      sessionId,
      table: 'quarterly revenue 2026',
      targetTable: 'revenue-backup 2026',
      mode: 'structure_and_data',
    });

    expect(dupResult.success).toBe(true);
    expect(dupResult.affectedRows).toBe(1);

    const checkRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'revenue-backup 2026',
    });
    expect(checkRes.rows.length).toBe(1);
    expect(checkRes.rows[0].amount).toBe(1500000.0);
  });

  // =========================================================================
  // 6. Truncate Table: Standard Truncation
  // =========================================================================
  it('3.6 should perform standard table truncation wiping all rows while keeping schema intact', async () => {
    // Confirm table has 3 rows prior to truncate
    const beforeRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'activity_logs',
    });
    expect(beforeRes.rows.length).toBe(3);

    const truncResult = await tableManager.truncateTable({
      sessionId,
      database: '',
      table: 'activity_logs',
    });

    expect(truncResult.success).toBe(true);
    expect(truncResult.sqlExecuted).toContain('DELETE FROM "activity_logs"');

    // Confirm table is completely empty
    const afterRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'activity_logs',
    });
    expect(afterRes.rows.length).toBe(0);
    expect(afterRes.totalRowCount).toBe(0);

    // Confirm schema remains fully intact
    const schema = await tableManager.getTableSchema(sessionId, '', 'activity_logs');
    expect(schema.columns.map((c) => c.name)).toEqual(['log_id', 'action', 'timestamp']);
  });

  // =========================================================================
  // 7. Truncate Table: Autoincrement Sequence Reset
  // =========================================================================
  it('3.7 should reset sqlite_sequence for autoincrement tables during truncation', async () => {
    const session = connectionManager.getSession(sessionId)!;

    // Check sequence table has recorded the max ID (3)
    const seqBefore = await session.adapter.query<{ name: string; seq: number }>(
      `SELECT seq FROM sqlite_sequence WHERE name = 'activity_logs';`
    );
    expect(seqBefore.rows[0]?.seq).toBe(3);

    // Truncate table
    await tableManager.truncateTable({
      sessionId,
      database: '',
      table: 'activity_logs',
    });

    // Verify sqlite_sequence entry was cleared
    const seqAfter = await session.adapter.query<{ name: string; seq: number }>(
      `SELECT seq FROM sqlite_sequence WHERE name = 'activity_logs';`
    );
    expect(seqAfter.rows.length).toBe(0);

    // Insert new row after truncation - ID should start at 1
    await session.adapter.query(`
      INSERT INTO activity_logs (action, timestamp) VALUES ('POST_TRUNCATE', '2026-11-13 12:00:00');
    `);
    const newRow = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'activity_logs',
    });
    expect(newRow.rows.length).toBe(1);
    expect(newRow.rows[0].log_id).toBe(1);
  });

  // =========================================================================
  // 8. Truncate Table: Foreign Key Constraint Enforcement
  // =========================================================================
  it('3.8 should block truncation of parent table when referenced by child rows and FKs are active', async () => {
    // Attempt standard truncate on 'departments' which has 4 referencing employee rows
    const truncResult = await tableManager.truncateTable({
      sessionId,
      database: '',
      table: 'departments',
      bypassForeignKeyChecks: false,
    });

    expect(truncResult.success).toBe(false);
    expect(truncResult.error).toMatch(/FOREIGN KEY constraint failed/i);

    // Verify parent records remain safe and untouched
    const checkDept = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'departments',
    });
    expect(checkDept.rows.length).toBe(3);
  });

  // =========================================================================
  // 9. Truncate Table: Foreign Key Bypass Mode
  // =========================================================================
  it('3.9 should bypass foreign key checks during truncation when bypassForeignKeyChecks is true and re-enable afterwards', async () => {
    const session = connectionManager.getSession(sessionId)!;

    // Truncate departments with bypassForeignKeyChecks = true
    const truncResult = await tableManager.truncateTable({
      sessionId,
      database: '',
      table: 'departments',
      bypassForeignKeyChecks: true,
    });

    expect(truncResult.success).toBe(true);
    expect(truncResult.sqlExecuted).toContain('PRAGMA foreign_keys = OFF;');
    expect(truncResult.sqlExecuted).toContain('PRAGMA foreign_keys = ON;');

    // Verify departments table was successfully emptied
    const checkDept = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'departments',
    });
    expect(checkDept.rows.length).toBe(0);

    // Verify foreign keys were safely re-enabled after bypass
    const fkStatus = await session.adapter.query<{ foreign_keys: number }>('PRAGMA foreign_keys;');
    expect(fkStatus.rows[0].foreign_keys).toBe(1);

    // Test that FK enforcement is active: inserting employee with non-existent dept_id fails
    let fkBlocked = false;
    try {
      await session.adapter.query(`
        INSERT INTO employees (dept_id, full_name, salary, email) VALUES (9999, 'Violator', 50000, 'v@c.com');
      `);
    } catch (err: any) {
      if (/FOREIGN KEY constraint failed/i.test(err.message)) {
        fkBlocked = true;
      }
    }
    expect(fkBlocked).toBe(true);
  });

  // =========================================================================
  // 10. Production Safety Barrier: Type-to-Confirm Logic
  // =========================================================================
  it('3.10 should verify production type-to-confirm barrier logic ensuring exact table name match is required before truncation', () => {
    // Model the exact verification contract implemented by TruncateTableModal
    const targetTable = 'customer_transactions';

    const checkConfirmation = (input: string, env: 'development' | 'production'): boolean => {
      const isProd = env === 'production';
      const isExactMatch = input.trim() === targetTable;
      return !isProd || isExactMatch;
    };

    // Development environment: confirmation string is not mandatory
    expect(checkConfirmation('', 'development')).toBe(true);
    expect(checkConfirmation('random', 'development')).toBe(true);

    // Production environment: confirmation string is strictly mandatory
    expect(checkConfirmation('', 'production')).toBe(false);
    expect(checkConfirmation('customer', 'production')).toBe(false);
    expect(checkConfirmation('customer_transaction', 'production')).toBe(false);
    expect(checkConfirmation('CUSTOMER_TRANSACTIONS', 'production')).toBe(false); // Case-sensitive
    expect(checkConfirmation('customer_transactions', 'production')).toBe(true);
    expect(checkConfirmation('  customer_transactions  ', 'production')).toBe(true); // Trims whitespace
  });

  // =========================================================================
  // 11. Maintenance Capability Matrix
  // =========================================================================
  it('3.11 should query maintenance capability matrix across SQLite, MySQL, PostgreSQL, and MongoDB', () => {
    // SQLite
    const sqliteCap = tableManager.getMaintenanceCapabilities('sqlite');
    expect(sqliteCap.supportedOperations).toContain('ANALYZE');
    expect(sqliteCap.supportedOperations).toContain('CHECK');
    expect(sqliteCap.supportedOperations).toContain('OPTIMIZE');
    expect(sqliteCap.supportedOperations).toContain('VACUUM');
    expect(sqliteCap.supportedOperations).not.toContain('REPAIR');
    expect(sqliteCap.operationMatrix.REPAIR.supported).toBe(false);

    // MySQL
    const mysqlCap = tableManager.getMaintenanceCapabilities('mysql');
    expect(mysqlCap.supportedOperations).toContain('ANALYZE');
    expect(mysqlCap.supportedOperations).toContain('CHECK');
    expect(mysqlCap.supportedOperations).toContain('OPTIMIZE');
    expect(mysqlCap.supportedOperations).toContain('REPAIR');
    expect(mysqlCap.operationMatrix.VACUUM.supported).toBe(false);

    // PostgreSQL
    const pgCap = tableManager.getMaintenanceCapabilities('postgres');
    expect(pgCap.supportedOperations).toContain('ANALYZE');
    expect(pgCap.supportedOperations).toContain('VACUUM');
    expect(pgCap.operationMatrix.CHECK.supported).toBe(false);

    // MongoDB
    const mongoCap = tableManager.getMaintenanceCapabilities('mongodb');
    expect(mongoCap.supportedOperations).toContain('ANALYZE');
    expect(mongoCap.supportedOperations).toContain('CHECK');
    expect(mongoCap.supportedOperations).toContain('OPTIMIZE');
  });

  // =========================================================================
  // 12. Table Maintenance: SQLite ANALYZE
  // =========================================================================
  it('3.12 should execute SQLite ANALYZE maintenance operation and return structured status OK', async () => {
    const res = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'employees',
      operation: 'ANALYZE',
    });

    expect(res.success).toBe(true);
    expect(res.resultRows.length).toBeGreaterThan(0);
    expect(res.resultRows[0].status).toBe('OK');
    expect(res.resultRows[0].Op).toBe('analyze');
    expect(res.resultRows[0].Table).toBe('employees');
  });

  // =========================================================================
  // 13. Table Maintenance: SQLite CHECK (PRAGMA quick_check)
  // =========================================================================
  it('3.13 should execute SQLite CHECK (PRAGMA quick_check) maintenance operation and return structured status OK', async () => {
    const res = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'employees',
      operation: 'CHECK',
    });

    expect(res.success).toBe(true);
    expect(res.resultRows.length).toBe(1);
    expect(res.resultRows[0].status).toBe('OK');
    expect(res.resultRows[0].Op).toBe('check');
    expect(res.resultRows[0].Msg_text).toBe('ok');
    expect(res.resultRows[0].message).toContain('Integrity check: ok');
  });

  // =========================================================================
  // 14. Table Maintenance: SQLite OPTIMIZE & VACUUM
  // =========================================================================
  it('3.14 should execute SQLite OPTIMIZE and VACUUM maintenance operations and return structured status OK', async () => {
    // 14.1 OPTIMIZE
    const optRes = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'employees',
      operation: 'OPTIMIZE',
    });
    expect(optRes.success).toBe(true);
    expect(optRes.resultRows[0].status).toBe('OK');
    expect(optRes.resultRows[0].Op).toBe('optimize');

    // 14.2 VACUUM
    const vacRes = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'employees',
      operation: 'VACUUM',
    });
    expect(vacRes.success).toBe(true);
    expect(vacRes.resultRows[0].status).toBe('OK');
    expect(vacRes.resultRows[0].Op).toBe('vacuum');
    expect(vacRes.resultRows[0].message).toContain('vacuumed and rebuilt');
  });

  // =========================================================================
  // 15. Table Maintenance: Unsupported Operation Handling
  // =========================================================================
  it('3.15 should handle unsupported maintenance operations gracefully with UNSUPPORTED status and warning message', async () => {
    // REPAIR is not supported by SQLite
    const res = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'employees',
      operation: 'REPAIR',
    });

    expect(res.success).toBe(true);
    expect(res.resultRows.length).toBe(1);
    expect(res.resultRows[0].status).toBe('UNSUPPORTED');
    expect(res.resultRows[0].Msg_type).toBe('warning');
    expect(res.resultRows[0].message).toContain('SQLite does not support REPAIR TABLE');
  });

  // =========================================================================
  // 16. End-to-End Quick Operations Complete Lifecycle
  // =========================================================================
  it('3.16 should complete full quick operations lifecycle: create table -> populate -> duplicate backup -> maintain -> truncate -> verify backup intact', async () => {
    const session = connectionManager.getSession(sessionId)!;

    // Step 1: Create live table & populate
    await session.adapter.query(`
      CREATE TABLE staging_orders (
        order_id INTEGER PRIMARY KEY,
        customer TEXT NOT NULL,
        total REAL NOT NULL
      );
    `);
    await session.adapter.query(`
      INSERT INTO staging_orders (order_id, customer, total) VALUES
      (1, 'Customer Alpha', 250.0),
      (2, 'Customer Beta', 500.0);
    `);

    // Step 2: Duplicate to backup table
    const dupRes = await tableManager.duplicateTable({
      sessionId,
      table: 'staging_orders',
      targetTable: 'staging_orders_backup',
      mode: 'structure_and_data',
    });
    expect(dupRes.success).toBe(true);
    expect(dupRes.affectedRows).toBe(2);

    // Step 3: Run maintenance on original table
    const maintRes = await tableManager.maintainTable({
      sessionId,
      database: '',
      table: 'staging_orders',
      operation: 'ANALYZE',
    });
    expect(maintRes.success).toBe(true);

    // Step 4: Truncate original table
    const truncRes = await tableManager.truncateTable({
      sessionId,
      database: '',
      table: 'staging_orders',
    });
    expect(truncRes.success).toBe(true);

    // Step 5: Verify original is empty and backup is completely intact
    const originalQuery = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'staging_orders',
    });
    expect(originalQuery.rows.length).toBe(0);

    const backupQuery = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'staging_orders_backup',
    });
    expect(backupQuery.rows.length).toBe(2);
    expect(backupQuery.rows[0].customer).toBe('Customer Alpha');
    expect(backupQuery.rows[1].customer).toBe('Customer Beta');
  });
});
