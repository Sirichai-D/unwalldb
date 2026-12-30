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
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';

describe('Tier 3: Multi-Session Lifecycle & Probe Concurrency', () => {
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

  // =========================================================================
  // Interaction 1: Ephemeral Probe Followed by Immediate Full Session Connect
  // =========================================================================
  describe('Probe + Full Connect Sequence', () => {
    it('3.3.1 should probe profile with testConnection and immediately open persistent session with zero socket collision', async () => {
      const profile = createMockPostgresProfile({ id: 'pg-probe-connect-seq' });
      await mockApi.connection.saveProfile(profile);

      // 1. Probe connection
      const probeResult = await mockApi.connection.testConnection(profile);
      expect(probeResult.success).toBe(true);
      expect(probeResult.latencyMs).toBeGreaterThan(0);
      expect(mockApi._mockState.sessions.size).toBe(0); // Zero sessions open yet

      // 2. Immediately open real persistent session
      const { sessionId, serverInfo } = await mockApi.connection.connect('pg-probe-connect-seq');
      expect(sessionId).toBeDefined();
      expect(serverInfo.dialect).toBe('postgres');
      expect(mockApi._mockState.sessions.size).toBe(1);

      // 3. Query databases on newly opened session
      const dbs = await mockApi.connection.listDatabases(sessionId);
      expect(dbs).toContain('postgres');

      // 4. Disconnect session cleanly
      await mockApi.connection.disconnect(sessionId);
      expect(mockApi._mockState.sessions.size).toBe(0);
    });

    it('3.3.2 should allow repeated consecutive probes on same profile without socket exhaustion', async () => {
      const profile = createMockMySQLProfile({ id: 'mysql-probe-flood' });

      // Run 5 probes consecutively
      for (let i = 0; i < 5; i++) {
        const res = await mockApi.connection.testConnection(profile);
        expect(res.success).toBe(true);
        expect(res.serverVersion).toContain('MySQL');
      }

      // Zero persistent sessions lingering
      expect(mockApi._mockState.sessions.size).toBe(0);
    });
  });

  // =========================================================================
  // Interaction 2: Parallel Multi-DBMS Concurrent Sessions
  // =========================================================================
  describe('Parallel Multi-DBMS Sessions', () => {
    it('3.3.3 should concurrently open and maintain active sessions across all 4 DBMSs (MySQL, PG, SQLite, MongoDB)', async () => {
      // 1. Register profiles for all 4 dialects
      const myProf = createMockMySQLProfile({ id: 'p-mysql' });
      const pgProf = createMockPostgresProfile({ id: 'p-pg' });
      const sqProf = createMockSQLiteProfile({ id: 'p-sqlite' });
      const mgProf = createMockMongoProfile({ id: 'p-mongo' });

      await mockApi.connection.saveProfile(myProf);
      await mockApi.connection.saveProfile(pgProf);
      await mockApi.connection.saveProfile(sqProf);
      await mockApi.connection.saveProfile(mgProf);

      // 2. Connect all 4 simultaneously via Promise.all
      const [mySess, pgSess, sqSess, mgSess] = await Promise.all([
        mockApi.connection.connect('p-mysql'),
        mockApi.connection.connect('p-pg'),
        mockApi.connection.connect('p-sqlite'),
        mockApi.connection.connect('p-mongo'),
      ]);

      expect(mockApi._mockState.sessions.size).toBe(4);
      expect(mySess.serverInfo.dialect).toBe('mysql');
      expect(pgSess.serverInfo.dialect).toBe('postgres');
      expect(sqSess.serverInfo.dialect).toBe('sqlite');
      expect(mgSess.serverInfo.dialect).toBe('mongodb');

      // 3. Query databases independently across all 4 sessions in parallel
      const [myDbs, pgDbs, sqDbs, mgDbs] = await Promise.all([
        mockApi.connection.listDatabases(mySess.sessionId),
        mockApi.connection.listDatabases(pgSess.sessionId),
        mockApi.connection.listDatabases(sqSess.sessionId),
        mockApi.connection.listDatabases(mgSess.sessionId),
      ]);

      expect(myDbs).toContain('mysql');
      expect(pgDbs).toContain('postgres');
      expect(sqDbs).toContain('main');
      expect(mgDbs).toContain('admin');

      // 4. Disconnect one by one without affecting others
      await mockApi.connection.disconnect(mySess.sessionId);
      expect(mockApi._mockState.sessions.size).toBe(3);

      await mockApi.connection.disconnect(pgSess.sessionId);
      expect(mockApi._mockState.sessions.size).toBe(2);

      await mockApi.connection.disconnect(sqSess.sessionId);
      await mockApi.connection.disconnect(mgSess.sessionId);
      expect(mockApi._mockState.sessions.size).toBe(0);
    });

    it('3.3.4 should isolate errors in one session so other concurrent sessions remain functional', async () => {
      // Create MySQL fixture and SQLite fixture
      const mysql = harness.createMySQL();
      await mysql.connect({ host: '127.0.0.1', port: 3306 });

      const sqlite = harness.createSQLite({ inMemory: true });
      sqlite.createTable('status', 'id INTEGER, val TEXT');
      sqlite.insert('status', [{ id: 1, val: 'healthy' }]);

      // Abruptly destroy MySQL connection to simulate session failure
      mysql.destroy();

      // Attempt MySQL query - fails because connection is closed
      await expect(mysql.query('SELECT * FROM non_existent')).rejects.toThrow('Connection closed');

      // SQLite session remains completely healthy and responsive
      const rows = sqlite.query<{ val: string }>('SELECT val FROM status WHERE id = 1');
      expect(rows[0].val).toBe('healthy');
    });
  });
});
