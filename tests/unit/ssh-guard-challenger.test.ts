// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from 'vitest';
import { MongoClient } from 'mongodb';
import * as net from 'node:net';
import {
  SSHTunnelSession,
  SSHTunnelManager,
  applyMongoSSHGuard,
  verifyMongoSSHGuard,
  MongoSSHGuardError,
} from '../../src/main/services/tunnel/ssh-tunnel-manager';
import { MockSSHClient } from '../mocks/ssh-mock';
import { MongoAdapter } from '../../src/main/services/connection/adapters/mongo-adapter';
import type { ConnectionProfile } from '@shared/types/connection';

/** A local port nothing listens on */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('Milestone 2 Challenger 1: SSH Tunnel, Stream Leaks & MongoDB Guard Empirical Suite', () => {
  let mockClient: MockSSHClient;

  beforeEach(() => {
    mockClient = new MockSSHClient();
  });

  afterEach(() => {
    mockClient.destroy();
    vi.clearAllMocks();
  });

  // =========================================================================
  // Requirement 1: Stream Leak Elimination
  // =========================================================================
  describe('Stream Leak Elimination (activeStreams.length === 0)', () => {
    it('verifies activeStreams.length === 0 after 25 sequential client connect-data-disconnect cycles', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'testuser',
        authType: 'password',
        password: 'testpassword',
        targetHost: '10.0.0.10',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      const endpoint = await session.start();

      for (let i = 0; i < 25; i++) {
        const clientSocket = net.connect({ host: endpoint.localHost, port: endpoint.localPort });
        const payload = Buffer.from(`BURST_DATA_${i}_${Date.now()}`);

        await new Promise<void>((resolve, reject) => {
          clientSocket.on('error', reject);
          clientSocket.on('connect', () => {
            clientSocket.write(payload);
          });
          clientSocket.on('data', () => {
            clientSocket.end();
          });
          clientSocket.on('close', () => resolve());
        });
      }

      // Assert complete stream leak elimination: activeStreams array must be empty
      expect(mockClient.activeStreams.length).toBe(0);
      expect(session.bytesForwarded).toBeGreaterThan(0);

      await session.stop();
    });

    it('verifies activeStreams.length === 0 when client abruptly resets (RST/destroy) during active streaming', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'testuser',
        authType: 'password',
        password: 'testpassword',
        targetHost: '10.0.0.10',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      const endpoint = await session.start();

      for (let i = 0; i < 5; i++) {
        const clientSocket = net.connect({ host: endpoint.localHost, port: endpoint.localPort });
        await new Promise<void>((resolve, reject) => {
          clientSocket.on('error', reject);
          clientSocket.on('connect', () => {
            clientSocket.write(Buffer.from(`ABRUPT_RESET_${i}`));
          });
          clientSocket.on('data', () => {
            // Abrupt destruction without TCP FIN handshake
            clientSocket.destroy(new Error('ECONNRESET_SIMULATED'));
            resolve();
          });
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      // Verify no leaked streams remain after abrupt disconnects
      expect(mockClient.activeStreams.length).toBe(0);

      await session.stop();
    });
  });

  // =========================================================================
  // Requirement 2: Dual Independent Tunnels & Socket Crosstalk Isolation
  // =========================================================================
  describe('Dual Independent Tunnels without Socket Crosstalk', () => {
    it('runs two distinct tunnels concurrently with zero socket or data crosstalk', async () => {
      const client1 = new MockSSHClient();
      const client2 = new MockSSHClient();

      const session1 = new SSHTunnelSession({
        enabled: true,
        host: 'bastion1.prod.internal',
        port: 22,
        user: 'user1',
        authType: 'password',
        password: 'pass1',
        targetHost: 'mysql-primary.internal',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => client1,
      });

      const session2 = new SSHTunnelSession({
        enabled: true,
        host: 'bastion2.prod.internal',
        port: 22,
        user: 'user2',
        authType: 'password',
        password: 'pass2',
        targetHost: 'postgres-analytics.internal',
        targetPort: 5432,
        localPort: 0,
        clientFactory: () => client2,
      });

      const ep1 = await session1.start();
      const ep2 = await session2.start();

      expect(ep1.localPort).toBeGreaterThan(0);
      expect(ep2.localPort).toBeGreaterThan(0);
      expect(ep1.localPort).not.toBe(ep2.localPort);

      // Connect clients to both tunnels simultaneously
      const sock1 = net.connect({ host: ep1.localHost, port: ep1.localPort });
      const sock2 = net.connect({ host: ep2.localHost, port: ep2.localPort });

      const payload1 = Buffer.from('PAYLOAD_FOR_MYSQL_TUNNEL_1');
      const payload2 = Buffer.from('PAYLOAD_FOR_POSTGRES_TUNNEL_2');

      let received1 = Buffer.alloc(0);
      let received2 = Buffer.alloc(0);

      const p1 = new Promise<void>((resolve) => {
        sock1.on('data', (d) => {
          received1 = Buffer.concat([received1, d]);
          if (received1.length >= payload1.length) {
            sock1.end();
          }
        });
        sock1.on('close', () => resolve());
      });

      const p2 = new Promise<void>((resolve) => {
        sock2.on('data', (d) => {
          received2 = Buffer.concat([received2, d]);
          if (received2.length >= payload2.length) {
            sock2.end();
          }
        });
        sock2.on('close', () => resolve());
      });

      sock1.on('connect', () => sock1.write(payload1));
      sock2.on('connect', () => sock2.write(payload2));

      await Promise.all([p1, p2]);

      // Strict crosstalk verification: each tunnel received ONLY its own payload
      expect(received1.toString()).toBe(payload1.toString());
      expect(received2.toString()).toBe(payload2.toString());
      expect(received1.toString()).not.toContain('POSTGRES');
      expect(received2.toString()).not.toContain('MYSQL');

      // Verify routing destinations in mock clients
      expect(client1.forwardOutCalls[0].destIP).toBe('mysql-primary.internal');
      expect(client1.forwardOutCalls[0].destPort).toBe(3306);
      expect(client2.forwardOutCalls[0].destIP).toBe('postgres-analytics.internal');
      expect(client2.forwardOutCalls[0].destPort).toBe(5432);

      // Verify stopping tunnel 1 leaves tunnel 2 operational
      await session1.stop();
      expect(session1.isActive).toBe(false);
      expect(session2.isActive).toBe(true);

      // Send extra payload through tunnel 2
      const sock2FollowUp = net.connect({ host: ep2.localHost, port: ep2.localPort });
      const followUpPayload = Buffer.from('POST_TEARDOWN_FOLLOWUP_PAYLOAD_T2');
      let followUpReceived = Buffer.alloc(0);

      await new Promise<void>((resolve) => {
        sock2FollowUp.on('data', (d) => {
          followUpReceived = Buffer.concat([followUpReceived, d]);
          if (followUpReceived.length >= followUpPayload.length) {
            sock2FollowUp.end();
          }
        });
        sock2FollowUp.on('connect', () => sock2FollowUp.write(followUpPayload));
        sock2FollowUp.on('close', () => resolve());
      });

      expect(followUpReceived.toString()).toBe(followUpPayload.toString());

      await session2.stop();
      client1.destroy();
      client2.destroy();
    });
  });

  // =========================================================================
  // Requirement 3: Port Collision Detection (EADDRINUSE)
  // =========================================================================
  describe('Port Collision Detection (EADDRINUSE)', () => {
    it('rejects start() with EADDRINUSE when specified localPort is already occupied', async () => {
      // 1. Occupy a local TCP port
      const blocker = net.createServer();
      const occupiedPort = await new Promise<number>((resolve) => {
        blocker.listen(0, '127.0.0.1', () => {
          resolve((blocker.address() as net.AddressInfo).port);
        });
      });

      // 2. Instantiate tunnel requesting occupied port
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'user',
        authType: 'password',
        password: 'pass',
        targetHost: '10.0.0.1',
        targetPort: 3306,
        localPort: occupiedPort,
        clientFactory: () => mockClient,
      });

      session.on('error', () => {}); // Handle error event

      let caughtErr: any = null;
      try {
        await session.start();
      } catch (err) {
        caughtErr = err;
      }

      expect(caughtErr).toBeDefined();
      expect(caughtErr.code).toBe('EADDRINUSE');
      expect(session.isActive).toBe(false);

      // Clean up blocker
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    });
  });

  // =========================================================================
  // Requirement 4: Ephemeral Port Allocation (localPort: 0) Uniqueness
  // =========================================================================
  describe('Ephemeral Port Allocation Uniqueness', () => {
    it('generates 10 strictly distinct, non-zero ports for 10 concurrent ephemeral tunnels', async () => {
      const manager = new SSHTunnelManager();
      const sessionIds = Array.from({ length: 10 }, (_, i) => `sess-ephemeral-${i}`);
      const endpoints: Array<{ localPort: number; localHost: string }> = [];

      for (const id of sessionIds) {
        const ep = await manager.startTunnel(id, {
          enabled: true,
          host: 'bastion.internal',
          port: 22,
          user: 'user',
          authType: 'password',
          password: 'pass',
          targetHost: 'db.internal',
          targetPort: 3306,
          localPort: 0,
          clientFactory: () => new MockSSHClient(),
        });
        expect(ep.localPort).toBeGreaterThan(0);
        endpoints.push(ep);
      }

      const ports = endpoints.map((e) => e.localPort);
      const uniquePorts = new Set(ports);

      expect(uniquePorts.size).toBe(10); // All 10 are completely distinct

      await manager.stopAll();
    });
  });

  // =========================================================================
  // Requirement 5: MongoDB SSH Guard Enforcement & Bypass Prevention
  // =========================================================================
  describe('MongoDB SSH Guard Enforcement & Bypass Prevention', () => {
    it('strictly enforces directConnection: true when SSH is enabled', () => {
      // Regardless of what profile input specifies, applyMongoSSHGuard forces directConnection: true
      const guardResultFalse = applyMongoSSHGuard({ sshEnabled: true, directConnection: false });
      expect(guardResultFalse.directConnection).toBe(true);
      expect(guardResultFalse.sshTunnelActive).toBe(true);

      const guardResultUndefined = applyMongoSSHGuard({ sshEnabled: true });
      expect(guardResultUndefined.directConnection).toBe(true);
      expect(guardResultUndefined.sshTunnelActive).toBe(true);

      const guardResultTrue = applyMongoSSHGuard({ sshEnabled: true, directConnection: true });
      expect(guardResultTrue.directConnection).toBe(true);
      expect(guardResultTrue.sshTunnelActive).toBe(true);
    });

    it('throws MongoSSHGuardError if verifyMongoSSHGuard detects an SSH bypass attempt', () => {
      // Bypass attempt: tunnel is active, but directConnection is false
      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: false });
      }).toThrow(MongoSSHGuardError);

      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: undefined });
      }).toThrow('MongoDB SSH Guard Violation: "directConnection: true" must be enabled');

      // Legitimate: tunnel active with directConnection: true
      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: true });
      }).not.toThrow();

      // Legitimate: tunnel inactive, directConnection can be false (for standard replica set discovery)
      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: false, directConnection: false });
      }).not.toThrow();
    });

    it('MongoAdapter enforces directConnection: true on connect() when profile has SSH enabled', async () => {
      // the options the client was built with, read when it connects
      const createClient = vi.fn();
      const connect = MongoClient.prototype.connect;
      const spy = vi.spyOn(MongoClient.prototype, 'connect').mockImplementation(function (this: MongoClient) {
        createClient(this.options);
        return connect.call(this);
      });
      onTestFinished(() => spy.mockRestore());
      const adapter = new MongoAdapter();
      const profile: ConnectionProfile = {
        id: 'mongo-ssh-test-prof',
        name: 'Mongo SSH Guard Test',
        dialect: 'mongodb',
        host: '127.0.0.1',
        port: await closedPort(),
        connectionTimeoutMs: 500,
        database: 'guardtest',
        ssh: {
          enabled: true,
          host: 'bastion.internal',
          port: 22,
          user: 'sshuser',
          authType: 'password',
          password: 'sshpassword',
        },
      };

      // Connecting will attempt to open MongoClient, which will reject due to no local server,
      // but verifyMongoSSHGuard runs first and MUST pass without MongoSSHGuardError.
      const error = await adapter.connect(profile).catch((err) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).not.toBe('MongoSSHGuardError');
      expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ directConnection: true }));
    });
  });

  // =========================================================================
  // Requirement 6: Thai Unicode & Shell Meta-Character Passwords
  // =========================================================================
  describe('Thai Unicode & Shell Meta-Character Passwords through SSH', () => {
    it('preserves Thai Unicode password (รหัสผ่าน_unwalldb_ทดสอบ#555!@$) through SSH handshake', async () => {
      const thaiPassword = 'รหัสผ่าน_unwalldb_ทดสอบ#555!@$';
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'thai_ssh_user',
        authType: 'password',
        password: thaiPassword,
        targetHost: '10.0.0.1',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      await session.start();

      expect(mockClient.connectCalls.length).toBe(1);
      const passedPass = mockClient.connectCalls[0].password;
      expect(passedPass).toBe(thaiPassword);
      expect(passedPass).toContain('รหัสผ่าน');
      expect(Buffer.from(passedPass!, 'utf8').toString('utf8')).toBe(thaiPassword);

      await session.stop();
    });

    it('preserves shell and JSON meta-characters (p"a\'s$s\\w/o`r{d}:1;--) through SSH handshake', async () => {
      const shellPassword = 'p"a\'s$s\\w/o`r{d}:1;-- && rm -rf /';
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'shell_admin',
        authType: 'password',
        password: shellPassword,
        targetHost: '10.0.0.1',
        targetPort: 5432,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      await session.start();

      expect(mockClient.connectCalls.length).toBe(1);
      const passedPass = mockClient.connectCalls[0].password;
      expect(passedPass).toBe(shellPassword);

      await session.stop();
    });
  });
});
