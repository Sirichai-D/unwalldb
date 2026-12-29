// SSH Port Forwarding Tunnel Fixture combining MockSSHClient and real Node net.createServer loopback
import * as net from 'node:net';
import { EventEmitter } from 'node:events';
import { MockSSHClient, SSHMockOptions } from '../mocks/ssh-mock';

export interface SSHTunnelConfig {
  sshHost: string;
  sshPort?: number;
  sshUser: string;
  authType?: 'password' | 'privateKey';
  password?: string;
  privateKey?: string | Buffer;
  targetHost: string;
  targetPort: number;
  localPort?: number; // 0 for ephemeral
}

export interface TunnelStatus {
  isActive: boolean;
  localHost: string;
  localPort: number;
  targetHost: string;
  targetPort: number;
  bytesForwarded: number;
  activeConnectionCount: number;
}

export class SSHTunnelFixture extends EventEmitter {
  public localHost: string = '127.0.0.1';
  public localPort: number = 0;
  public isActive: boolean = false;
  public bytesForwarded: number = 0;

  public readonly sshClient: MockSSHClient;
  private server?: net.Server;
  private activeSockets: Set<net.Socket> = new Set();
  private lastConfig?: SSHTunnelConfig;

  constructor(mockOptions?: SSHMockOptions) {
    super();
    this.sshClient = new MockSSHClient(mockOptions);
  }

  public async startTunnel(config: SSHTunnelConfig): Promise<{ localPort: number; localHost: string }> {
    this.lastConfig = config;

    // 1. Establish SSH connection
    await new Promise<void>((resolve, reject) => {
      this.sshClient.once('ready', () => resolve());
      this.sshClient.once('error', (err) => reject(err));

      this.sshClient.connect({
        host: config.sshHost,
        port: config.sshPort || 22,
        username: config.sshUser,
        password: config.password,
        privateKey: config.privateKey,
      });
    });

    // 2. Start local TCP server forwarder
    const desiredPort = config.localPort ?? 0;

    await new Promise<void>((resolve, reject) => {
      this.server = net.createServer((clientSocket) => {
        this.activeSockets.add(clientSocket);
        let forwardedStream: any = null;

        const cleanupSocket = () => {
          this.activeSockets.delete(clientSocket);
          if (forwardedStream && !forwardedStream.destroyed) {
            forwardedStream.destroy();
          }
        };

        clientSocket.on('close', cleanupSocket);
        clientSocket.on('error', cleanupSocket);

        // Request SSH channel forwarding
        this.sshClient.forwardOut(
          clientSocket.remoteAddress || '127.0.0.1',
          clientSocket.remotePort || 0,
          config.targetHost,
          config.targetPort,
          (err, stream) => {
            if (err || !stream) {
              clientSocket.destroy(err || new Error('Stream negotiation failed'));
              return;
            }

            forwardedStream = stream;

            if (clientSocket.destroyed) {
              stream.destroy();
              return;
            }

            stream.on('close', () => {
              if (!clientSocket.destroyed) {
                clientSocket.destroy();
              }
            });

            stream.on('error', () => {
              if (!clientSocket.destroyed) {
                clientSocket.destroy();
              }
            });

            // Pipe clientSocket <-> SSH duplex stream
            clientSocket.pipe(stream);
            stream.pipe(clientSocket);

            clientSocket.on('data', (chunk) => {
              this.bytesForwarded += chunk.length;
            });

            stream.on('data', (chunk) => {
              this.bytesForwarded += chunk.length;
            });
          }
        );
      });

      this.server.on('error', (err) => {
        this.emit('error', err);
        reject(err);
      });

      this.server.listen(desiredPort, this.localHost, () => {
        const addr = this.server?.address() as net.AddressInfo;
        this.localPort = addr.port;
        this.isActive = true;
        resolve();
      });
    });

    return { localPort: this.localPort, localHost: this.localHost };
  }

  public getStatus(): TunnelStatus {
    return {
      isActive: this.isActive,
      localHost: this.localHost,
      localPort: this.localPort,
      targetHost: this.lastConfig?.targetHost || '',
      targetPort: this.lastConfig?.targetPort || 0,
      bytesForwarded: this.bytesForwarded,
      activeConnectionCount: this.activeSockets.size,
    };
  }

  public async stopTunnel(): Promise<void> {
    this.isActive = false;

    // Destroy all active client sockets
    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();

    // Close TCP server
    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server?.close(() => resolve());
      });
      this.server.removeAllListeners();
      this.server = undefined;
    }

    // Close SSH client
    this.sshClient.destroy();
    this.localPort = 0;
  }

  public async teardown(): Promise<void> {
    await this.stopTunnel();
    this.bytesForwarded = 0;
  }
}

export function createSSHTunnelFixture(mockOptions?: SSHMockOptions): SSHTunnelFixture {
  return new SSHTunnelFixture(mockOptions);
}
