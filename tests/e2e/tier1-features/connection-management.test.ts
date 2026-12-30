// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as net from 'node:net';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
  createMockSQLiteProfile,
  createMockMongoProfile,
  createMockSSHConfig,
  createMockSSLConfig,
} from '../../fixtures/database-fixtures';
import { createElectronMock, UnwalldbApi, ConnectionProfile, ConnectionStatusEvent } from '../../mocks/electron-mock';

describe('Tier 1: Connection Management Feature Coverage', () => {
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
  // Feature 1: Connection Profile Storage
  // =========================================================================
  describe('Profile Storage', () => {
    it('1.1 should save profile and assign unique ID', async () => {
      const profile = createMockMySQLProfile({ id: '', name: 'MySQL Dev 1' });
      const id = await mockApi.connection.saveProfile(profile, 'secret_pass_123');

      expect(id).toBeDefined();
      expect(typeof id).toBe('string');
      expect(id.length).toBeGreaterThan(0);

      const stored = mockApi._mockState.profiles.get(id);
      expect(stored).toBeDefined();
      expect(stored.name).toBe('MySQL Dev 1');
    });

    it('1.2 should retrieve stored profile by ID', async () => {
      const profile = createMockPostgresProfile({ id: 'pg-prod-1', name: 'Production PG' });
      await mockApi.connection.saveProfile(profile);

      const profiles = await mockApi.connection.listProfiles();
      const match = profiles.find((p) => p.id === 'pg-prod-1');

      expect(match).toBeDefined();
      expect(match?.dialect).toBe('postgres');
      expect(match?.database).toBe('testdb');
    });

    it('1.3 should list all stored profiles across dialects', async () => {
      await mockApi.connection.saveProfile(createMockMySQLProfile({ id: 'prof-mysql' }));
      await mockApi.connection.saveProfile(createMockPostgresProfile({ id: 'prof-pg' }));
      await mockApi.connection.saveProfile(createMockSQLiteProfile({ id: 'prof-sqlite' }));
      await mockApi.connection.saveProfile(createMockMongoProfile({ id: 'prof-mongo' }));

      const all = await mockApi.connection.listProfiles();
      expect(all.length).toBe(4);
      const dialects = all.map((p) => p.dialect);
      expect(dialects).toContain('mysql');
      expect(dialects).toContain('postgres');
      expect(dialects).toContain('sqlite');
      expect(dialects).toContain('mongodb');
    });

    it('1.4 should delete profile from store', async () => {
      const profile = createMockSQLiteProfile({ id: 'temp-profile', name: 'Temporary' });
      await mockApi.connection.saveProfile(profile);

      let profiles = await mockApi.connection.listProfiles();
      expect(profiles.some((p) => p.id === 'temp-profile')).toBe(true);

      await mockApi.connection.deleteProfile('temp-profile');
      profiles = await mockApi.connection.listProfiles();
      expect(profiles.some((p) => p.id === 'temp-profile')).toBe(false);
    });

    it('1.5 should handle password persistence and separate encrypted store', async () => {
      const profile = createMockMySQLProfile({ id: 'auth-prof', savePassword: true });
      await mockApi.connection.saveProfile(profile, 'MyEncryptedPassword!99');

      // Profile in storage does NOT contain raw password property
      const stored = mockApi._mockState.profiles.get('auth-prof');
      expect((stored as any).password).toBeUndefined();

      // Password tracked in encrypted vault map
      expect(mockApi._mockState.passwords.get('auth-prof')).toBe('MyEncryptedPassword!99');
    });
  });

  // =========================================================================
  // Feature 2: Dialect Adapters
  // =========================================================================
  describe('Dialect Adapters', () => {
    it('2.1 should connect and ping via MySQL adapter', async () => {
      const mysql = harness.createMySQL();
      await mysql.connect({ host: '127.0.0.1', port: 3306, user: 'root' });

      expect(mysql.connectionState).toBe('CONNECTED');
      const pingResult = await mysql.ping();
      expect(pingResult).toBe(true);
      expect(mysql.pingCount).toBe(1);
    });

    it('2.2 should connect and ping via PostgreSQL adapter', async () => {
      const pg = harness.createPostgres();
      const client = await pg.connect({ host: '127.0.0.1', port: 5432, user: 'postgres' });

      expect(client).toBeDefined();
      const result = await client.query('SELECT 1');
      expect(result.rows[0]['?column?']).toBe(1);
      client.release();
    });

    it('2.3 should open and query via SQLite adapter', async () => {
      const sqlite = harness.createSQLite({ inMemory: true });
      sqlite.exec('CREATE TABLE ping_test (id INTEGER PRIMARY KEY, status TEXT);');
      sqlite.execute('INSERT INTO ping_test (status) VALUES (?);', 'OK');

      const rows = sqlite.query<{ status: string }>('SELECT status FROM ping_test;');
      expect(rows.length).toBe(1);
      expect(rows[0].status).toBe('OK');
    });

    it('2.4 should connect and ping via MongoDB adapter', async () => {
      const mongo = harness.createMongo();
      await mongo.connect('mongodb://127.0.0.1:27017/test');

      expect(mongo.isConnected).toBe(true);
      const pingRes = await mongo.db().admin().ping();
      expect(pingRes.ok).toBe(1);
    });

    it('2.5 should reject invalid or unsupported database dialect', async () => {
      const invalidProfile: ConnectionProfile = {
        id: 'invalid-prof',
        name: 'Oracle DB',
        dialect: 'oracle' as any,
        host: '127.0.0.1',
      };

      const result = await mockApi.connection.testConnection(invalidProfile);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Unsupported database dialect');
    });
  });

  // =========================================================================
  // Feature 3: SSH Port Forwarding Tunnel
  // =========================================================================
  describe('SSH Port Forwarding Tunnel', () => {
    it('3.1 should configure SSH tunnel parameters', () => {
      const sshConfig = createMockSSHConfig({
        host: 'jumpbox.production.com',
        port: 2222,
        user: 'tunnel_user',
        password: 'secure_password',
      });

      expect(sshConfig.enabled).toBe(true);
      expect(sshConfig.host).toBe('jumpbox.production.com');
      expect(sshConfig.port).toBe(2222);
      expect(sshConfig.user).toBe('tunnel_user');
      expect(sshConfig.authType).toBe('password');
    });

    it('3.2 should allocate local ephemeral port and start tunnel', async () => {
      const tunnel = harness.createSSHTunnel();
      const res = await tunnel.startTunnel({
        sshHost: '127.0.0.1',
        sshPort: 22,
        sshUser: 'admin',
        password: 'admin_password',
        targetHost: '10.0.0.5',
        targetPort: 3306,
        localPort: 0, // Request OS ephemeral port
      });

      expect(res.localHost).toBe('127.0.0.1');
      expect(res.localPort).toBeGreaterThan(0);
      expect(tunnel.isActive).toBe(true);
    });

    it('3.3 should relay traffic through SSH forwardOut stream', async () => {
      const tunnel = harness.createSSHTunnel();
      const res = await tunnel.startTunnel({
        sshHost: 'bastion.example.com',
        sshUser: 'admin',
        password: 'secret_password',
        targetHost: 'internal-db',
        targetPort: 5432,
      });

      const status = tunnel.getStatus();
      expect(status.targetHost).toBe('internal-db');
      expect(status.targetPort).toBe(5432);

      // Connect an authentic TCP client to local forwarded port
      const client = net.connect({ host: '127.0.0.1', port: res.localPort });
      const testPayload = Buffer.from('TEST_SSH_TCP_FORWARD_PAYLOAD_E2E');

      const receivedEcho = await new Promise<Buffer>((resolve, reject) => {
        client.on('error', reject);
        client.on('data', (data) => resolve(data));
        client.on('connect', () => {
          client.write(testPayload);
        });
      });

      expect(receivedEcho.toString()).toBe(testPayload.toString());
      expect(tunnel.bytesForwarded).toBeGreaterThan(0);
      expect(tunnel.sshClient.forwardOutCalls.length).toBe(1);
      expect(tunnel.sshClient.forwardOutCalls[0].destIP).toBe('internal-db');
      expect(tunnel.sshClient.forwardOutCalls[0].destPort).toBe(5432);

      // Close client cleanly and verify stream eviction
      await new Promise<void>((resolve) => {
        client.on('close', () => resolve());
        client.end();
      });
      expect(tunnel.sshClient.activeStreams.length).toBe(0);
    });

    it('3.3.1 should evict closed streams and eliminate memory leaks over multiple sequential connections', async () => {
      const tunnel = harness.createSSHTunnel();
      const res = await tunnel.startTunnel({
        sshHost: 'bastion.example.com',
        sshUser: 'admin',
        password: 'secret_password',
        targetHost: 'internal-db',
        targetPort: 5432,
      });

      for (let i = 0; i < 5; i++) {
        const client = net.connect({ host: '127.0.0.1', port: res.localPort });
        await new Promise<void>((resolve, reject) => {
          client.on('error', reject);
          client.on('connect', () => {
            client.write(Buffer.from(`PAYLOAD_${i}`));
          });
          client.on('data', () => {
            client.end();
          });
          client.on('close', () => resolve());
        });
      }

      // Assert zero memory leak: activeStreams array must be empty after all sockets closed
      expect(tunnel.sshClient.activeStreams.length).toBe(0);
      expect(tunnel.bytesForwarded).toBeGreaterThan(0);
    });

    it('3.4 should stop tunnel and release local listening port cleanly', async () => {
      const tunnel = harness.createSSHTunnel();
      const res = await tunnel.startTunnel({
        sshHost: '127.0.0.1',
        sshUser: 'admin',
        password: 'secret_password',
        targetHost: '127.0.0.1',
        targetPort: 27017,
      });

      expect(tunnel.isActive).toBe(true);
      expect(res.localPort).toBeGreaterThan(0);

      await tunnel.stopTunnel();
      expect(tunnel.isActive).toBe(false);
      expect(tunnel.localPort).toBe(0);
    });

    it('3.5 should handle authentication failure on SSH handshake', async () => {
      const tunnel = harness.createSSHTunnel({ shouldFailAuth: true });

      await expect(
        tunnel.startTunnel({
          sshHost: '127.0.0.1',
          sshUser: 'admin',
          password: 'wrong_password',
          targetHost: '127.0.0.1',
          targetPort: 3306,
        })
      ).rejects.toThrow('All configured authentication methods failed');

      expect(tunnel.isActive).toBe(false);
    });
  });

  // =========================================================================
  // Feature 4: SSL/TLS Authentication
  // =========================================================================
  describe('SSL/TLS Authentication', () => {
    it('4.1 should configure CA certificate path and enable flag', () => {
      const ssl = createMockSSLConfig({
        caFile: 'C:/certs/ca-root.crt',
        rejectUnauthorized: true,
      });

      expect(ssl.enabled).toBe(true);
      expect(ssl.caFile).toBe('C:/certs/ca-root.crt');
      expect(ssl.rejectUnauthorized).toBe(true);
    });

    it('4.2 should configure client certificate and private key for mTLS', () => {
      const ssl = createMockSSLConfig({
        certFile: 'C:/certs/client.crt',
        keyFile: 'C:/certs/client.key',
      });

      expect(ssl.certFile).toBe('C:/certs/client.crt');
      expect(ssl.keyFile).toBe('C:/certs/client.key');
    });

    it('4.3 should allow disabling rejectUnauthorized for self-signed certificates', () => {
      const ssl = createMockSSLConfig({
        rejectUnauthorized: false,
      });

      expect(ssl.rejectUnauthorized).toBe(false);
    });

    it('4.4 should pass SSL configuration options to MySQL adapter', async () => {
      const mysql = harness.createMySQL();
      await mysql.connect({
        host: '127.0.0.1',
        port: 3306,
        user: 'root',
        ssl: {
          ca: 'ca-cert-data',
          rejectUnauthorized: true,
        },
      });

      expect(mysql.lastConfig?.ssl).toBeDefined();
      expect(mysql.lastConfig?.ssl?.ca).toBe('ca-cert-data');
      expect(mysql.lastConfig?.ssl?.rejectUnauthorized).toBe(true);
    });

    it('4.5 should default to SSL disabled for local dev profiles', () => {
      const profile = createMockMySQLProfile();
      expect(profile.ssl).toBeUndefined();
    });
  });

  // =========================================================================
  // Feature 5: 5-State Connection Lifecycle
  // =========================================================================
  describe('5-State Connection Lifecycle', () => {
    it('5.1 should transition through DISCONNECTED -> CONNECTING -> CONNECTED', async () => {
      const profile = createMockPostgresProfile({ id: 'lifecycle-test-1' });
      await mockApi.connection.saveProfile(profile);

      const statusEvents: ConnectionStatusEvent[] = [];
      const unsub = mockApi.connection.onStatusChange((e) => statusEvents.push(e));

      const { sessionId } = await mockApi.connection.connect('lifecycle-test-1');
      expect(sessionId).toBeDefined();

      expect(statusEvents.length).toBeGreaterThanOrEqual(2);
      expect(statusEvents[0].status).toBe('CONNECTING');
      expect(statusEvents[1].status).toBe('CONNECTED');

      unsub();
    });

    it('5.2 should transition from CONNECTED -> DISCONNECTING -> DISCONNECTED on disconnect', async () => {
      const profile = createMockMySQLProfile({ id: 'lifecycle-test-2' });
      await mockApi.connection.saveProfile(profile);

      const { sessionId } = await mockApi.connection.connect('lifecycle-test-2');

      const statusEvents: ConnectionStatusEvent[] = [];
      const unsub = mockApi.connection.onStatusChange((e) => statusEvents.push(e));

      await mockApi.connection.disconnect(sessionId);

      expect(statusEvents.length).toBeGreaterThanOrEqual(2);
      expect(statusEvents[0].status).toBe('DISCONNECTING');
      expect(statusEvents[1].status).toBe('DISCONNECTED');

      unsub();
    });

    it('5.3 should record active sessions and query databases during connected state', async () => {
      const profile = createMockMySQLProfile({ id: 'session-dbs-test' });
      await mockApi.connection.saveProfile(profile);

      const { sessionId, serverInfo } = await mockApi.connection.connect('session-dbs-test');
      expect(serverInfo.dialect).toBe('mysql');
      expect(serverInfo.version).toBe('8.4.0');

      const dbs = await mockApi.connection.listDatabases(sessionId);
      expect(dbs).toContain('information_schema');
      expect(dbs).toContain('testdb');

      await mockApi.connection.disconnect(sessionId);
    });

    it('5.4 should throw error when querying databases with invalid or closed session', async () => {
      await expect(mockApi.connection.listDatabases('non-existent-session-id')).rejects.toThrow('Invalid session ID');
    });

    it('5.5 should trigger keepalive heartbeat ping loop without errors', async () => {
      const mysql = harness.createMySQL();
      await mysql.connect({ host: '127.0.0.1', port: 3306 });

      expect(mysql.pingCount).toBe(0);
      mysql.startKeepalive(50);

      // Wait 120ms to allow 2 keepalive ticks
      await new Promise((resolve) => setTimeout(resolve, 120));
      mysql.stopKeepalive();

      expect(mysql.pingCount).toBeGreaterThanOrEqual(2);
      await mysql.end();
    });
  });

  // =========================================================================
  // Feature 6: Ephemeral Probe (`testConnection`)
  // =========================================================================
  describe('Ephemeral Probe (testConnection)', () => {
    it('6.1 should execute testConnection probe without creating session', async () => {
      const profile = createMockMySQLProfile({ name: 'Probe MySQL' });
      const initialSessions = mockApi._mockState.sessions.size;

      const result = await mockApi.connection.testConnection(profile);
      expect(result.success).toBe(true);
      expect(result.latencyMs).toBeGreaterThan(0);
      expect(result.serverVersion).toContain('MySQL');

      // Zero sessions created
      expect(mockApi._mockState.sessions.size).toBe(initialSessions);
    });

    it('6.2 should measure and return positive latency in milliseconds', async () => {
      const profile = createMockPostgresProfile();
      const result = await mockApi.connection.testConnection(profile);

      expect(result.success).toBe(true);
      expect(result.latencyMs).toBeGreaterThan(0);
      expect(typeof result.latencyMs).toBe('number');
    });

    it('6.3 should return server version metadata for PostgreSQL', async () => {
      const profile = createMockPostgresProfile();
      const result = await mockApi.connection.testConnection(profile);

      expect(result.success).toBe(true);
      expect(result.serverVersion).toContain('PostgreSQL');
    });

    it('6.4 should return server version metadata for SQLite', async () => {
      const profile = createMockSQLiteProfile({ filePath: ':memory:' });
      const result = await mockApi.connection.testConnection(profile);

      expect(result.success).toBe(true);
      expect(result.serverVersion).toContain('node:sqlite');
    });

    it('6.5 should return diagnostic error message when probe fails authentication or host lookup', async () => {
      const badProfile = createMockMySQLProfile({
        host: 'invalid.unreachable.host',
      });

      const result = await mockApi.connection.testConnection(badProfile);
      expect(result.success).toBe(false);
      expect(result.error).toContain('ENOTFOUND');
    });
  });
});
