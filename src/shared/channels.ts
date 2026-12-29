/**
 * IPC Channel Constants for craftdb
 * Decoupled string constants avoiding typo vulnerabilities across Main, Preload, and Renderer.
 */

export const IPC_CHANNELS = {
  // Window Management
  WINDOW_MINIMIZE: 'craftdb:window:minimize',
  WINDOW_MAXIMIZE: 'craftdb:window:maximize',
  WINDOW_UNMAXIMIZE: 'craftdb:window:unmaximize',
  WINDOW_CLOSE: 'craftdb:window:close',
  WINDOW_SET_UNSAVED: 'craftdb:window:set-unsaved',
  WINDOW_CONFIRM_CLOSE: 'craftdb:window:confirm-close',
  WINDOW_CLOSE_REQUEST: 'craftdb:window:on-close-request',
  WINDOW_IS_MAXIMIZED: 'craftdb:window:is-maximized',
  WINDOW_MAXIMIZE_CHANGE: 'craftdb:window:on-maximize-change',

  // Theme Management
  THEME_GET: 'craftdb:theme:get',
  THEME_SET: 'craftdb:theme:set',
  THEME_SYSTEM_CHANGE: 'craftdb:theme:on-system-change',

  // App Metadata
  APP_GET_VERSION: 'craftdb:app:get-version',
  APP_GET_PLATFORM: 'craftdb:app:get-platform',
  APP_CHECK_FOR_UPDATES: 'craftdb:app:check-for-updates',
  APP_OPEN_RELEASE_PAGE: 'craftdb:app:open-release-page',

  // Milestone 2 Forward Channels (Connection Management)
  CONNECTION_LIST_PROFILES: 'craftdb:conn:list-profiles',
  CONNECTION_SAVE_PROFILE: 'craftdb:conn:save-profile',
  CONNECTION_DELETE_PROFILE: 'craftdb:conn:delete-profile',
  CONNECTION_TEST: 'craftdb:conn:test',
  CONNECTION_CONNECT: 'craftdb:conn:connect',
  CONNECTION_DISCONNECT: 'craftdb:conn:disconnect',
  CONNECTION_OPEN_TRANSACTIONS: 'craftdb:conn:open-transactions',
  CONNECTION_LIST_DATABASES: 'craftdb:conn:list-databases',
  CONNECTION_STATUS_CHANGE: 'craftdb:conn:on-status-change',
  CONNECTION_EXPORT: 'craftdb:conn:export',
  CONNECTION_IMPORT_PREVIEW: 'craftdb:conn:import-preview',
  CONNECTION_IMPORT: 'craftdb:conn:import',
  CONNECTION_MISSING_SECRETS: 'craftdb:conn:missing-secrets',

  // Milestone 3 Forward Channels (Database Management)
  DATABASE_GENERATE_CREATE_DDL: 'craftdb:db:generate-create-ddl',
  DATABASE_CREATE: 'craftdb:db:create',
  DATABASE_DROP: 'craftdb:db:drop',
  DATABASE_ATTACH: 'craftdb:db:attach',
  DATABASE_GET_CHARSET_COLLATIONS: 'craftdb:db:get-charset-collations',

  // Milestone 5 (Table Data Viewer & Virtual Grid)
  TABLE_QUERY_DATA: 'craftdb:table:query-data',
  TABLE_UPDATE_ROW: 'craftdb:table:update-row',
  TABLE_INSERT_ROW: 'craftdb:table:insert-row',
  TABLE_DELETE_ROWS: 'craftdb:table:delete-rows',
  TABLE_APPLY_CHANGES: 'craftdb:table:apply-changes',
  TABLE_GET_STATS: 'craftdb:table:get-stats',
  TABLE_LIST_OBJECTS: 'craftdb:table:list-objects',
  MONGO_DOCS_FIND: 'craftdb:mongo-docs:find',
  MONGO_DOCS_INSERT: 'craftdb:mongo-docs:insert',
  MONGO_DOCS_REPLACE: 'craftdb:mongo-docs:replace',
  MONGO_DOCS_DELETE: 'craftdb:mongo-docs:delete',

  // Milestone 6 (Table Schema Designer & DDL Diff)
  DESIGNER_GET_SCHEMA: 'craftdb:designer:get-schema',
  DESIGNER_GENERATE_DIFF: 'craftdb:designer:generate-diff',
  DESIGNER_APPLY_DIFF: 'craftdb:designer:apply-diff',

  // Milestone 7 (Quick Table Operations)
  QUICK_OPS_DUPLICATE_TABLE: 'craftdb:quick-ops:duplicate-table',
  QUICK_OPS_TRUNCATE_TABLE: 'craftdb:quick-ops:truncate-table',
  QUICK_OPS_MAINTAIN_TABLE: 'craftdb:quick-ops:maintain-table',
  QUICK_OPS_GET_CAPABILITIES: 'craftdb:quick-ops:get-capabilities',

  // Phase 3 (Query Execution & Direct Result Export)
  QUERY_EXECUTE: 'craftdb:query:execute',
  QUERY_CANCEL: 'craftdb:query:cancel',
  QUERY_RELEASE_EDITOR: 'query:release-editor',
  QUERY_EXPLAIN: 'craftdb:query:explain',
  QUERY_OPEN_FILE: 'craftdb:query:open-file',
  QUERY_SAVE_FILE: 'craftdb:query:save-file',
  RESULT_EXPORT: 'craftdb:result:export',
  RESULT_EXPORT_QUERY: 'craftdb:result:export-query',
  RESULT_EXPORT_PROGRESS: 'craftdb:result:export-query-progress',

  // Phase 4 (Dump & Execute SQL File + Data Transfer)
  DUMP_SQL: 'craftdb:dump:sql',
  DUMP_EXECUTE_FILE: 'craftdb:dump:execute-file',
  DATA_TRANSFER: 'craftdb:transfer:execute',
  DATA_TRANSFER_PROGRESS: 'craftdb:transfer:on-progress',
  JOB_PROGRESS: 'craftdb:job:on-progress',
  DUMP_TRANSFER_CONTROL: 'craftdb:dump-transfer:control',

  // Phase 5 (Server Objects & MongoDB Aggregation)
  OBJECTS_GET_DEFINITIONS: 'craftdb:objects:get-definitions',
  OBJECTS_SAVE_DEFINITION: 'craftdb:objects:save-definition',
  OBJECTS_GENERATE_VIEW_DDL: 'craftdb:objects:generate-view-ddl',
  OBJECTS_APPLY_VIEW: 'craftdb:objects:apply-view',
  OBJECTS_DROP_OBJECT: 'craftdb:objects:drop-object',
  OBJECTS_GENERATE_ROUTINE_DDL: 'craftdb:objects:generate-routine-ddl',
  OBJECTS_APPLY_ROUTINE: 'craftdb:objects:apply-routine',
  OBJECTS_EXECUTE_ROUTINE: 'craftdb:objects:execute-routine',
  OBJECTS_GENERATE_TRIGGER_DDL: 'craftdb:objects:generate-trigger-ddl',
  OBJECTS_APPLY_TRIGGER: 'craftdb:objects:apply-trigger',
  OBJECTS_GENERATE_EVENT_DDL: 'craftdb:objects:generate-event-ddl',
  OBJECTS_APPLY_EVENT: 'craftdb:objects:apply-event',
  OBJECTS_RUN_AGGREGATION: 'craftdb:objects:run-aggregation',

  // Phase 5 (Import & Export Wizards)
  WIZARD_EXPORT_DATA: 'craftdb:wizard:export-data',
  WIZARD_IMPORT_PREVIEW: 'craftdb:wizard:import-preview',
  WIZARD_IMPORT_DATA: 'craftdb:wizard:import-data',

  // Phase 6 (Sync, ER Diagram, Profiling, Server Monitor, Find, Backup, Privileges, History)
  PHASE6_COMPARE_STRUCTURE: 'craftdb:phase6:compare-structure',
  PHASE6_EXEC_STRUCTURE_SYNC: 'craftdb:phase6:exec-structure-sync',
  PHASE6_COMPARE_DATA: 'craftdb:phase6:compare-data',
  PHASE6_EXEC_DATA_SYNC: 'craftdb:phase6:exec-data-sync',
  PHASE6_BUILD_ER_DIAGRAM: 'craftdb:phase6:build-er-diagram',
  PHASE6_EXPORT_DATA_DICTIONARY: 'craftdb:phase6:export-data-dictionary',
  PHASE6_PROFILE_COLUMN: 'craftdb:phase6:profile-column',
  PHASE6_SERVER_MONITOR: 'craftdb:phase6:server-monitor',
  PHASE6_KILL_PROCESS: 'craftdb:phase6:kill-process',
  PHASE6_FIND_IN_DB: 'craftdb:phase6:find-in-db',
  PHASE6_CREATE_BACKUP: 'craftdb:phase6:create-backup',
  PHASE6_RESTORE_BACKUP: 'craftdb:phase6:restore-backup',
  PHASE6_MANAGE_PRIVILEGE: 'craftdb:phase6:manage-privilege',
  PHASE6_GET_HISTORY_LOGS: 'craftdb:phase6:get-history-logs',
  PHASE6_CLEAR_HISTORY_LOGS: 'craftdb:phase6:clear-history-logs',
  // Native Dialog Picker & Shell Reveal
  DIALOG_PICK_OPEN_FILE: 'craftdb:dialog:pick-open-file',
  DIALOG_PICK_SAVE_FILE: 'craftdb:dialog:pick-save-file',
  DIALOG_PICK_DIRECTORY: 'craftdb:dialog:pick-directory',
  SHELL_REVEAL_FILE: 'craftdb:shell:reveal-file',
  // AI assistant settings
  AI_GET_CONFIG: 'craftdb:ai:get-config',
  AI_SAVE_PROVIDER: 'craftdb:ai:save-provider',
  AI_CHECK_PROVIDER: 'craftdb:ai:check-provider',
  AI_DELETE_PROVIDER: 'craftdb:ai:delete-provider',
  AI_FETCH_MODELS: 'craftdb:ai:fetch-models',
  AI_TEST_CONNECTION: 'craftdb:ai:test-connection',
  AI_SAVE_SETTINGS: 'craftdb:ai:save-settings',
  AI_SET_ACTIVE: 'craftdb:ai:set-active',
  AI_SET_PROVIDER_MODEL: 'craftdb:ai:set-provider-model',
  AI_SET_PROVIDER_THINKING: 'craftdb:ai:set-provider-thinking',
  AI_PREVIEW_PAYLOAD: 'craftdb:ai:preview-payload',
  AI_ASK: 'craftdb:ai:ask',
  AI_CANCEL_REQUEST: 'craftdb:ai:cancel-request',
} as const;

export type IpcChannel = typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS];
