import type { MongoFindOptions, MongoTarget } from '../shared/types/mongo-document';
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '../shared/channels';
import type { AiProviderInput, AiQueryRequest, AiSaveSettingsRequest, AiSetActiveRequest, AiTestConnectionRequest, AiThinking } from '../shared/types/ai';
import type {
  UnwalldbApi,
  ThemeMode,
  PickOpenFileOptions,
  PickSaveFileOptions,
  PickDirectoryOptions,
} from '../shared/types/electron';
import type {
  ConnectionProfile,
  ConnectionStatusEvent,
  OpenTransactions,
} from '../shared/types/connection';
import type {
  CreateDatabaseOptions,
  DatabaseDialect,
} from '../shared/types/database';
import type {
  TableQueryOptions,
  TableUpdateCellPayload,
  TableApplyChangesPayload,
} from '../shared/types/table';
import type { TableSchema } from '../shared/types/designer';
import type {
  DuplicateTableOptions,
  TruncateTableOptions,
  TableMaintenanceOptions,
} from '../shared/types/quick-ops';
import type { QueryExecuteOptions, ExportPayload, QueryExportPayload, QueryExportProgress, SqlFileSavePayload } from '../shared/types/query';
import type {
  SqlDumpOptions,
  SqlBatchExecuteOptions,
  DataTransferOptions,
  DataTransferProgress,
  JobControlAction,
} from '../shared/types/dump-transfer';
import type {
  ViewDefinition,
  ObjectDefinition,
  ObjectDefinitionKind,
  RoutineDefinition,
  RoutineExecuteOptions,
  TriggerDefinition,
  EventDefinition,
  AggregationRunOptions,
  ServerObjectType,
} from '../shared/types/server-objects';
import type {
  ExportWizardOptions,
  ImportPreviewOptions,
  ImportWizardOptions,
} from '../shared/types/import-export-wizard';
import type {
  StructureCompareOptions,
  StructureSyncExecuteOptions,
  DataCompareOptions,
  DataSyncExecuteOptions,
  DataDictionaryExportOptions,
  ColumnProfileOptions,
  FindInDatabaseOptions,
  SnapshotBackupOptions,
  SnapshotRestoreOptions,
  PrivilegeChangeOptions,
} from '../shared/types/phase6';

/**
 * Secure contextBridge exposing only typed APIs to renderer.
 * Raw ipcRenderer is kept inaccessible from renderer context.
 */
const unwalldbApi: UnwalldbApi = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
    maximize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MAXIMIZE),
    unmaximize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_UNMAXIMIZE),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
    setUnsaved: (unsaved: boolean | null) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_SET_UNSAVED, unsaved),
    confirmClose: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONFIRM_CLOSE),
    onCloseRequest: (callback: (open?: OpenTransactions) => void) => {
      const listener = (_event: IpcRendererEvent, open?: OpenTransactions) => callback(open);
      ipcRenderer.on(IPC_CHANNELS.WINDOW_CLOSE_REQUEST, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_CLOSE_REQUEST, listener);
      };
    },
    isMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => {
      const listener = (_event: IpcRendererEvent, isMaximized: boolean) => callback(isMaximized);
      ipcRenderer.on(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGE, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGE, listener);
      };
    },
  },
  theme: {
    getTheme: () => ipcRenderer.invoke(IPC_CHANNELS.THEME_GET),
    setTheme: (theme: ThemeMode) => ipcRenderer.invoke(IPC_CHANNELS.THEME_SET, theme),
    onSystemThemeChange: (callback: (isDark: boolean) => void) => {
      const listener = (_event: IpcRendererEvent, isDark: boolean) => callback(isDark);
      ipcRenderer.on(IPC_CHANNELS.THEME_SYSTEM_CHANGE, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.THEME_SYSTEM_CHANGE, listener);
      };
    },
  },
  app: {
    getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_VERSION),
    getPlatform: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_PLATFORM),
    checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.APP_CHECK_FOR_UPDATES),
    openReleasePage: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.APP_OPEN_RELEASE_PAGE, url),
    runtime: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      osVersion: process.getSystemVersion(),
      arch: process.arch,
    },
  },
  dialog: {
    pickOpenFile: (options?: PickOpenFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_OPEN_FILE, options),
    pickSaveFile: (options?: PickSaveFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_SAVE_FILE, options),
    pickDirectory: (options?: PickDirectoryOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_DIRECTORY, options),
    revealFile: (filePath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SHELL_REVEAL_FILE, filePath),
  },
  connection: {
    listProfiles: () => ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_LIST_PROFILES),
    saveProfile: (profile: ConnectionProfile, password?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_SAVE_PROFILE, profile, password),
    deleteProfile: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_DELETE_PROFILE, id),
    testConnection: (profile: ConnectionProfile, password?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_TEST, profile, password),
    connect: (profileId: string, password?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_CONNECT, profileId, password),
    disconnect: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_DISCONNECT, sessionId),
    openTransactions: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_OPEN_TRANSACTIONS, sessionId),
    listDatabases: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_LIST_DATABASES, sessionId),
    exportProfiles: (profileIds: string[], filePath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_EXPORT, profileIds, filePath),
    previewImport: (filePath: string) => ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_IMPORT_PREVIEW, filePath),
    importProfiles: (filePath: string, indexes: number[], onDuplicate: 'skip' | 'rename') =>
      ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_IMPORT, filePath, indexes, onDuplicate),
    missingSecrets: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.CONNECTION_MISSING_SECRETS, profileId),
    onStatusChange: (callback: (status: ConnectionStatusEvent) => void) => {
      const listener = (_event: IpcRendererEvent, status: ConnectionStatusEvent) => callback(status);
      ipcRenderer.on(IPC_CHANNELS.CONNECTION_STATUS_CHANGE, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.CONNECTION_STATUS_CHANGE, listener);
      };
    },
  },
  database: {
    generateCreateDDL: (dialect: DatabaseDialect, options: CreateDatabaseOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATABASE_GENERATE_CREATE_DDL, dialect, options),
    createDatabase: (sessionId: string, options: CreateDatabaseOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATABASE_CREATE, sessionId, options),
    dropDatabase: (sessionId: string, databaseName: string, force?: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATABASE_DROP, sessionId, databaseName, force),
    attachDatabase: (sessionId: string, filePath: string, alias: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATABASE_ATTACH, sessionId, filePath, alias),
    getCharsetCollations: (dialect: DatabaseDialect) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATABASE_GET_CHARSET_COLLATIONS, dialect),
  },
  table: {
    queryTableData: (options: TableQueryOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_QUERY_DATA, options),
    updateTableRow: (payload: TableUpdateCellPayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_UPDATE_ROW, payload),
    insertTableRow: (sessionId: string, database: string, table: string, row: Record<string, any>) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_INSERT_ROW, sessionId, database, table, row),
    deleteTableRows: (sessionId: string, database: string, table: string, pkList: Record<string, any>[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_DELETE_ROWS, sessionId, database, table, pkList),
    applyTableChanges: (payload: TableApplyChangesPayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_APPLY_CHANGES, payload),
    getTableStats: (sessionId: string, database: string, table: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_GET_STATS, sessionId, database, table),
    listObjects: (sessionId: string, database: string, schema?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.TABLE_LIST_OBJECTS, sessionId, database, schema),
  },
  mongoDocuments: {
    find: (options: MongoFindOptions) => ipcRenderer.invoke(IPC_CHANNELS.MONGO_DOCS_FIND, options),
    insert: (payload: MongoTarget & { text: string }) => ipcRenderer.invoke(IPC_CHANNELS.MONGO_DOCS_INSERT, payload),
    replace: (payload: MongoTarget & { original: string; text: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.MONGO_DOCS_REPLACE, payload),
    delete: (payload: MongoTarget & { ids: string[] }) => ipcRenderer.invoke(IPC_CHANNELS.MONGO_DOCS_DELETE, payload),
  },
  designer: {
    getTableSchema: (sessionId: string, database: string, table: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.DESIGNER_GET_SCHEMA, sessionId, database, table),
    generateDDLDiff: (dialect: DatabaseDialect, original: TableSchema | null, current: TableSchema) =>
      ipcRenderer.invoke(IPC_CHANNELS.DESIGNER_GENERATE_DIFF, dialect, original, current),
    applySchemaDiff: (sessionId: string, ddlStatements: string[], database?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.DESIGNER_APPLY_DIFF, sessionId, ddlStatements, database),
  },
  quickOps: {
    duplicateTable: (options: DuplicateTableOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUICK_OPS_DUPLICATE_TABLE, options),
    truncateTable: (options: TruncateTableOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUICK_OPS_TRUNCATE_TABLE, options),
    maintainTable: (options: TableMaintenanceOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUICK_OPS_MAINTAIN_TABLE, options),
    getCapabilities: (dialect: DatabaseDialect) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUICK_OPS_GET_CAPABILITIES, dialect),
  },
  query: {
    execute: (options: QueryExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_EXECUTE, options),
    cancel: (queryId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_CANCEL, queryId),
    releaseEditor: (sessionId: string, editorId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_RELEASE_EDITOR, sessionId, editorId),
    explain: (options: QueryExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_EXPLAIN, options),
    openSqlFile: (filePath?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_OPEN_FILE, filePath),
    saveSqlFile: (payload: SqlFileSavePayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.QUERY_SAVE_FILE, payload),
  },
  export: {
    exportResult: (payload: ExportPayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.RESULT_EXPORT, payload),
    exportQueryResult: (payload: QueryExportPayload) =>
      ipcRenderer.invoke(IPC_CHANNELS.RESULT_EXPORT_QUERY, payload),
    onQueryExportProgress: (callback: (progress: QueryExportProgress) => void) => {
      const listener = (_event: IpcRendererEvent, progress: QueryExportProgress) =>
        callback(progress);
      ipcRenderer.on(IPC_CHANNELS.RESULT_EXPORT_PROGRESS, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.RESULT_EXPORT_PROGRESS, listener);
      };
    },
  },
  dumpTransfer: {
    dumpSql: (options: SqlDumpOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DUMP_SQL, options),
    executeSqlFile: (options: SqlBatchExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DUMP_EXECUTE_FILE, options),
    transferData: (options: DataTransferOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.DATA_TRANSFER, options),
    controlJob: (jobId: string, action: JobControlAction) =>
      ipcRenderer.invoke(IPC_CHANNELS.DUMP_TRANSFER_CONTROL, jobId, action),
    onTransferProgress: (callback: (progress: DataTransferProgress) => void) => {
      const listener = (_event: IpcRendererEvent, progress: DataTransferProgress) =>
        callback(progress);
      ipcRenderer.on(IPC_CHANNELS.DATA_TRANSFER_PROGRESS, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.DATA_TRANSFER_PROGRESS, listener);
      };
    },
  },
  objects: {
    getObjectDefinitions: (sessionId: string, kind: ObjectDefinitionKind, name: string, database?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_GET_DEFINITIONS, sessionId, kind, name, database),
    saveObjectDefinition: (sessionId: string, definition: ObjectDefinition, sql: string, definerConfirmed?: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_SAVE_DEFINITION, sessionId, definition, sql, definerConfirmed),
    generateViewDDL: (dialect: DatabaseDialect, def: ViewDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_GENERATE_VIEW_DDL, dialect, def),
    applyView: (sessionId: string, def: ViewDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_APPLY_VIEW, sessionId, def),
    dropObject: (
      sessionId: string,
      objectType: ServerObjectType,
      name: string,
      database?: string
    ) => ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_DROP_OBJECT, sessionId, objectType, name, database),
    generateRoutineDDL: (dialect: DatabaseDialect, def: RoutineDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_GENERATE_ROUTINE_DDL, dialect, def),
    applyRoutine: (sessionId: string, def: RoutineDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_APPLY_ROUTINE, sessionId, def),
    executeRoutine: (options: RoutineExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_EXECUTE_ROUTINE, options),
    generateTriggerDDL: (dialect: DatabaseDialect, def: TriggerDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_GENERATE_TRIGGER_DDL, dialect, def),
    applyTrigger: (sessionId: string, def: TriggerDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_APPLY_TRIGGER, sessionId, def),
    generateEventDDL: (dialect: DatabaseDialect, def: EventDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_GENERATE_EVENT_DDL, dialect, def),
    applyEvent: (sessionId: string, def: EventDefinition) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_APPLY_EVENT, sessionId, def),
    runAggregation: (options: AggregationRunOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.OBJECTS_RUN_AGGREGATION, options),
  },
  wizards: {
    exportData: (options: ExportWizardOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.WIZARD_EXPORT_DATA, options),
    previewImport: (options: ImportPreviewOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.WIZARD_IMPORT_PREVIEW, options),
    importData: (options: ImportWizardOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.WIZARD_IMPORT_DATA, options),
  },
  phase6: {
    compareStructure: (options: StructureCompareOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_COMPARE_STRUCTURE, options),
    executeStructureSync: (options: StructureSyncExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_EXEC_STRUCTURE_SYNC, options),
    compareData: (options: DataCompareOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_COMPARE_DATA, options),
    executeDataSync: (options: DataSyncExecuteOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_EXEC_DATA_SYNC, options),
    buildERDiagram: (sessionId: string, database: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_BUILD_ER_DIAGRAM, sessionId, database),
    exportDataDictionary: (options: DataDictionaryExportOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_EXPORT_DATA_DICTIONARY, options),
    profileColumn: (options: ColumnProfileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_PROFILE_COLUMN, options),
    getServerMonitor: (sessionId: string, database?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_SERVER_MONITOR, sessionId, database),
    killProcess: (sessionId: string, processId: string | number) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_KILL_PROCESS, sessionId, processId),
    findInDatabase: (options: FindInDatabaseOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_FIND_IN_DB, options),
    createBackup: (options: SnapshotBackupOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_CREATE_BACKUP, options),
    restoreBackup: (options: SnapshotRestoreOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_RESTORE_BACKUP, options),
    managePrivilege: (options: PrivilegeChangeOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_MANAGE_PRIVILEGE, options),
    getHistoryLogs: (limit?: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_GET_HISTORY_LOGS, limit),
    clearHistoryLogs: () =>
      ipcRenderer.invoke(IPC_CHANNELS.PHASE6_CLEAR_HISTORY_LOGS),
  },

  ai: {
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.AI_GET_CONFIG),
    saveProvider: (input: AiProviderInput) => ipcRenderer.invoke(IPC_CHANNELS.AI_SAVE_PROVIDER, input),
    checkProvider: (input: AiProviderInput) => ipcRenderer.invoke(IPC_CHANNELS.AI_CHECK_PROVIDER, input),
    deleteProvider: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.AI_DELETE_PROVIDER, id),
    fetchModels: (providerId: string) => ipcRenderer.invoke(IPC_CHANNELS.AI_FETCH_MODELS, providerId),
    testConnection: (request: AiTestConnectionRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_TEST_CONNECTION, request),
    saveSettings: (settings: AiSaveSettingsRequest) => ipcRenderer.invoke(IPC_CHANNELS.AI_SAVE_SETTINGS, settings),
    setProviderModel: (request: { providerId: string; model: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_SET_PROVIDER_MODEL, request),
    setProviderThinking: (request: { providerId: string; thinking: AiThinking }) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_SET_PROVIDER_THINKING, request),
    setActive: (request: AiSetActiveRequest) => ipcRenderer.invoke(IPC_CHANNELS.AI_SET_ACTIVE, request),
    previewPayload: (request: AiQueryRequest) => ipcRenderer.invoke(IPC_CHANNELS.AI_PREVIEW_PAYLOAD, request),
    ask: (request: AiQueryRequest) => ipcRenderer.invoke(IPC_CHANNELS.AI_ASK, request),
    cancelRequest: (requestId: string) => ipcRenderer.invoke(IPC_CHANNELS.AI_CANCEL_REQUEST, requestId),
  },

  onJobProgress: (callback: (event: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on(IPC_CHANNELS.JOB_PROGRESS, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.JOB_PROGRESS, listener);
    };
  },
};

contextBridge.exposeInMainWorld('unwalldbApi', unwalldbApi);
