/**
 * IPC Channel Constants for unwalldb
 * Decoupled string constants avoiding typo vulnerabilities across Main, Preload, and Renderer.
 */

export const IPC_CHANNELS = {
  // Window Management
  WINDOW_MINIMIZE: 'unwalldb:window:minimize',
  WINDOW_MAXIMIZE: 'unwalldb:window:maximize',
  WINDOW_UNMAXIMIZE: 'unwalldb:window:unmaximize',
  WINDOW_CLOSE: 'unwalldb:window:close',
  WINDOW_SET_UNSAVED: 'unwalldb:window:set-unsaved',
  WINDOW_CONFIRM_CLOSE: 'unwalldb:window:confirm-close',
  WINDOW_CLOSE_REQUEST: 'unwalldb:window:on-close-request',
  WINDOW_IS_MAXIMIZED: 'unwalldb:window:is-maximized',
  WINDOW_MAXIMIZE_CHANGE: 'unwalldb:window:on-maximize-change',

  // Theme Management
  THEME_GET: 'unwalldb:theme:get',
  THEME_SET: 'unwalldb:theme:set',
  THEME_SYSTEM_CHANGE: 'unwalldb:theme:on-system-change',

  // App Metadata
  APP_GET_VERSION: 'unwalldb:app:get-version',
  APP_GET_PLATFORM: 'unwalldb:app:get-platform',
  APP_CHECK_FOR_UPDATES: 'unwalldb:app:check-for-updates',
  APP_OPEN_RELEASE_PAGE: 'unwalldb:app:open-release-page',

  // Milestone 2 Forward Channels (Connection Management)
  CONNECTION_LIST_PROFILES: 'unwalldb:conn:list-profiles',
  CONNECTION_SAVE_PROFILE: 'unwalldb:conn:save-profile',
  CONNECTION_DELETE_PROFILE: 'unwalldb:conn:delete-profile',
  CONNECTION_TEST: 'unwalldb:conn:test',
  CONNECTION_CONNECT: 'unwalldb:conn:connect',
  CONNECTION_DISCONNECT: 'unwalldb:conn:disconnect',
  CONNECTION_OPEN_TRANSACTIONS: 'unwalldb:conn:open-transactions',
  CONNECTION_LIST_DATABASES: 'unwalldb:conn:list-databases',
  CONNECTION_STATUS_CHANGE: 'unwalldb:conn:on-status-change',
  CONNECTION_EXPORT: 'unwalldb:conn:export',
  CONNECTION_IMPORT_PREVIEW: 'unwalldb:conn:import-preview',
  CONNECTION_IMPORT: 'unwalldb:conn:import',
  CONNECTION_MISSING_SECRETS: 'unwalldb:conn:missing-secrets',

  // Milestone 3 Forward Channels (Database Management)
  DATABASE_GENERATE_CREATE_DDL: 'unwalldb:db:generate-create-ddl',
  DATABASE_CREATE: 'unwalldb:db:create',
  DATABASE_DROP: 'unwalldb:db:drop',
  DATABASE_ATTACH: 'unwalldb:db:attach',
  DATABASE_GET_CHARSET_COLLATIONS: 'unwalldb:db:get-charset-collations',

  // Milestone 5 (Table Data Viewer & Virtual Grid)
  TABLE_QUERY_DATA: 'unwalldb:table:query-data',
  TABLE_UPDATE_ROW: 'unwalldb:table:update-row',
  TABLE_INSERT_ROW: 'unwalldb:table:insert-row',
  TABLE_DELETE_ROWS: 'unwalldb:table:delete-rows',
  TABLE_APPLY_CHANGES: 'unwalldb:table:apply-changes',
  TABLE_GET_STATS: 'unwalldb:table:get-stats',
  TABLE_LIST_OBJECTS: 'unwalldb:table:list-objects',
  MONGO_DOCS_FIND: 'unwalldb:mongo-docs:find',
  MONGO_DOCS_INSERT: 'unwalldb:mongo-docs:insert',
  MONGO_DOCS_REPLACE: 'unwalldb:mongo-docs:replace',
  MONGO_DOCS_DELETE: 'unwalldb:mongo-docs:delete',

  // Milestone 6 (Table Schema Designer & DDL Diff)
  DESIGNER_GET_SCHEMA: 'unwalldb:designer:get-schema',
  DESIGNER_GENERATE_DIFF: 'unwalldb:designer:generate-diff',
  DESIGNER_APPLY_DIFF: 'unwalldb:designer:apply-diff',

  // Milestone 7 (Quick Table Operations)
  QUICK_OPS_DUPLICATE_TABLE: 'unwalldb:quick-ops:duplicate-table',
  QUICK_OPS_TRUNCATE_TABLE: 'unwalldb:quick-ops:truncate-table',
  QUICK_OPS_MAINTAIN_TABLE: 'unwalldb:quick-ops:maintain-table',
  QUICK_OPS_GET_CAPABILITIES: 'unwalldb:quick-ops:get-capabilities',

  // Phase 3 (Query Execution & Direct Result Export)
  QUERY_EXECUTE: 'unwalldb:query:execute',
  QUERY_CANCEL: 'unwalldb:query:cancel',
  QUERY_RELEASE_EDITOR: 'query:release-editor',
  QUERY_EXPLAIN: 'unwalldb:query:explain',
  QUERY_OPEN_FILE: 'unwalldb:query:open-file',
  QUERY_SAVE_FILE: 'unwalldb:query:save-file',
  RESULT_EXPORT: 'unwalldb:result:export',
  RESULT_EXPORT_QUERY: 'unwalldb:result:export-query',
  RESULT_EXPORT_PROGRESS: 'unwalldb:result:export-query-progress',

  // Phase 4 (Dump & Execute SQL File + Data Transfer)
  DUMP_SQL: 'unwalldb:dump:sql',
  DUMP_EXECUTE_FILE: 'unwalldb:dump:execute-file',
  DATA_TRANSFER: 'unwalldb:transfer:execute',
  DATA_TRANSFER_PROGRESS: 'unwalldb:transfer:on-progress',
  JOB_PROGRESS: 'unwalldb:job:on-progress',
  DUMP_TRANSFER_CONTROL: 'unwalldb:dump-transfer:control',

  // Phase 5 (Server Objects & MongoDB Aggregation)
  OBJECTS_GET_DEFINITIONS: 'unwalldb:objects:get-definitions',
  OBJECTS_SAVE_DEFINITION: 'unwalldb:objects:save-definition',
  OBJECTS_GENERATE_VIEW_DDL: 'unwalldb:objects:generate-view-ddl',
  OBJECTS_APPLY_VIEW: 'unwalldb:objects:apply-view',
  OBJECTS_DROP_OBJECT: 'unwalldb:objects:drop-object',
  OBJECTS_GENERATE_ROUTINE_DDL: 'unwalldb:objects:generate-routine-ddl',
  OBJECTS_APPLY_ROUTINE: 'unwalldb:objects:apply-routine',
  OBJECTS_EXECUTE_ROUTINE: 'unwalldb:objects:execute-routine',
  OBJECTS_GENERATE_TRIGGER_DDL: 'unwalldb:objects:generate-trigger-ddl',
  OBJECTS_APPLY_TRIGGER: 'unwalldb:objects:apply-trigger',
  OBJECTS_GENERATE_EVENT_DDL: 'unwalldb:objects:generate-event-ddl',
  OBJECTS_APPLY_EVENT: 'unwalldb:objects:apply-event',
  OBJECTS_RUN_AGGREGATION: 'unwalldb:objects:run-aggregation',

  // Phase 5 (Import & Export Wizards)
  WIZARD_EXPORT_DATA: 'unwalldb:wizard:export-data',
  WIZARD_IMPORT_PREVIEW: 'unwalldb:wizard:import-preview',
  WIZARD_IMPORT_DATA: 'unwalldb:wizard:import-data',

  // Phase 6 (Sync, ER Diagram, Profiling, Server Monitor, Find, Backup, Privileges, History)
  PHASE6_COMPARE_STRUCTURE: 'unwalldb:phase6:compare-structure',
  PHASE6_EXEC_STRUCTURE_SYNC: 'unwalldb:phase6:exec-structure-sync',
  PHASE6_COMPARE_DATA: 'unwalldb:phase6:compare-data',
  PHASE6_EXEC_DATA_SYNC: 'unwalldb:phase6:exec-data-sync',
  PHASE6_BUILD_ER_DIAGRAM: 'unwalldb:phase6:build-er-diagram',
  PHASE6_EXPORT_DATA_DICTIONARY: 'unwalldb:phase6:export-data-dictionary',
  PHASE6_PROFILE_COLUMN: 'unwalldb:phase6:profile-column',
  PHASE6_SERVER_MONITOR: 'unwalldb:phase6:server-monitor',
  PHASE6_KILL_PROCESS: 'unwalldb:phase6:kill-process',
  PHASE6_FIND_IN_DB: 'unwalldb:phase6:find-in-db',
  PHASE6_CREATE_BACKUP: 'unwalldb:phase6:create-backup',
  PHASE6_RESTORE_BACKUP: 'unwalldb:phase6:restore-backup',
  PHASE6_MANAGE_PRIVILEGE: 'unwalldb:phase6:manage-privilege',
  PHASE6_GET_HISTORY_LOGS: 'unwalldb:phase6:get-history-logs',
  PHASE6_CLEAR_HISTORY_LOGS: 'unwalldb:phase6:clear-history-logs',
  // Native Dialog Picker & Shell Reveal
  DIALOG_PICK_OPEN_FILE: 'unwalldb:dialog:pick-open-file',
  DIALOG_PICK_SAVE_FILE: 'unwalldb:dialog:pick-save-file',
  DIALOG_PICK_DIRECTORY: 'unwalldb:dialog:pick-directory',
  SHELL_REVEAL_FILE: 'unwalldb:shell:reveal-file',
  // AI assistant settings
  AI_GET_CONFIG: 'unwalldb:ai:get-config',
  AI_SAVE_PROVIDER: 'unwalldb:ai:save-provider',
  AI_CHECK_PROVIDER: 'unwalldb:ai:check-provider',
  AI_DELETE_PROVIDER: 'unwalldb:ai:delete-provider',
  AI_FETCH_MODELS: 'unwalldb:ai:fetch-models',
  AI_TEST_CONNECTION: 'unwalldb:ai:test-connection',
  AI_SAVE_SETTINGS: 'unwalldb:ai:save-settings',
  AI_SET_ACTIVE: 'unwalldb:ai:set-active',
  AI_SET_PROVIDER_MODEL: 'unwalldb:ai:set-provider-model',
  AI_SET_PROVIDER_THINKING: 'unwalldb:ai:set-provider-thinking',
  AI_PREVIEW_PAYLOAD: 'unwalldb:ai:preview-payload',
  AI_ASK: 'unwalldb:ai:ask',
  AI_CANCEL_REQUEST: 'unwalldb:ai:cancel-request',
} as const;

export type IpcChannel = typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS];
