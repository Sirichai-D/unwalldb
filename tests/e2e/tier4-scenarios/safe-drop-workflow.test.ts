// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';
import {
  createMockMySQLProfile,
  validateDropConfirmation,
  generateDropStatement,
  isProductionEnvironment,
  appendAuditLog,
} from '../../fixtures/database-fixtures';

describe('Tier 4 Scenario 4: Safe Database Drop Protocol & Audit Logging', () => {
  let mockApi: UnwalldbApi & { _mockState: any };
  const logDir = path.resolve(process.cwd(), 'logs');
  const logFilePath = path.join(logDir, 'LogHistory.txt');

  beforeEach(() => {
    mockApi = createElectronMock();
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    // Clean log history file before each test for deterministic assertions
    if (fs.existsSync(logFilePath)) {
      fs.unlinkSync(logFilePath);
    }
  });

  afterEach(() => {
    vi.clearAllMocks();
    if (fs.existsSync(logFilePath)) {
      fs.unlinkSync(logFilePath);
    }
  });

  it('4.4.1 should fail validation when confirmation input does not match target database name exactly', () => {
    const targetDb = 'sample_db';

    // 1. Empty input
    const resEmpty = validateDropConfirmation(targetDb, '');
    expect(resEmpty.isValid).toBe(false);
    expect(resEmpty.error).toContain('Please re-enter the database name');

    // 2. Partial input
    const resPartial = validateDropConfirmation(targetDb, 'sample');
    expect(resPartial.isValid).toBe(false);
    expect(resPartial.error).toContain('Database name mismatch');

    // 3. Case mismatch
    const resCase = validateDropConfirmation(targetDb, 'SAMPLE_DB');
    expect(resCase.isValid).toBe(false);
  });

  it('4.4.2 should pass validation when exact database name is supplied and generate DROP DATABASE statement', () => {
    const targetDb = 'sample_db';

    const resExact = validateDropConfirmation(targetDb, 'sample_db');
    expect(resExact.isValid).toBe(true);

    const ddl = generateDropStatement('mysql', targetDb);
    expect(ddl).toBe('DROP DATABASE `sample_db`;');
  });

  it('4.4.3 should trigger high-risk production confirmation flag when profile environment is production', () => {
    const prodProfile = createMockMySQLProfile({ environment: 'production' });
    expect(isProductionEnvironment(prodProfile.environment)).toBe(true);

    const devProfile = createMockMySQLProfile({ environment: 'development' });
    expect(isProductionEnvironment(devProfile.environment)).toBe(false);
  });

  it('4.4.4 should execute dropDatabase via API and record audit event in real LogHistory.txt file', async () => {
    const profile = createMockMySQLProfile({ id: 'drop-audit-prof', environment: 'production' });
    await mockApi.connection.saveProfile(profile);

    const { sessionId } = await mockApi.connection.connect('drop-audit-prof');

    // Create database 'sample_db'
    await mockApi.database.createDatabase(sessionId, { name: 'sample_db' });
    let dbs = await mockApi.connection.listDatabases(sessionId);
    expect(dbs).toContain('sample_db');

    // Validate confirmation
    const validation = validateDropConfirmation('sample_db', 'sample_db');
    expect(validation.isValid).toBe(true);

    // Execute drop via Database API
    const dropRes = await mockApi.database.dropDatabase(sessionId, 'sample_db');
    expect(dropRes.success).toBe(true);

    // Record audit entry to real physical LogHistory.txt
    appendAuditLog(logFilePath, {
      action: 'DROP_DATABASE',
      database: 'sample_db',
      environment: 'production',
      user: 'admin',
      status: 'SUCCESS',
      details: 'Double-confirmation verified; database removed from cluster.',
    });

    // Verify file exists on disk and read contents via fs.readFileSync
    expect(fs.existsSync(logFilePath)).toBe(true);
    const fileContent = fs.readFileSync(logFilePath, 'utf8');
    expect(fileContent).toContain('[SUCCESS]');
    expect(fileContent).toContain('ACTION=DROP_DATABASE');
    expect(fileContent).toContain('DB=sample_db');
    expect(fileContent).toContain('ENV=production');
    expect(fileContent).toContain('USER=admin');
    expect(fileContent).toContain('Double-confirmation verified');

    // Verify catalog no longer lists dropped database
    dbs = await mockApi.connection.listDatabases(sessionId);
    expect(dbs).not.toContain('sample_db');

    await mockApi.connection.disconnect(sessionId);
  });

  it('4.4.5 should block drop attempt when confirmation fails and log blocked audit event to real file', () => {
    const targetDb = 'sample_db';

    const validation = validateDropConfirmation(targetDb, 'wrong_name');
    expect(validation.isValid).toBe(false);

    appendAuditLog(logFilePath, {
      action: 'DROP_DATABASE',
      database: targetDb,
      environment: 'production',
      user: 'operator',
      status: 'BLOCKED',
      details: validation.error,
    });

    expect(fs.existsSync(logFilePath)).toBe(true);
    const fileContent = fs.readFileSync(logFilePath, 'utf8');
    expect(fileContent).toContain('[BLOCKED]');
    expect(fileContent).toContain('ACTION=DROP_DATABASE');
    expect(fileContent).toContain('DB=sample_db');
    expect(fileContent).toContain('Database name mismatch');
  });
});
