// High-Fidelity ssh2.Client Mock for unwalldb SSH Tunnel Testing
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';

export interface SSHConnectConfig {
  host: string;
  port?: number;
  username: string;
  password?: string;
  privateKey?: string | Buffer;
  passphrase?: string;
  readyTimeout?: number;
  keepaliveInterval?: number;
  keepaliveCountMax?: number;
}

export interface SSHMockOptions {
  shouldFailAuth?: boolean;
  shouldFailConnection?: boolean;
  shouldFailForward?: boolean;
  shouldTimeout?: boolean;
  authErrorMsg?: string;
  connectionErrorMsg?: string;
  forwardErrorMsg?: string;
  latencyMs?: number;
}

export class MockSSHClient extends EventEmitter {
  public isReady: boolean = false;
  public isDestroyed: boolean = false;
  public connectCalls: SSHConnectConfig[] = [];
  public forwardOutCalls: Array<{ srcIP: string; srcPort: number; destIP: string; destPort: number }> = [];
  public activeStreams: Duplex[] = [];

  private options: SSHMockOptions;
  private timer?: NodeJS.Timeout;

  constructor(options: SSHMockOptions = {}) {
    super();
    this.options = { ...options };
  }

  public setOptions(options: Partial<SSHMockOptions>): void {
    this.options = { ...this.options, ...options };
  }

  public connect(config: SSHConnectConfig): this {
    this.connectCalls.push(config);
    this.isDestroyed = false;

    const delay = this.options.latencyMs ?? 5;

    this.timer = setTimeout(() => {
      if (this.isDestroyed) return;

      if (this.options.shouldTimeout) {
        this.emit('timeout');
        return;
      }

      if (this.options.shouldFailConnection) {
        const err = new Error(this.options.connectionErrorMsg || `connect ECONNREFUSED ${config.host}:${config.port || 22}`);
        (err as any).code = 'ECONNREFUSED';
        this.emit('error', err);
        return;
      }

      if (this.options.shouldFailAuth) {
        const err = new Error(this.options.authErrorMsg || 'All configured authentication methods failed');
        (err as any).level = 'client-authentication';
        this.emit('error', err);
        return;
      }

      // Check credentials
      if (!config.password && !config.privateKey) {
        const err = new Error('No password or private key provided for SSH authentication');
        (err as any).level = 'client-authentication';
        this.emit('error', err);
        return;
      }

      if (config.password === 'wrong_password') {
        const err = new Error('Authentication failed (password)');
        (err as any).level = 'client-authentication';
        this.emit('error', err);
        return;
      }

      this.isReady = true;
      this.emit('ready');
    }, delay);

    return this;
  }

  public forwardOut(
    srcIP: string,
    srcPort: number,
    destIP: string,
    destPort: number,
    callback: (err: Error | null, stream?: Duplex) => void
  ): this {
    this.forwardOutCalls.push({ srcIP, srcPort, destIP, destPort });

    if (!this.isReady) {
      callback(new Error('Cannot forwardOut: SSH client not in ready state'));
      return this;
    }

    if (this.options.shouldFailForward) {
      callback(new Error(this.options.forwardErrorMsg || `Channel open failed: Connect failed to ${destIP}:${destPort}`));
      return this;
    }

    // Create a bidirectional stream pair
    const clientSide = new PassThrough();
    const remoteSide = new PassThrough();

    // Cross-pipe client write to remote and remote write to client
    const duplexStream = new Duplex({
      read(size) {
        const chunk = remoteSide.read(size);
        if (chunk !== null) {
          this.push(chunk);
        } else {
          remoteSide.once('readable', () => {
            const data = remoteSide.read();
            this.push(data);
          });
        }
      },
      write(chunk, encoding, cb) {
        clientSide.write(chunk, encoding, cb);
      },
      final(cb) {
        clientSide.end();
        cb();
      },
      destroy(err, cb) {
        clientSide.destroy(err || undefined);
        remoteSide.destroy(err || undefined);
        cb(err);
      },
    });

    // Provide a simple loopback echo / ack behavior on write
    clientSide.on('data', (chunk) => {
      // Mock remote target echoes data back or acknowledges
      remoteSide.write(chunk);
    });

    this.activeStreams.push(duplexStream);

    // Evict stream from activeStreams on stream termination to prevent memory leaks
    const onStreamTerminated = () => {
      const idx = this.activeStreams.indexOf(duplexStream);
      if (idx !== -1) {
        this.activeStreams.splice(idx, 1);
      }
    };
    duplexStream.once('close', onStreamTerminated);
    duplexStream.once('end', onStreamTerminated);
    duplexStream.once('error', onStreamTerminated);

    callback(null, duplexStream);
    return this;
  }

  public end(): this {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.isReady = false;
    for (const stream of [...this.activeStreams]) {
      if (!stream.destroyed) {
        stream.destroy();
      }
    }
    this.activeStreams = [];
    this.emit('end');
    this.emit('close', false);
    return this;
  }

  public destroy(): this {
    this.isDestroyed = true;
    return this.end();
  }
}

export function createMockSSHClient(options?: SSHMockOptions): MockSSHClient {
  return new MockSSHClient(options);
}
