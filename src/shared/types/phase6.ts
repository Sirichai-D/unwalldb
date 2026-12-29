/**
 * Phase 6 Types: Structure & Data Sync, ER Diagram, Data Dictionary,
 * Column Profiling, Server Monitor, Find in Database, Backup & Restore,
 * Privileges, and History Log
 */
import type { DatabaseDialect } from './connection';
import type { TableSchema } from './designer';

// ============================================================================
// Module 11: Structure & Data Sync
// ============================================================================

export type StructureDiffStatus = 'source_only' | 'target_only' | 'modified' | 'identical';

export interface TableStructureDiffItem {
  tableName: string;
  status: StructureDiffStatus;
  sourceSchema?: TableSchema;
  targetSchema?: TableSchema;
  ddlStatements: string[];
  summary: string;
}

export interface StructureCompareOptions {
  sourceSessionId: string;
  sourceDatabase: string;
  targetSessionId: string;
  targetDatabase: string;
  includeDropTargetOnly?: boolean;
  tables?: string[];
}

export interface StructureCompareResult {
  success: boolean;
  sourceDatabase: string;
  targetDatabase: string;
  items: TableStructureDiffItem[];
  totalDdlStatements: string[];
  executionTimeMs: number;
  error?: string;
}

export interface StructureSyncExecuteOptions {
  targetSessionId: string;
  targetDatabase: string;
  ddlStatements: string[];
  continueOnError?: boolean;
}

export interface StructureSyncExecuteResult {
  success: boolean;
  executedStatements: number;
  errors: string[];
  executionTimeMs: number;
  error?: string;
}

export interface CellValueDiff {
  column: string;
  sourceValue: any;
  targetValue: any;
}

export interface RowDataDiffItem {
  pk: Record<string, any>;
  action: 'insert' | 'update' | 'delete' | 'identical';
  sourceRow?: Record<string, any>;
  targetRow?: Record<string, any>;
  cellDiffs?: CellValueDiff[];
  sqlPreview: string;
}

export interface DataCompareOptions {
  sourceSessionId: string;
  sourceDatabase: string;
  targetSessionId: string;
  targetDatabase: string;
  tableName: string;
  primaryKeys?: string[];
  chunkSize?: number;
  maxDiffs?: number;
}

export interface DataCompareResult {
  success: boolean;
  tableName: string;
  primaryKeys: string[];
  insertCount: number;
  updateCount: number;
  deleteCount: number;
  identicalCount: number;
  rowDiffs: RowDataDiffItem[];
  syncSqlStatements: string[];
  executionTimeMs: number;
  truncated?: boolean;
  /** TIMESTAMP/timestamptz values were compared in UTC: pass this on when applying */
  utcSession?: boolean;
  /** Problems that would make applying the statements fail */
  warnings?: string[];
  error?: string;
}

export interface DataSyncExecuteOptions {
  targetSessionId: string;
  /** From DataCompareResult; defaults to true */
  utcSession?: boolean;
  targetDatabase: string;
  tableName: string;
  sqlStatements: string[];
  useTransaction?: boolean;
}

export interface DataSyncExecuteResult {
  success: boolean;
  appliedStatements: number;
  affectedRows: number;
  errors: string[];
  executionTimeMs: number;
  error?: string;
}

// ============================================================================
// Module 12: ER Diagram, Data Dictionary & Quick Column Profiling
// ============================================================================

export interface ERDiagramNode {
  tableName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  columns: {
    name: string;
    type: string;
    isPrimaryKey: boolean;
    isForeignKey: boolean;
    nullable: boolean;
  }[];
  /** All columns shown, not only the first 9 and the linked ones (ER Model; kept in the model file) */
  expanded?: boolean;
}

export interface ERDiagramEdge {
  id: string;
  constraintName: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  relationType: '1:1' | '1:N';
}

/** A coloured area drawn behind tables to group them (ER Model; kept in the model file) */
export interface ERDiagramZone {
  id: string;
  shape: 'rect' | 'rounded' | 'ellipse';
  /** #rrggbb: the border and label; the fill is the same colour, mostly transparent */
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

export interface ERDiagramModel {
  success: boolean;
  database: string;
  dialect: DatabaseDialect;
  nodes: ERDiagramNode[];
  edges: ERDiagramEdge[];
  zones?: ERDiagramZone[];
  ddlScript: string;
  executionTimeMs: number;
  error?: string;
}

export type DataDictionaryFormat = 'html' | 'markdown' | 'xlsx';

export interface DataDictionaryExportOptions {
  sessionId: string;
  database: string;
  tables?: string[];
  format: DataDictionaryFormat;
  filePath?: string;
  title?: string;
}

export interface DataDictionaryExportResult {
  success: boolean;
  filePath?: string;
  format: DataDictionaryFormat;
  tableCount: number;
  contentPreview?: string;
  cancelled?: boolean;
  executionTimeMs: number;
  error?: string;
}

export interface ColumnValueFrequency {
  value: string;
  count: number;
  percentage: number;
}

export interface ColumnProfileOptions {
  sessionId: string;
  database: string;
  table: string;
  column: string;
  topN?: number;
}

export interface ColumnProfileResult {
  success: boolean;
  table: string;
  column: string;
  dataType: string;
  totalRows: number;
  nullCount: number;
  nullPercentage: number;
  uniqueCount: number;
  uniquePercentage: number;
  duplicateCount: number;
  min?: any;
  max?: any;
  sum?: number;
  avg?: number;
  topValues: ColumnValueFrequency[];
  executionTimeMs: number;
  error?: string;
}

// ============================================================================
// Module 14: Server Monitor, Find in Database, Backup & Restore, Privileges, History
// ============================================================================

export interface ServerProcessItem {
  id: string | number;
  user: string;
  host?: string;
  database?: string;
  command: string;
  timeSec: number;
  state?: string;
  query?: string;
}

export interface ServerVariableItem {
  name: string;
  value: string;
}

export interface ServerMonitorSnapshot {
  success: boolean;
  dialect: DatabaseDialect;
  processes: ServerProcessItem[];
  variables: ServerVariableItem[];
  statusMetrics: ServerVariableItem[];
  executionTimeMs: number;
  error?: string;
}

export interface KillProcessResult {
  success: boolean;
  processId: string | number;
  message?: string;
  error?: string;
}

export interface FindInDatabaseOptions {
  sessionId: string;
  database: string;
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  tables?: string[];
  maxRowsPerTable?: number;
}

export interface FindTableMatch {
  tableName: string;
  matchedColumns: string[];
  matchCount: number;
  sampleRows: Record<string, unknown>[];
}

export interface FindInDatabaseResult {
  success: boolean;
  query: string;
  totalMatches: number;
  tableMatches: FindTableMatch[];
  executionTimeMs: number;
  error?: string;
}

export interface SnapshotBackupOptions {
  sessionId: string;
  database: string;
  tables?: string[];
  filePath?: string;
  comment?: string;
}

export interface SnapshotBackupResult {
  success: boolean;
  filePath?: string;
  tableCount: number;
  totalRows: number;
  bytesWritten: number;
  executionTimeMs: number;
  cancelled?: boolean;
  error?: string;
}

export interface SnapshotRestoreOptions {
  sessionId: string;
  database: string;
  filePath?: string;
  tables?: string[];
  dropExisting?: boolean;
  useTransaction?: boolean;
}

export interface SnapshotRestoreResult {
  success: boolean;
  filePath?: string;
  restoredTables: number;
  restoredRows: number;
  executionTimeMs: number;
  cancelled?: boolean;
  error?: string;
  /** What a backup does not hold */
  note?: string;
}

export interface PrivilegeChangeOptions {
  sessionId: string;
  action: 'grant' | 'revoke' | 'create_user';
  username: string;
  host?: string;
  password?: string;
  database?: string;
  table?: string;
  privileges: string[];
  applyImmediately?: boolean;
}

export interface PrivilegeChangeResult {
  success: boolean;
  sql: string;
  applied: boolean;
  executionTimeMs: number;
  error?: string;
}

export interface HistoryLogReadResult {
  success: boolean;
  logFilePath: string;
  entries: string[];
  error?: string;
}

export interface Phase6Api {
  compareStructure: (options: StructureCompareOptions) => Promise<StructureCompareResult>;
  executeStructureSync: (
    options: StructureSyncExecuteOptions
  ) => Promise<StructureSyncExecuteResult>;
  compareData: (options: DataCompareOptions) => Promise<DataCompareResult>;
  executeDataSync: (options: DataSyncExecuteOptions) => Promise<DataSyncExecuteResult>;
  buildERDiagram: (sessionId: string, database: string) => Promise<ERDiagramModel>;
  exportDataDictionary: (
    options: DataDictionaryExportOptions
  ) => Promise<DataDictionaryExportResult>;
  profileColumn: (options: ColumnProfileOptions) => Promise<ColumnProfileResult>;
  getServerMonitor: (sessionId: string, database?: string) => Promise<ServerMonitorSnapshot>;
  killProcess: (sessionId: string, processId: string | number) => Promise<KillProcessResult>;
  findInDatabase: (options: FindInDatabaseOptions) => Promise<FindInDatabaseResult>;
  createBackup: (options: SnapshotBackupOptions) => Promise<SnapshotBackupResult>;
  restoreBackup: (options: SnapshotRestoreOptions) => Promise<SnapshotRestoreResult>;
  managePrivilege: (options: PrivilegeChangeOptions) => Promise<PrivilegeChangeResult>;
  getHistoryLogs: (limit?: number) => Promise<HistoryLogReadResult>;
  clearHistoryLogs: () => Promise<{ success: boolean }>;
}
