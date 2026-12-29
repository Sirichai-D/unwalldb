/**
 * Database Management & DDL Generation Type Definitions
 * Shared across Main, Preload, and Renderer processes.
 */
import type { DatabaseDialect } from './connection';

export type { DatabaseDialect };

// ============================================================================
// DDL Generation & Preview Types
// ============================================================================

export interface DDLPreviewResult {
  sql: string;
  dialect: DatabaseDialect;
  isValid: boolean;
  validationErrors?: string[];
}

export interface ExecutionResult {
  success: boolean;
  message?: string;
  affectedRows?: number;
  executionTimeMs?: number;
  error?: string;
  errorCode?: string | number;
}

// ============================================================================
// Dialect-Specific Database Creation Options
// ============================================================================

export interface BaseCreateDatabaseOptions {
  name: string;
  comment?: string;
}

export interface MySQLCreateDatabaseOptions extends BaseCreateDatabaseOptions {
  dialect?: 'mysql';
  charset?: string;
  collation?: string;
  encryption?: boolean | string;
}

export interface PostgresCreateDatabaseOptions extends BaseCreateDatabaseOptions {
  dialect?: 'postgres';
  owner?: string;
  encoding?: string;
  template?: string;
  tablespace?: string;
  collation?: string;
  lcCollate?: string;
  ctype?: string;
  lcCtype?: string;
  connectionLimit?: number;
}

export interface SQLiteCreateDatabaseOptions extends BaseCreateDatabaseOptions {
  dialect?: 'sqlite';
  filePath?: string;
  pageSize?: number;
  journalMode?: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';
  synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';
}

export interface MongoCreateDatabaseOptions extends BaseCreateDatabaseOptions {
  dialect?: 'mongodb';
  initialCollection?: string;
  isCapped?: boolean;
  maxSizeBytes?: number;
  maxDocuments?: number;
}

export type CreateOptionsByDialect = {
  mysql: MySQLCreateDatabaseOptions;
  postgres: PostgresCreateDatabaseOptions;
  sqlite: SQLiteCreateDatabaseOptions;
  mongodb: MongoCreateDatabaseOptions;
};

/**
 * Unified options interface compatible with all dialect forms and existing tests
 */
export interface CreateDatabaseOptions {
  name: string;
  dialect?: DatabaseDialect;

  // MySQL specific
  charset?: string;
  collation?: string;
  encryption?: boolean | string;
  comment?: string;

  // PostgreSQL specific
  owner?: string;
  encoding?: string;
  template?: string;
  tablespace?: string;
  lcCollate?: string;
  ctype?: string;
  lcCtype?: string;
  connectionLimit?: number;

  // SQLite specific
  filePath?: string;
  pageSize?: number;
  journalMode?: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';
  synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';

  // MongoDB specific
  initialCollection?: string;
  isCapped?: boolean;
  maxSizeBytes?: number;
  maxDocuments?: number;
}

// ============================================================================
// Attach & Drop Database Options
// ============================================================================

export interface AttachDatabaseOptions {
  sessionId: string;
  filePath: string;
  alias: string;
}

export interface DropDatabaseOptions {
  sessionId: string;
  databaseName: string;
  force?: boolean;
}

// ============================================================================
// History Logger Entry
// ============================================================================

export interface HistoryLogEntry {
  timestamp?: string | Date;
  action: string;
  database: string;
  environment: string;
  user: string;
  status: 'SUCCESS' | 'FAILED' | 'BLOCKED' | 'ERROR';
  details?: string;
  executionTimeMs?: number;
  durationMs?: number;
  dialect?: DatabaseDialect | string;
  sqlOrCommand?: string;
  errorMessage?: string;
}

// ============================================================================
// Database API Contract (Preload & ContextBridge)
// ============================================================================

export interface DatabaseApi {
  generateCreateDDL: (
    dialect: DatabaseDialect,
    options: CreateDatabaseOptions
  ) => Promise<DDLPreviewResult>;
  createDatabase: (
    sessionId: string,
    options: CreateDatabaseOptions
  ) => Promise<ExecutionResult>;
  dropDatabase: (
    sessionId: string,
    databaseName: string,
    force?: boolean
  ) => Promise<ExecutionResult>;
  attachDatabase: (
    sessionId: string,
    filePath: string,
    alias: string
  ) => Promise<ExecutionResult>;
  getCharsetCollations: (
    dialect: DatabaseDialect
  ) => Promise<Record<string, string[]>>;
}
