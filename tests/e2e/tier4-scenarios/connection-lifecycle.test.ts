// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
  createMockSQLiteProfile,
  createMockMongoProfile,
} from '../../fixtures/database-fixtures';
import { createElectronMock, UnwalldbApi, ConnectionStatusEvent } from '../../mocks/electron-mock';

describe('Tier 4 Scenario 2: Connection Lifecycle Across Multi-DBMS (MySQL, PG, SQLite, MongoDB)', () => {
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

  it('4.2.1 should validate configuration and execute ephemeral testConnection probe across all 4 DBMSs', async () => {
    const myProfile = createMockMySQLProfile({ name: 'MySQL E2E' });
    const pgProfile = createMockPostgresProfile({ name: 'PG E2E' });
    const sqProfile = createMockSQLiteProfile({ filePath: ':memory:' });
    const mgProfile = createMockMongoProfile({ name: 'Mongo E2E' });

    // 1. Probe MySQL
    const myProbe = await mockApi.connection.testConnection(myProfile);
    expect(myProbe.success).toBe(true);
    expect(myProbe.latencyMs).toBeGreaterThan(0);
    expect(myProbe.serverVersion).toContain('MySQL');

    // 2. Probe PostgreSQL
    const pgProbe = await mockApi.connection.testConnection(pgProfile);
    expect(pgProbe.success).toBe(true);
    expect(pgProbe.latencyMs).toBeGreaterThan(0);
    expect(pgProbe.serverVersion).toContain('PostgreSQL');

    // 3. Probe SQLite
    const sqProbe = await mockApi.connection.testConnection(sqProfile);
    expect(sqProbe.success).toBe(true);
    expect(sqProbe.latencyMs).toBeGreaterThan(0);
    expect(sqProbe.serverVersion).toContain('node:sqlite');

    // 4. Probe MongoDB
    const mgProbe = await mockApi.connection.testConnection(mgProfile);
    expect(mgProbe.success).toBe(true);
    expect(mgProbe.latencyMs).toBeGreaterThan(0);
    expect(mgProbe.serverVersion).toContain('MongoDB');
  });

  it('4.2.2 should reject invalid configs (missing host, invalid port, missing SQLite path)', async () => {
    // Missing host on MySQL
    const badMy = createMockMySQLProfile({ host: '' });
    const myRes = await mockApi.connection.testConnection(badMy);
    expect(myRes.success).toBe(false);
    expect(myRes.error).toContain('Host cannot be empty');

    // Missing path on SQLite
    const badSq = createMockSQLiteProfile({ filePath: '', database: '' });
    const sqRes = await mockApi.connection.testConnection(badSq);
    expect(sqRes.success).toBe(false);
    expect(sqRes.error).toContain('SQLite connection requires filePath or :memory:');
  });

  it('4.2.3 should complete full lifecycle (DISCONNECTED -> CONNECTING -> CONNECTED -> DISCONNECTING -> DISCONNECTED) on MySQL', async () => {
    const profile = createMockMySQLProfile({ id: 'mysql-lifecycle-full' });
    await mockApi.connection.saveProfile(profile);

    const events: ConnectionStatusEvent[] = [];
    const unsub = mockApi.connection.onStatusChange((e) => events.push(e));

    // Open connection
    const { sessionId, serverInfo } = await mockApi.connection.connect('mysql-lifecycle-full');
    expect(sessionId).toBeDefined();
    expect(serverInfo.dialect).toBe('mysql');
    expect(serverInfo.serverVariables?.character_set_database).toBe('utf8mb4');

    // Verify session databases
    const databases = await mockApi.connection.listDatabases(sessionId);
    expect(databases).toContain('testdb');

    // Disconnect
    await mockApi.connection.disconnect(sessionId);

    // Verify event progression
    expect(events.length).toBe(4);
    expect(events[0].status).toBe('CONNECTING');
    expect(events[1].status).toBe('CONNECTED');
    expect(events[2].status).toBe('DISCONNECTING');
    expect(events[3].status).toBe('DISCONNECTED');

    unsub();
  });

  it('4.2.4 should complete full lifecycle on PostgreSQL with catalog discovery', async () => {
    const profile = createMockPostgresProfile({ id: 'pg-lifecycle-full' });
    await mockApi.connection.saveProfile(profile);

    const { sessionId, serverInfo } = await mockApi.connection.connect('pg-lifecycle-full');
    expect(sessionId).toBeDefined();
    expect(serverInfo.dialect).toBe('postgres');

    const dbs = await mockApi.connection.listDatabases(sessionId);
    expect(dbs).toContain('postgres');
    expect(dbs).toContain('template1');

    await mockApi.connection.disconnect(sessionId);
  });

  it('4.2.5 should execute keepalive heartbeat pings on connected MySQL session', async () => {
    const mysql = harness.createMySQL();
    await mysql.connect({ host: '127.0.0.1', port: 3306 });

    // Emulate keepalive loop
    for (let i = 0; i < 3; i++) {
      const ok = await mysql.ping();
      expect(ok).toBe(true);
    }
    expect(mysql.pingCount).toBe(3);

    await mysql.end();
  });

  it('4.2.6 should encrypt passwords in profile store and decrypt during connect', async () => {
    const securePassword = 'SuperSecretDBPassword#2026!';
    const profile = createMockPostgresProfile({
      id: 'encrypted-prof-1',
      savePassword: true,
    });

    // Save with password
    await mockApi.connection.saveProfile(profile, securePassword);

    // Stored profile does NOT expose password
    const profiles = await mockApi.connection.listProfiles();
    const stored = profiles.find((p) => p.id === 'encrypted-prof-1')!;
    expect((stored as any).password).toBeUndefined();

    // Connect succeeds utilizing encrypted credentials
    const { sessionId } = await mockApi.connection.connect('encrypted-prof-1');
    expect(sessionId).toBeDefined();

    await mockApi.connection.disconnect(sessionId);
  });
});
