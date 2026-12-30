// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';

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

describe('Unit: AdminDiagnosticsService (Phase 6 Module 14)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let tableManager: TableManager;
  let historyLogger: HistoryLogger;
  let adminService: AdminDiagnosticsService;
  let sessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-p6-admin-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    tableManager = new TableManager(connectionManager, historyLogger);
    adminService = new AdminDiagnosticsService(connectionManager, tableManager, historyLogger);

    await connectionManager.profileStore.saveProfile({
      id: 'p6-sqlite',
      name: 'Phase 6 SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    sessionId = (await connectionManager.connect('p6-sqlite')).sessionId;

    const sess = connectionManager.getSession(sessionId)!;
    await sess.adapter.query(
      'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT);'
    );
    await sess.adapter.query(
      `INSERT INTO customers (id, name, city) VALUES (1, 'สมชาย ใจดี', 'Bangkok'), (2, 'Alice Smith', 'Chiang Mai');`
    );
    await sess.adapter.query(
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, note TEXT);'
    );
    await sess.adapter.query(
      `INSERT INTO orders (id, customer_id, note) VALUES (101, 1, 'จัดส่งด่วน Express-99'), (102, 2, 'Standard shipping');`
    );

    vi.clearAllMocks();
  });

  afterEach(async () => {
    try {
      await connectionManager.disconnect(sessionId);
    } catch {
      // Ignore cleanup errors
    }
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  });

  it('collects SQLite Server Monitor snapshot and returns friendly message for killProcess', async () => {
    const snap = await adminService.getServerMonitor(sessionId, 'main');
    expect(snap.success).toBe(true);
    expect(snap.dialect).toBe('sqlite');
    expect(snap.processes.length).toBe(1);
    expect(snap.processes[0].query).toContain('SQLite');
    expect(snap.variables.some((v) => v.name === 'journal_mode')).toBe(true);
    expect(snap.variables.some((v) => v.name === 'page_size')).toBe(true);
    expect(snap.statusMetrics.some((m) => m.name === 'sqlite_version')).toBe(true);
    expect(snap.statusMetrics.some((m) => m.name === 'page_count')).toBe(true);

    const killRes = await adminService.killProcess(sessionId, 1);
    expect(killRes.success).toBe(false);
    expect(killRes.error).toContain('SQLite');
  });

  it('searches across all tables in Find in Database (Thai Unicode, English, and Regex)', async () => {
    // Thai Unicode search
    const thaiRes = await adminService.findInDatabase({
      sessionId,
      database: 'main',
      query: 'สมชาย',
    });
    expect(thaiRes.success).toBe(true);
    expect(thaiRes.totalMatches).toBe(1);
    expect(thaiRes.tableMatches[0].tableName).toBe('customers');
    expect(thaiRes.tableMatches[0].matchedColumns).toEqual(['name']);
    expect(thaiRes.tableMatches[0].sampleRows[0].name).toBe('สมชาย ใจดี');

    // Case-insensitive English search across multiple tables
    const engRes = await adminService.findInDatabase({
      sessionId,
      database: 'main',
      query: 'express',
      caseSensitive: false,
    });
    expect(engRes.success).toBe(true);
    expect(engRes.totalMatches).toBe(1);
    expect(engRes.tableMatches[0].tableName).toBe('orders');

    // Regex search
    const regexRes = await adminService.findInDatabase({
      sessionId,
      database: 'main',
      query: 'Express-\\d{2}',
      isRegex: true,
    });
    expect(regexRes.success).toBe(true);
    expect(regexRes.totalMatches).toBe(1);
    expect(regexRes.tableMatches[0].tableName).toBe('orders');
  });

  it('creates a compressed .dbbak snapshot backup and restores after dropping tables', async () => {
    const backupPath = path.join(tempDir, 'snapshot.dbbak');
    const backupRes = await adminService.createBackup({
      sessionId,
      database: 'main',
      filePath: backupPath,
      comment: 'Pre-migration snapshot',
    });

    expect(backupRes.success).toBe(true);
    expect(backupRes.filePath).toBe(backupPath);
    expect(backupRes.tableCount).toBe(2);
    expect(backupRes.totalRows).toBe(4);
    expect(backupRes.bytesWritten).toBeGreaterThan(0);

    // Verify gzipped JSON lines structure
    const header = JSON.parse(zlib.gunzipSync(fs.readFileSync(backupPath)).toString('utf8').split('\n')[0]);
    expect(header.unwalldbBackup).toBe(2);
    expect(header.comment).toBe('Pre-migration snapshot');
    expect(header.tables.length).toBe(2);

    // Drop tables in SQLite
    const sess = connectionManager.getSession(sessionId)!;
    await sess.adapter.query('DROP TABLE customers;');
    await sess.adapter.query('DROP TABLE orders;');

    // Restore from .dbbak snapshot
    const restoreRes = await adminService.restoreBackup({
      sessionId,
      database: 'main',
      filePath: backupPath,
      dropExisting: true,
      useTransaction: true,
    });

    expect(restoreRes.success).toBe(true);
    expect(restoreRes.restoredTables).toBe(2);
    expect(restoreRes.restoredRows).toBe(4);

    const restoredCustomers = (await sess.adapter.query('SELECT * FROM customers ORDER BY id')).rows;
    expect(restoredCustomers).toEqual([
      { id: 1, name: 'สมชาย ใจดี', city: 'Bangkok' },
      { id: 2, name: 'Alice Smith', city: 'Chiang Mai' },
    ]);
  });

  it('handles dialog cancellation for backup and restore when filePath is omitted', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true } as any);
    const bRes = await adminService.createBackup({ sessionId, database: 'main' });
    expect(bRes.success).toBe(false);
    expect(bRes.cancelled).toBe(true);

    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
    const rRes = await adminService.restoreBackup({ sessionId, database: 'main' });
    expect(rRes.success).toBe(false);
    expect(rRes.cancelled).toBe(true);
  });

  it('generates privilege DDL for MySQL, Postgres, and SQLite preview', async () => {
    // SQLite safe preview
    const sqliteRes = await adminService.managePrivilege({
      sessionId,
      action: 'grant',
      username: 'analyst',
      database: 'main',
      table: 'customers',
      privileges: ['SELECT', 'INSERT'],
      applyImmediately: false,
    });
    expect(sqliteRes.success).toBe(true);
    expect(sqliteRes.applied).toBe(false);
    expect(sqliteRes.sql).toContain('SQLite');

    // Mock MySQL & Postgres sessions on connectionManager for DDL verification
    const mockGetSession = vi.spyOn(connectionManager, 'getSession');
    const mockQuery = vi.fn().mockResolvedValue({ rows: [], affectedRows: 0, executionTimeMs: 1 });

    mockGetSession.mockReturnValueOnce({
      id: 'mysql-mock',
      profileId: 'mysql-mock',
      profile: { id: 'mysql-mock', name: 'MySQL', dialect: 'mysql', host: 'localhost' },
      adapter: { query: mockQuery } as any,
      serverInfo: { dialect: 'mysql', version: '8.0' },
      databases: ['appdb'],
    });
    const mysqlRes = await adminService.managePrivilege({
      sessionId: 'mysql-mock',
      action: 'grant',
      username: 'appuser',
      host: '%',
      database: 'appdb',
      table: 'users',
      privileges: ['SELECT', 'UPDATE'],
      applyImmediately: true,
    });
    expect(mysqlRes.success).toBe(true);
    expect(mysqlRes.applied).toBe(true);
    expect(mysqlRes.sql).toBe("GRANT SELECT, UPDATE ON `appdb`.`users` TO 'appuser'@'%';");
    expect(mockQuery).toHaveBeenCalledWith(mysqlRes.sql);

    mockGetSession.mockReturnValueOnce({
      id: 'pg-mock',
      profileId: 'pg-mock',
      profile: { id: 'pg-mock', name: 'PG', dialect: 'postgres', host: 'localhost' },
      adapter: { query: mockQuery } as any,
      serverInfo: { dialect: 'postgres', version: '16.0' },
      databases: ['postgres'],
    });
    const pgRes = await adminService.managePrivilege({
      sessionId: 'pg-mock',
      action: 'create_user',
      username: 'reporter',
      password: 'secret',
      privileges: [],
      applyImmediately: false,
    });
    expect(pgRes.success).toBe(true);
    expect(pgRes.applied).toBe(false);
    expect(pgRes.sql).toBe(`CREATE USER "reporter" WITH PASSWORD 'secret';`);

    mockGetSession.mockRestore();
  });

  it('reads and clears History Logs via HistoryLogger', async () => {
    await historyLogger.logSuccess('p6-sqlite', 'sqlite', 12, 'SELECT * FROM customers;');
    const read1 = await adminService.getHistoryLogs(50);
    expect(read1.success).toBe(true);
    expect(read1.logFilePath).toContain('LogHistory.txt');
    expect(read1.entries.some((e) => e.includes('SELECT * FROM customers;'))).toBe(true);

    const clearRes = await adminService.clearHistoryLogs();
    expect(clearRes.success).toBe(true);

    const read2 = await adminService.getHistoryLogs(50);
    expect(read2.success).toBe(true);
    expect(read2.entries).toEqual([]);
  });
});
