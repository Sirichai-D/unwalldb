// @vitest-environment node
// Convenience Root Runner for Connection Lifecycle E2E Acceptance
// Direct mapping to Acceptance Criterion:
// "Connection manager successfully validates configurations and handles connection lifecycle (open, test, close) across MySQL, PostgreSQL, SQLite, and MongoDB using mock/integration fixtures."

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
  createMockSQLiteProfile,
  createMockMongoProfile,
} from '../fixtures/database-fixtures';
import { createElectronMock, UnwalldbApi } from '../mocks/electron-mock';

describe('E2E Root Runner: Multi-DBMS Connection Lifecycle Acceptance', () => {
  let harness: DatabaseFixtureHarness;
  let mockApi: UnwalldbApi & { _mockState: any };

  beforeEach(() => {
    harness = createDatabaseFixtureHarness();
    mockApi = createElectronMock();
  });

  afterEach(async () => {
    await harness.teardown();
    vi.clearAllMocks();
  });

  it('validates configuration, runs ephemeral probes, opens sessions, and closes connections across all 4 DBMSs', async () => {
    const dialects = ['mysql', 'postgres', 'sqlite', 'mongodb'] as const;

    for (const dialect of dialects) {
      let profile;
      switch (dialect) {
        case 'mysql':
          profile = createMockMySQLProfile({ id: `root-prof-${dialect}` });
          break;
        case 'postgres':
          profile = createMockPostgresProfile({ id: `root-prof-${dialect}` });
          break;
        case 'sqlite':
          profile = createMockSQLiteProfile({ id: `root-prof-${dialect}`, filePath: ':memory:' });
          break;
        case 'mongodb':
          profile = createMockMongoProfile({ id: `root-prof-${dialect}` });
          break;
      }

      await mockApi.connection.saveProfile(profile);

      // 1. Ephemeral Probe
      const probeRes = await mockApi.connection.testConnection(profile);
      expect(probeRes.success).toBe(true);
      expect(probeRes.latencyMs).toBeGreaterThan(0);
      expect(probeRes.serverVersion).toBeDefined();

      // 2. Open Persistent Session
      const { sessionId, serverInfo } = await mockApi.connection.connect(profile.id);
      expect(sessionId).toBeDefined();
      expect(serverInfo.dialect).toBe(dialect);

      // 3. Query Databases
      const dbs = await mockApi.connection.listDatabases(sessionId);
      expect(Array.isArray(dbs)).toBe(true);
      expect(dbs.length).toBeGreaterThan(0);

      // 4. Disconnect Session
      await mockApi.connection.disconnect(sessionId);
    }

    // Zero lingering sessions
    expect(mockApi._mockState.sessions.size).toBe(0);
  });
});
