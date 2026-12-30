// Unified Database Fixtures & Test Harness for unwalldb
// Barrel export and coordinated lifecycle manager

import * as fs from 'node:fs';
import { SQLiteFixture, createSQLiteFixture, SQLiteFixtureOptions } from './sqlite-fixture';
import { MySQLFixture, createMySQLFixture } from './mysql-fixture';
import { PostgresFixture, createPostgresFixture } from './postgres-fixture';
import { MongoFixture, createMongoFixture } from './mongo-fixture';
import { SSHTunnelFixture, createSSHTunnelFixture } from './ssh-fixture';
import { SSHMockOptions } from '../mocks/ssh-mock';
import type {
  ConnectionProfile,
  SSHConfig,
  SSLConfig,
} from '../mocks/electron-mock';

// Barrel re-exports
export * from './sqlite-fixture';
export * from './mysql-fixture';
export * from './postgres-fixture';
export * from './mongo-fixture';
export * from './ssh-fixture';
export * from '../mocks/ssh-mock';

/**
 * Standard factory for mock SQLite connection profiles
 */
export function createMockSQLiteProfile(overrides?: Partial<ConnectionProfile>): ConnectionProfile {
  return {
    id: overrides?.id || `sqlite-profile-${Date.now()}`,
    name: overrides?.name || 'Local SQLite Test',
    dialect: 'sqlite',
    filePath: overrides?.filePath || ':memory:',
    environment: overrides?.environment || 'development',
    savePassword: false,
    ...overrides,
  };
}

/**
 * Standard factory for mock MySQL connection profiles
 */
export function createMockMySQLProfile(overrides?: Partial<ConnectionProfile>): ConnectionProfile {
  return {
    id: overrides?.id || `mysql-profile-${Date.now()}`,
    name: overrides?.name || 'Local MySQL 8.x Test',
    dialect: 'mysql',
    host: overrides?.host || '127.0.0.1',
    port: overrides?.port ?? 3306,
    database: overrides?.database || 'testdb',
    username: overrides?.username || 'root',
    savePassword: overrides?.savePassword ?? true,
    environment: overrides?.environment || 'development',
    keepaliveIntervalSec: overrides?.keepaliveIntervalSec ?? 30,
    connectionTimeoutMs: overrides?.connectionTimeoutMs ?? 5000,
    ...overrides,
  };
}

/**
 * Standard factory for mock PostgreSQL connection profiles
 */
export function createMockPostgresProfile(overrides?: Partial<ConnectionProfile>): ConnectionProfile {
  return {
    id: overrides?.id || `pg-profile-${Date.now()}`,
    name: overrides?.name || 'Local PostgreSQL 16 Test',
    dialect: 'postgres',
    host: overrides?.host || '127.0.0.1',
    port: overrides?.port ?? 5432,
    database: overrides?.database || 'testdb',
    username: overrides?.username || 'postgres',
    savePassword: overrides?.savePassword ?? true,
    environment: overrides?.environment || 'development',
    keepaliveIntervalSec: overrides?.keepaliveIntervalSec ?? 30,
    connectionTimeoutMs: overrides?.connectionTimeoutMs ?? 5000,
    ...overrides,
  };
}

/**
 * Standard factory for mock MongoDB connection profiles
 */
export function createMockMongoProfile(overrides?: Partial<ConnectionProfile>): ConnectionProfile {
  return {
    id: overrides?.id || `mongo-profile-${Date.now()}`,
    name: overrides?.name || 'Local MongoDB 7.x Test',
    dialect: 'mongodb',
    host: overrides?.host || '127.0.0.1',
    port: overrides?.port ?? 27017,
    database: overrides?.database || 'test',
    username: overrides?.username || 'admin',
    savePassword: overrides?.savePassword ?? true,
    environment: overrides?.environment || 'development',
    connectionTimeoutMs: overrides?.connectionTimeoutMs ?? 5000,
    ...overrides,
  };
}

/**
 * Standard factory for mock SSH tunnel configs
 */
export function createMockSSHConfig(overrides?: Partial<SSHConfig>): SSHConfig {
  return {
    enabled: true,
    host: overrides?.host || 'bastion.unwalldb.internal',
    port: overrides?.port ?? 22,
    user: overrides?.user || 'deployer',
    authType: overrides?.authType || 'password',
    password: overrides?.password || 'bastion_secret',
    ...overrides,
  };
}

/**
 * Standard factory for mock SSL configs
 */
export function createMockSSLConfig(overrides?: Partial<SSLConfig>): SSLConfig {
  return {
    enabled: true,
    caFile: overrides?.caFile || '/certs/ca.pem',
    certFile: overrides?.certFile || '/certs/client-cert.pem',
    keyFile: overrides?.keyFile || '/certs/client-key.pem',
    rejectUnauthorized: overrides?.rejectUnauthorized ?? true,
    ...overrides,
  };
}

/**
 * Unified Test Harness managing multiple fixtures with guaranteed teardown
 */
export class DatabaseFixtureHarness {
  public sqliteFixtures: SQLiteFixture[] = [];
  public mysqlFixtures: MySQLFixture[] = [];
  public postgresFixtures: PostgresFixture[] = [];
  public mongoFixtures: MongoFixture[] = [];
  public sshFixtures: SSHTunnelFixture[] = [];

  public createSQLite(options?: SQLiteFixtureOptions): SQLiteFixture {
    const fixture = createSQLiteFixture(options);
    this.sqliteFixtures.push(fixture);
    return fixture;
  }

  public createMySQL(): MySQLFixture {
    const fixture = createMySQLFixture();
    this.mysqlFixtures.push(fixture);
    return fixture;
  }

  public createPostgres(): PostgresFixture {
    const fixture = createPostgresFixture();
    this.postgresFixtures.push(fixture);
    return fixture;
  }

  public createMongo(): MongoFixture {
    const fixture = createMongoFixture();
    this.mongoFixtures.push(fixture);
    return fixture;
  }

  public createSSHTunnel(options?: SSHMockOptions): SSHTunnelFixture {
    const fixture = createSSHTunnelFixture(options);
    this.sshFixtures.push(fixture);
    return fixture;
  }

  /**
   * Cleans up all registered fixtures safely
   */
  public async teardown(): Promise<void> {
    // 1. Teardown SQLite fixtures
    for (const fixture of this.sqliteFixtures) {
      try {
        fixture.teardown();
      } catch (err) {
        console.error('Error tearing down SQLite fixture:', err);
      }
    }
    this.sqliteFixtures = [];

    // 2. Teardown MySQL fixtures
    for (const fixture of this.mysqlFixtures) {
      try {
        fixture.teardown();
      } catch (err) {
        console.error('Error tearing down MySQL fixture:', err);
      }
    }
    this.mysqlFixtures = [];

    // 3. Teardown PostgreSQL fixtures
    for (const fixture of this.postgresFixtures) {
      try {
        fixture.teardown();
      } catch (err) {
        console.error('Error tearing down Postgres fixture:', err);
      }
    }
    this.postgresFixtures = [];

    // 4. Teardown MongoDB fixtures
    for (const fixture of this.mongoFixtures) {
      try {
        fixture.teardown();
      } catch (err) {
        console.error('Error tearing down Mongo fixture:', err);
      }
    }
    this.mongoFixtures = [];

    // 5. Teardown SSH fixtures (async due to TCP server and socket closure)
    for (const fixture of this.sshFixtures) {
      try {
        await fixture.teardown();
      } catch (err) {
        console.error('Error tearing down SSH fixture:', err);
      }
    }
    this.sshFixtures = [];
  }
}

export function createDatabaseFixtureHarness(): DatabaseFixtureHarness {
  return new DatabaseFixtureHarness();
}

/**
 * Shared DDL and Connection Validation Functions
 */

export function validateDatabaseName(name: string): { isValid: boolean; error?: string } {
  if (!name || name.trim() === '') {
    return { isValid: false, error: 'Database name cannot be empty' };
  }

  // Check for dangerous SQL injection characters: semicolons, comments, null bytes, backticks
  if (/[;\0\r\n]|--|\/\*|\*\/|`/.test(name)) {
    return { isValid: false, error: 'Database name contains illegal or malicious characters' };
  }

  // Basic identifier format check
  if (!/^[a-zA-Z0-9_$-]+$/.test(name)) {
    return { isValid: false, error: 'Database name contains invalid characters' };
  }

  return { isValid: true };
}
export const sanitizeOrValidateDbName = validateDatabaseName;

export function validateWindowsSqliteFilename(fileName: string): { isValid: boolean; error?: string } {
  const baseName = fileName.replace(/^.*[\\/]/, '').replace(/\.[^/.]+$/, '').toUpperCase();

  // Windows DOS reserved device names
  const reservedNames = [
    'CON', 'PRN', 'AUX', 'NUL',
    'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
  ];

  if (reservedNames.includes(baseName)) {
    return { isValid: false, error: `Filename matches reserved Windows device name: '${baseName}'` };
  }

  // Windows illegal characters: < > : " / \ | ? *
  const illegalChars = /[<>:"|?*]/;
  const strippedPath = fileName.replace(/^[a-zA-Z]:[\\/]/, ''); // allow drive letter colon
  if (illegalChars.test(strippedPath)) {
    return { isValid: false, error: 'Filename contains characters prohibited on Windows (< > : " | ? *)' };
  }

  return { isValid: true };
}

export function validateMySQLCharsetCollation(
  charset: string,
  collation: string,
  matrix: Record<string, string[]>
): { isValid: boolean; error?: string } {
  const allowedCollations = matrix[charset];
  if (!allowedCollations) {
    return { isValid: false, error: `Unknown charset: ${charset}` };
  }
  if (!allowedCollations.includes(collation)) {
    return {
      isValid: false,
      error: `Collation '${collation}' is not valid for charset '${charset}'. Allowed collations: ${allowedCollations.join(', ')}`,
    };
  }
  return { isValid: true };
}

export function validateConnectionLimit(limit?: number): { isValid: boolean; error?: string } {
  if (limit === undefined) return { isValid: true };
  // -1 means unlimited in PostgreSQL, but 0 or negative other than -1 is invalid
  if (limit === 0 || (limit < 0 && limit !== -1)) {
    return { isValid: false, error: 'Connection limit must be a positive integer or -1 for unlimited' };
  }
  if (!Number.isInteger(limit)) {
    return { isValid: false, error: 'Connection limit must be an integer' };
  }
  return { isValid: true };
}

export function validateMongoUri(uri: string): { isValid: boolean; error?: string } {
  if (!uri || (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://'))) {
    return { isValid: false, error: 'URI must begin with mongodb:// or mongodb+srv://' };
  }
  try {
    const parsed = new URL(uri.replace('mongodb://', 'http://').replace('mongodb+srv://', 'http://'));
    if (!parsed.hostname) {
      return { isValid: false, error: 'URI must specify a valid host' };
    }
    if (parsed.port && (Number(parsed.port) <= 0 || Number(parsed.port) > 65535)) {
      return { isValid: false, error: 'Port must be between 1 and 65535' };
    }
    return { isValid: true };
  } catch {
    return { isValid: false, error: 'Invalid URI structure' };
  }
}

export function validatePemFormat(content: string): boolean {
  const hasHeader = /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content);
  const hasFooter = /-----END (RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content);
  return hasHeader && hasFooter;
}

export function loadKeyFile(keyPath: string): string | { error: string; message: string } {
  try {
    return fs.readFileSync(keyPath, 'utf8');
  } catch (err: any) {
    return { error: err.code || 'FILE_ERROR', message: `Cannot read key file at ${keyPath}` };
  }
}

export function validateDropConfirmation(targetDb: string, userInput: string): { isValid: boolean; error?: string } {
  if (!userInput || userInput.trim() === '') {
    return { isValid: false, error: 'Please re-enter the database name to confirm deletion.' };
  }
  if (userInput.trim() !== targetDb) {
    return {
      isValid: false,
      error: `Database name mismatch. Expected exact match for "${targetDb}", but got "${userInput}".`,
    };
  }
  return { isValid: true };
}

export function isProductionEnvironment(env?: string): boolean {
  return env === 'production';
}

export function canDropDatabaseWithOpenTabs(
  dbName: string,
  openTabs: Array<{ database?: string }>,
  force: boolean = false
): boolean {
  if (force) return true;
  return !openTabs.some((t) => t.database === dbName);
}

export function generateDropStatement(dialect: 'mysql' | 'postgres' | 'sqlite', dbName: string): string {
  switch (dialect) {
    case 'mysql':
      return `DROP DATABASE \`${dbName}\`;`;
    case 'postgres':
      return `DROP DATABASE "${dbName}";`;
    case 'sqlite':
      return `DETACH DATABASE "${dbName}";`;
  }
}

export interface AuditLogEntry {
  timestamp?: string;
  action: string;
  database: string;
  environment: string;
  user: string;
  status: 'SUCCESS' | 'FAILED' | 'BLOCKED';
  details?: string;
}

export function appendAuditLog(logFilePath: string, entry: AuditLogEntry): void {
  const dir = fs.existsSync(logFilePath) ? logFilePath : logFilePath.replace(/[^\\/]+$/, '');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const timestamp = entry.timestamp || new Date().toISOString();
  const formattedLine = `[${timestamp}] [${entry.status}] ACTION=${entry.action} DB=${entry.database} ENV=${entry.environment} USER=${entry.user} DETAILS="${entry.details || ''}"\n`;
  fs.appendFileSync(logFilePath, formattedLine, 'utf8');
}
