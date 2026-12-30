// High-Fidelity Electron ContextBridge Mock for unwalldb
// Implements the UnwalldbApi, ConnectionApi, and DatabaseApi interface contracts
import type { UpdateCheckResult } from '../../src/shared/types/electron';
import type { DuplicateAction, ImportPreviewEntry, ImportResult, MissingSecret } from '../../src/shared/types/connection-transfer';
import { vi } from 'vitest';
import type {
  AiApi, AiConfigSnapshot, AiPreviewResult, AiProviderSummary, AiQueryRequest, AiQueryResponse, AiSettings,
} from '../../src/shared/types/ai';
import type { MongoDocumentApi } from '../../src/shared/types/mongo-document';
import type {
  QueryApi,
  ExportApi,
  QueryExecuteOptions,
  QueryExecutionResponse,
  QueryCancelResponse,
  QueryExplainResponse,
  SqlFileOpenResult,
  SqlFileSavePayload,
  SqlFileSaveResult,
  ExportPayload,
  ExportResult,
} from '../../src/shared/types/query';
import type {
  ServerObjectsApi,
  ServerObjectType,
  ViewDefinition,
  RoutineDefinition,
  RoutineExecuteOptions,
  RoutineExecuteResult,
  TriggerDefinition,
  EventDefinition,
  AggregationRunOptions,
  AggregationRunResult,
  ServerObjectDDLResult,
  ServerObjectApplyResult,
} from '../../src/shared/types/server-objects';
import type {
  WizardsApi,
  ExportWizardOptions,
  ExportWizardResult,
  ImportPreviewOptions,
  ImportPreviewResult,
  ImportWizardOptions,
  ImportWizardResult,
} from '../../src/shared/types/import-export-wizard';
import type {
  Phase6Api,
  StructureCompareOptions,
  StructureCompareResult,
  StructureSyncExecuteOptions,
  StructureSyncExecuteResult,
  DataCompareOptions,
  DataCompareResult,
  DataSyncExecuteOptions,
  DataSyncExecuteResult,
  ERDiagramModel,
  DataDictionaryExportOptions,
  DataDictionaryExportResult,
  ColumnProfileOptions,
  ColumnProfileResult,
  ServerMonitorSnapshot,
  KillProcessResult,
  FindInDatabaseOptions,
  FindInDatabaseResult,
  SnapshotBackupOptions,
  SnapshotBackupResult,
  SnapshotRestoreOptions,
  SnapshotRestoreResult,
  PrivilegeChangeOptions,
  PrivilegeChangeResult,
  HistoryLogReadResult,
} from '../../src/shared/types/phase6';
import type {
  DumpTransferApi,
  SqlDumpOptions,
  SqlDumpResult,
  SqlBatchExecuteOptions,
  SqlBatchExecuteResult,
  DataTransferOptions,
  DataTransferResult,
  JobControlAction,
  JobControlResult,
} from '../../src/shared/types/dump-transfer';
import type {
  TableApi,
  TableQueryOptions,
  TableQueryResult,
  TableUpdateCellPayload,
  TableUpdateResult,
  TableInsertResult,
  TableDeleteResult,
  TableApplyChangesPayload,
  TableApplyChangesResult,
  TableColumnMeta,
  TableStats,
  ColumnStatSummary,
  TableFilterRule,
  TableSortRule,
  DatabaseObjectSummary,
} from '../../src/shared/types/table';
import type {
  DialogApi,
  PickOpenFileOptions,
  PickSaveFileOptions,
  PickDirectoryOptions,
  PickPathResult,
  RevealFileResult,
} from '../../src/shared/types/electron';

export type {
  TableApi,
  TableQueryOptions,
  TableQueryResult,
  TableUpdateCellPayload,
  TableUpdateResult,
  TableInsertResult,
  TableDeleteResult,
  TableColumnMeta,
  TableStats,
  ColumnStatSummary,
  TableFilterRule,
  TableSortRule,
};

// ============================================================================
// Table Schema Designer Types
// ============================================================================

import type {
  TableColumnDefinition,
  TableIndexDefinition,
  TableForeignKeyDefinition,
  TableSchema,
  DDLDiffResult,
  DesignerApi,
} from '../../src/shared/types/designer';

export type {
  TableColumnDefinition,
  TableIndexDefinition,
  TableForeignKeyDefinition,
  TableSchema,
  DDLDiffResult,
  DesignerApi,
};

import {
  DIALECT_MAINTENANCE_CAPABILITIES,
  type DuplicateTableOptions,
  type TruncateTableOptions,
  type TableMaintenanceOptions,
  type TableMaintenanceOperation,
  type QuickOpsApi,
  type MaintenanceCapabilityResult,
  type TableMaintenanceRow,
} from '../../src/shared/types/quick-ops';

export type {
  DuplicateTableOptions,
  TruncateTableOptions,
  TableMaintenanceOptions,
  QuickOpsApi,
  MaintenanceCapabilityResult,
  TableMaintenanceRow,
};

export type DatabaseDialect = 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
export type EnvironmentTag = 'development' | 'staging' | 'production';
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
  passphrase?: string;
}

export interface ConnectionProfile {
  id: string;
  name: string;
  dialect: DatabaseDialect;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  savePassword?: boolean;
  filePath?: string; // SQLite
  environment?: EnvironmentTag;
  ssl?: SSLConfig;
  ssh?: SSHConfig;
  keepaliveIntervalSec?: number;
  connectionTimeoutMs?: number;
}

export interface ConnectionTestResult {
  success: boolean;
  latencyMs: number;
  serverVersion?: string;
  message?: string;
  error?: string;
}

export interface OpenTransactions {
  editorIds: string[];
  shared: boolean;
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

export interface CreateDatabaseOptions {
  name: string;
  charset?: string;
  collation?: string;
  owner?: string;
  encoding?: string;
  template?: string;
  tablespace?: string;
  connectionLimit?: number;
  filePath?: string;
  pageSize?: number;
  journalMode?: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';
  initialCollection?: string;
  isCapped?: boolean;
  maxSizeBytes?: number;
  maxDocuments?: number;
  comment?: string;
}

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

export interface UnwalldbApi {
  mongoDocuments: MongoDocumentApi;
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<void>;
    unmaximize: () => Promise<void>;
    close: () => Promise<void>;
    setUnsaved: (unsaved: boolean | null) => Promise<void>;
    confirmClose: () => Promise<void>;
    onCloseRequest: (callback: (open?: OpenTransactions) => void) => () => void;
    isMaximized: () => Promise<boolean>;
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void;
  };
  theme: {
    getTheme: () => Promise<'dark' | 'light' | 'system'>;
    setTheme: (theme: 'dark' | 'light' | 'system') => Promise<void>;
    onSystemThemeChange: (callback: (isDark: boolean) => void) => () => void;
  };
  app: {
    getVersion: () => Promise<string>;
    getPlatform: () => Promise<string>;
    checkForUpdates: () => Promise<UpdateCheckResult>;
    openReleasePage: (url: string) => Promise<void>;
    runtime: { electron: string; chrome: string; node: string; platform: string; osVersion: string; arch: string };
  };
  dialog: DialogApi;
  connection: {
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
  };
  database: {
    generateCreateDDL: (dialect: DatabaseDialect, options: CreateDatabaseOptions) => Promise<DDLPreviewResult>;
    createDatabase: (sessionId: string, options: CreateDatabaseOptions) => Promise<ExecutionResult>;
    dropDatabase: (sessionId: string, databaseName: string, force?: boolean) => Promise<ExecutionResult>;
    attachDatabase: (sessionId: string, filePath: string, alias: string) => Promise<ExecutionResult>;
    getCharsetCollations: (dialect: DatabaseDialect) => Promise<Record<string, string[]>>;
  };
  table: TableApi;
  designer: DesignerApi;
  quickOps: QuickOpsApi;
  query: QueryApi;
  export: ExportApi;
  dumpTransfer: DumpTransferApi;
  objects: ServerObjectsApi;
  wizards: WizardsApi;
  phase6: Phase6Api;
  ai: AiApi;
}

export interface MockElectronState {
  isMaximized: boolean;
  theme: 'dark' | 'light' | 'system';
  profiles: Map<string, ConnectionProfile>;
  passwords: Map<string, string>;
  sessions: Map<string, { profile: ConnectionProfile; serverInfo: ServerInfo; databases: string[] }>;
  statusListeners: Set<(event: ConnectionStatusEvent) => void>;
  maximizeListeners: Set<(isMax: boolean) => void>;
  systemThemeListeners: Set<(isDark: boolean) => void>;
  executionLogs: string[];
  tables: Map<string, { schema: TableSchema; rows: Record<string, any>[] }>;
}

export function createElectronMock(initialState?: Partial<MockElectronState>): UnwalldbApi & { _mockState: MockElectronState } {
  let isMaximized = initialState?.isMaximized ?? false;
  let theme: 'dark' | 'light' | 'system' = initialState?.theme ?? 'dark';
  const profiles = initialState?.profiles ?? new Map<string, ConnectionProfile>();
  const passwords = initialState?.passwords ?? new Map<string, string>();
  const sessions = initialState?.sessions ?? new Map<string, { profile: ConnectionProfile; serverInfo: ServerInfo; databases: string[] }>();
  const statusListeners = initialState?.statusListeners ?? new Set<(event: ConnectionStatusEvent) => void>();
  const maximizeListeners = initialState?.maximizeListeners ?? new Set<(isMax: boolean) => void>();
  const systemThemeListeners = initialState?.systemThemeListeners ?? new Set<(isDark: boolean) => void>();
  const executionLogs = initialState?.executionLogs ?? [];
  const tables = initialState?.tables ?? new Map<string, { schema: TableSchema; rows: Record<string, any>[] }>();

  const mockState: MockElectronState = {
    isMaximized,
    theme,
    profiles,
    passwords,
    sessions,
    statusListeners,
    maximizeListeners,
    systemThemeListeners,
    executionLogs,
    tables,
  };

  const dispatchStatus = (event: ConnectionStatusEvent) => {
    for (const listener of statusListeners) {
      try {
        listener(event);
      } catch (err) {
        // Safe listener dispatch
      }
    }
  };

  const defaultCollations: Record<DatabaseDialect, Record<string, string[]>> = {
    mysql: {
      utf8mb4: ['utf8mb4_0900_ai_ci', 'utf8mb4_unicode_ci', 'utf8mb4_general_ci', 'utf8mb4_bin'],
      utf8: ['utf8_general_ci', 'utf8_unicode_ci', 'utf8_bin'],
      latin1: ['latin1_swedish_ci', 'latin1_general_ci', 'latin1_bin'],
      tis620: ['tis620_thai_ci', 'tis620_bin'],
      ascii: ['ascii_general_ci', 'ascii_bin'],
    },
    postgres: {
      UTF8: ['en_US.UTF-8', 'th_TH.UTF-8', 'C.UTF-8', 'POSIX'],
      LATIN1: ['en_US.ISO-8859-1', 'POSIX'],
      SQL_ASCII: ['POSIX', 'C'],
    },
    sqlite: {
      BINARY: ['BINARY'],
      NOCASE: ['NOCASE'],
      RTRIM: ['RTRIM'],
    },
    mongodb: {
      simple: ['simple'],
    },
  };

  const api: UnwalldbApi & { _mockState: MockElectronState } = {
    _mockState: mockState,

    window: {
      minimize: vi.fn(async () => {
        executionLogs.push('window:minimize');
      }),
      maximize: vi.fn(async () => {
        isMaximized = true;
        mockState.isMaximized = true;
        executionLogs.push('window:maximize');
        for (const cb of maximizeListeners) cb(true);
      }),
      unmaximize: vi.fn(async () => {
        isMaximized = false;
        mockState.isMaximized = false;
        executionLogs.push('window:unmaximize');
        for (const cb of maximizeListeners) cb(false);
      }),
      close: vi.fn(async () => {
        executionLogs.push('window:close');
      }),
      setUnsaved: vi.fn(async () => {}),
      confirmClose: vi.fn(async () => {
        executionLogs.push('window:confirm-close');
      }),
      onCloseRequest: vi.fn(() => () => {}),
      isMaximized: vi.fn(async () => isMaximized),
      onMaximizeChange: vi.fn((callback: (isMaximized: boolean) => void) => {
        maximizeListeners.add(callback);
        return () => maximizeListeners.delete(callback);
      }),
    },

    theme: {
      getTheme: vi.fn(async () => theme),
      setTheme: vi.fn(async (newTheme: 'dark' | 'light' | 'system') => {
        theme = newTheme;
        mockState.theme = newTheme;
        executionLogs.push(`theme:setTheme:${newTheme}`);
        const isDark = newTheme === 'dark' || (newTheme === 'system' && true);
        for (const cb of systemThemeListeners) cb(isDark);
      }),
      onSystemThemeChange: vi.fn((callback: (isDark: boolean) => void) => {
        systemThemeListeners.add(callback);
        return () => systemThemeListeners.delete(callback);
      }),
    },

    app: {
      getVersion: vi.fn(async () => '0.1.0'),
      getPlatform: vi.fn(async () => 'win32'),
      checkForUpdates: vi.fn(async (): Promise<UpdateCheckResult> => ({ status: 'up-to-date', currentVersion: '0.1.0', latestVersion: '0.1.0' })),
      openReleasePage: vi.fn(async () => {}),
      runtime: { electron: '45.0.0', chrome: '150.0.0', node: '24.0.0', platform: 'win32', osVersion: '10.0.26300', arch: 'x64' },
    },

    dialog: {
      pickOpenFile: vi.fn(async (options?: PickOpenFileOptions): Promise<PickPathResult> => {
        executionLogs.push(`dialog:pickOpenFile:${options?.title || ''}`);
        return {
          canceled: false,
          filePath: options?.defaultPath || '/mock/selected-file.sql',
        };
      }),
      pickSaveFile: vi.fn(async (options?: PickSaveFileOptions): Promise<PickPathResult> => {
        executionLogs.push(`dialog:pickSaveFile:${options?.title || ''}`);
        return {
          canceled: false,
          filePath: options?.defaultPath || '/mock/save-file.sql',
        };
      }),
      pickDirectory: vi.fn(async (options?: PickDirectoryOptions): Promise<PickPathResult> => {
        executionLogs.push(`dialog:pickDirectory:${options?.title || ''}`);
        return {
          canceled: false,
          directoryPath: options?.defaultPath || '/mock/output-dir',
        };
      }),
      revealFile: vi.fn(async (filePath: string): Promise<RevealFileResult> => {
        executionLogs.push(`dialog:revealFile:${filePath}`);
        return { success: true };
      }),
    },

    connection: {
      listProfiles: async () => Array.from(profiles.values()),
      exportProfiles: async (profileIds) => ({ count: profileIds.length }),
      previewImport: async () => [],
      importProfiles: async (_filePath, indexes) => ({ imported: indexes.length, skipped: 0 }),
      missingSecrets: async () => [],

      saveProfile: async (profile, password) => {
        const id = profile.id || `profile-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const saved: ConnectionProfile = { ...profile, id };
        profiles.set(id, saved);
        if (password !== undefined) {
          passwords.set(id, password);
        }
        executionLogs.push(`connection:saveProfile:${id}`);
        return id;
      },

      deleteProfile: async (id) => {
        profiles.delete(id);
        passwords.delete(id);
        executionLogs.push(`connection:deleteProfile:${id}`);
      },

      testConnection: async (profile, _password) => {
        executionLogs.push(`connection:testConnection:${profile.name || profile.id}`);

        // Dialect validation
        if (!['mysql', 'postgres', 'sqlite', 'mongodb'].includes(profile.dialect)) {
          return {
            success: false,
            latencyMs: 0,
            error: `Unsupported database dialect: ${profile.dialect}`,
          };
        }

        // SQLite validation
        if (profile.dialect === 'sqlite') {
          if (!profile.filePath && profile.database !== ':memory:') {
            return {
              success: false,
              latencyMs: 0,
              error: 'SQLite connection requires filePath or :memory:',
            };
          }
          return {
            success: true,
            latencyMs: 2,
            serverVersion: '3.45.1 (node:sqlite)',
            message: 'Successfully opened SQLite database.',
          };
        }

        // Host validation for networked dialects
        if (!profile.host) {
          return {
            success: false,
            latencyMs: 0,
            error: 'Host cannot be empty for network database connection.',
          };
        }

        // Simulating invalid host
        if (profile.host === 'invalid.unreachable.host' || profile.port === 65535) {
          return {
            success: false,
            latencyMs: 300,
            error: 'getaddrinfo ENOTFOUND invalid.unreachable.host',
          };
        }

        // Simulating auth check
        if (profile.username === 'invalid_user') {
          return {
            success: false,
            latencyMs: 15,
            error: 'Authentication failed for user "invalid_user"',
          };
        }

        // Dialect server versions
        const dialectVersions: Record<DatabaseDialect, string> = {
          mysql: '8.4.0-MySQL Community Server',
          postgres: 'PostgreSQL 16.2 on x86_64-pc-windows-msvc',
          sqlite: '3.45.1 (node:sqlite)',
          mongodb: 'MongoDB 7.0.5 Community',
        };

        return {
          success: true,
          latencyMs: 12,
          serverVersion: dialectVersions[profile.dialect],
          message: 'Connection test succeeded.',
        };
      },

      connect: async (profileId, _password) => {
        const profile = profiles.get(profileId);
        if (!profile) {
          throw new Error(`Profile not found: ${profileId}`);
        }

        dispatchStatus({
          profileId,
          status: 'CONNECTING',
          message: `Connecting to ${profile.name || profile.dialect}...`,
          timestamp: Date.now(),
        });

        const sessionId = `sess-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const dialectVersions: Record<DatabaseDialect, string> = {
          mysql: '8.4.0',
          postgres: '16.2',
          sqlite: '3.45.1',
          mongodb: '7.0.5',
        };

        const defaultDatabases: Record<DatabaseDialect, string[]> = {
          mysql: ['information_schema', 'mysql', 'performance_schema', 'sys', 'testdb'],
          postgres: ['postgres', 'template1', 'testdb'],
          sqlite: ['main'],
          mongodb: ['admin', 'config', 'local', 'test'],
        };

        const serverInfo: ServerInfo = {
          version: dialectVersions[profile.dialect],
          dialect: profile.dialect,
          currentDatabase: profile.database || defaultDatabases[profile.dialect][0],
          serverVariables: {
            lower_case_table_names: '2',
            character_set_database: 'utf8mb4',
            profiling: 'OFF',
          },
        };

        sessions.set(sessionId, {
          profile,
          serverInfo,
          databases: [...defaultDatabases[profile.dialect]],
        });

        dispatchStatus({
          sessionId,
          profileId,
          status: 'CONNECTED',
          message: `Connected to ${profile.name || profile.dialect}`,
          timestamp: Date.now(),
        });

        executionLogs.push(`connection:connect:${profileId}:${sessionId}`);
        return { sessionId, serverInfo };
      },

      disconnect: async (sessionId) => {
        const session = sessions.get(sessionId);
        if (!session) return;

        dispatchStatus({
          sessionId,
          profileId: session.profile.id,
          status: 'DISCONNECTING',
          message: 'Disconnecting session...',
          timestamp: Date.now(),
        });

        sessions.delete(sessionId);

        dispatchStatus({
          sessionId,
          profileId: session.profile.id,
          status: 'DISCONNECTED',
          message: 'Session disconnected',
          timestamp: Date.now(),
        });

        executionLogs.push(`connection:disconnect:${sessionId}`);
      },

      openTransactions: async () => ({ editorIds: [], shared: false }),

      listDatabases: async (sessionId) => {
        const session = sessions.get(sessionId);
        if (!session) {
          throw new Error(`Invalid session ID: ${sessionId}`);
        }
        return session.databases;
      },

      onStatusChange: (callback) => {
        statusListeners.add(callback);
        return () => statusListeners.delete(callback);
      },
    },

    database: {
      generateCreateDDL: async (dialect, options) => {
        const errors: string[] = [];

        if (!options.name || options.name.trim() === '') {
          errors.push('Database name is required.');
        }

        let sql = '';
        switch (dialect) {
          case 'mysql': {
            const parts = [`CREATE DATABASE \`${options.name}\``];
            if (options.charset) {
              parts.push(`CHARACTER SET ${options.charset}`);
            }
            if (options.collation) {
              parts.push(`COLLATE ${options.collation}`);
            }
            sql = parts.join(' ') + ';';
            break;
          }
          case 'postgres': {
            const clauses: string[] = [];
            if (options.owner) clauses.push(`OWNER = '${options.owner}'`);
            if (options.encoding) clauses.push(`ENCODING = '${options.encoding}'`);
            if (options.template) clauses.push(`TEMPLATE = ${options.template}`);
            if (options.tablespace) clauses.push(`TABLESPACE = ${options.tablespace}`);
            if (options.connectionLimit !== undefined) clauses.push(`CONNECTION LIMIT = ${options.connectionLimit}`);

            sql = `CREATE DATABASE "${options.name}"${clauses.length > 0 ? ` WITH ${clauses.join(' ')}` : ''};`;
            break;
          }
          case 'sqlite': {
            const filePath = options.filePath || `${options.name}.db`;
            sql = `ATTACH DATABASE '${filePath.replace(/\\/g, '/')}' AS "${options.name}";`;
            break;
          }
          case 'mongodb': {
            const colName = options.initialCollection || 'default_collection';
            const capOpts: string[] = [];
            if (options.isCapped) {
              capOpts.push('capped: true');
              if (options.maxSizeBytes) capOpts.push(`size: ${options.maxSizeBytes}`);
              if (options.maxDocuments) capOpts.push(`max: ${options.maxDocuments}`);
            }
            const optsObj = capOpts.length > 0 ? `, { ${capOpts.join(', ')} }` : '';
            sql = `use ${options.name};\ndb.createCollection("${colName}"${optsObj});`;
            break;
          }
          default:
            errors.push(`Unsupported dialect: ${dialect}`);
        }

        return {
          sql,
          dialect,
          isValid: errors.length === 0,
          validationErrors: errors.length > 0 ? errors : undefined,
        };
      },

      createDatabase: async (sessionId, options) => {
        const session = sessions.get(sessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }

        if (session.databases.includes(options.name)) {
          const errorCode = session.profile.dialect === 'mysql' ? 1007 : session.profile.dialect === 'postgres' ? '42P04' : 'EXISTS';
          return {
            success: false,
            error: `Database '${options.name}' already exists`,
            errorCode,
          };
        }

        session.databases.push(options.name);
        executionLogs.push(`database:createDatabase:${session.profile.dialect}:${options.name}`);

        return {
          success: true,
          affectedRows: 1,
          executionTimeMs: 14,
          message: `Database '${options.name}' created successfully.`,
        };
      },

      dropDatabase: async (sessionId, databaseName, force) => {
        const session = sessions.get(sessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }

        const idx = session.databases.indexOf(databaseName);
        if (idx === -1) {
          const errorCode = session.profile.dialect === 'mysql' ? 1008 : '3D000';
          return {
            success: false,
            error: `Database '${databaseName}' does not exist`,
            errorCode,
          };
        }

        // Prevent dropping system databases unless force is true
        const systemDbs = ['information_schema', 'mysql', 'performance_schema', 'sys', 'postgres', 'admin', 'local', 'config'];
        if (systemDbs.includes(databaseName) && !force) {
          return {
            success: false,
            error: `Cannot drop protected system database '${databaseName}' without force option`,
            errorCode: 'PROTECTED_SYSTEM_DATABASE',
          };
        }

        session.databases.splice(idx, 1);
        executionLogs.push(`database:dropDatabase:${databaseName}`);

        return {
          success: true,
          affectedRows: 1,
          executionTimeMs: 8,
          message: `Database '${databaseName}' dropped successfully.`,
        };
      },

      attachDatabase: async (sessionId, filePath, alias) => {
        const session = sessions.get(sessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }
        if (session.profile.dialect !== 'sqlite') {
          return { success: false, error: 'ATTACH DATABASE is only supported on SQLite' };
        }

        if (session.databases.includes(alias)) {
          return { success: false, error: `Database alias '${alias}' is already attached` };
        }

        session.databases.push(alias);
        executionLogs.push(`database:attachDatabase:${filePath}:${alias}`);

        return {
          success: true,
          message: `Database '${filePath}' attached as '${alias}'.`,
        };
      },

      getCharsetCollations: async (dialect) => {
        return defaultCollations[dialect] || {};
      },
    },

    mongoDocuments: {
      find: vi.fn(async () => ({ success: true, documents: [], total: 0, hasMore: false })),
      insert: vi.fn(async () => ({ success: true })),
      replace: vi.fn(async () => ({ success: true })),
      delete: vi.fn(async () => ({ success: true, deleted: 0 })),
    },
    table: {
      queryTableData: vi.fn(async (options: TableQueryOptions): Promise<TableQueryResult> => {
        executionLogs.push(`table:queryTableData:${options.table}:${options.page || 1}`);

        const tableKey = tables.has(options.table)
          ? options.table
          : tables.has(`${options.database}.${options.table}`)
          ? `${options.database}.${options.table}`
          : undefined;

        const stored = tableKey ? tables.get(tableKey) : undefined;

        let rows: Record<string, any>[] = stored
          ? [...stored.rows]
          : [
              { id: 1, name: 'Alice', status: 'ACTIVE', age: 30 },
              { id: 2, name: 'Bob', status: 'INACTIVE', age: null },
            ];

        // Filter processing
        if (options.filters && options.filters.length > 0) {
          rows = rows.filter((row) => {
            return options.filters!.every((filter) => {
              if (filter.enabled === false) return true;
              const val = row[filter.column];
              switch (filter.operator) {
                case '=':
                  return val === filter.value;
                case '!=':
                  return val !== filter.value;
                case '<':
                  return val !== null && val !== undefined && Number(val) < Number(filter.value);
                case '<=':
                  return val !== null && val !== undefined && Number(val) <= Number(filter.value);
                case '>':
                  return val !== null && val !== undefined && Number(val) > Number(filter.value);
                case '>=':
                  return val !== null && val !== undefined && Number(val) >= Number(filter.value);
                case 'LIKE': {
                  const pattern = String(filter.value).replace(/%/g, '.*').replace(/_/g, '.');
                  const regex = new RegExp(`^${pattern}$`, 'i');
                  return regex.test(String(val ?? ''));
                }
                case 'NOT LIKE': {
                  const pattern = String(filter.value).replace(/%/g, '.*').replace(/_/g, '.');
                  const regex = new RegExp(`^${pattern}$`, 'i');
                  return !regex.test(String(val ?? ''));
                }
                case 'CONTAINS':
                  return String(val ?? '').toLowerCase().includes(String(filter.value ?? '').toLowerCase());
                case 'IN': {
                  const list = Array.isArray(filter.value)
                    ? filter.value
                    : String(filter.value).split(',').map((s) => s.trim());
                  return list.includes(val) || list.includes(String(val));
                }
                case 'NOT IN': {
                  const list = Array.isArray(filter.value)
                    ? filter.value
                    : String(filter.value).split(',').map((s) => s.trim());
                  return !list.includes(val) && !list.includes(String(val));
                }
                case 'IS NULL':
                  return val === null || val === undefined;
                case 'IS NOT NULL':
                  return val !== null && val !== undefined;
                default:
                  return true;
              }
            });
          });
        }

        // Search query processing
        if (options.searchQuery && options.searchQuery.trim().length > 0) {
          const q = options.searchQuery.toLowerCase();
          rows = rows.filter((row) =>
            Object.values(row).some(
              (v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q)
            )
          );
        }

        // Server-side ordering processing
        if (options.orderBy && options.orderBy.length > 0) {
          rows.sort((a, b) => {
            for (const sort of options.orderBy!) {
              const valA = a[sort.column];
              const valB = b[sort.column];
              if (valA === valB) continue;
              if (valA === null || valA === undefined) return sort.direction === 'ASC' ? -1 : 1;
              if (valB === null || valB === undefined) return sort.direction === 'ASC' ? 1 : -1;
              const cmp = valA > valB ? 1 : -1;
              return orderSort(cmp, sort.direction);
            }
            return 0;
          });
        }

        function orderSort(cmp: number, direction: 'ASC' | 'DESC'): number {
          return direction === 'ASC' ? cmp : -cmp;
        }

        const totalRowCount = rows.length;
        const isShowAll = options.limit === 0;
        const limit = isShowAll ? 0 : (options.limit !== undefined ? options.limit : 1000);
        const page = isShowAll ? 1 : (options.page !== undefined ? options.page : 1);
        const offset = isShowAll ? 0 : (options.offset !== undefined ? options.offset : (page - 1) * (limit > 0 ? limit : 0));
        const pagedRows = isShowAll || limit <= 0 ? rows : rows.slice(offset, offset + limit);

        const columns: TableColumnMeta[] = stored
          ? stored.schema.columns.map((c) => ({
              name: c.name,
              type: c.type,
              nullable: !c.notNull,
              isPrimaryKey: !!c.primaryKey,
              defaultValue: c.defaultValue,
            }))
          : [
              { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
              { name: 'name', type: 'TEXT', nullable: false, isPrimaryKey: false },
              { name: 'status', type: 'TEXT', nullable: true, isPrimaryKey: false },
              { name: 'age', type: 'INTEGER', nullable: true, isPrimaryKey: false },
            ];

        const primaryKeys = stored
          ? stored.schema.columns.filter((c) => c.primaryKey).map((c) => c.name)
          : ['id'];

        return {
          rows: pagedRows,
          columns,
          primaryKeys: primaryKeys.length > 0 ? primaryKeys : ['id'],
          totalRowCount,
          page,
          limit,
          executionTimeMs: 2,
        };
      }),

      updateTableRow: vi.fn(async (payload: TableUpdateCellPayload): Promise<TableUpdateResult> => {
        executionLogs.push(`table:updateTableRow:${payload.table}`);

        const tableKey = tables.has(payload.table)
          ? payload.table
          : tables.has(`${payload.database}.${payload.table}`)
          ? `${payload.database}.${payload.table}`
          : undefined;

        const stored = tableKey ? tables.get(tableKey) : undefined;
        let affectedRows = 1;

        if (stored) {
          const matchRow = stored.rows.find((r) => {
            if (payload.primaryKeyValues && Object.keys(payload.primaryKeyValues).length > 0) {
              return Object.entries(payload.primaryKeyValues).every(([k, v]) => r[k] === v);
            }
            if (payload.oldValues && Object.keys(payload.oldValues).length > 0) {
              return Object.entries(payload.oldValues).every(([k, v]) => r[k] === v);
            }
            return false;
          });

          if (matchRow) {
            Object.assign(matchRow, payload.changes);
            affectedRows = 1;
          } else {
            affectedRows = 0;
          }
        }

        const setClauses = Object.keys(payload.changes)
          .map((k) => `"${k}" = '${payload.changes[k]}'`)
          .join(', ');

        const whereClauses =
          payload.primaryKeyValues && Object.keys(payload.primaryKeyValues).length > 0
            ? Object.entries(payload.primaryKeyValues)
                .map(([k, v]) => (v === null ? `"${k}" IS NULL` : `"${k}" = ${typeof v === 'string' ? `'${v}'` : v}`))
                .join(' AND ')
            : payload.oldValues && Object.keys(payload.oldValues).length > 0
            ? Object.entries(payload.oldValues)
                .map(([k, v]) => (v === null ? `"${k}" IS NULL` : `"${k}" = ${typeof v === 'string' ? `'${v}'` : v}`))
                .join(' AND ')
            : `id = ${payload.primaryKeyValues?.id ?? 1}`;

        const sqlExecuted = `UPDATE "${payload.table}" SET ${setClauses} WHERE ${whereClauses};`;

        return {
          success: true,
          affectedRows,
          sqlExecuted,
        };
      }),

      insertTableRow: vi.fn(async (_sessionId, _database, table, row): Promise<TableInsertResult> => {
        executionLogs.push(`table:insertTableRow:${table}`);

        const tableKey = tables.has(table)
          ? table
          : tables.has(`${_database}.${table}`)
          ? `${_database}.${table}`
          : undefined;

        const stored = tableKey ? tables.get(tableKey) : undefined;
        let insertId = row.id;

        if (stored) {
          if (!insertId) {
            const maxId = stored.rows.reduce(
              (max, r) => (typeof r.id === 'number' && r.id > max ? r.id : max),
              0
            );
            insertId = maxId + 1;
          }
          stored.rows.push({ ...row, id: insertId });
        } else {
          insertId = insertId ?? 999;
        }

        return {
          success: true,
          insertId,
          affectedRows: 1,
          sqlExecuted: `INSERT INTO "${table}" VALUES (...);`,
        };
      }),

      deleteTableRows: vi.fn(async (_sessionId, _database, table, pkList): Promise<TableDeleteResult> => {
        executionLogs.push(`table:deleteTableRows:${table}:${pkList.length}`);

        const tableKey = tables.has(table)
          ? table
          : tables.has(`${_database}.${table}`)
          ? `${_database}.${table}`
          : undefined;

        const stored = tableKey ? tables.get(tableKey) : undefined;
        let affectedRows = pkList.length;

        if (stored) {
          const initialCount = stored.rows.length;
          stored.rows = stored.rows.filter((r) => {
            return !pkList.some((pk: Record<string, any>) => Object.entries(pk).every(([k, v]) => r[k] === v));
          });
          affectedRows = initialCount - stored.rows.length;
        }

        return {
          success: true,
          affectedRows,
          sqlExecuted: `DELETE FROM "${table}" WHERE ...;`,
        };
      }),

      // Replays each operation through the single-row mocks above (no real transaction)
      applyTableChanges: vi.fn(async (payload: TableApplyChangesPayload): Promise<TableApplyChangesResult> => {
        const { sessionId, database, table, operations } = payload;
        const statements: string[] = [];
        for (let i = 0; i < operations.length; i++) {
          const op = operations[i];
          const res =
            op.kind === 'update'
              ? await api.table.updateTableRow({ sessionId, database, table, primaryKeyValues: op.primaryKeyValues, changes: op.changes, oldValues: op.oldValues })
              : op.kind === 'insert'
              ? await api.table.insertTableRow(sessionId, database, table, op.values)
              : await api.table.deleteTableRows(sessionId, database, table, [op.primaryKeyValues]);
          statements.push(res.sqlExecuted);
          if (!res.success) return { success: false, appliedCount: 0, failedIndex: i, error: res.error, statements };
        }
        return { success: true, appliedCount: operations.length, statements };
      }),

      getTableStats:vi.fn(async (_sessionId, _database, table): Promise<TableStats> => {
        executionLogs.push(`table:getTableStats:${table}`);

        const tableKey = tables.has(table)
          ? table
          : tables.has(`${_database}.${table}`)
          ? `${_database}.${table}`
          : undefined;

        const stored = tableKey ? tables.get(tableKey) : undefined;

        if (stored) {
          const rows = stored.rows;
          const totalRows = rows.length;
          const columnStats: Record<string, ColumnStatSummary> = {};

          for (const col of stored.schema.columns) {
            const values = rows.map((r) => r[col.name]);
            const nonNullValues = values.filter((v) => v !== null && v !== undefined);
            const nullCount = totalRows - nonNullValues.length;
            const nullPercentage = totalRows > 0 ? Math.round((nullCount / totalRows) * 100) : 0;
            const uniqueCount = new Set(nonNullValues).size;

            const numericValues = nonNullValues.map((v) => Number(v)).filter((v) => !isNaN(v));

            const sum = numericValues.length > 0 ? numericValues.reduce((a, b) => a + b, 0) : undefined;
            const avg =
              numericValues.length > 0 && sum !== undefined
                ? Math.round((sum / numericValues.length) * 100) / 100
                : undefined;

            let min: any = undefined;
            let max: any = undefined;
            if (numericValues.length > 0 && numericValues.length === nonNullValues.length) {
              min = Math.min(...numericValues);
              max = Math.max(...numericValues);
            } else if (nonNullValues.length > 0) {
              const sorted = [...nonNullValues].sort();
              min = sorted[0];
              max = sorted[sorted.length - 1];
            }

            columnStats[col.name] = {
              nullCount,
              nullPercentage,
              uniqueCount,
              min,
              max,
              sum,
              avg,
            };
          }

          return {
            totalRows,
            columnStats,
            executionTimeMs: 3,
          };
        }

        return {
          totalRows: 2,
          columnStats: {
            id: { nullCount: 0, nullPercentage: 0, uniqueCount: 2, min: 1, max: 2 },
            name: { nullCount: 0, nullPercentage: 0, uniqueCount: 2, min: 'Alice', max: 'Bob' },
            status: { nullCount: 0, nullPercentage: 0, uniqueCount: 2 },
            age: { nullCount: 1, nullPercentage: 50, uniqueCount: 1, min: 30, max: 30, sum: 30, avg: 30 },
          },
          executionTimeMs: 3,
        };
      }),

      listObjects: vi.fn(async (_sessionId: string, database: string, schema?: string): Promise<DatabaseObjectSummary[]> => {
        executionLogs.push(`table:listObjects:${database}:${schema || ''}`);
        const objects: DatabaseObjectSummary[] = [];
        for (const [key, entry] of tables.entries()) {
          const tableName = key.includes('.') ? key.split('.').slice(1).join('.') : key;
          if (!key.includes('.') || key.startsWith(`${database}.`)) {
            objects.push({
              name: tableName,
              kind: 'table',
              schema: schema || 'public',
              estimatedRows: entry.rows.length,
            });
          }
        }
        return objects;
      }),
    },

    designer: {
      getTableSchema: vi.fn(async (_sessionId: string, database: string, table: string): Promise<TableSchema> => {
        executionLogs.push(`designer:getTableSchema:${database}:${table}`);

        const tableKey = tables.has(table)
          ? table
          : tables.has(`${database}.${table}`)
          ? `${database}.${table}`
          : undefined;

        if (tableKey) {
          return tables.get(tableKey)!.schema;
        }

        return {
          database,
          tableName: table,
          columns: [
            { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
            { name: 'name', type: 'TEXT', notNull: true, primaryKey: false },
            { name: 'email', type: 'TEXT', notNull: true, primaryKey: false },
            { name: 'status', type: 'TEXT', notNull: false, defaultValue: "'active'", primaryKey: false },
            { name: 'created_at', type: 'TEXT', notNull: true, defaultValue: "datetime('now')", primaryKey: false },
          ],
          indexes: [
            { name: `PRIMARY`, type: 'PRIMARY', columns: [{ name: 'id', order: 'ASC' }] },
            { name: `idx_${table}_email`, type: 'UNIQUE', columns: [{ name: 'email', order: 'ASC' }] },
          ],
          foreignKeys: [],
        };
      }),

      generateDDLDiff: vi.fn(
        async (
          dialect: DatabaseDialect,
          original: TableSchema | null,
          current: TableSchema
        ): Promise<DDLDiffResult> => {
          executionLogs.push(`designer:generateDDLDiff:${dialect}:${current.tableName}`);

          // Handle new table creation (original is null)
          if (!original) {
            let sql = '';
            switch (dialect) {
              case 'mysql': {
                const colDefs = current.columns.map((c) => {
                  const parts = [`  \`${c.name}\` ${c.type}${c.length ? `(${c.length})` : ''}`];
                  if (c.notNull) parts.push('NOT NULL');
                  if (c.autoIncrement) parts.push('AUTO_INCREMENT');
                  if (c.defaultValue !== undefined && c.defaultValue !== null) parts.push(`DEFAULT ${c.defaultValue}`);
                  if (c.comment) parts.push(`COMMENT '${c.comment}'`);
                  return parts.join(' ');
                });
                const pks = current.columns.filter((c) => c.primaryKey).map((c) => `\`${c.name}\``);
                if (pks.length > 0) colDefs.push(`  PRIMARY KEY (${pks.join(', ')})`);
                for (const idx of current.indexes.filter((i) => i.type !== 'PRIMARY')) {
                  const idxType = idx.type === 'UNIQUE' ? 'UNIQUE KEY' : idx.type === 'FULLTEXT' ? 'FULLTEXT KEY' : 'KEY';
                  colDefs.push(`  ${idxType} \`${idx.name}\` (${idx.columns.map((c) => `\`${c.name}\``).join(', ')})`);
                }
                for (const fk of current.foreignKeys) {
                  colDefs.push(
                    `  CONSTRAINT \`${fk.name}\` FOREIGN KEY (${fk.columns.map((c) => `\`${c}\``).join(', ')}) REFERENCES \`${fk.referencedTable}\` (${fk.referencedColumns.map((c) => `\`${c}\``).join(', ')}) ON DELETE ${fk.onDelete || 'NO ACTION'} ON UPDATE ${fk.onUpdate || 'NO ACTION'}`
                  );
                }
                sql = `CREATE TABLE \`${current.tableName}\` (\n${colDefs.join(',\n')}\n) ENGINE=${current.engine || 'InnoDB'} DEFAULT CHARSET=${current.charset || 'utf8mb4'};`;
                break;
              }
              case 'postgres': {
                const colDefs = current.columns.map((c) => {
                  const parts = [`  "${c.name}" ${c.type}`];
                  if (c.notNull) parts.push('NOT NULL');
                  if (c.primaryKey) parts.push('PRIMARY KEY');
                  if (c.defaultValue !== undefined && c.defaultValue !== null) parts.push(`DEFAULT ${c.defaultValue}`);
                  return parts.join(' ');
                });
                for (const fk of current.foreignKeys) {
                  colDefs.push(
                    `  CONSTRAINT "${fk.name}" FOREIGN KEY (${fk.columns.map((c) => `"${c}"`).join(', ')}) REFERENCES "${fk.referencedTable}" (${fk.referencedColumns.map((c) => `"${c}"`).join(', ')}) ON DELETE ${fk.onDelete || 'NO ACTION'} ON UPDATE ${fk.onUpdate || 'NO ACTION'}`
                  );
                }
                const createTableSql = `CREATE TABLE "${current.tableName}" (\n${colDefs.join(',\n')}\n);`;
                const indexSqls = current.indexes
                  .filter((i) => i.type !== 'PRIMARY')
                  .map((idx) => {
                    const uniqueStr = idx.type === 'UNIQUE' ? 'UNIQUE ' : '';
                    const partialStr = idx.partialPredicate ? ` WHERE ${idx.partialPredicate}` : '';
                    return `CREATE ${uniqueStr}INDEX "${idx.name}" ON "${current.tableName}" (${idx.columns.map((c) => `"${c.name}"`).join(', ')})${partialStr};`;
                  });
                sql = [createTableSql, ...indexSqls].join('\n');
                break;
              }
              case 'mongodb': {
                const requiredCols = current.columns.filter((c) => c.notNull).map((c) => `"${c.name}"`);
                const properties = current.columns
                  .map(
                    (c) =>
                      `      "${c.name}": { "bsonType": "${c.type === 'INTEGER' ? 'int' : c.type === 'REAL' ? 'double' : 'string'}" }`
                  )
                  .join(',\n');
                sql = `db.createCollection("${current.tableName}", {\n  validator: {\n    $jsonSchema: {\n      bsonType: "object",\n      required: [${requiredCols.join(', ')}],\n      properties: {\n${properties}\n      }\n    }\n  }\n});`;
                break;
              }
              case 'sqlite':
              default: {
                const colDefs = current.columns.map((c) => {
                  const parts = [`  "${c.name}" ${c.type}`];
                  if (c.primaryKey) parts.push('PRIMARY KEY');
                  if (c.autoIncrement && c.primaryKey) parts.push('AUTOINCREMENT');
                  if (c.notNull && !c.primaryKey) parts.push('NOT NULL');
                  if (c.defaultValue !== undefined && c.defaultValue !== null) parts.push(`DEFAULT ${c.defaultValue}`);
                  return parts.join(' ');
                });
                for (const fk of current.foreignKeys) {
                  colDefs.push(
                    `  FOREIGN KEY (${fk.columns.map((c) => `"${c}"`).join(', ')}) REFERENCES "${fk.referencedTable}" (${fk.referencedColumns.map((c) => `"${c}"`).join(', ')}) ON DELETE ${fk.onDelete || 'NO ACTION'} ON UPDATE ${fk.onUpdate || 'NO ACTION'}`
                  );
                }
                const createTableSql = `CREATE TABLE "${current.tableName}" (\n${colDefs.join(',\n')}\n);`;
                const indexSqls = current.indexes
                  .filter((i) => i.type !== 'PRIMARY')
                  .map((idx) => {
                    const uniqueStr = idx.type === 'UNIQUE' ? 'UNIQUE ' : '';
                    return `CREATE ${uniqueStr}INDEX IF NOT EXISTS "${idx.name}" ON "${current.tableName}" (${idx.columns.map((c) => `"${c.name}"`).join(', ')});`;
                  });
                sql = [createTableSql, ...indexSqls].join('\n');
                break;
              }
            }
            return { sql, statements: [sql], isComplexAlter: false };
          }

          // Handle table alteration diff (original is provided)
          const statements: string[] = [];
          let isComplexAlter = false;

          const origColMap = new Map(original.columns.map((c) => [c.name, c]));
          const currColMap = new Map(current.columns.map((c) => [c.name, c]));

          const addedCols = current.columns.filter((c) => !origColMap.has(c.name));
          const droppedCols = original.columns.filter((c) => !currColMap.has(c.name));
          const modifiedCols = current.columns.filter((c) => {
            const orig = origColMap.get(c.name);
            return (
              orig &&
              (orig.type !== c.type || orig.notNull !== c.notNull || orig.defaultValue !== c.defaultValue)
            );
          });

          if (dialect === 'sqlite' && (droppedCols.length > 0 || modifiedCols.length > 0)) {
            isComplexAlter = true;
            const keptCols = current.columns
              .filter((c) => origColMap.has(c.name))
              .map((c) => `"${c.name}"`)
              .join(', ');
            const tempName = `${current.tableName}_v2`;
            statements.push(
              `-- SQLite 12-Step Table Recreation Pattern`,
              `PRAGMA foreign_keys = OFF;`,
              `BEGIN TRANSACTION;`,
              `CREATE TABLE "${tempName}" (...);`,
              `INSERT INTO "${tempName}" (${keptCols}) SELECT ${keptCols} FROM "${current.tableName}";`,
              `DROP TABLE "${current.tableName}";`,
              `ALTER TABLE "${tempName}" RENAME TO "${current.tableName}";`,
              `PRAGMA foreign_key_check;`,
              `COMMIT;`,
              `PRAGMA foreign_keys = ON;`
            );
          } else {
            // Dialect-specific standard ALTER TABLE statements
            for (const col of addedCols) {
              if (dialect === 'mysql') {
                statements.push(
                  `ALTER TABLE \`${current.tableName}\` ADD COLUMN \`${col.name}\` ${col.type}${col.notNull ? ' NOT NULL' : ''};`
                );
              } else if (dialect === 'postgres') {
                statements.push(
                  `ALTER TABLE "${current.tableName}" ADD COLUMN "${col.name}" ${col.type}${col.notNull ? ' NOT NULL' : ''};`
                );
              } else {
                statements.push(
                  `ALTER TABLE "${current.tableName}" ADD COLUMN "${col.name}" ${col.type}${col.notNull ? ' NOT NULL' : ''};`
                );
              }
            }

            for (const col of droppedCols) {
              if (dialect === 'mysql') {
                statements.push(`ALTER TABLE \`${current.tableName}\` DROP COLUMN \`${col.name}\`;`);
              } else if (dialect === 'postgres') {
                statements.push(`ALTER TABLE "${current.tableName}" DROP COLUMN "${col.name}";`);
              }
            }

            for (const col of modifiedCols) {
              if (dialect === 'mysql') {
                statements.push(
                  `ALTER TABLE \`${current.tableName}\` MODIFY COLUMN \`${col.name}\` ${col.type}${col.notNull ? ' NOT NULL' : ''};`
                );
              } else if (dialect === 'postgres') {
                statements.push(
                  `ALTER TABLE "${current.tableName}" ALTER COLUMN "${col.name}" TYPE ${col.type};`
                );
              }
            }
          }

          return {
            sql: statements.join('\n'),
            statements,
            isComplexAlter,
          };
        }
      ),

      applySchemaDiff: vi.fn(async (_sessionId: string, ddlStatements: string[]) => {
        executionLogs.push(`designer:applySchemaDiff:${ddlStatements.length}`);
        return {
          success: true,
          executedCount: ddlStatements.length,
        };
      }),
    },

    quickOps: {
      duplicateTable: vi.fn(async (options: DuplicateTableOptions) => {
        const srcTable = options.sourceTable || options.table || '';
        const srcDb = options.sourceDatabase || options.database || '';
        executionLogs.push(
          `quickOps:duplicateTable:${srcTable}->${options.targetTable}:${options.mode}`
        );

        const sourceKey = tables.has(srcTable)
          ? srcTable
          : tables.has(`${srcDb}.${srcTable}`)
          ? `${srcDb}.${srcTable}`
          : undefined;

        if (sourceKey) {
          const source = tables.get(sourceKey)!;
          const targetSchema: TableSchema = {
            ...source.schema,
            tableName: options.targetTable,
            database: options.targetDatabase || source.schema.database,
          };
          const targetRows =
            options.mode === 'structure_and_data' ? source.rows.map((r) => ({ ...r })) : [];
          tables.set(options.targetTable, { schema: targetSchema, rows: targetRows });
        }

        const sqlExecuted =
          options.mode === 'structure_only'
            ? `CREATE TABLE "${options.targetTable}" AS SELECT * FROM "${srcTable}" WHERE 1=0;`
            : `CREATE TABLE "${options.targetTable}" AS SELECT * FROM "${srcTable}";`;

        return {
          success: true,
          sqlExecuted,
        };
      }),

      truncateTable: vi.fn(async (options: TruncateTableOptions) => {
        executionLogs.push(`quickOps:truncateTable:${options.table}`);

        const tableKey = tables.has(options.table)
          ? options.table
          : tables.has(`${options.database}.${options.table}`)
          ? `${options.database}.${options.table}`
          : undefined;

        if (tableKey) {
          tables.get(tableKey)!.rows = [];
        }

        const sqlExecuted = options.bypassForeignKeyChecks
          ? `PRAGMA foreign_keys = OFF;\nDELETE FROM "${options.table}";\nVACUUM;\nPRAGMA foreign_keys = ON;`
          : `TRUNCATE TABLE "${options.table}";`;

        return {
          success: true,
          sqlExecuted,
        };
      }),

      maintainTable: vi.fn(async (options: TableMaintenanceOptions) => {
        executionLogs.push(`quickOps:maintainTable:${options.table}:${options.operation}`);

        const resultRows: TableMaintenanceRow[] = [
          {
            op: options.operation.toLowerCase(),
            status: 'OK',
            message: 'OK',
            Table: `${options.database}.${options.table}`,
            Op: options.operation.toLowerCase(),
            Msg_type: 'status',
            Msg_text: 'OK',
          },
        ];

        return {
          success: true,
          resultRows,
        };
      }),

      getCapabilities: vi.fn(async (dialect: DatabaseDialect) => {
        const matrix = DIALECT_MAINTENANCE_CAPABILITIES[dialect] || DIALECT_MAINTENANCE_CAPABILITIES.sqlite;
        const supported = (Object.keys(matrix) as TableMaintenanceOperation[]).filter(
          (op) => matrix[op].supported
        );
        return {
          dialect,
          supportedOperations: supported,
          operationMatrix: matrix,
        };
      }),
    },
    query: {
      execute: vi.fn(async (options: QueryExecuteOptions): Promise<QueryExecutionResponse> => {
        executionLogs.push(`query:execute:${options.queryId || 'no-id'}:${options.sql}`);
        return {
          queryId: options.queryId || 'mock-query-id',
          success: true,
          totalExecutionTimeMs: 5,
          results: [
            {
              statementIndex: 0,
              sql: options.sql,
              rows: [],
              columns: [],
              executionTimeMs: 5,
            },
          ],
        };
      }),
      releaseEditor: vi.fn(async (sessionId: string, editorId: string): Promise<void> => {
        executionLogs.push(`query:releaseEditor:${sessionId}:${editorId}`);
      }),
      cancel: vi.fn(async (queryId: string): Promise<QueryCancelResponse> => {
        executionLogs.push(`query:cancel:${queryId}`);
        return {
          queryId,
          cancelled: true,
        };
      }),
      explain: vi.fn(async (options: QueryExecuteOptions): Promise<QueryExplainResponse> => {
        executionLogs.push(`query:explain:${options.sql}`);
        return {
          success: true,
          sql: options.sql,
          dialect: 'sqlite',
          nodes: [
            {
              id: 0,
              operation: 'SCAN TABLE',
              target: 'users',
              isFullScan: true,
              rows: 100,
              cost: 10,
              raw: { detail: 'SCAN TABLE users' },
            },
          ],
          hasFullTableScan: true,
          warnings: ['Full table scan detected on users'],
          rawRows: [{ detail: 'SCAN TABLE users' }],
          executionTimeMs: 3,
        };
      }),
      openSqlFile: vi.fn(async (filePath?: string): Promise<SqlFileOpenResult> => {
        executionLogs.push(`query:openSqlFile:${filePath || 'dialog'}`);
        return {
          success: true,
          filePath: filePath || '/mock/query.sql',
          content: 'SELECT 1;',
        };
      }),
      saveSqlFile: vi.fn(async (payload: SqlFileSavePayload): Promise<SqlFileSaveResult> => {
        executionLogs.push(`query:saveSqlFile:${payload.filePath || payload.defaultFileName || 'dialog'}`);
        return {
          success: true,
          filePath: payload.filePath || `/mock/${payload.defaultFileName || 'query.sql'}`,
          fileSizeBytes: payload.content.length,
        };
      }),
    },
    export: {
      exportResult: vi.fn(async (payload: ExportPayload): Promise<ExportResult> => {
        executionLogs.push(`export:${payload.format}`);
        return {
          success: true,
          filePath: payload.filePath || `/mock/export.${payload.format}`,
          rowCount: payload.rows.length,
          fileSizeBytes: 1024,
        };
      }),
      onQueryExportProgress: vi.fn(() => () => {}),
    },
    dumpTransfer: {
      dumpSql: vi.fn(async (options: SqlDumpOptions): Promise<SqlDumpResult> => {
        executionLogs.push(`dumpTransfer:dumpSql:${options.database || 'default'}:${options.mode}`);
        return {
          jobId: options.jobId || 'mock-dump-job',
          success: true,
          filePath: options.filePath || '/mock/dump.sql',
          tableCount: options.tables?.length ?? 1,
          rowCount: 10,
          fileSizeBytes: 2048,
          elapsedMs: 12,
        };
      }),
      executeSqlFile: vi.fn(async (options: SqlBatchExecuteOptions): Promise<SqlBatchExecuteResult> => {
        executionLogs.push(`dumpTransfer:executeSqlFile:${options.filePath || 'inline'}`);
        return {
          jobId: options.jobId || 'mock-exec-job',
          success: true,
          filePath: options.filePath,
          executedStatements: 3,
          succeededStatements: 3,
          failedStatements: 0,
          errors: [],
          elapsedMs: 15,
        };
      }),
      transferData: vi.fn(async (options: DataTransferOptions): Promise<DataTransferResult> => {
        executionLogs.push(`dumpTransfer:transferData:${options.targetType}`);
        return {
          jobId: options.jobId || 'mock-transfer-job',
          success: true,
          tablesTransferred: options.tables?.length ?? 1,
          rowsTransferred: 10,
          targetFilePath: options.targetFilePath,
          elapsedMs: 20,
          errors: [],
        };
      }),
      controlJob: vi.fn(async (jobId: string, action: JobControlAction): Promise<JobControlResult> => {
        executionLogs.push(`dumpTransfer:controlJob:${jobId}:${action}`);
        return {
          jobId,
          action,
          applied: true,
          status: action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'running',
        };
      }),
    },
    objects: {
      generateViewDDL: vi.fn(async (dialect: DatabaseDialect, def: ViewDefinition): Promise<ServerObjectDDLResult> => {
        executionLogs.push(`objects:generateViewDDL:${dialect}:${def.name}`);
        const orReplace = def.orReplace && dialect !== 'sqlite' ? 'OR REPLACE ' : '';
        const checkOpt = def.checkOption && def.checkOption !== 'NONE' && dialect !== 'sqlite'
          ? ` WITH ${def.checkOption} CHECK OPTION`
          : '';
        return {
          success: true,
          sql: `CREATE ${orReplace}VIEW ${def.name} AS ${def.selectSql}${checkOpt};`,
        };
      }),
      applyView: vi.fn(async (_sessionId: string, def: ViewDefinition): Promise<ServerObjectApplyResult> => {
        executionLogs.push(`objects:applyView:${def.name}`);
        return {
          success: true,
          sqlExecuted: `CREATE VIEW ${def.name} AS ${def.selectSql};`,
          executionTimeMs: 4,
        };
      }),
      dropObject: vi.fn(async (_sessionId: string, objectType: ServerObjectType, name: string, _database?: string): Promise<ServerObjectApplyResult> => {
        executionLogs.push(`objects:dropObject:${objectType}:${name}`);
        return {
          success: true,
          sqlExecuted: `DROP ${objectType.toUpperCase()} IF EXISTS ${name};`,
          executionTimeMs: 3,
        };
      }),
      generateRoutineDDL: vi.fn(async (dialect: DatabaseDialect, def: RoutineDefinition): Promise<ServerObjectDDLResult> => {
        executionLogs.push(`objects:generateRoutineDDL:${dialect}:${def.kind}:${def.name}`);
        const params = def.parameters.map((p) => `${p.mode} ${p.name} ${p.type}`).join(', ');
        return {
          success: true,
          sql: `CREATE ${def.kind.toUpperCase()} ${def.name}(${params}) ${def.bodySql}`,
        };
      }),
      applyRoutine: vi.fn(async (_sessionId: string, def: RoutineDefinition): Promise<ServerObjectApplyResult> => {
        executionLogs.push(`objects:applyRoutine:${def.kind}:${def.name}`);
        return {
          success: true,
          sqlExecuted: `CREATE ${def.kind.toUpperCase()} ${def.name}(...)`,
          executionTimeMs: 5,
        };
      }),
      executeRoutine: vi.fn(async (options: RoutineExecuteOptions): Promise<RoutineExecuteResult> => {
        executionLogs.push(`objects:executeRoutine:${options.kind}:${options.name}`);
        return {
          success: true,
          sqlExecuted: options.kind === 'procedure'
            ? `CALL ${options.name}(${options.args.map((a) => JSON.stringify(a)).join(', ')});`
            : `SELECT ${options.name}(${options.args.map((a) => JSON.stringify(a)).join(', ')});`,
          rows: [],
          executionTimeMs: 4,
        };
      }),
      generateTriggerDDL: vi.fn(async (dialect: DatabaseDialect, def: TriggerDefinition): Promise<ServerObjectDDLResult> => {
        executionLogs.push(`objects:generateTriggerDDL:${dialect}:${def.name}`);
        return {
          success: true,
          sql: `CREATE TRIGGER ${def.name} ${def.timing} ${def.event} ON ${def.tableName} FOR EACH ROW ${def.bodySql}`,
        };
      }),
      applyTrigger: vi.fn(async (_sessionId: string, def: TriggerDefinition): Promise<ServerObjectApplyResult> => {
        executionLogs.push(`objects:applyTrigger:${def.name}`);
        return {
          success: true,
          sqlExecuted: `CREATE TRIGGER ${def.name} ...`,
          executionTimeMs: 4,
        };
      }),
      generateEventDDL: vi.fn(async (dialect: DatabaseDialect, def: EventDefinition): Promise<ServerObjectDDLResult> => {
        executionLogs.push(`objects:generateEventDDL:${dialect}:${def.name}`);
        return {
          success: true,
          sql: `CREATE EVENT ${def.name} ON SCHEDULE ${def.scheduleType} ${def.scheduleValue} DO ${def.bodySql}`,
        };
      }),
      applyEvent: vi.fn(async (_sessionId: string, def: EventDefinition): Promise<ServerObjectApplyResult> => {
        executionLogs.push(`objects:applyEvent:${def.name}`);
        return {
          success: true,
          sqlExecuted: `CREATE EVENT ${def.name} ...`,
          executionTimeMs: 4,
        };
      }),
      getObjectDefinitions: vi.fn(async () => ({ success: false, definitions: [], error: 'No such object' })),
      saveObjectDefinition: vi.fn(async () => ({ success: true, sqlExecuted: '', executionTimeMs: 1 })),
      runAggregation: vi.fn(async (options: AggregationRunOptions): Promise<AggregationRunResult> => {
        executionLogs.push(`objects:runAggregation:${options.collection}:${options.stages.length}`);
        const enabledStages = options.stages.filter((s) => s.enabled !== false);
        const sliced = options.upToStageIndex !== undefined
          ? enabledStages.slice(0, options.upToStageIndex + 1)
          : enabledStages;
        return {
          success: true,
          pipeline: sliced.map((s) => ({ [s.operator]: JSON.parse(s.expressionJson || '{}') })),
          rows: [],
          stageCount: sliced.length,
          executionTimeMs: 5,
        };
      }),
    },
    wizards: {
      exportData: vi.fn(async (options: ExportWizardOptions): Promise<ExportWizardResult> => {
        executionLogs.push(`wizards:exportData:${options.format}:${options.tables.length}`);
        const filesCreated = options.combineIntoSingleFile && options.filePath
          ? [options.filePath]
          : options.tables.map((t) =>
              options.outputDir
                ? `${options.outputDir}/${t.tableName}.${options.format}`
                : `/mock/${t.tableName}.${options.format}`
            );
        const totalRowsExported = options.tables.reduce(
          (sum, t) => sum + (t.rows ? t.rows.length : 0),
          0
        );
        return {
          success: true,
          filesCreated,
          totalRowsExported,
          tablesExported: options.tables.length,
          errors: [],
          elapsedMs: 10,
        };
      }),
      previewImport: vi.fn(async (options: ImportPreviewOptions): Promise<ImportPreviewResult> => {
        executionLogs.push(`wizards:previewImport:${options.format}`);
        return {
          success: true,
          sourceFields: ['id', 'name'],
          inferredColumns: [
            { name: 'id', type: 'INTEGER' },
            { name: 'name', type: 'TEXT' },
          ],
          sampleRows: [{ id: 1, name: 'Alice' }],
          totalRowsDetected: 1,
        };
      }),
      importData: vi.fn(async (options: ImportWizardOptions): Promise<ImportWizardResult> => {
        executionLogs.push(`wizards:importData:${options.format}:${options.targetTable}:${options.mode}`);
        return {
          success: true,
          processed: 1,
          added: options.mode === 'delete' || options.mode === 'update' ? 0 : 1,
          updated: options.mode === 'update' ? 1 : 0,
          deleted: options.mode === 'delete' ? 1 : 0,
          errors: 0,
          errorMessages: [],
          elapsedMs: 12,
        };
      }),
    },
    phase6: {
      compareStructure: vi.fn(async (options: StructureCompareOptions): Promise<StructureCompareResult> => {
        executionLogs.push(`phase6:compareStructure:${options.sourceDatabase}->${options.targetDatabase}`);
        return {
          success: true,
          sourceDatabase: options.sourceDatabase,
          targetDatabase: options.targetDatabase,
          items: [],
          totalDdlStatements: [],
          executionTimeMs: 5,
        };
      }),
      executeStructureSync: vi.fn(async (options: StructureSyncExecuteOptions): Promise<StructureSyncExecuteResult> => {
        executionLogs.push(`phase6:executeStructureSync:${options.targetDatabase}:${options.ddlStatements.length}`);
        return {
          success: true,
          executedStatements: options.ddlStatements.length,
          errors: [],
          executionTimeMs: 6,
        };
      }),
      compareData: vi.fn(async (options: DataCompareOptions): Promise<DataCompareResult> => {
        executionLogs.push(`phase6:compareData:${options.tableName}`);
        return {
          success: true,
          tableName: options.tableName,
          primaryKeys: options.primaryKeys || ['id'],
          insertCount: 0,
          updateCount: 0,
          deleteCount: 0,
          identicalCount: 0,
          rowDiffs: [],
          syncSqlStatements: [],
          executionTimeMs: 5,
        };
      }),
      executeDataSync: vi.fn(async (options: DataSyncExecuteOptions): Promise<DataSyncExecuteResult> => {
        executionLogs.push(`phase6:executeDataSync:${options.tableName}:${options.sqlStatements.length}`);
        return {
          success: true,
          appliedStatements: options.sqlStatements.length,
          affectedRows: options.sqlStatements.length,
          errors: [],
          executionTimeMs: 6,
        };
      }),
      buildERDiagram: vi.fn(async (_sessionId: string, database: string): Promise<ERDiagramModel> => {
        executionLogs.push(`phase6:buildERDiagram:${database}`);
        return {
          success: true,
          database,
          dialect: 'sqlite',
          nodes: [],
          edges: [],
          ddlScript: '',
          executionTimeMs: 4,
        };
      }),
      exportDataDictionary: vi.fn(async (options: DataDictionaryExportOptions): Promise<DataDictionaryExportResult> => {
        executionLogs.push(`phase6:exportDataDictionary:${options.database}:${options.format}`);
        return {
          success: true,
          filePath: options.filePath || `/mock/${options.database}-dictionary.${options.format === 'markdown' ? 'md' : options.format}`,
          format: options.format,
          tableCount: options.tables?.length ?? 1,
          contentPreview: '# Data Dictionary',
          executionTimeMs: 5,
        };
      }),
      profileColumn: vi.fn(async (options: ColumnProfileOptions): Promise<ColumnProfileResult> => {
        executionLogs.push(`phase6:profileColumn:${options.table}.${options.column}`);
        return {
          success: true,
          table: options.table,
          column: options.column,
          dataType: 'TEXT',
          totalRows: 10,
          nullCount: 0,
          nullPercentage: 0,
          uniqueCount: 10,
          uniquePercentage: 100,
          duplicateCount: 0,
          topValues: [],
          executionTimeMs: 3,
        };
      }),
      getServerMonitor: vi.fn(async (_sessionId: string, database?: string): Promise<ServerMonitorSnapshot> => {
        executionLogs.push(`phase6:getServerMonitor:${database || 'default'}`);
        return {
          success: true,
          dialect: 'sqlite',
          processes: [],
          variables: [],
          statusMetrics: [],
          executionTimeMs: 3,
        };
      }),
      killProcess: vi.fn(async (_sessionId: string, processId: string | number): Promise<KillProcessResult> => {
        executionLogs.push(`phase6:killProcess:${processId}`);
        return {
          success: true,
          processId,
          message: `Process ${processId} terminated`,
        };
      }),
      findInDatabase: vi.fn(async (options: FindInDatabaseOptions): Promise<FindInDatabaseResult> => {
        executionLogs.push(`phase6:findInDatabase:${options.database}:${options.query}`);
        return {
          success: true,
          query: options.query,
          totalMatches: 0,
          tableMatches: [],
          executionTimeMs: 4,
        };
      }),
      createBackup: vi.fn(async (options: SnapshotBackupOptions): Promise<SnapshotBackupResult> => {
        executionLogs.push(`phase6:createBackup:${options.database}`);
        return {
          success: true,
          filePath: options.filePath || `/mock/${options.database}-backup.json`,
          tableCount: options.tables?.length ?? 1,
          totalRows: 0,
          bytesWritten: 128,
          executionTimeMs: 5,
        };
      }),
      restoreBackup: vi.fn(async (options: SnapshotRestoreOptions): Promise<SnapshotRestoreResult> => {
        executionLogs.push(`phase6:restoreBackup:${options.database}`);
        return {
          success: true,
          filePath: options.filePath || `/mock/${options.database}-backup.json`,
          restoredTables: options.tables?.length ?? 1,
          restoredRows: 0,
          executionTimeMs: 5,
        };
      }),
      managePrivilege: vi.fn(async (options: PrivilegeChangeOptions): Promise<PrivilegeChangeResult> => {
        executionLogs.push(`phase6:managePrivilege:${options.action}:${options.username}`);
        return {
          success: true,
          sql: `-- ${options.action} ${options.username}`,
          applied: Boolean(options.applyImmediately),
          executionTimeMs: 3,
        };
      }),
      getHistoryLogs: vi.fn(async (_limit?: number): Promise<HistoryLogReadResult> => {
        executionLogs.push('phase6:getHistoryLogs');
        return {
          success: true,
          logFilePath: '/mock/logs/HistoryLog.txt',
          entries: [],
        };
      }),
      clearHistoryLogs: vi.fn(async (): Promise<{ success: boolean }> => {
        executionLogs.push('phase6:clearHistoryLogs');
        return { success: true };
      }),
    },

    // AI settings: in memory, with the built-in Ollama row the main process seeds
    ai: (() => {
      const stamp = '2026-01-01T00:00:00.000Z';
      let providers: AiProviderSummary[] = [{
        id: 'builtin-ollama', name: 'Ollama (Local)', kind: 'local',
        chatUrl: 'http://localhost:11434/v1/chat/completions', hasKey: false, builtin: 'ollama',
        inUse: false, createdAt: stamp, updatedAt: stamp,
      }];
      let settings: AiSettings = { providerId: null, model: '', timeoutSec: 120, schemaPolicy: 'selected-only', version: 0 };
      const snapshot = (): AiConfigSnapshot => ({
        providers: providers.map((p) => ({ ...p, inUse: p.id === settings.providerId })),
        settings: { ...settings },
      });
      return {
        getConfig: vi.fn(async () => snapshot()),
        saveProvider: vi.fn(async (input) => {
          const existing = providers.find((p) => p.id === input.id);
          const key = input.apiKey ?? '';
          const keyFields = input.clearKey
            ? { hasKey: false, keyLast4: undefined }
            : key
              ? { hasKey: true, keyLast4: key.length >= 12 ? key.slice(-4) : undefined }
              : { hasKey: existing?.hasKey ?? false, keyLast4: existing?.keyLast4 };
          const row: AiProviderSummary = {
            id: existing?.id ?? `ai-${providers.length + 1}`, name: input.name, kind: input.kind,
            chatUrl: input.chatUrl, builtin: existing?.builtin, inUse: false,
            createdAt: existing?.createdAt ?? stamp, updatedAt: stamp, ...keyFields,
          };
          providers = existing ? providers.map((p) => (p.id === row.id ? row : p)) : [...providers, row];
          executionLogs.push(`ai:saveProvider:${row.id}`);
          return { ok: true as const, config: snapshot() };
        }),
        deleteProvider: vi.fn(async (id: string) => {
          if (id === settings.providerId) return { ok: false as const, error: 'Cannot delete the active AI provider' };
          providers = providers.filter((p) => p.id !== id);
          executionLogs.push(`ai:deleteProvider:${id}`);
          return { ok: true as const, config: snapshot() };
        }),
        fetchModels: vi.fn(async (_providerId: string) => ({ ok: true, models: ['llama3.2', 'qwen2.5-coder'] })),
        checkProvider: vi.fn(async () => ({ ok: true, models: ['llama3.2', 'qwen2.5-coder'] })),
        testConnection: vi.fn(async () => ({ ok: true, seconds: 1.2 })),
        // Like the store: Save never changes the provider or model in use
        saveSettings: vi.fn(async (next) => {
          settings = { ...settings, timeoutSec: next.timeoutSec, schemaPolicy: next.schemaPolicy, version: settings.version + 1, updatedAt: stamp };
          executionLogs.push('ai:saveSettings');
          return { ok: true as const, config: snapshot() };
        }),
        setProviderThinking: vi.fn(async (next) => {
          providers = providers.map((p) => (p.id === next.providerId ? { ...p, thinking: next.thinking } : p));
          executionLogs.push(`ai:setProviderThinking:${next.providerId}:${next.thinking}`);
          return { ok: true as const, config: snapshot() };
        }),
        setProviderModel: vi.fn(async (next) => {
          providers = providers.map((p) => (p.id === next.providerId ? { ...p, model: next.model } : p));
          executionLogs.push(`ai:setProviderModel:${next.providerId}`);
          return { ok: true as const, config: snapshot() };
        }),
        setActive: vi.fn(async (next) => {
          providers = providers.map((p) => (p.id === next.providerId ? { ...p, model: next.model } : p));
          const external = providers.find((p) => p.id === next.providerId)?.kind === 'external';
          const schemaPolicy = external && settings.schemaPolicy === 'all-names-local' ? 'selected-only' : settings.schemaPolicy;
          settings = { ...settings, providerId: next.providerId, model: next.model, schemaPolicy, version: settings.version + 1, updatedAt: stamp };
          executionLogs.push(`ai:setActive:${next.providerId}`);
          return { ok: true as const, config: snapshot() };
        }),
        previewPayload: vi.fn(async (request: AiQueryRequest): Promise<AiPreviewResult> => ({
          ok: true,
          preview: {
            providerName: 'Ollama (Local)', providerKind: 'local', model: settings.model || 'llama3.2',
            effectivePolicy: settings.schemaPolicy, attachedTables: [...request.selectedTables],
            systemPrompt: 'You write SQL.', historyMessages: [],
            userPrompt: request.mode === 'text-to-sql' ? request.prompt : request.mode === 'compact' ? '' : request.sql,
          },
        })),
        ask: vi.fn(async (request: AiQueryRequest): Promise<AiQueryResponse> => {
          executionLogs.push(`ai:ask:${request.mode}`);
          return {
            ok: true, providerName: 'Ollama (Local)', providerKind: 'local', model: settings.model || 'llama3.2',
            sql: 'SELECT 1;', explanation: 'ตัวอย่างคำตอบ', isWriteOrDestructive: false,
            attachedTables: [...request.selectedTables],
          };
        }),
        cancelRequest: vi.fn(async (requestId: string) => {
          executionLogs.push(`ai:cancel:${requestId}`);
        }),
      };
    })(),
  };

  return api;
}

export const createMockUnwalldbApi = createElectronMock;
