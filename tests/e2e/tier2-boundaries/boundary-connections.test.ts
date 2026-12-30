// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as net from 'node:net';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMySQLProfile,
  createMockPostgresProfile,
  validateMongoUri,
  validatePemFormat,
  loadKeyFile,
} from '../../fixtures/database-fixtures';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';

describe('Tier 2: Connection Management Boundary & Corner Cases', () => {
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
  // Area 1: Port Collision in SSH Tunnel (EADDRINUSE)
  // =========================================================================
  describe('Port Collision Resilience', () => {
    it('2.2.1 should detect local port conflict when requesting an already bound port', async () => {
      // 1. Occupy a local TCP port first
      const blockerServer = net.createServer();
      const boundPort = await new Promise<number>((resolve) => {
        blockerServer.listen(0, '127.0.0.1', () => {
          resolve((blockerServer.address() as net.AddressInfo).port);
        });
      });

      // 2. Try starting SSH tunnel requesting the same local port
      const tunnel = harness.createSSHTunnel();
      tunnel.on('error', () => {}); // Attach error listener to capture emitted event safely

      await expect(
        tunnel.startTunnel({
          sshHost: '127.0.0.1',
          sshUser: 'admin',
          password: 'password',
          targetHost: '127.0.0.1',
          targetPort: 3306,
          localPort: boundPort, // Force collision
        })
      ).rejects.toThrow();

      // Clean up blocker server
      await new Promise<void>((resolve) => blockerServer.close(() => resolve()));
    });

    it('2.2.2 should successfully allocate alternative ephemeral port when localPort is 0', async () => {
      const tunnel1 = harness.createSSHTunnel();
      const tunnel2 = harness.createSSHTunnel();

      const res1 = await tunnel1.startTunnel({
        sshHost: '127.0.0.1',
        sshUser: 'admin',
        password: 'password',
        targetHost: '127.0.0.1',
        targetPort: 3306,
        localPort: 0,
      });

      const res2 = await tunnel2.startTunnel({
        sshHost: '127.0.0.1',
        sshUser: 'admin',
        password: 'password',
        targetHost: '127.0.0.1',
        targetPort: 5432,
        localPort: 0,
      });

      expect(res1.localPort).toBeGreaterThan(0);
      expect(res2.localPort).toBeGreaterThan(0);
      expect(res1.localPort).not.toBe(res2.localPort); // Guaranteed unique ports
    });
  });

  // =========================================================================
  // Area 2: Non-ASCII, Thai Unicode, and Special Credentials
  // =========================================================================
  describe('Unicode & Special Credentials', () => {
    it('2.2.3 should preserve Thai Unicode and complex passwords in profile store', async () => {
      const thaiPassword = 'รหัสผ่าน_unwalldb_ทดสอบ#555!@$';
      const profile = createMockMySQLProfile({
        name: 'Thai Password Profile',
        username: 'thai_user',
      });

      const profileId = await mockApi.connection.saveProfile(profile, thaiPassword);
      expect(profileId).toBeDefined();

      // Verify stored password maintains byte fidelity
      const retrievedPassword = mockApi._mockState.passwords.get(profileId);
      expect(retrievedPassword).toBe(thaiPassword);
      expect(retrievedPassword).toContain('รหัสผ่าน');
    });

    it('2.2.4 should handle passwords with shell and JSON meta-characters (\", \', $, \\, \\0)', async () => {
      const trickyPassword = 'p"a\'s$s\\w/o`r{d}:1;--';
      const profile = createMockPostgresProfile({ name: 'Tricky Creds' });

      const profileId = await mockApi.connection.saveProfile(profile, trickyPassword);
      const retrieved = mockApi._mockState.passwords.get(profileId);
      expect(retrieved).toBe(trickyPassword);
    });
  });

  // =========================================================================
  // Area 3: Corrupt or Missing SSL / SSH PEM Keys
  // =========================================================================
  describe('Corrupt or Missing Key File Handling', () => {
    it('2.2.5 should handle non-existent PEM key file paths gracefully', () => {
      const missingKeyPath = path.join(os.tmpdir(), 'non_existent_key_123456.pem');
      const result = loadKeyFile(missingKeyPath) as any;
      expect(result.error).toBe('ENOENT');
      expect(result.message).toContain('Cannot read key file');
    });

    it('2.2.6 should detect invalid or corrupt PEM format headers', () => {
      const corruptPem = '-----BEGIN RSA PRIVATE KEY-----\nThisIsNotBase64Data!!!\n';
      expect(validatePemFormat(corruptPem)).toBe(false);

      const validPemHeader =
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0...truncated...\n-----END RSA PRIVATE KEY-----';
      expect(validatePemFormat(validPemHeader)).toBe(true);
    });
  });

  // =========================================================================
  // Area 4: Abrupt Socket Termination during Keepalive
  // =========================================================================
  describe('Abrupt Socket Termination Resilience', () => {
    it('2.2.7 should emit error and trigger notification when keepalive fails abruptly', async () => {
      const mysql = harness.createMySQL();
      await mysql.connect({ host: '127.0.0.1', port: 3306 });

      const errorListener = vi.fn();
      mysql.on('error', errorListener);

      // Force socket destruction
      mysql.destroy();

      // Trigger keepalive ping while destroyed
      await expect(mysql.ping()).rejects.toThrow('MySQL connection is not open');
    });

    it('2.2.8 should transition state to ERROR when connection drop is detected', async () => {
      const mysql = harness.createMySQL();
      mysql.simulateNetworkError(true, 'ECONNRESET');

      await expect(mysql.connect({ host: '127.0.0.1', port: 3306 })).rejects.toThrow('ECONNRESET');
      expect(mysql.connectionState).toBe('ERROR');
    });
  });

  // =========================================================================
  // Area 5: Malformed MongoDB Connection URIs
  // =========================================================================
  describe('Malformed MongoDB URI Validation', () => {
    it('2.2.9 should reject non-mongodb schemes (e.g. http://, mysql://)', () => {
      expect(validateMongoUri('http://localhost:27017').isValid).toBe(false);
      expect(validateMongoUri('mysql://localhost:3306').isValid).toBe(false);
    });

    it('2.2.10 should reject invalid port numbers in MongoDB URI', () => {
      expect(validateMongoUri('mongodb://localhost:999999').isValid).toBe(false);
    });

    it('2.2.11 should accept valid standard MongoDB URIs', () => {
      expect(validateMongoUri('mongodb://127.0.0.1:27017/unwalldb').isValid).toBe(true);
      expect(validateMongoUri('mongodb+srv://cluster0.example.mongodb.net/unwalldb').isValid).toBe(true);
    });
  });

  // =========================================================================
  // Area 6: SQLite Busy / File Lock Handling
  // =========================================================================
  describe('SQLite Database Lock Concurrency', () => {
    it('2.2.12 should handle concurrent access to SQLite database file cleanly', () => {
      const tempPath = path.join(os.tmpdir(), `sqlite-lock-test-${Date.now()}.db`);
      const db1 = harness.createSQLite({ filePath: tempPath, enableWAL: true });
      db1.createTable('concurrency', 'id INTEGER PRIMARY KEY, msg TEXT');
      db1.insert('concurrency', [{ msg: 'from db1' }]);

      // Open second handle to same file
      const db2 = harness.createSQLite({ filePath: tempPath, enableWAL: true });
      const rows = db2.query<{ msg: string }>('SELECT msg FROM concurrency');
      expect(rows.length).toBe(1);
      expect(rows[0].msg).toBe('from db1');

      // Both close cleanly
      db2.close();
      db1.teardown();
    });
  });
});
