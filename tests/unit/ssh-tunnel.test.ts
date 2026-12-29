// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as net from 'node:net';
import {
  SSHTunnelSession,
  SSHTunnelManager,
  applyMongoSSHGuard,
  verifyMongoSSHGuard,
  MongoSSHGuardError,
} from '../../src/main/services/tunnel/ssh-tunnel-manager';
import { MockSSHClient } from '../mocks/ssh-mock';

describe('Unit: SSHTunnelSession & SSHTunnelManager', () => {
  let mockClient: MockSSHClient;

  beforeEach(() => {
    mockClient = new MockSSHClient();
  });

  afterEach(() => {
    mockClient.destroy();
    vi.clearAllMocks();
  });

  describe('SSHTunnelSession with MockSSHClient', () => {
    it('starts tunnel and allocates ephemeral local port', async () => {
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
      expect(endpoint.localHost).toBe('127.0.0.1');
      expect(endpoint.localPort).toBeGreaterThan(0);
      expect(session.isActive).toBe(true);

      const status = session.getStatus();
      expect(status.isActive).toBe(true);
      expect(status.targetHost).toBe('10.0.0.10');
      expect(status.targetPort).toBe(3306);

      await session.stop();
      expect(session.isActive).toBe(false);
      expect(session.localPort).toBe(0);
    });

    it('relays TCP socket data through forwardOut stream and evicts terminated streams', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'testuser',
        authType: 'password',
        password: 'testpassword',
        targetHost: '10.0.0.10',
        targetPort: 5432,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      const endpoint = await session.start();

      // Connect real TCP socket to local forwarder port
      const clientSocket = net.connect({ host: endpoint.localHost, port: endpoint.localPort });
      const testData = Buffer.from('UNIT_TEST_FORWARD_DATA');

      const receivedEcho = await new Promise<Buffer>((resolve, reject) => {
        clientSocket.on('error', reject);
        clientSocket.on('data', (data) => resolve(data));
        clientSocket.on('connect', () => {
          clientSocket.write(testData);
        });
      });

      expect(receivedEcho.toString()).toBe(testData.toString());
      expect(session.bytesForwarded).toBeGreaterThan(0);

      // Close client socket
      await new Promise<void>((resolve) => {
        clientSocket.on('close', () => resolve());
        clientSocket.end();
      });

      // Stream should be cleanly evicted from mockClient.activeStreams
      expect(mockClient.activeStreams.length).toBe(0);

      await session.stop();
    });

    it('rejects on SSH handshake failure', async () => {
      const failingClient = new MockSSHClient({ shouldFailAuth: true });
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.test.internal',
        port: 22,
        user: 'testuser',
        authType: 'password',
        password: 'wrong_password',
        targetHost: '10.0.0.10',
        targetPort: 3306,
        clientFactory: () => failingClient,
      });

      await expect(session.start()).rejects.toThrow('All configured authentication methods failed');
      expect(session.isActive).toBe(false);
    });
  });

  describe('SSHTunnelManager Registry', () => {
    it('manages multiple sessions and stops all cleanly', async () => {
      const manager = new SSHTunnelManager();

      const ep1 = await manager.startTunnel('sess-1', {
        enabled: true,
        host: 'bastion1.internal',
        port: 22,
        user: 'user1',
        authType: 'password',
        password: 'pass',
        targetHost: 'db1',
        targetPort: 3306,
        clientFactory: () => new MockSSHClient(),
      });

      const ep2 = await manager.startTunnel('sess-2', {
        enabled: true,
        host: 'bastion2.internal',
        port: 22,
        user: 'user2',
        authType: 'password',
        password: 'pass',
        targetHost: 'db2',
        targetPort: 5432,
        clientFactory: () => new MockSSHClient(),
      });

      expect(ep1.localPort).toBeGreaterThan(0);
      expect(ep2.localPort).toBeGreaterThan(0);
      expect(ep1.localPort).not.toBe(ep2.localPort);

      expect(manager.getTunnel('sess-1')?.isActive).toBe(true);
      expect(manager.getTunnel('sess-2')?.isActive).toBe(true);

      await manager.stopTunnel('sess-1');
      expect(manager.getTunnel('sess-1')).toBeUndefined();
      expect(manager.getTunnel('sess-2')?.isActive).toBe(true);

      await manager.stopAll();
      expect(manager.getTunnel('sess-2')).toBeUndefined();
    });
  });

  describe('MongoDB SSH Guard Enforcement', () => {
    it('applyMongoSSHGuard sets directConnection: true when sshEnabled is true', () => {
      const res = applyMongoSSHGuard({ sshEnabled: true });
      expect(res.directConnection).toBe(true);
      expect(res.sshTunnelActive).toBe(true);
    });

    it('applyMongoSSHGuard preserves directConnection when sshEnabled is false', () => {
      const res1 = applyMongoSSHGuard({ sshEnabled: false, directConnection: false });
      expect(res1.directConnection).toBe(false);
      expect(res1.sshTunnelActive).toBe(false);

      const res2 = applyMongoSSHGuard({ sshEnabled: false, directConnection: true });
      expect(res2.directConnection).toBe(true);
      expect(res2.sshTunnelActive).toBe(false);
    });

    it('verifyMongoSSHGuard throws MongoSSHGuardError when tunnel is active without directConnection', () => {
      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: false });
      }).toThrow(MongoSSHGuardError);

      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: true });
      }).not.toThrow();

      expect(() => {
        verifyMongoSSHGuard({ sshTunnelActive: false, directConnection: false });
      }).not.toThrow();
    });
  });
});
