// High-Fidelity PostgreSQL Fixture simulating pg.Pool and pg.Client
import { EventEmitter } from 'node:events';

export interface PostgresConnectionConfig {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  connectionTimeoutMillis?: number;
  ssl?: boolean | {
    ca?: string;
    cert?: string;
    key?: string;
    rejectUnauthorized?: boolean;
  };
  max?: number; // pool size
}

export interface PostgresQueryResult<T = any> {
  rows: T[];
  rowCount: number;
  command: string;
}

export class PostgresMockClient extends EventEmitter {
  public isReleased: boolean = false;
  private fixture: PostgresFixture;

  constructor(fixture: PostgresFixture) {
    super();
    this.fixture = fixture;
  }

  public async query<T = any>(sql: string, _params?: any[]): Promise<PostgresQueryResult<T>> {
    if (this.isReleased) {
      throw new Error('Client has already been released to pool');
    }
    return this.fixture.query<T>(sql, _params);
  }

  public release(): void {
    if (!this.isReleased) {
      this.isReleased = true;
      this.fixture._onClientReleased(this);
    }
  }
}

export class PostgresFixture extends EventEmitter {
  public databases: Set<string> = new Set(['postgres', 'template1', 'testdb']);
  public inUseDatabases: Set<string> = new Set();
  public settings: Map<string, string> = new Map([
    ['version', 'PostgreSQL 16.2 on x86_64-pc-windows-msvc, compiled by Visual C++ build 1937, 64-bit'],
    ['server_encoding', 'UTF8'],
    ['client_encoding', 'UTF8'],
    ['lc_collate', 'en_US.UTF-8'],
    ['lc_ctype', 'en_US.UTF-8'],
    ['max_connections', '100'],
  ]);

  public activeClients: Set<PostgresMockClient> = new Set();
  public totalConnectionsCreated: number = 0;
  public queryLogs: string[] = [];
  public lastConfig?: PostgresConnectionConfig;
  public isEnded: boolean = false;

  // Fault simulation
  private authError: boolean = false;
  private connectionRefused: boolean = false;
  private duplicateDbError: boolean = false;
  private dbInUseError: boolean = false;

  constructor() {
    super();
  }

  public simulateAuthFailure(enable: boolean = true): this {
    this.authError = enable;
    return this;
  }

  public simulateConnectionRefused(enable: boolean = true): this {
    this.connectionRefused = enable;
    return this;
  }

  public simulateDuplicateDb(enable: boolean = true): this {
    this.duplicateDbError = enable;
    return this;
  }

  public simulateDbInUse(enable: boolean = true): this {
    this.dbInUseError = enable;
    return this;
  }

  public async connect(config?: PostgresConnectionConfig): Promise<PostgresMockClient> {
    if (this.isEnded) {
      throw new Error('Cannot connect: pool has been ended');
    }
    if (config) this.lastConfig = config;

    await new Promise((resolve) => setTimeout(resolve, 5));

    if (this.connectionRefused || config?.host === 'unreachable.host') {
      const err: any = new Error(`connect ECONNREFUSED ${config?.host || '127.0.0.1'}:${config?.port || 5432}`);
      err.code = 'ECONNREFUSED';
      this.emit('error', err);
      throw err;
    }

    if (this.authError || config?.user === 'invalid_user' || config?.password === 'wrong_password') {
      const err: any = new Error(`password authentication failed for user "${config?.user || 'postgres'}"`);
      err.code = '28P01';
      err.routine = 'auth_failed';
      this.emit('error', err);
      throw err;
    }

    const client = new PostgresMockClient(this);
    this.activeClients.add(client);
    this.totalConnectionsCreated++;
    return client;
  }

  public async query<T = any>(sql: string, _params?: any[]): Promise<PostgresQueryResult<T>> {
    if (this.isEnded) {
      throw new Error('Cannot execute query: pool has been ended');
    }

    const trimmed = sql.trim();
    this.queryLogs.push(trimmed);

    // SELECT 1
    if (/^SELECT\s+1\b/i.test(trimmed)) {
      return {
        rows: [{ '?column?': 1 } as any],
        rowCount: 1,
        command: 'SELECT',
      };
    }

    // SELECT version()
    if (/^SELECT\s+version\(\)/i.test(trimmed)) {
      return {
        rows: [{ version: this.settings.get('version') } as any],
        rowCount: 1,
        command: 'SELECT',
      };
    }

    // SELECT datname FROM pg_database
    if (/FROM\s+pg_database/i.test(trimmed)) {
      const rows = Array.from(this.databases).map((db) => ({ datname: db } as any));
      return {
        rows,
        rowCount: rows.length,
        command: 'SELECT',
      };
    }

    // SELECT current_setting(...)
    if (/SELECT\s+current_setting\(/i.test(trimmed)) {
      const match = trimmed.match(/current_setting\(['"](.+?)['"]\)/i);
      const key = match ? match[1] : 'server_encoding';
      const val = this.settings.get(key) || 'UTF8';
      return {
        rows: [{ current_setting: val } as any],
        rowCount: 1,
        command: 'SELECT',
      };
    }

    // CREATE DATABASE
    const createMatch = trimmed.match(/^CREATE\s+DATABASE\s+(?:"([^"]+)"|([a-zA-Z0-9_$]+))/i);
    if (createMatch) {
      const dbName = createMatch[1] || createMatch[2];

      if (this.duplicateDbError || this.databases.has(dbName)) {
        const err: any = new Error(`database "${dbName}" already exists`);
        err.code = '42P04';
        err.routine = 'createdb';
        throw err;
      }

      this.databases.add(dbName);
      return {
        rows: [],
        rowCount: 1,
        command: 'CREATE DATABASE',
      };
    }

    // DROP DATABASE
    const dropMatch = trimmed.match(/^DROP\s+DATABASE\s+(?:IF\s+EXISTS\s+)?(?:"([^"]+)"|([a-zA-Z0-9_$]+))/i);
    if (dropMatch) {
      const ifExists = /IF\s+EXISTS/i.test(trimmed);
      const dbName = dropMatch[1] || dropMatch[2];

      if (!this.databases.has(dbName)) {
        if (!ifExists) {
          const err: any = new Error(`database "${dbName}" does not exist`);
          err.code = '3D000';
          err.routine = 'dropdb';
          throw err;
        }
      } else {
        if (this.dbInUseError || this.inUseDatabases.has(dbName)) {
          const err: any = new Error(`database "${dbName}" is being accessed by other users`);
          err.code = '55006';
          err.detail = 'There are 1 other session(s) using the database.';
          throw err;
        }
        this.databases.delete(dbName);
      }

      return {
        rows: [],
        rowCount: 1,
        command: 'DROP DATABASE',
      };
    }

    return {
      rows: [] as T[],
      rowCount: 0,
      command: 'SELECT',
    };
  }

  public _onClientReleased(client: PostgresMockClient): void {
    this.activeClients.delete(client);
  }

  public async end(): Promise<void> {
    this.isEnded = true;
    for (const client of this.activeClients) {
      client.release();
    }
    this.activeClients.clear();
  }

  public teardown(): void {
    this.end();
    this.queryLogs = [];
    this.databases = new Set(['postgres', 'template1', 'testdb']);
    this.inUseDatabases.clear();
    this.isEnded = false;
  }
}

export function createPostgresFixture(): PostgresFixture {
  return new PostgresFixture();
}
