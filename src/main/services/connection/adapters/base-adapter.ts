import { EventEmitter } from 'node:events';
import type {
  ConnectionProfile,
  ConnectionTestResult,
  ConnectionStatus,
  DatabaseDialect,
  IDatabaseAdapter,
  QueryResult,
  ServerInfo,
} from '@shared/types/connection';

export abstract class BaseAdapter extends EventEmitter implements IDatabaseAdapter {
  public abstract readonly dialect: DatabaseDialect;
  protected status: ConnectionStatus = 'DISCONNECTED';
  protected keepaliveTimer: NodeJS.Timeout | null = null;
  protected currentProfile?: ConnectionProfile;
  protected currentServerInfo?: ServerInfo;

  public getStatus(): ConnectionStatus {
    return this.status;
  }

  protected setStatus(status: ConnectionStatus, message?: string): void {
    this.status = status;
    this.emit('status-change', {
      dialect: this.dialect,
      status,
      message,
      timestamp: Date.now(),
    });
  }

  public abstract connect(profile: ConnectionProfile, password?: string): Promise<void>;
  public abstract disconnect(): Promise<void>;
  public abstract ping(): Promise<boolean>;
  public abstract query<T = any>(sqlOrCommand: string, params?: any[]): Promise<QueryResult<T>>;
  public abstract listDatabases(): Promise<string[]>;
  public abstract getServerInfo(): Promise<ServerInfo>;

  public async queryWithCancelToken<T = any>(
    sqlOrCommand: string,
    params?: any[],
    _queryId?: string
  ): Promise<QueryResult<T>> {
    return this.query<T>(sqlOrCommand, params);
  }

  public async cancelQuery(_queryId: string): Promise<boolean> {
    return false;
  }

  public async testConnection(profile: ConnectionProfile, password?: string): Promise<ConnectionTestResult> {
    const startTime = performance.now();
    try {
      await this.connect(profile, password);
      await this.ping();
      const latencyMs = Math.max(1, Math.round(performance.now() - startTime));
      const serverInfo = await this.getServerInfo();
      return {
        success: true,
        latencyMs,
        serverVersion: serverInfo.version ? `${this.getDialectName()} ${serverInfo.version}` : this.getDialectName(),
        message: 'Connection successful',
      };
    } catch (err: any) {
      return {
        success: false,
        latencyMs: 0,
        error: err.message || 'Connection failed',
      };
    } finally {
      try {
        await this.disconnect();
      } catch {
        // Safe disconnect cleanup on probe
      }
    }
  }

  public startKeepalive(intervalSec: number = 30): void {
    this.stopKeepalive();
    if (intervalSec <= 0) return;

    const intervalMs = intervalSec * 1000;
    this.keepaliveTimer = setInterval(async () => {
      try {
        await this.ping();
      } catch (err: any) {
        this.stopKeepalive();
        this.setStatus('ERROR', err.message || 'Keepalive ping failed');
        this.emit('error', err);
      }
    }, intervalMs);
  }

  public stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  protected getDialectName(): string {
    switch (this.dialect) {
      case 'mysql':
        return 'MySQL';
      case 'postgres':
        return 'PostgreSQL';
      case 'sqlite':
        return 'node:sqlite';
      case 'mongodb':
        return 'MongoDB';
      default:
        return this.dialect;
    }
  }
}
