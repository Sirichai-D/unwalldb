// High-Fidelity MySQL / MariaDB Fixture simulating mysql2/promise
import { EventEmitter } from 'node:events';

export interface MySQLConnectionConfig {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  connectTimeout?: number;
  ssl?: {
    ca?: string;
    cert?: string;
    key?: string;
    rejectUnauthorized?: boolean;
  };
  charset?: string;
}

export interface MySQLQueryResult<T = any> {
  rows: T[];
  fields: any[];
}

export class MySQLFixture extends EventEmitter {
  public connectionState: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR' | 'DISCONNECTING' = 'DISCONNECTED';
  public databases: Set<string> = new Set(['information_schema', 'mysql', 'performance_schema', 'sys', 'testdb']);
  public variables: Map<string, string> = new Map([
    ['version', '8.4.0-MySQL Community Server'],
    ['character_set_database', 'utf8mb4'],
    ['collation_database', 'utf8mb4_0900_ai_ci'],
    ['lower_case_table_names', '2'],
    ['profiling', 'OFF'],
    ['max_connections', '151'],
    ['sql_mode', 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'],
  ]);

  public lastConfig?: MySQLConnectionConfig;
  public pingCount: number = 0;
  public queryLogs: string[] = [];

  // Error simulation flags
  private authError: boolean = false;
  private authErrorCode: number = 1045;
  private authErrorMessage: string = "Access denied for user 'root'@'localhost' (using password: YES)";
  private networkError: boolean = false;
  private networkErrorCode: string = 'ECONNREFUSED';
  private duplicateDbError: boolean = false;
  private keepaliveTimer?: NodeJS.Timeout;

  constructor() {
    super();
  }

  public simulateAuthError(enable: boolean = true, code: number = 1045, message?: string): this {
    this.authError = enable;
    this.authErrorCode = code;
    if (message) this.authErrorMessage = message;
    return this;
  }

  public simulateNetworkError(enable: boolean = true, code: string = 'ECONNREFUSED'): this {
    this.networkError = enable;
    this.networkErrorCode = code;
    return this;
  }

  public simulateDuplicateDb(enable: boolean = true): this {
    this.duplicateDbError = enable;
    return this;
  }

  public async connect(config: MySQLConnectionConfig): Promise<void> {
    this.connectionState = 'CONNECTING';
    this.lastConfig = config;

    await new Promise((resolve) => setTimeout(resolve, 5));

    if (this.networkError || config.host === 'unreachable.host') {
      this.connectionState = 'ERROR';
      const err: any = new Error(`connect ${this.networkErrorCode} ${config.host || '127.0.0.1'}:${config.port || 3306}`);
      err.code = this.networkErrorCode;
      err.errno = -4078;
      err.syscall = 'connect';
      this.emit('error', err);
      throw err;
    }

    if (this.authError || config.user === 'invalid_user' || config.password === 'wrong_password') {
      this.connectionState = 'ERROR';
      const err: any = new Error(this.authErrorMessage);
      err.code = 'ER_ACCESS_DENIED_ERROR';
      err.errno = this.authErrorCode;
      err.sqlState = '28000';
      this.emit('error', err);
      throw err;
    }

    this.connectionState = 'CONNECTED';
  }

  public async ping(): Promise<boolean> {
    if (this.connectionState !== 'CONNECTED') {
      throw new Error('Cannot ping: MySQL connection is not open');
    }
    this.pingCount++;
    return true;
  }

  public async query<T = any>(sql: string, _params?: any[]): Promise<[T[], any[]]> {
    if (this.connectionState !== 'CONNECTED') {
      throw new Error('Connection closed. Cannot execute query.');
    }

    const trimmed = sql.trim();
    this.queryLogs.push(trimmed);

    // Ping check
    if (/^SELECT\s+1\b/i.test(trimmed)) {
      return [[{ '1': 1 } as any], [{ name: '1' }]];
    }

    // SHOW VARIABLES LIKE '...'
    if (/^SHOW\s+VARIABLES\s+LIKE/i.test(trimmed)) {
      const match = trimmed.match(/LIKE\s+['"](.+?)['"]/i);
      const pattern = match ? match[1].replace(/%/g, '.*') : '.*';
      const regex = new RegExp(`^${pattern}$`, 'i');

      const results: any[] = [];
      for (const [key, value] of this.variables.entries()) {
        if (regex.test(key)) {
          results.push({ Variable_name: key, Value: value });
        }
      }
      return [results as T[], [{ name: 'Variable_name' }, { name: 'Value' }]];
    }

    // SHOW DATABASES
    if (/^SHOW\s+DATABASES/i.test(trimmed)) {
      const results = Array.from(this.databases).map((db) => ({ Database: db }));
      return [results as T[], [{ name: 'Database' }]];
    }

    // SELECT @@character_set_database, @@collation_database
    if (/^SELECT\s+@@character_set_database/i.test(trimmed)) {
      return [
        [
          {
            '@@character_set_database': this.variables.get('character_set_database'),
            '@@collation_database': this.variables.get('collation_database'),
          } as any,
        ],
        [],
      ];
    }

    // SELECT VERSION()
    if (/^SELECT\s+VERSION\(\)/i.test(trimmed)) {
      return [[{ 'VERSION()': this.variables.get('version') } as any], []];
    }

    // CREATE DATABASE
    const createMatch = trimmed.match(/^CREATE\s+DATABASE\s+(IF\s+NOT\s+EXISTS\s+)?(?:`([^`]+)`|([a-zA-Z0-9_$]+))/i);
    if (createMatch) {
      const ifNotExists = Boolean(createMatch[1]);
      const dbName = createMatch[2] || createMatch[3];

      if (this.duplicateDbError || (this.databases.has(dbName) && !ifNotExists)) {
        const err: any = new Error(`Can't create database '${dbName}'; database exists`);
        err.code = 'ER_DB_CREATE_EXISTS';
        err.errno = 1007;
        err.sqlState = 'HY000';
        throw err;
      }

      this.databases.add(dbName);
      return [{ affectedRows: 1, warningStatus: 0 } as any, []];
    }

    // DROP DATABASE
    const dropMatch = trimmed.match(/^DROP\s+DATABASE\s+(IF\s+EXISTS\s+)?(?:`([^`]+)`|([a-zA-Z0-9_$]+))/i);
    if (dropMatch) {
      const ifExists = Boolean(dropMatch[1]);
      const dbName = dropMatch[2] || dropMatch[3];

      if (!this.databases.has(dbName)) {
        if (!ifExists) {
          const err: any = new Error(`Can't drop database '${dbName}'; database doesn't exist`);
          err.code = 'ER_DB_DROP_EXISTS';
          err.errno = 1008;
          err.sqlState = 'HY000';
          throw err;
        }
      } else {
        this.databases.delete(dbName);
      }
      return [{ affectedRows: 1, warningStatus: 0 } as any, []];
    }

    return [[] as T[], []];
  }

  public async execute<T = any>(sql: string, params?: any[]): Promise<[T[], any[]]> {
    return this.query<T>(sql, params);
  }

  public startKeepalive(intervalMs: number = 1000): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(async () => {
      try {
        await this.ping();
      } catch (err) {
        this.emit('error', err);
      }
    }, intervalMs);
  }

  public stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = undefined;
    }
  }

  public async end(): Promise<void> {
    this.connectionState = 'DISCONNECTING';
    this.stopKeepalive();
    await new Promise((resolve) => setTimeout(resolve, 5));
    this.connectionState = 'DISCONNECTED';
  }

  public destroy(): void {
    this.stopKeepalive();
    this.connectionState = 'DISCONNECTED';
  }

  public teardown(): void {
    this.destroy();
    this.queryLogs = [];
    this.databases = new Set(['information_schema', 'mysql', 'performance_schema', 'sys', 'testdb']);
  }
}

export function createMySQLFixture(): MySQLFixture {
  return new MySQLFixture();
}
