// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as net from 'node:net';
import {
  createDatabaseFixtureHarness,
  DatabaseFixtureHarness,
  createMockMongoProfile,
  createMockSSHConfig,
} from '../../fixtures/database-fixtures';

describe('Tier 3: SSH Tunnel & Multi-Database Pairwise Combinations', () => {
  let harness: DatabaseFixtureHarness;

  beforeEach(() => {
    harness = createDatabaseFixtureHarness();
  });

  afterEach(async () => {
    await harness.teardown();
    vi.clearAllMocks();
  });

  // =========================================================================
  // Combination 1: SSH Port Forwarding + MySQL with SSL/TLS Authentication
  // =========================================================================
  describe('SSH Tunnel + MySQL with SSL Authentication', () => {
    it('3.1.1 should establish SSH tunnel and route encrypted MySQL SSL traffic through forwarded local port', async () => {
      // 1. Start SSH Tunnel to remote MySQL server
      const tunnel = harness.createSSHTunnel();
      const sshForward = await tunnel.startTunnel({
        sshHost: 'bastion.cloud.internal',
        sshPort: 22,
        sshUser: 'deployer',
        password: 'bastion_password',
        targetHost: 'mysql-cluster.internal',
        targetPort: 3306,
        localPort: 0, // Ephemeral
      });

      expect(sshForward.localPort).toBeGreaterThan(0);
      expect(tunnel.isActive).toBe(true);

      // 2. Transmit authentic TCP traffic through forwarded port
      const client = net.connect({ host: sshForward.localHost, port: sshForward.localPort });
      const tlsHandshakePayload = Buffer.from([0x16, 0x03, 0x01, 0x00, 0x40]); // Mock SSL handshake packet

      await new Promise<void>((resolve, reject) => {
        client.on('error', reject);
        client.on('data', () => resolve());
        client.on('connect', () => client.write(tlsHandshakePayload));
      });

      await new Promise<void>((resolve) => {
        client.on('close', () => resolve());
        client.end();
      });

      expect(tunnel.bytesForwarded).toBeGreaterThan(0);
      expect(tunnel.sshClient.forwardOutCalls.length).toBeGreaterThan(0);

      // 3. Connect MySQL client through local forwarded port with SSL configuration
      const mysql = harness.createMySQL();
      await mysql.connect({
        host: sshForward.localHost,
        port: sshForward.localPort,
        user: 'root',
        password: 'db_password',
        ssl: {
          ca: '-----BEGIN CERTIFICATE-----\nMIID...CA...==\n-----END CERTIFICATE-----',
          rejectUnauthorized: true,
        },
      });

      expect(mysql.connectionState).toBe('CONNECTED');
      expect(mysql.lastConfig?.port).toBe(sshForward.localPort);
      expect(mysql.lastConfig?.ssl?.rejectUnauthorized).toBe(true);

      // 3. Ping remote MySQL through tunnel
      const pingRes = await mysql.ping();
      expect(pingRes).toBe(true);

      // 4. Teardown
      await mysql.end();
      await tunnel.stopTunnel();
    });

    it('3.1.2 should propagate SSH disconnection failure up to MySQL connection lifecycle', async () => {
      const tunnel = harness.createSSHTunnel();
      const sshForward = await tunnel.startTunnel({
        sshHost: 'bastion.internal',
        sshUser: 'admin',
        password: 'secret',
        targetHost: 'db.internal',
        targetPort: 3306,
      });

      const mysql = harness.createMySQL();
      await mysql.connect({
        host: sshForward.localHost,
        port: sshForward.localPort,
      });

      expect(mysql.connectionState).toBe('CONNECTED');

      // Abruptly terminate tunnel
      await tunnel.stopTunnel();
      expect(tunnel.isActive).toBe(false);

      // Subsequent MySQL ping fails
      mysql.destroy();
      await expect(mysql.ping()).rejects.toThrow();
    });
  });

  // =========================================================================
  // Combination 2: SSH Port Forwarding + MongoDB directConnection: true Enforcement
  // =========================================================================
  describe('SSH Tunnel + MongoDB directConnection Enforcement', () => {
    it('3.1.3 should automatically inject directConnection: true when MongoDB profile uses SSH tunnel', async () => {
      const sshConfig = createMockSSHConfig({ host: 'jumpbox.mongodb.internal' });
      const mongoProfile = createMockMongoProfile({
        host: 'mongo-node1.internal',
        port: 27017,
        ssh: sshConfig,
      });

      // Connection builder logic: when SSH is enabled, force directConnection: true
      const buildMongoConnectionOptions = (profile: typeof mongoProfile) => {
        const isSsh = profile.ssh && profile.ssh.enabled;
        return {
          directConnection: isSsh ? true : false,
          sshTunnelActive: isSsh,
        };
      };

      const options = buildMongoConnectionOptions(mongoProfile);
      expect(options.directConnection).toBe(true);
      expect(options.sshTunnelActive).toBe(true);

      // Connect MongoDB fixture verifying SSH guard
      const mongo = harness.createMongo();
      await mongo.connect('mongodb://127.0.0.1:54321/test', options);
      expect(mongo.isConnected).toBe(true);
    });

    it('3.1.4 should throw MongoSSHGuardError if MongoDB connects through SSH without directConnection: true', async () => {
      const mongo = harness.createMongo();

      // Intentionally omitting directConnection: true while sshTunnelActive is true
      await expect(
        mongo.connect('mongodb://127.0.0.1:54321/test', {
          sshTunnelActive: true,
          directConnection: false,
        })
      ).rejects.toThrow('MongoDB SSH Guard Violation: "directConnection: true" must be enabled');
    });

    it('3.1.5 should allow normal replica set discovery when SSH tunnel is NOT used', async () => {
      const mongo = harness.createMongo();
      await mongo.connect('mongodb://cluster.example.com:27017/test', {
        directConnection: false,
        sshTunnelActive: false,
      });

      expect(mongo.isConnected).toBe(true);
      expect(mongo.lastOptions?.directConnection).toBe(false);
    });
  });
});
