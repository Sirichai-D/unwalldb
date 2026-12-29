// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseManager } from '../../src/main/services/database/database-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: DatabaseManager Suite', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_db_logs');
  const tempSqliteDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_sqlite');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let databaseManager: DatabaseManager;

  beforeEach(() => {
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });
    if (fs.existsSync(tempSqliteDir)) fs.rmSync(tempSqliteDir, { recursive: true, force: true });

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    databaseManager = new DatabaseManager(connectionManager, historyLogger);
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });
    if (fs.existsSync(tempSqliteDir)) fs.rmSync(tempSqliteDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('returns error when session is not found', async () => {
    const resCreate = await databaseManager.createDatabase('non_existent_session', { name: 'db1' });
    expect(resCreate.success).toBe(false);
    expect(resCreate.error).toBe('Session not found');

    const resDrop = await databaseManager.dropDatabase('non_existent_session', 'db1');
    expect(resDrop.success).toBe(false);
    expect(resDrop.error).toBe('Session not found');

    const resAttach = await databaseManager.attachDatabase('non_existent_session', 'f.db', 'alias');
    expect(resAttach.success).toBe(false);
    expect(resAttach.error).toBe('Session not found');
  });

  it('validates invalid DDL configuration before execution', async () => {
    // Save profile and connect to sqlite in-memory
    const profile: ConnectionProfile = {
      id: 'sqlite-val-prof',
      name: 'SQLite Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const { sessionId } = await connectionManager.connect(profile.id);

    // Empty name
    const res = await databaseManager.createDatabase(sessionId, { name: '' });
    expect(res.success).toBe(false);
    expect(res.error).toContain('Database name is required');
  });

  it('creates SQLite database file on disk with PRAGMA settings', async () => {
    const profile: ConnectionProfile = {
      id: 'sqlite-file-prof',
      name: 'SQLite File Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const { sessionId } = await connectionManager.connect(profile.id);

    const targetDbPath = path.join(tempSqliteDir, 'new_created.db');
    const result = await databaseManager.createDatabase(sessionId, {
      name: 'new_created',
      filePath: targetDbPath,
      pageSize: 4096,
      journalMode: 'WAL',
    });

    expect(result.success).toBe(true);
    expect(fs.existsSync(targetDbPath)).toBe(true);

    const session = connectionManager.getSession(sessionId);
    expect(session?.databases).toContain('new_created');

    // Verify history log was appended
    const logs = await historyLogger.readRecentLogs(10);
    expect(logs.some((l) => l.includes('new_created') && l.includes('CREATE_DATABASE'))).toBe(true);
  });

  it('detects duplicate database names prior to execution', async () => {
    const profile: ConnectionProfile = {
      id: 'sqlite-dup-prof',
      name: 'SQLite Dup Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const { sessionId } = await connectionManager.connect(profile.id);

    const session = connectionManager.getSession(sessionId);
    session?.databases.push('existing_db');

    const result = await databaseManager.createDatabase(sessionId, { name: 'existing_db' });
    expect(result.success).toBe(false);
    expect(result.error).toContain("already exists");
  });

  it('attaches database to SQLite session and prevents duplicate aliases', async () => {
    const profile: ConnectionProfile = {
      id: 'sqlite-attach-prof',
      name: 'SQLite Attach Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const { sessionId } = await connectionManager.connect(profile.id);

    const targetDbPath = path.join(tempSqliteDir, 'attach_target.db');
    fs.mkdirSync(tempSqliteDir, { recursive: true });
    fs.writeFileSync(targetDbPath, '');

    const attachRes = await databaseManager.attachDatabase(sessionId, targetDbPath, 'attached_alias');
    expect(attachRes.success).toBe(true);

    const session = connectionManager.getSession(sessionId);
    expect(session?.databases).toContain('attached_alias');

    // Duplicate alias attempt
    const dupRes = await databaseManager.attachDatabase(sessionId, targetDbPath, 'attached_alias');
    expect(dupRes.success).toBe(false);
    expect(dupRes.error).toContain("already attached");
  });

  it('rejects ATTACH DATABASE on non-SQLite dialects', async () => {
    // Create a mock session with dialect mysql
    const profile: ConnectionProfile = {
      id: 'mysql-mock-prof',
      name: 'MySQL Mock',
      dialect: 'mysql',
      host: 'localhost',
    };
    await connectionManager.saveProfile(profile);

    // Mock session manually
    const mockSession: any = {
      id: 'mysql-mock-session',
      profileId: profile.id,
      profile,
      databases: ['main_mysql'],
      adapter: { query: vi.fn(), listDatabases: vi.fn() },
    };
    vi.spyOn(connectionManager, 'getSession').mockReturnValue(mockSession);

    const res = await databaseManager.attachDatabase('mysql-mock-session', 'file.db', 'alias');
    expect(res.success).toBe(false);
    expect(res.error).toBe('ATTACH DATABASE is only supported on SQLite');
  });

  it('protects system databases from being dropped without force flag', async () => {
    const profile: ConnectionProfile = {
      id: 'pg-sys-prof',
      name: 'Postgres Test',
      dialect: 'postgres',
    };
    const mockSession: any = {
      id: 'pg-session',
      profileId: profile.id,
      profile,
      databases: ['postgres', 'information_schema', 'user_db'],
      adapter: { query: vi.fn().mockResolvedValue({ rows: [] }) },
    };
    vi.spyOn(connectionManager, 'getSession').mockReturnValue(mockSession);

    // Attempting to drop 'postgres' without force
    const dropRes = await databaseManager.dropDatabase('pg-session', 'postgres', false);
    expect(dropRes.success).toBe(false);
    expect(dropRes.errorCode).toBe('PROTECTED_SYSTEM_DATABASE');
    expect(dropRes.error).toContain('Cannot drop protected system database');

    // Attempting to drop with force=true
    const forceDropRes = await databaseManager.dropDatabase('pg-session', 'postgres', true);
    expect(forceDropRes.success).toBe(true);
    expect(mockSession.databases).not.toContain('postgres');
  });

  it('handles drop error recovery when database does not exist in catalog', async () => {
    const profile: ConnectionProfile = {
      id: 'mysql-drop-prof',
      name: 'MySQL Test',
      dialect: 'mysql',
    };
    const mockSession: any = {
      id: 'mysql-session',
      profileId: profile.id,
      profile,
      databases: ['existing_mysql'],
      adapter: { query: vi.fn() },
    };
    vi.spyOn(connectionManager, 'getSession').mockReturnValue(mockSession);

    const dropRes = await databaseManager.dropDatabase('mysql-session', 'ghost_db');
    expect(dropRes.success).toBe(false);
    expect(dropRes.errorCode).toBe(1008);
    expect(dropRes.error).toContain("does not exist");
  });

  it('translates engine error code 55006 when database is in use', async () => {
    const profile: ConnectionProfile = {
      id: 'pg-in-use-prof',
      name: 'Postgres Test',
      dialect: 'postgres',
    };
    const mockSession: any = {
      id: 'pg-session-2',
      profileId: profile.id,
      profile,
      databases: ['active_db'],
      adapter: {
        query: vi.fn().mockRejectedValue({
          code: '55006',
          message: 'database "active_db" is being accessed by other users',
        }),
      },
    };
    vi.spyOn(connectionManager, 'getSession').mockReturnValue(mockSession);

    const dropRes = await databaseManager.dropDatabase('pg-session-2', 'active_db');
    expect(dropRes.success).toBe(false);
    expect(dropRes.errorCode).toBe('55006');
    expect(dropRes.error).toContain('being accessed by other users');
  });

  it('returns charset and collations for given dialect', async () => {
    const mysqlCharsets = await databaseManager.getCharsetCollations('mysql');
    expect(mysqlCharsets.utf8mb4).toBeDefined();
    expect(mysqlCharsets.tis620).toBeDefined();

    const pgEncodings = await databaseManager.getCharsetCollations('postgres');
    expect(pgEncodings.UTF8).toBeDefined();
  });
});
