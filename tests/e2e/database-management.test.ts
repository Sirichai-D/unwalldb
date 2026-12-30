// @vitest-environment node
// Convenience Root Runner for Database Creation & Management E2E Acceptance
// Direct mapping to Acceptance Criterion:
// "Database creation module generates syntactically valid dialect-specific DDL preview and execution statements for MySQL, PostgreSQL, and SQLite."

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElectronMock, UnwalldbApi } from '../mocks/electron-mock';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
} from '../fixtures/database-fixtures';

describe('E2E Root Runner: Dialect-Specific DDL Preview & Management Acceptance', () => {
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

  it('generates syntactically valid DDL preview and executes creation across MySQL, PostgreSQL, and SQLite', async () => {
    // 1. MySQL DDL preview & execution
    const mysqlPreview = await mockApi.database.generateCreateDDL('mysql', {
      name: 'sample_db',
      charset: 'utf8mb4',
      collation: 'utf8mb4_0900_ai_ci',
    });
    expect(mysqlPreview.isValid).toBe(true);
    expect(mysqlPreview.sql).toBe('CREATE DATABASE `sample_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;');

    const myProfile = createMockMySQLProfile({ id: 'root-mysql-runner' });
    await mockApi.connection.saveProfile(myProfile);
    const mySess = await mockApi.connection.connect('root-mysql-runner');
    const myCreateRes = await mockApi.database.createDatabase(mySess.sessionId, { name: 'sample_db' });
    expect(myCreateRes.success).toBe(true);
    expect(await mockApi.connection.listDatabases(mySess.sessionId)).toContain('sample_db');
    await mockApi.connection.disconnect(mySess.sessionId);

    // 2. PostgreSQL DDL preview & execution
    const pgPreview = await mockApi.database.generateCreateDDL('postgres', {
      name: 'analytics_db',
      owner: 'craft_admin',
      encoding: 'UTF8',
      template: 'template1',
    });
    expect(pgPreview.isValid).toBe(true);
    expect(pgPreview.sql).toBe(
      'CREATE DATABASE "analytics_db" WITH OWNER = \'craft_admin\' ENCODING = \'UTF8\' TEMPLATE = template1;'
    );

    const pgProfile = createMockPostgresProfile({ id: 'root-pg-runner' });
    await mockApi.connection.saveProfile(pgProfile);
    const pgSess = await mockApi.connection.connect('root-pg-runner');
    const pgCreateRes = await mockApi.database.createDatabase(pgSess.sessionId, { name: 'analytics_db' });
    expect(pgCreateRes.success).toBe(true);
    expect(await mockApi.connection.listDatabases(pgSess.sessionId)).toContain('analytics_db');
    await mockApi.connection.disconnect(pgSess.sessionId);

    // 3. SQLite DDL preview & attach
    const sqlitePreview = await mockApi.database.generateCreateDDL('sqlite', {
      name: 'main_db',
      filePath: 'D:/data/unwalldb.sqlite',
    });
    expect(sqlitePreview.isValid).toBe(true);
    expect(sqlitePreview.sql).toBe("ATTACH DATABASE 'D:/data/unwalldb.sqlite' AS \"main_db\";");
  });
});
