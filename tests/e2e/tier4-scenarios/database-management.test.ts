// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
} from '../../fixtures/database-fixtures';

describe('Tier 4 Scenario 3: Database Management & DDL Preview Across Dialects', () => {
  let mockApi: UnwalldbApi & { _mockState: any };
  let harness: DatabaseFixtureHarness;

  beforeEach(() => {
    mockApi = createElectronMock();
    harness = createDatabaseFixtureHarness();
  });

  afterEach(async () => {
    await harness.teardown();
    vi.clearAllMocks();
  });

  it('4.3.1 should generate valid MySQL DDL preview with charset and collation (acceptance scenario)', async () => {
    const preview = await mockApi.database.generateCreateDDL('mysql', {
      name: 'sample_db',
      charset: 'utf8mb4',
      collation: 'utf8mb4_0900_ai_ci',
    });

    expect(preview.isValid).toBe(true);
    expect(preview.dialect).toBe('mysql');
    expect(preview.sql).toBe('CREATE DATABASE `sample_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;');
  });

  it('4.3.2 should generate valid PostgreSQL DDL preview with owner, encoding, template (acceptance scenario)', async () => {
    const preview = await mockApi.database.generateCreateDDL('postgres', {
      name: 'analytics_db',
      owner: 'craft_admin',
      encoding: 'UTF8',
      template: 'template1',
    });

    expect(preview.isValid).toBe(true);
    expect(preview.dialect).toBe('postgres');
    expect(preview.sql).toBe(
      'CREATE DATABASE "analytics_db" WITH OWNER = \'craft_admin\' ENCODING = \'UTF8\' TEMPLATE = template1;'
    );
  });

  it('4.3.3 should generate valid SQLite creation & attach DDL preview (acceptance scenario)', async () => {
    const preview = await mockApi.database.generateCreateDDL('sqlite', {
      name: 'main_db',
      filePath: 'D:/data/unwalldb.sqlite',
    });

    expect(preview.isValid).toBe(true);
    expect(preview.dialect).toBe('sqlite');
    expect(preview.sql).toBe("ATTACH DATABASE 'D:/data/unwalldb.sqlite' AS \"main_db\";");
  });

  it('4.3.4 should execute generated MySQL DDL statement against live session and verify catalog update', async () => {
    const profile = createMockMySQLProfile({ id: 'mysql-exec-ddl' });
    await mockApi.connection.saveProfile(profile);

    const { sessionId } = await mockApi.connection.connect('mysql-exec-ddl');

    // Generate preview
    const preview = await mockApi.database.generateCreateDDL('mysql', {
      name: 'new_tenant_db',
      charset: 'utf8mb4',
      collation: 'utf8mb4_0900_ai_ci',
    });
    expect(preview.isValid).toBe(true);

    // Execute creation
    const execRes = await mockApi.database.createDatabase(sessionId, {
      name: 'new_tenant_db',
      charset: 'utf8mb4',
      collation: 'utf8mb4_0900_ai_ci',
    });
    expect(execRes.success).toBe(true);
    expect(execRes.affectedRows).toBe(1);

    // Verify catalog reflects new database
    const dbs = await mockApi.connection.listDatabases(sessionId);
    expect(dbs).toContain('new_tenant_db');

    await mockApi.connection.disconnect(sessionId);
  });

  it('4.3.5 should execute generated PostgreSQL DDL statement against session and verify catalog update', async () => {
    const profile = createMockPostgresProfile({ id: 'pg-exec-ddl' });
    await mockApi.connection.saveProfile(profile);

    const { sessionId } = await mockApi.connection.connect('pg-exec-ddl');

    const execRes = await mockApi.database.createDatabase(sessionId, {
      name: 'tenant_analytics',
      owner: 'craft_admin',
      encoding: 'UTF8',
    });
    expect(execRes.success).toBe(true);

    const dbs = await mockApi.connection.listDatabases(sessionId);
    expect(dbs).toContain('tenant_analytics');

    await mockApi.connection.disconnect(sessionId);
  });

  it('4.3.6 should catch duplicate database error (MySQL 1007 / PG 42P04) and provide structured error code', async () => {
    const profile = createMockMySQLProfile({ id: 'mysql-dup-err' });
    await mockApi.connection.saveProfile(profile);
    const { sessionId } = await mockApi.connection.connect('mysql-dup-err');

    // Create database first
    await mockApi.database.createDatabase(sessionId, { name: 'existing_db' });

    // Attempt creating same database again
    const secondAttempt = await mockApi.database.createDatabase(sessionId, { name: 'existing_db' });
    expect(secondAttempt.success).toBe(false);
    expect(secondAttempt.errorCode).toBe(1007);
    expect(secondAttempt.error).toContain('already exists');

    await mockApi.connection.disconnect(sessionId);
  });
});
