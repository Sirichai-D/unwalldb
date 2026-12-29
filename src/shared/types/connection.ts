import type { DuplicateAction, ImportPreviewEntry, ImportResult, MissingSecret } from './connection-transfer';
/**
 * Multi-Database Connection Management Layer & SSH Tunnel Type Definitions
 * Shared across Main, Preload, and Renderer processes.
 */
import type { EventEmitter } from 'node:events';

export type DatabaseDialect = 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
export type EnvironmentTag = 'development' | 'staging' | 'production' | 'dev' | 'prod';
export type ConnectionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR' | 'DISCONNECTING';

export interface SSLConfig {
  enabled: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
  rejectUnauthorized?: boolean;
}

export interface SSHConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  authType: 'password' | 'privateKey';
  password?: string;
  privateKeyPath?: string;
  privateKey?: string | Buffer;
  passphrase?: string;
  readyTimeoutMs?: number;
  keepaliveIntervalMs?: number;
}

export interface ConnectionProfile {
  id: string;
  name: string;
  dialect: DatabaseDialect;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  savePassword?: boolean;
  filePath?: string; // SQLite file path or :memory:
  environment?: EnvironmentTag;
  ssl?: SSLConfig;
  ssh?: SSHConfig;
  keepaliveIntervalSec?: number;
  connectionTimeoutMs?: number;
  readOnly?: boolean;
  queryTimeoutMs?: number;
}

export interface ConnectionTestResult {
  success: boolean;
  latencyMs: number;
  serverVersion?: string;
  message?: string;
  error?: string;
}

export interface ServerInfo {
  version: string;
  dialect: DatabaseDialect;
  currentDatabase?: string;
  serverVariables?: Record<string, any>;
}

export interface ConnectionStatusEvent {
  sessionId?: string;
  profileId: string;
  status: ConnectionStatus;
  message?: string;
  timestamp: number;
}

export interface QueryField {
  name: string;
  type?: string;
}

export interface QueryResult<T = any> {
  rows: T[];
  fields?: QueryField[];
  affectedRows?: number;
  executionTimeMs?: number;
  insertId?: number | bigint;
  /** MySQL CALL: the result sets after the first, in order */
  moreResultSets?: { rows: T[]; fields?: QueryField[] }[];
}

/** `columns` is empty when the result has no fixed shape (MongoDB documents). */
export type StreamBatchHandler = (
  rows: Record<string, any>[],
  columns: string[]
) => void | Promise<void>;

export interface StreamQueryOptions {
  batchSize?: number;
  /** Registers the stream so cancelQuery() can stop it on the server. */
  queryId?: string;
  database?: string;
  signal?: AbortSignal;
  /** Values for the statement's placeholders */
  params?: any[];
}

export interface IDatabaseAdapter extends EventEmitter {
  readonly dialect: DatabaseDialect;
  connect(profile: ConnectionProfile, password?: string): Promise<void>;
  disconnect(): Promise<void>;
  ping(): Promise<boolean>;
  testConnection(profile: ConnectionProfile, password?: string): Promise<ConnectionTestResult>;
  query<T = any>(sqlOrCommand: string, params?: any[]): Promise<QueryResult<T>>;
  queryWithCancelToken?<T = any>(
    sqlOrCommand: string,
    params?: any[],
    queryId?: string
  ): Promise<QueryResult<T>>;
  cancelQuery?(queryId: string): Promise<boolean>;
  /** Reads a result set batch by batch without buffering it. */
  streamQuery?(sql: string, onBatch: StreamBatchHandler, options?: StreamQueryOptions): Promise<void>;
  listDatabases(): Promise<string[]>;
  getServerInfo(): Promise<ServerInfo>;
  getStatus(): ConnectionStatus;
  startKeepalive(intervalSec?: number): void;
  stopKeepalive(): void;
}

/** The transactions that ending a session would roll back */
export interface OpenTransactions {
  /** SQL editor tabs with one on their own connection (MySQL, PostgreSQL) */
  editorIds: string[];
  /** One on the connection every tab shares (SQLite) */
  shared: boolean;
}

export interface ConnectionApi {
  listProfiles: () => Promise<ConnectionProfile[]>;
  saveProfile: (profile: ConnectionProfile, password?: string) => Promise<string>;
  deleteProfile: (id: string) => Promise<void>;
  testConnection: (profile: ConnectionProfile, password?: string) => Promise<ConnectionTestResult>;
  connect: (profileId: string, password?: string) => Promise<{ sessionId: string; serverInfo: ServerInfo }>;
  disconnect: (sessionId: string) => Promise<void>;
  openTransactions: (sessionId: string) => Promise<OpenTransactions>;
  listDatabases: (sessionId: string) => Promise<string[]>;
  onStatusChange: (callback: (status: ConnectionStatusEvent) => void) => () => void;
  exportProfiles: (profileIds: string[], filePath: string) => Promise<{ count: number }>;
  previewImport: (filePath: string) => Promise<ImportPreviewEntry[]>;
  importProfiles: (filePath: string, indexes: number[], onDuplicate: DuplicateAction) => Promise<ImportResult>;
  missingSecrets: (profileId: string) => Promise<MissingSecret[]>;
}
