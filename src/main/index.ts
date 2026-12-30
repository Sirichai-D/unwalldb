import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, session, shell } from 'electron';
import { createFolderMemory, rememberDialogFolder, rememberDownloadFolder } from './dialog-folder';
import { createMainWindow } from './window';
import { readThemeMode, windowBackground, writeThemeMode } from './theme-state';
import { attachCloseGuard, transactionsOfAllSessions } from './services/window/close-guard';
import { IPC_CHANNELS } from '../shared/channels';
import type {
  ThemeMode,
  PickOpenFileOptions,
  PickSaveFileOptions,
  PickDirectoryOptions,
} from '../shared/types/electron';
import type { ConnectionProfile, DatabaseDialect } from '../shared/types/connection';
import type { CreateDatabaseOptions } from '../shared/types/database';
import type { QueryExecuteOptions, ExportPayload, QueryExportPayload, SqlFileSavePayload } from '../shared/types/query';
import type {
  ServerObjectType,
  ViewDefinition,
  ObjectDefinition,
  ObjectDefinitionKind,
  RoutineDefinition,
  RoutineExecuteOptions,
  TriggerDefinition,
  EventDefinition,
  AggregationRunOptions,
} from '../shared/types/server-objects';
import type {
  SqlDumpOptions,
  SqlBatchExecuteOptions,
  DataTransferOptions,
  JobControlAction,
} from '../shared/types/dump-transfer';
import { checkForUpdates, safeReleaseUrl } from './services/app/update-checker';
import { ConnectionManager } from './services/connection/connection-manager';
import { ConnectionTransferService } from './services/connection/connection-transfer';
import type { DuplicateAction } from '../shared/types/connection-transfer';
import { ProfileStore } from './services/storage/profile-store';
import { AiProviderStore } from './services/ai/ai-provider-store';
import { AiClient } from './services/ai/ai-client';
import { AiQueryService } from './services/ai/ai-query-service';
import { AI_TIMEOUT_MAX_SEC, AI_TIMEOUT_MIN_SEC, type AiQueryRequest, type AiTestConnectionRequest } from '../shared/types/ai';
import { SSHTunnelManager } from './services/tunnel/ssh-tunnel-manager';
import { installProcessGuards } from './process-guards';
import { useUserData } from './user-data';
import { DatabaseManager } from './services/database/database-manager';
import { MongoDocumentService } from './services/table/mongo-document-service';
import { TableManager } from './services/table/table-manager';
import { HistoryLogger } from './services/logger/history-logger';
import { QueryExecutor } from './services/query/query-executor';
import { ResultExporter } from './services/export/result-exporter';
import { SqlDumpService } from './services/dump/sql-dump-service';
import { SqlBatchExecutor } from './services/dump/sql-batch-executor';
import { DataTransferService } from './services/transfer/data-transfer-service';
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
import { ServerObjectsService } from './services/objects/server-objects-service';
import { ExportWizardService } from './services/wizard/export-wizard-service';
import { ImportWizardService } from './services/wizard/import-wizard-service';
import { StructureDataSyncService } from './services/sync/structure-data-sync-service';
import { ErDictionaryProfilingService } from './services/modeling/er-dictionary-profiling-service';
import { AdminDiagnosticsService } from './services/admin/admin-diagnostics-service';
import { generateTableDDLDiff } from '../shared/ddl/table-ddl';

let mainWindow: BrowserWindow | null = null;
let closeGuard: ReturnType<typeof attachCloseGuard> | null = null;
const themeStateFile = () => path.join(app.getPath('userData'), 'theme-state.json');
function openMainWindow() {
  // the theme picked last time, so the first paint is not in the wrong colour
  nativeTheme.themeSource = readThemeMode(themeStateFile()) ?? 'system';
  mainWindow = createMainWindow(
    path.join(app.getPath('userData'), 'window-state.json'),
    windowBackground(nativeTheme.shouldUseDarkColors)
  );
  closeGuard = attachCloseGuard(mainWindow, () => transactionsOfAllSessions(connectionManager));
}
useUserData(app);
installProcessGuards(path.join(app.getPath('userData'), 'logs', 'main-errors.log'));
const dialogFolder = createFolderMemory(path.join(app.getPath('userData'), 'dialog-folder.json'));
rememberDialogFolder(dialog, dialogFolder);

const profileStore = new ProfileStore();
// AI settings: the key is decrypted and sent only here, never handed to the renderer
const aiProviderStore = new AiProviderStore();
const aiClient = new AiClient();
const connectionManager = new ConnectionManager({
  profileStore,
  sshTunnelManager: new SSHTunnelManager({
    hostKeys: profileStore,
    confirmHostKeyChange: async ({ hostPort, knownFingerprint, newFingerprint }) => {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: 'SSH host key changed',
        message: `The SSH host key of ${hostPort} has changed.`,
        detail: `Saved: ${knownFingerprint}\nNow: ${newFingerprint}\n\nThis happens when the server was reinstalled, but also when someone is intercepting the connection. Trust the new key only if you know why it changed, then connect again.`,
        buttons: ['Cancel', 'Trust new key'],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
  }),
});
const connectionTransferService = new ConnectionTransferService(connectionManager);
connectionManager.on('tunnel-down', ({ name, message }: { name: string; message: string }) => {
  void dialog.showMessageBox({
    type: 'warning',
    title: 'SSH tunnel lost',
    message: `"${name}" was disconnected because its SSH tunnel closed.`,
    detail: message,
  });
});
// First logger constructed becomes the shared one, so this comes before any service. Under userData:
// an installed app's working directory is wherever it was started from, often not writable
const historyLogger = HistoryLogger.getInstance({ logDirectory: path.join(app.getPath('userData'), 'logs') });
const databaseManager = new DatabaseManager(connectionManager, historyLogger);
const tableManager = new TableManager(connectionManager, historyLogger);
const aiQueryService = new AiQueryService({ providerStore: aiProviderStore, aiClient, connectionManager, tableManager });
const mongoDocumentService = new MongoDocumentService(connectionManager, historyLogger);
const queryExecutor = new QueryExecutor(connectionManager, historyLogger);
const resultExporter = new ResultExporter();
const sqlDumpService = new SqlDumpService(connectionManager, tableManager, historyLogger);
const sqlBatchExecutor = new SqlBatchExecutor(connectionManager, historyLogger);
const dataTransferService = new DataTransferService(connectionManager, tableManager, historyLogger);
const serverObjectsService = new ServerObjectsService(connectionManager, historyLogger);
const exportWizardService = new ExportWizardService(connectionManager, historyLogger);
const importWizardService = new ImportWizardService(connectionManager, historyLogger);
const structureDataSyncService = new StructureDataSyncService(connectionManager, tableManager, historyLogger);
const erDictionaryProfilingService = new ErDictionaryProfilingService(
  connectionManager,
  tableManager,
  resultExporter,
  historyLogger
);
const adminDiagnosticsService = new AdminDiagnosticsService(connectionManager, tableManager, historyLogger);

// Enforce single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Register IPC Handlers
  function registerIpcHandlers() {
    // Window Handlers
    ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
      mainWindow?.minimize();
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_MAXIMIZE, () => {
      mainWindow?.maximize();
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_UNMAXIMIZE, () => {
      mainWindow?.unmaximize();
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
      mainWindow?.close();
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_SET_UNSAVED, (_event, unsaved: boolean | null) => {
      closeGuard?.setUnsaved(unsaved);
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_CONFIRM_CLOSE, () => {
      closeGuard?.confirmClose();
    });

    ipcMain.handle(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, () => {
      return mainWindow?.isMaximized() ?? false;
    });

    // Theme Handlers
    ipcMain.handle(IPC_CHANNELS.THEME_GET, () => {
      return nativeTheme.themeSource as ThemeMode;
    });

    ipcMain.handle(IPC_CHANNELS.THEME_SET, (_event, theme: ThemeMode) => {
      nativeTheme.themeSource = theme;
      writeThemeMode(themeStateFile(), theme);
    });

    // App Handlers
    ipcMain.handle(IPC_CHANNELS.APP_GET_VERSION, () => {
      return app.getVersion();
    });

    ipcMain.handle(IPC_CHANNELS.APP_GET_PLATFORM, () => {
      return process.platform;
    });

    // net.fetch follows the system proxy, unlike Node's fetch
    ipcMain.handle(IPC_CHANNELS.APP_CHECK_FOR_UPDATES, () => {
      return checkForUpdates(app.getVersion(), (url, init) => net.fetch(url, init));
    });

    ipcMain.handle(IPC_CHANNELS.APP_OPEN_RELEASE_PAGE, async (_event, url: unknown) => {
      const safe = safeReleaseUrl(url);
      if (safe) await shell.openExternal(safe);
    });

    // Connection Handlers (Milestone 2)
    ipcMain.handle(IPC_CHANNELS.CONNECTION_LIST_PROFILES, async () => {
      return connectionManager.listProfiles();
    });

    ipcMain.handle(
      IPC_CHANNELS.CONNECTION_SAVE_PROFILE,
      async (_event, profile: ConnectionProfile, password?: string) => {
        return connectionManager.saveProfile(profile, password);
      }
    );

    ipcMain.handle(IPC_CHANNELS.CONNECTION_DELETE_PROFILE, async (_event, id: string) => {
      return connectionManager.deleteProfile(id);
    });

    ipcMain.handle(
      IPC_CHANNELS.CONNECTION_TEST,
      async (_event, profile: ConnectionProfile, password?: string) => {
        // the renderer never gets saved SSH secrets, so blank ones are filled in here
        return connectionManager.testConnection(profileStore.withSshSecrets(profile), password);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.CONNECTION_CONNECT,
      async (_event, profileId: string, password?: string) => {
        return connectionManager.connect(profileId, password);
      }
    );

    ipcMain.handle(IPC_CHANNELS.CONNECTION_EXPORT, async (_event, profileIds: string[], filePath: string) => {
      return connectionTransferService.exportProfiles(profileIds, filePath);
    });

    ipcMain.handle(IPC_CHANNELS.CONNECTION_IMPORT_PREVIEW, async (_event, filePath: string) => {
      return connectionTransferService.previewImport(filePath);
    });

    ipcMain.handle(
      IPC_CHANNELS.CONNECTION_IMPORT,
      async (_event, filePath: string, indexes: number[], onDuplicate: DuplicateAction) => {
        return connectionTransferService.importProfiles(filePath, indexes, onDuplicate);
      }
    );

    ipcMain.handle(IPC_CHANNELS.CONNECTION_MISSING_SECRETS, async (_event, profileId: string) => {
      return connectionManager.missingSecrets(profileId);
    });

    ipcMain.handle(IPC_CHANNELS.CONNECTION_DISCONNECT, async (_event, sessionId: string) => {
      return connectionManager.disconnect(sessionId);
    });

    ipcMain.handle(IPC_CHANNELS.CONNECTION_OPEN_TRANSACTIONS, async (_event, sessionId: string) => {
      return connectionManager.openTransactions(sessionId);
    });

    ipcMain.handle(IPC_CHANNELS.CONNECTION_LIST_DATABASES, async (_event, sessionId: string) => {
      return connectionManager.listDatabases(sessionId);
    });

    // Database Management Handlers (Milestone 3)
    ipcMain.handle(
      IPC_CHANNELS.DATABASE_GENERATE_CREATE_DDL,
      async (_event, dialect: DatabaseDialect, options: CreateDatabaseOptions) => {
        return databaseManager.generateCreateDDL(dialect, options);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DATABASE_CREATE,
      async (_event, sessionId: string, options: CreateDatabaseOptions) => {
        return databaseManager.createDatabase(sessionId, options);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DATABASE_DROP,
      async (_event, sessionId: string, databaseName: string, force?: boolean) => {
        return databaseManager.dropDatabase(sessionId, databaseName, force);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DATABASE_ATTACH,
      async (_event, sessionId: string, filePath: string, alias: string) => {
        return databaseManager.attachDatabase(sessionId, filePath, alias);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DATABASE_GET_CHARSET_COLLATIONS,
      async (_event, dialect: DatabaseDialect) => {
        return databaseManager.getCharsetCollations(dialect);
      }
    );

    // Table Data Viewer & Virtual Grid Handlers (Milestone 5)
    ipcMain.handle(IPC_CHANNELS.TABLE_QUERY_DATA, async (_event, options) => {
      return tableManager.queryTableData(options);
    });

    ipcMain.handle(IPC_CHANNELS.TABLE_UPDATE_ROW, async (_event, payload) => {
      return tableManager.updateTableRow(payload);
    });

    ipcMain.handle(IPC_CHANNELS.TABLE_INSERT_ROW, async (_event, sessionId, database, table, row) => {
      return tableManager.insertTableRow(sessionId, database, table, row);
    });

    ipcMain.handle(IPC_CHANNELS.TABLE_DELETE_ROWS, async (_event, sessionId, database, table, pkList) => {
      return tableManager.deleteTableRows(sessionId, database, table, pkList);
    });

    ipcMain.handle(IPC_CHANNELS.TABLE_APPLY_CHANGES, async (_event, payload) => {
      return tableManager.applyTableChanges(payload);
    });

    ipcMain.handle(IPC_CHANNELS.TABLE_GET_STATS, async (_event, sessionId, database, table) => {
      return tableManager.getTableStats(sessionId, database, table);
    });

    // Designer Handlers (Milestone 6)
    ipcMain.handle(
      IPC_CHANNELS.DESIGNER_GET_SCHEMA,
      async (_event, sessionId: string, database: string, table: string) => {
        return tableManager.getTableSchema(sessionId, database, table);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DESIGNER_GENERATE_DIFF,
      async (_event, dialect: DatabaseDialect, original: any, current: any) => {
        return generateTableDDLDiff(dialect, original, current);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DESIGNER_APPLY_DIFF,
      async (_event, sessionId: string, ddlStatements: string[], database?: string) => {
        return tableManager.applySchemaDiff(sessionId, ddlStatements, database);
      }
    );

    // Quick Table Operations Handlers (Milestone 7)
    ipcMain.handle(IPC_CHANNELS.QUICK_OPS_DUPLICATE_TABLE, async (_event, options) => {
      return tableManager.duplicateTable(options);
    });

    ipcMain.handle(IPC_CHANNELS.QUICK_OPS_TRUNCATE_TABLE, async (_event, options) => {
      return tableManager.truncateTable(options);
    });

    ipcMain.handle(IPC_CHANNELS.QUICK_OPS_MAINTAIN_TABLE, async (_event, options) => {
      return tableManager.maintainTable(options);
    });

    ipcMain.handle(IPC_CHANNELS.QUICK_OPS_GET_CAPABILITIES, async (_event, dialect: DatabaseDialect) => {
      return tableManager.getMaintenanceCapabilities(dialect);
    });

    // Query Execution Handlers (Phase 3 - Milestone 1)
    ipcMain.handle(
      IPC_CHANNELS.QUERY_EXECUTE,
      async (_event, options: QueryExecuteOptions) => {
        return queryExecutor.execute(options);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.QUERY_CANCEL,
      async (_event, queryId: string) => {
        if (tableManager.cancelLoad(queryId)) return { queryId, cancelled: true };
        return queryExecutor.cancel(queryId);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.QUERY_RELEASE_EDITOR,
      async (_event, sessionId: string, editorId: string) => {
        return queryExecutor.releaseEditor(sessionId, editorId);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.QUERY_EXPLAIN,
      async (_event, options: QueryExecuteOptions) => {
        return queryExecutor.explain(options);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.QUERY_OPEN_FILE,
      async (_event, filePath?: string) => {
        return queryExecutor.openSqlFile(filePath, mainWindow);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.QUERY_SAVE_FILE,
      async (_event, payload: SqlFileSavePayload) => {
        return queryExecutor.saveSqlFile(payload, mainWindow);
      }
    );

    // Server Objects & MongoDB Aggregation Handlers (Module 13)
    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_GET_DEFINITIONS,
      async (_event, sessionId: string, kind: ObjectDefinitionKind, name: string, database?: string) => {
        return serverObjectsService.getObjectDefinitions(sessionId, kind, name, database);
      }
    );
    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_SAVE_DEFINITION,
      async (_event, sessionId: string, definition: ObjectDefinition, sql: string, definerConfirmed?: boolean) => {
        return serverObjectsService.saveObjectDefinition(sessionId, definition, sql, definerConfirmed);
      }
    );
    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_GENERATE_VIEW_DDL,
      async (_event, dialect: DatabaseDialect, def: ViewDefinition) => {
        return serverObjectsService.generateViewDDL(dialect, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_APPLY_VIEW,
      async (_event, sessionId: string, def: ViewDefinition) => {
        return serverObjectsService.applyView(sessionId, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_DROP_OBJECT,
      async (_event, sessionId: string, objectType: ServerObjectType, name: string, database?: string) => {
        return serverObjectsService.dropObject(sessionId, objectType, name, database);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_GENERATE_ROUTINE_DDL,
      async (_event, dialect: DatabaseDialect, def: RoutineDefinition) => {
        return serverObjectsService.generateRoutineDDL(dialect, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_APPLY_ROUTINE,
      async (_event, sessionId: string, def: RoutineDefinition) => {
        return serverObjectsService.applyRoutine(sessionId, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_EXECUTE_ROUTINE,
      async (_event, options: RoutineExecuteOptions) => {
        return serverObjectsService.executeRoutine(options);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_GENERATE_TRIGGER_DDL,
      async (_event, dialect: DatabaseDialect, def: TriggerDefinition) => {
        return serverObjectsService.generateTriggerDDL(dialect, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_APPLY_TRIGGER,
      async (_event, sessionId: string, def: TriggerDefinition) => {
        return serverObjectsService.applyTrigger(sessionId, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_GENERATE_EVENT_DDL,
      async (_event, dialect: DatabaseDialect, def: EventDefinition) => {
        return serverObjectsService.generateEventDDL(dialect, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_APPLY_EVENT,
      async (_event, sessionId: string, def: EventDefinition) => {
        return serverObjectsService.applyEvent(sessionId, def);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.OBJECTS_RUN_AGGREGATION,
      async (_event, options: AggregationRunOptions) => {
        return serverObjectsService.runAggregation(options);
      }
    );

    // Phase 5 Import & Export Wizard Handlers
    ipcMain.handle(
      IPC_CHANNELS.WIZARD_EXPORT_DATA,
      async (_event, options: ExportWizardOptions) => {
        return exportWizardService.exportData(options, mainWindow, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'export',
              kind: 'export',
              ...progress,
            });
          }
        });
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.WIZARD_IMPORT_PREVIEW,
      async (_event, options: ImportPreviewOptions) => {
        return importWizardService.previewImport(options, mainWindow);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.WIZARD_IMPORT_DATA,
      async (_event, options: ImportWizardOptions) => {
        return importWizardService.importData(options, mainWindow, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'import',
              kind: 'import',
              ...progress,
            });
          }
        });
      }
    );

    // Direct Result Export Handlers (Phase 3 - Milestone 2)
    ipcMain.handle(
      IPC_CHANNELS.RESULT_EXPORT,
      async (_event, payload: ExportPayload) => {
        return resultExporter.exportResult(payload);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.RESULT_EXPORT_QUERY,
      async (_event, payload: QueryExportPayload) => {
        return queryExecutor.exportQueryResult(payload, mainWindow);
      }
    );

    // Phase 4 Handlers (Dump/Execute SQL File & Cross-DBMS Data Transfer)
    ipcMain.handle(IPC_CHANNELS.DUMP_SQL, async (_event, options: SqlDumpOptions) => {
      return sqlDumpService.dumpSql(options, mainWindow);
    });

    ipcMain.handle(IPC_CHANNELS.DUMP_EXECUTE_FILE, async (_event, options: SqlBatchExecuteOptions) => {
      return sqlBatchExecutor.executeSqlFile(options, mainWindow, (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
            jobId: options.jobId || 'exec-sql',
            kind: 'exec-sql',
            ...progress,
          });
        }
      });
    });

    ipcMain.handle(IPC_CHANNELS.DATA_TRANSFER, async (_event, options: DataTransferOptions) => {
      return dataTransferService.transferData(
        {
          ...options,
          onProgress: (progress) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.DATA_TRANSFER_PROGRESS, progress);
            }
          },
        },
        mainWindow
      );
    });

    ipcMain.handle(
      IPC_CHANNELS.DUMP_TRANSFER_CONTROL,
      async (_event, jobId: string, action: JobControlAction) => {
        const dumpRes = sqlDumpService.controlJob(jobId, action);
        if (dumpRes.applied) return dumpRes;
        const batchRes = sqlBatchExecutor.controlJob(jobId, action);
        if (batchRes.applied) return batchRes;
        for (const wizard of [importWizardService, exportWizardService]) {
          const wizardRes = wizard.controlJob(jobId, action);
          if (wizardRes.applied) return wizardRes;
        }
        return dataTransferService.controlJob(jobId, action);
      }
    );

    // Phase 6 Handlers (Sync, ER Diagram, Profiling, Server Monitor, Find, Backup, Privileges, History)
    ipcMain.handle(IPC_CHANNELS.PHASE6_COMPARE_STRUCTURE, async (_event, options: StructureCompareOptions) => {
      try {
        return await structureDataSyncService.compareStructure(options, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'sync-structure',
              kind: 'sync',
              ...progress,
            });
          }
        });
      } finally {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
            jobId: 'sync-structure',
            kind: 'sync',
            percent: 100,
            processed: 100,
            total: 100,
            message: 'Structure comparison complete',
          });
        }
      }
    });

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_EXEC_STRUCTURE_SYNC,
      async (_event, options: StructureSyncExecuteOptions) => {
        try {
          return await structureDataSyncService.executeStructureSync(options, (progress) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
                jobId: 'exec-structure-sync',
                kind: 'sync',
                ...progress,
              });
            }
          });
        } finally {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'exec-structure-sync',
              kind: 'sync',
              percent: 100,
              processed: 100,
              total: 100,
              message: 'Structure sync complete',
            });
          }
        }
      }
    );

    ipcMain.handle(IPC_CHANNELS.PHASE6_COMPARE_DATA, async (_event, options: DataCompareOptions) => {
      try {
        return await structureDataSyncService.compareData(options, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'sync-data',
              kind: 'sync',
              ...progress,
            });
          }
        });
      } finally {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
            jobId: 'sync-data',
            kind: 'sync',
            percent: 100,
            processed: 100,
            total: 100,
            message: 'Data comparison complete',
          });
        }
      }
    });

    ipcMain.handle(IPC_CHANNELS.PHASE6_EXEC_DATA_SYNC, async (_event, options: DataSyncExecuteOptions) => {
      try {
        return await structureDataSyncService.executeDataSync(options, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
              jobId: 'exec-data-sync',
              kind: 'sync',
              ...progress,
            });
          }
        });
      } finally {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.JOB_PROGRESS, {
            jobId: 'exec-data-sync',
            kind: 'sync',
            percent: 100,
            processed: 100,
            total: 100,
            message: 'Data sync complete',
          });
        }
      }
    });

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_BUILD_ER_DIAGRAM,
      async (_event, sessionId: string, database: string) => {
        return erDictionaryProfilingService.buildERDiagram(sessionId, database);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_EXPORT_DATA_DICTIONARY,
      async (_event, options: DataDictionaryExportOptions) => {
        return erDictionaryProfilingService.exportDataDictionary(options, mainWindow);
      }
    );

    ipcMain.handle(IPC_CHANNELS.PHASE6_PROFILE_COLUMN, async (_event, options: ColumnProfileOptions) => {
      return erDictionaryProfilingService.profileColumn(options);
    });

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_SERVER_MONITOR,
      async (_event, sessionId: string, database?: string) => {
        return adminDiagnosticsService.getServerMonitor(sessionId, database);
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_KILL_PROCESS,
      async (_event, sessionId: string, processId: string | number) => {
        return adminDiagnosticsService.killProcess(sessionId, processId);
      }
    );

    ipcMain.handle(IPC_CHANNELS.PHASE6_FIND_IN_DB, async (_event, options: FindInDatabaseOptions) => {
      return adminDiagnosticsService.findInDatabase(options);
    });

    ipcMain.handle(IPC_CHANNELS.PHASE6_CREATE_BACKUP, async (_event, options: SnapshotBackupOptions) => {
      return adminDiagnosticsService.createBackup(options, mainWindow);
    });

    ipcMain.handle(IPC_CHANNELS.PHASE6_RESTORE_BACKUP, async (_event, options: SnapshotRestoreOptions) => {
      return adminDiagnosticsService.restoreBackup(options, mainWindow);
    });

    ipcMain.handle(
      IPC_CHANNELS.PHASE6_MANAGE_PRIVILEGE,
      async (_event, options: PrivilegeChangeOptions) => {
        return adminDiagnosticsService.managePrivilege(options);
      }
    );

    ipcMain.handle(IPC_CHANNELS.PHASE6_GET_HISTORY_LOGS, async (_event, limit?: number) => {
      return adminDiagnosticsService.getHistoryLogs(limit);
    });

    ipcMain.handle(IPC_CHANNELS.PHASE6_CLEAR_HISTORY_LOGS, async () => {
      return adminDiagnosticsService.clearHistoryLogs();
    });

    // Native Dialog Pickers, Shell Reveal & Object Discovery (Stage 1B)
    ipcMain.handle(
      IPC_CHANNELS.DIALOG_PICK_OPEN_FILE,
      async (_event, options: PickOpenFileOptions = {}) => {
        try {
          const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
          const dialogOpts: Electron.OpenDialogOptions = {
            title: options.title || 'Select File',
            defaultPath: options.defaultPath,
            filters: options.filters,
            properties: ['openFile'],
          };
          const res = win
            ? await dialog.showOpenDialog(win, dialogOpts)
            : await dialog.showOpenDialog(dialogOpts);
          if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
            return { canceled: true };
          }
          return { canceled: false, filePath: res.filePaths[0] };
        } catch (err: any) {
          return { canceled: true, error: err?.message || String(err) };
        }
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DIALOG_PICK_SAVE_FILE,
      async (_event, options: PickSaveFileOptions = {}) => {
        try {
          const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
          const dialogOpts: Electron.SaveDialogOptions = {
            title: options.title || 'Save File',
            defaultPath: options.defaultPath,
            filters: options.filters,
          };
          const res = win
            ? await dialog.showSaveDialog(win, dialogOpts)
            : await dialog.showSaveDialog(dialogOpts);
          if (res.canceled || !res.filePath) {
            return { canceled: true };
          }
          return { canceled: false, filePath: res.filePath };
        } catch (err: any) {
          return { canceled: true, error: err?.message || String(err) };
        }
      }
    );

    ipcMain.handle(
      IPC_CHANNELS.DIALOG_PICK_DIRECTORY,
      async (_event, options: PickDirectoryOptions = {}) => {
        try {
          const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
          const dialogOpts: Electron.OpenDialogOptions = {
            title: options.title || 'Select Directory',
            defaultPath: options.defaultPath,
            properties: ['openDirectory', 'createDirectory'],
          };
          const res = win
            ? await dialog.showOpenDialog(win, dialogOpts)
            : await dialog.showOpenDialog(dialogOpts);
          if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
            return { canceled: true };
          }
          return { canceled: false, directoryPath: res.filePaths[0] };
        } catch (err: any) {
          return { canceled: true, error: err?.message || String(err) };
        }
      }
    );

    ipcMain.handle(IPC_CHANNELS.SHELL_REVEAL_FILE, async (_event, filePath: string) => {
      if (typeof filePath !== 'string' || filePath.trim() === '') {
        return { success: false, error: 'File path must be a non-empty string' };
      }
      const resolved = path.resolve(filePath.trim());
      if (!fs.existsSync(resolved)) {
        return { success: false, error: `File or directory not found: ${resolved}` };
      }
      try {
        shell.showItemInFolder(resolved);
        return { success: true };
      } catch (err: any) {
        return { success: false, error: err?.message || String(err) };
      }
    });

    ipcMain.handle(IPC_CHANNELS.AI_GET_CONFIG, async () => aiProviderStore.getConfig());
    ipcMain.handle(IPC_CHANNELS.AI_SAVE_PROVIDER, async (_event, input) => aiProviderStore.saveProvider(input));
    ipcMain.handle(IPC_CHANNELS.AI_DELETE_PROVIDER, async (_event, id: string) => aiProviderStore.deleteProvider(id));
    ipcMain.handle(IPC_CHANNELS.AI_SAVE_SETTINGS, async (_event, settings) => aiProviderStore.saveSettings(settings));
    ipcMain.handle(IPC_CHANNELS.AI_SET_ACTIVE, async (_event, request) => aiProviderStore.setActive(request));
    ipcMain.handle(IPC_CHANNELS.AI_SET_PROVIDER_MODEL, async (_event, request) => aiProviderStore.setProviderModel(request));
    ipcMain.handle(IPC_CHANNELS.AI_SET_PROVIDER_THINKING, async (_event, request) => aiProviderStore.setProviderThinking(request));
    // The provider form, before it is saved: the same model-list request, with the saved key only at its own origin
    ipcMain.handle(IPC_CHANNELS.AI_CHECK_PROVIDER, async (_event, input) => {
      try {
        const provider = aiProviderStore.resolveDraft(input);
        return await aiClient.fetchModels({ chatUrl: provider.chatUrl, apiKey: provider.apiKey });
      } catch (err: any) {
        return { ok: false, models: [], error: err?.message || 'Could not check the provider' };
      }
    });
    ipcMain.handle(IPC_CHANNELS.AI_FETCH_MODELS, async (_event, providerId: string) => {
      try {
        const provider = aiProviderStore.resolveProvider(providerId);
        if (!provider) return { ok: false, models: [], error: 'AI provider not found' };
        return await aiClient.fetchModels({ chatUrl: provider.chatUrl, apiKey: provider.apiKey });
      } catch (err: any) {
        return { ok: false, models: [], error: err?.message || 'Could not fetch the models' };
      }
    });
    ipcMain.handle(IPC_CHANNELS.AI_TEST_CONNECTION, async (_event, request: AiTestConnectionRequest) => {
      try {
        const provider = aiProviderStore.resolveProvider(request?.providerId);
        if (!provider) return { ok: false, reason: 'AI provider not found', seconds: 0 };
        const model = typeof request.model === 'string' ? request.model.trim() : '';
        if (!model) return { ok: false, reason: 'Select a model', seconds: 0 };
        const timeoutSec = Number.isInteger(request.timeoutSec)
          ? Math.min(Math.max(request.timeoutSec, AI_TIMEOUT_MIN_SEC), AI_TIMEOUT_MAX_SEC)
          : AI_TIMEOUT_MIN_SEC;
        return await aiClient.testConnection({ ...provider, model, timeoutSec });
      } catch (err: any) {
        return { ok: false, reason: err?.message || 'The test failed', seconds: 0 };
      }
    });
    ipcMain.handle(IPC_CHANNELS.AI_PREVIEW_PAYLOAD, async (_event, request: AiQueryRequest) => {
      try {
        return await aiQueryService.previewPayload(request);
      } catch {
        return { ok: false, error: 'Could not prepare the AI request' };
      }
    });
    ipcMain.handle(IPC_CHANNELS.AI_ASK, async (_event, request: AiQueryRequest) => {
      try {
        return await aiQueryService.ask(request);
      } catch {
        return { ok: false, error: 'The AI request failed' };
      }
    });
    ipcMain.handle(IPC_CHANNELS.AI_CANCEL_REQUEST, async (_event, requestId: string) =>
      aiQueryService.cancelRequest(requestId)
    );

    ipcMain.handle(IPC_CHANNELS.MONGO_DOCS_FIND, async (_event, options) => mongoDocumentService.find(options));
    ipcMain.handle(IPC_CHANNELS.MONGO_DOCS_INSERT, async (_event, payload) => mongoDocumentService.insert(payload));
    ipcMain.handle(IPC_CHANNELS.MONGO_DOCS_REPLACE, async (_event, payload) => mongoDocumentService.replace(payload));
    ipcMain.handle(IPC_CHANNELS.MONGO_DOCS_DELETE, async (_event, payload) => mongoDocumentService.delete(payload));

    ipcMain.handle(
      IPC_CHANNELS.TABLE_LIST_OBJECTS,
      async (_event, sessionId: string, database: string, schema?: string) => {
        return tableManager.listObjects(sessionId, database, schema);
      }
    );

    // Broadcast Connection Status Events to Renderer
    connectionManager.on('status-change', (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.CONNECTION_STATUS_CHANGE, event);
      }
    });

    // OS Native Theme listener
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(
          IPC_CHANNELS.THEME_SYSTEM_CHANGE,
          nativeTheme.shouldUseDarkColors
        );
      }
    });
  }

  app.whenReady().then(() => {
    registerIpcHandlers();
    rememberDownloadFolder(session.defaultSession, dialogFolder);
    openMainWindow();

    const loadError = profileStore.getLoadError();
    if (loadError) dialog.showErrorBox('Saved connections could not be loaded', loadError);
    try {
      profileStore.migrate();
    } catch (err: any) {
      dialog.showErrorBox('Saved passwords could not be encrypted', err?.message || String(err));
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        openMainWindow();
      }
    });
  });

  // will-quit, not before-quit: that one fires before the windows are asked, and Cancel keeps one open
  app.on('will-quit', async () => {
    await connectionManager.disconnectAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
