// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as net from 'node:net';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import ssh2 from 'ssh2';
import { SSHTunnelManager, SSHTunnelSession } from '../../src/main/services/tunnel/ssh-tunnel-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { installProcessGuards } from '../../src/main/process-guards';
import type { SSHConfig } from '../../src/shared/types/connection';

const newHostKey = () => ssh2.utils.generateKeyPairSync('ed25519').private;

/** An SSH server on 127.0.0.1 that accepts anyone and forwards TCP. */
async function startSshServer(hostKey = newHostKey(), port = 0) {
  const sockets = new Set<net.Socket>();
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => ctx.accept());
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        const target = net.connect(info.destPort, info.destIP, () => {
          const channel = accept();
          channel.pipe(target).pipe(channel);
        });
        target.on('error', () => reject());
        sockets.add(target);
      });
    });
    sockets.add((client as any)._sock);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    kill: async () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const sshConfig = (port: number): SSHConfig => ({
  enabled: true,
  host: '127.0.0.1',
  port,
  user: 'deploy',
  authType: 'password',
  password: 'secret',
});

const isListening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(condition()).toBe(true);
};

describe('Unit: SSH tunnel hardening', () => {
  const target = { targetHost: '127.0.0.1', targetPort: 1 };
  let cleanups: Array<() => unknown>;
  let uncaught: unknown[];
  const onUncaught = (err: unknown) => uncaught.push(err);
  let tempDir: string;

  beforeEach(() => {
    cleanups = [];
    uncaught = [];
    process.on('uncaughtException', onUncaught);
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-tunnel-'));
  });

  afterEach(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    process.off('uncaughtException', onUncaught);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const server = async (hostKey?: string, port?: number) => {
    const s = await startSshServer(hostKey, port);
    cleanups.push(s.kill);
    return s;
  };

  it('closes the local port and reports once when the SSH server dies mid-use', async () => {
    const sshServer = await server();
    const echo = net.createServer((s) => s.pipe(s));
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    const manager = new SSHTunnelManager();
    cleanups.push(() => manager.stopAll(), () => echo.close());
    const { localPort } = await manager.startTunnel('s', {
      ...sshConfig(sshServer.port),
      targetHost: '127.0.0.1',
      targetPort: (echo.address() as net.AddressInfo).port,
    });
    const tunnel = manager.getTunnel('s')!;
    let drops = 0;
    tunnel.on('down', () => drops++);

    const client = net.connect(localPort, '127.0.0.1');
    client.on('error', () => {});
    client.write('ping');
    await new Promise((resolve) => client.once('data', resolve));

    await sshServer.kill();
    await until(() => !tunnel.isActive);

    expect(await isListening(localPort)).toBe(false);
    await until(() => client.destroyed);
    expect(drops).toBe(1);
    expect(uncaught).toEqual([]);
  });

  it('destroys the client socket when forwardOut throws', async () => {
    const mock: any = Object.assign(new EventEmitter(), {
      connect() {
        setImmediate(() => mock.emit('ready'));
      },
      forwardOut() {
        throw new Error('Not connected');
      },
      end() {},
    });
    const session = new SSHTunnelSession({ ...sshConfig(22), ...target, clientFactory: () => mock });
    cleanups.push(() => session.stop());
    const { localPort } = await session.start();

    const client = net.connect(localPort, '127.0.0.1');
    client.on('error', () => {});
    await new Promise((resolve) => client.once('close', resolve));
    expect(uncaught).toEqual([]);
  });

  it('rejects, rather than throwing, when the local port is taken, and ends the SSH client', async () => {
    const sshServer = await server();
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => blocker.close());
    const session = new SSHTunnelSession({
      ...sshConfig(sshServer.port),
      ...target,
      localPort: (blocker.address() as net.AddressInfo).port,
    });
    let closed = false;
    session.sshClient.on('close', () => (closed = true));

    await expect(session.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await until(() => closed);
  });

  it('survives a second error from a client that failed to connect', async () => {
    const session = new SSHTunnelSession({ ...sshConfig(1), ...target });
    await expect(session.start()).rejects.toThrow();
    expect(() => session.sshClient.emit('error', new Error('late'))).not.toThrow();
  });

  it('disconnects the session and says why when its tunnel dies', async () => {
    const sshServer = await server();
    const store = new ProfileStore({ storageDir: tempDir });
    const adapter = Object.assign(new EventEmitter(), {
      disconnected: false,
      connect: async () => {},
      ping: async () => true,
      getServerInfo: async () => ({ version: '8', dialect: 'mysql' }),
      listDatabases: async () => [],
      disconnect: async () => {
        adapter.disconnected = true;
      },
    });
    const manager = new ConnectionManager({ profileStore: store, adapterFactory: () => adapter as any });
    cleanups.push(() => manager.disconnectAll());
    const statuses: string[] = [];
    const drops: any[] = [];
    manager.onStatusChange((e) => statuses.push(e.status));
    manager.on('tunnel-down', (e) => drops.push(e));
    const profileId = await store.saveProfile({
      id: 'p',
      name: 'Behind bastion',
      dialect: 'mysql',
      host: 'db',
      ssh: sshConfig(sshServer.port),
    });
    const { sessionId } = await manager.connect(profileId);

    await sshServer.kill();
    await until(() => statuses.includes('DISCONNECTED'));

    expect(manager.getSession(sessionId)).toBeUndefined();
    expect(adapter.disconnected).toBe(true);
    expect(drops).toEqual([expect.objectContaining({ sessionId, name: 'Behind bastion' })]);
    expect(uncaught).toEqual([]);
  });

  it('fails the connect when the tunnel dies while the database is connecting', async () => {
    const sshServer = await server();
    const store = new ProfileStore({ storageDir: tempDir });
    let manager: ConnectionManager;
    const adapter = Object.assign(new EventEmitter(), {
      connect: async () => {},
      ping: async () => true,
      getServerInfo: async () => ({ version: '8', dialect: 'mysql' }),
      // the last step before the session is registered
      listDatabases: async () => {
        await sshServer.kill();
        await until(() => !manager.sshTunnelManager.getTunnel(connecting)!.isActive);
        return [];
      },
      disconnect: async () => {},
    });
    manager = new ConnectionManager({ profileStore: store, adapterFactory: () => adapter as any });
    cleanups.push(() => manager.disconnectAll());
    let connecting = '';
    manager.onStatusChange((e) => (connecting = e.sessionId!));
    const profileId = await store.saveProfile({
      id: 'p',
      name: 'Behind bastion',
      dialect: 'mysql',
      host: 'db',
      ssh: sshConfig(sshServer.port),
    });

    await expect(manager.connect(profileId)).rejects.toThrow('closed while connecting');
    expect(manager.getActiveSessions()).toEqual([]);
  });

  describe('host keys', () => {
    const connectOnce = async (manager: SSHTunnelManager, port: number) => {
      const tunnel = await manager.createEphemeralTunnel(sshConfig(port), target);
      await tunnel.stop();
    };

    it('remembers the key of the first connection, across restarts', async () => {
      const first = await server();
      await connectOnce(new SSHTunnelManager({ hostKeys: new ProfileStore({ storageDir: tempDir }) }), first.port);
      await first.kill();

      await server(newHostKey(), first.port);
      const manager = new SSHTunnelManager({ hostKeys: new ProfileStore({ storageDir: tempDir }) });
      await expect(connectOnce(manager, first.port)).rejects.toThrow(/host key .* has changed/i);
      // no confirm callback: stays rejected
      await expect(connectOnce(manager, first.port)).rejects.toThrow(/has changed/);
    });

    it('accepts a changed key only after the user trusts it', async () => {
      const asked: any[] = [];
      let answer = false;
      const manager = new SSHTunnelManager({
        confirmHostKeyChange: async (change) => {
          asked.push(change);
          return answer;
        },
      });
      const first = await server();
      await connectOnce(manager, first.port);
      await first.kill();
      await server(newHostKey(), first.port);

      await expect(connectOnce(manager, first.port)).rejects.toThrow(/has changed/);
      await expect(connectOnce(manager, first.port)).rejects.toThrow(/has changed/);
      answer = true;
      await expect(connectOnce(manager, first.port)).rejects.toThrow(/has changed/);
      await connectOnce(manager, first.port);

      expect(asked).toHaveLength(3);
      expect(asked[0].hostPort).toBe(`127.0.0.1:${first.port}`);
      expect(asked[0].newFingerprint).toMatch(/^SHA256:/);
      expect(asked[0].newFingerprint).not.toBe(asked[0].knownFingerprint);
    });

    it('refuses to connect when known_hosts.json is damaged, and leaves it alone', async () => {
      const sshServer = await server();
      fs.writeFileSync(path.join(tempDir, 'known_hosts.json'), 'garbage');
      const manager = new SSHTunnelManager({ hostKeys: new ProfileStore({ storageDir: tempDir }) });

      await expect(connectOnce(manager, sshServer.port)).rejects.toThrow('known_hosts.json');
      expect(fs.readFileSync(path.join(tempDir, 'known_hosts.json'), 'utf8')).toBe('garbage');
    });
  });

  it('logs uncaught errors to a file without throwing', () => {
    const emitter = new EventEmitter();
    const logFile = path.join(tempDir, 'logs', 'main-errors.log');
    installProcessGuards(logFile, emitter);

    emitter.emit('uncaughtException', new Error('boom'));
    emitter.emit('unhandledRejection', 'nope');
    const log = fs.readFileSync(logFile, 'utf8');
    expect(log).toContain('uncaughtException');
    expect(log).toContain('boom');
    expect(log).toContain('unhandledRejection');
    expect(log).toContain('nope');

    const unwritable = new EventEmitter();
    installProcessGuards(tempDir, unwritable);
    expect(() => unwritable.emit('uncaughtException', new Error('boom'))).not.toThrow();
  });
});
