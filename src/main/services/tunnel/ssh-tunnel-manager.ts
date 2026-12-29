import * as net from 'node:net';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { Client as SSHClient, ConnectConfig } from 'ssh2';
import type { SSHConfig } from '@shared/types/connection';

export interface SSHTunnelTarget {
  targetHost: string;
  targetPort: number;
  localPort?: number;
  localHost?: string;
}

export interface TunnelEndpoint {
  localHost: string;
  localPort: number;
  targetHost: string;
  targetPort: number;
}

export interface TunnelStatus extends TunnelEndpoint {
  isActive: boolean;
  bytesForwarded: number;
  activeConnectionCount: number;
}

/** Trusted host key fingerprints by "host:port" */
export interface HostKeyStore {
  getHostKey(hostPort: string): string | undefined;
  setHostKey(hostPort: string, fingerprint: string): void;
}

export interface HostKeyChange {
  hostPort: string;
  knownFingerprint: string;
  newFingerprint: string;
}

export class HostKeyChangedError extends Error {
  constructor(public readonly change: HostKeyChange) {
    super(
      `SSH host key for ${change.hostPort} has changed (saved ${change.knownFingerprint}, server now sends ${change.newFingerprint}). The connection was refused.`
    );
    this.name = 'HostKeyChangedError';
  }
}

export interface SSHTunnelSessionOptions extends SSHConfig, SSHTunnelTarget {
  clientFactory?: () => any;
  autoRetryPort?: boolean;
  /** Without it the server's host key is not checked */
  hostKeys?: HostKeyStore;
}

export class MongoSSHGuardError extends Error {
  constructor(message: string = 'MongoDB SSH Guard Violation: "directConnection: true" must be enabled when connecting through an SSH tunnel.') {
    super(message);
    this.name = 'MongoSSHGuardError';
  }
}

/**
 * Validates and transforms MongoDB connection options when operating over an SSH tunnel.
 */
export function applyMongoSSHGuard(
  profileOptions: { sshEnabled?: boolean; directConnection?: boolean }
): { directConnection: boolean; sshTunnelActive: boolean } {
  const isSsh = Boolean(profileOptions.sshEnabled);

  if (isSsh) {
    return {
      directConnection: true,
      sshTunnelActive: true,
    };
  }

  return {
    directConnection: profileOptions.directConnection ?? false,
    sshTunnelActive: false,
  };
}

/**
 * Guard check enforced before driver connects.
 */
export function verifyMongoSSHGuard(options: { sshTunnelActive?: boolean; directConnection?: boolean }): void {
  if (options.sshTunnelActive && options.directConnection !== true) {
    throw new MongoSSHGuardError();
  }
}

export class SSHTunnelSession extends EventEmitter {
  public localHost: string = '127.0.0.1';
  public localPort: number = 0;
  public isActive: boolean = false;
  public bytesForwarded: number = 0;

  public readonly sshClient: any;
  private server?: net.Server;
  private activeSockets: Set<net.Socket> = new Set();
  private stopPromise?: Promise<void>;
  // Why the SSH connection was lost, even when that happened before the tunnel was up
  private lost?: Error;
  public readonly options: SSHTunnelSessionOptions;

  constructor(options: SSHTunnelSessionOptions) {
    super();
    this.options = options;
    this.localHost = options.localHost || '127.0.0.1';
    this.sshClient = options.clientFactory ? options.clientFactory() : new SSHClient();
  }

  public async start(): Promise<{ localHost: string; localPort: number }> {
    this.stopPromise = undefined;
    this.lost = undefined;
    try {
      await this.connectSSH();
      await this.startLocalServer();
      if (this.lost) throw this.lost;
    } catch (err) {
      await this.stop();
      throw err;
    }
    return { localHost: this.localHost, localPort: this.localPort };
  }

  private async connectSSH(): Promise<void> {
    const connectConfig: ConnectConfig = {
      host: this.options.host,
      port: this.options.port || 22,
      username: this.options.user,
      readyTimeout: this.options.readyTimeoutMs || 10000,
      keepaliveInterval: this.options.keepaliveIntervalMs || 15000,
      keepaliveCountMax: 3,
    };

    if (this.options.authType === 'password') {
      if (this.options.password === undefined) {
        throw new Error('SSH password authentication requested but no password provided');
      }
      connectConfig.password = this.options.password;
    } else if (this.options.authType === 'privateKey') {
      if (this.options.privateKeyPath) {
        if (!fs.existsSync(this.options.privateKeyPath)) {
          const err: any = new Error(`Cannot read key file at ${this.options.privateKeyPath}`);
          err.code = 'ENOENT';
          throw err;
        }
        connectConfig.privateKey = fs.readFileSync(this.options.privateKeyPath, 'utf8');
      } else if (this.options.privateKey) {
        connectConfig.privateKey = this.options.privateKey;
      } else {
        throw new Error('SSH private key authentication requested but no key provided');
      }

      if (this.options.passphrase) {
        connectConfig.passphrase = this.options.passphrase;
      }
    }

    // Host key: compare during the handshake, remember it once the connection is ready
    const hostKeys = this.options.hostKeys;
    const hostPort = `${connectConfig.host}:${connectConfig.port}`;
    let newKey: string | undefined;
    let refusal: Error | undefined;
    if (hostKeys) {
      connectConfig.hostVerifier = (key: Buffer) => {
        try {
          const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
          const known = hostKeys.getHostKey(hostPort);
          if (!known) newKey = fingerprint;
          else if (known !== fingerprint) {
            throw new HostKeyChangedError({ hostPort, knownFingerprint: known, newFingerprint: fingerprint });
          }
          return true;
        } catch (err: any) {
          refusal = err;
          return false;
        }
      };
    }

    // Kept for the life of the client: an 'error' nobody listens to would crash the process
    const onLost = (err: Error) => {
      this.lost = err;
      this.handleFatalError(err);
    };
    this.sshClient.on('error', onLost);
    this.sshClient.on('close', () => onLost(new Error('SSH connection closed unexpectedly')));

    return new Promise<void>((resolve, reject) => {
      let resolved = false;

      const onReady = () => {
        if (resolved) return;
        resolved = true;
        cleanup();
        try {
          if (newKey) hostKeys!.setHostKey(hostPort, newKey);
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      const onError = (err: Error) => {
        if (resolved) return;
        resolved = true;
        cleanup();
        reject(refusal ?? err);
      };

      const onTimeout = () => {
        if (resolved) return;
        resolved = true;
        cleanup();
        reject(new Error(`SSH connection timed out after ${connectConfig.readyTimeout}ms`));
      };

      const cleanup = () => {
        this.sshClient.removeListener('ready', onReady);
        this.sshClient.removeListener('error', onError);
        this.sshClient.removeListener('timeout', onTimeout);
      };

      this.sshClient.once('ready', onReady);
      this.sshClient.once('error', onError);
      this.sshClient.once('timeout', onTimeout);

      this.sshClient.connect(connectConfig);
    });
  }

  private async startLocalServer(): Promise<void> {
    const desiredPort = this.options.localPort ?? 0;

    return new Promise<void>((resolve, reject) => {
      this.server = net.createServer((clientSocket) => {
        this.handleIncomingClient(clientSocket);
      });

      this.server.on('error', (err: any) => {
        reject(err);
        if (this.listenerCount('error') > 0) this.emit('error', err);
      });

      this.server.listen(desiredPort, this.localHost, () => {
        const addr = this.server?.address() as net.AddressInfo;
        this.localPort = addr.port;
        this.isActive = true;
        resolve();
      });
    });
  }

  private handleIncomingClient(clientSocket: net.Socket): void {
    this.activeSockets.add(clientSocket);
    let forwardedStream: any = null;
    let isTerminated = false;

    const cleanup = () => {
      if (isTerminated) return;
      isTerminated = true;

      this.activeSockets.delete(clientSocket);

      if (forwardedStream && !forwardedStream.destroyed) {
        forwardedStream.destroy();
      }
      if (!clientSocket.destroyed) {
        clientSocket.destroy();
      }
    };

    clientSocket.once('close', cleanup);
    clientSocket.on('error', cleanup);
    clientSocket.once('end', cleanup);

    const forward = () => this.sshClient.forwardOut(
      clientSocket.remoteAddress || '127.0.0.1',
      clientSocket.remotePort || 0,
      this.options.targetHost,
      this.options.targetPort,
      (err: Error | null, stream?: any) => {
        if (err || !stream) {
          cleanup();
          return;
        }

        forwardedStream = stream;

        if (clientSocket.destroyed) {
          cleanup();
          return;
        }

        stream.once('close', cleanup);
        stream.on('error', cleanup);
        stream.once('end', cleanup);

        clientSocket.pipe(stream);
        stream.pipe(clientSocket);

        clientSocket.on('data', (chunk: Buffer) => {
          this.bytesForwarded += chunk.length;
        });
        stream.on('data', (chunk: Buffer) => {
          this.bytesForwarded += chunk.length;
        });
      }
    );

    // forwardOut throws once the SSH connection is gone
    try {
      forward();
    } catch {
      cleanup();
    }
  }

  private handleFatalError(err: Error): void {
    if (!this.isActive) return;
    // closes the local port, so nothing can connect to a tunnel that leads nowhere
    void this.stop();
    this.emit('down', err);
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
  }

  public getStatus(): TunnelStatus {
    return {
      isActive: this.isActive,
      localHost: this.localHost,
      localPort: this.localPort,
      targetHost: this.options.targetHost,
      targetPort: this.options.targetPort,
      bytesForwarded: this.bytesForwarded,
      activeConnectionCount: this.activeSockets.size,
    };
  }

  public async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.stopPromise = (async () => {
      this.isActive = false;

      for (const socket of this.activeSockets) {
        try {
          socket.destroy();
        } catch {}
      }
      this.activeSockets.clear();

      const serverToClose = this.server;
      this.server = undefined;

      if (serverToClose) {
        await new Promise<void>((resolve) => {
          serverToClose.close(() => resolve());
        });
        serverToClose.removeAllListeners();
      }

      if (typeof this.sshClient.destroy === 'function') {
        try {
          this.sshClient.destroy();
        } catch {}
      } else if (typeof this.sshClient.end === 'function') {
        try {
          this.sshClient.end();
        } catch {}
      }

      this.localPort = 0;
    })();

    return this.stopPromise;
  }
}

export class SSHTunnelManager {
  private sessions: Map<string, SSHTunnelSession> = new Map();
  private readonly hostKeys: HostKeyStore;
  private readonly confirmHostKeyChange?: (change: HostKeyChange) => Promise<boolean>;
  private readonly asking: Set<string> = new Set();

  constructor(
    options: {
      hostKeys?: HostKeyStore;
      /** Asks the user whether to trust a changed key; without it the key stays refused */
      confirmHostKeyChange?: (change: HostKeyChange) => Promise<boolean>;
    } = {}
  ) {
    const memory = new Map<string, string>();
    this.hostKeys = options.hostKeys ?? {
      getHostKey: (hostPort) => memory.get(hostPort),
      setHostKey: (hostPort, fingerprint) => void memory.set(hostPort, fingerprint),
    };
    this.confirmHostKeyChange = options.confirmHostKeyChange;
  }

  private async start(tunnel: SSHTunnelSession): Promise<{ localHost: string; localPort: number }> {
    try {
      return await tunnel.start();
    } catch (err) {
      if (err instanceof HostKeyChangedError) this.askToTrust(err.change);
      throw err;
    }
  }

  // Not awaited: the connection fails now, and the user connects again after trusting the key
  private askToTrust(change: HostKeyChange): void {
    if (!this.confirmHostKeyChange || this.asking.has(change.hostPort)) return;
    this.asking.add(change.hostPort);
    this.confirmHostKeyChange(change)
      .then((trust) => {
        if (trust) this.hostKeys.setHostKey(change.hostPort, change.newFingerprint);
      })
      .catch((err) => console.error(`[SSHTunnelManager] Could not trust the host key of ${change.hostPort}:`, err))
      .finally(() => this.asking.delete(change.hostPort));
  }

  public async startTunnel(
    sessionId: string,
    options: SSHTunnelSessionOptions
  ): Promise<{ localHost: string; localPort: number }> {
    if (this.sessions.has(sessionId)) {
      await this.stopTunnel(sessionId);
    }

    const tunnel = new SSHTunnelSession({ ...options, hostKeys: this.hostKeys });
    const result = await this.start(tunnel);
    this.sessions.set(sessionId, tunnel);
    return result;
  }

  public getTunnel(sessionId: string): SSHTunnelSession | undefined {
    return this.sessions.get(sessionId);
  }

  public async createEphemeralTunnel(
    sshConfig: SSHConfig,
    target: SSHTunnelTarget
  ): Promise<SSHTunnelSession> {
    const session = new SSHTunnelSession({
      ...sshConfig,
      ...target,
      localPort: target.localPort ?? 0,
      localHost: target.localHost ?? '127.0.0.1',
      hostKeys: this.hostKeys,
    });
    await this.start(session);
    return session;
  }

  public async stopTunnel(sessionId: string): Promise<void> {
    const tunnel = this.sessions.get(sessionId);
    if (tunnel) {
      await tunnel.stop();
      this.sessions.delete(sessionId);
    }
  }

  public async stopAll(): Promise<void> {
    for (const [id, tunnel] of this.sessions.entries()) {
      try {
        await tunnel.stop();
      } catch (err) {
        console.error(`Error stopping tunnel session ${id}:`, err);
      }
    }
    this.sessions.clear();
  }
}
