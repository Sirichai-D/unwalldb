/**
 * Phase 4 Types: Streaming SQL Dump/Execute Batch & Cross-DBMS Data Transfer
 */

export type DumpMode = 'structure_only' | 'structure_and_data';
export type ObjectNameCaseMode = 'keep' | 'lower' | 'upper';
export type JobControlAction = 'pause' | 'resume' | 'cancel';

export interface SqlDumpProgress {
  jobId: string;
  currentTable?: string;
  processedTables: number;
  totalTables: number;
  transferredRows: number;
  errors: number;
  elapsedMs: number;
}

export interface SqlDumpOptions {
  jobId?: string;
  sessionId: string;
  database?: string;
  tables?: string[];
  mode: DumpMode;
  filePath?: string;
  includeDropTable?: boolean;
  disableForeignKeyChecks?: boolean;
  batchSize?: number;
  completeInsert?: boolean;
  onProgress?: (progress: SqlDumpProgress) => void;
}

export interface SqlDumpResult {
  jobId?: string;
  success: boolean;
  filePath?: string;
  tableCount: number;
  rowCount: number;
  fileSizeBytes?: number;
  elapsedMs: number;
  cancelled?: boolean;
  error?: string;
}

export interface SqlBatchExecuteOptions {
  jobId?: string;
  sessionId: string;
  database?: string;
  filePath?: string;
  sqlContent?: string;
  continueOnError?: boolean;
  useTransaction?: boolean;
  maxErrors?: number;
}

export interface SqlBatchErrorItem {
  statementIndex: number;
  sql: string;
  error: string;
}

export interface SqlBatchExecuteResult {
  jobId?: string;
  success: boolean;
  filePath?: string;
  executedStatements: number;
  succeededStatements: number;
  failedStatements: number;
  errors: SqlBatchErrorItem[];
  elapsedMs: number;
  cancelled?: boolean;
  error?: string;
}

export interface DataTransferProgress {
  jobId: string;
  phase: 'starting' | 'table_ddl' | 'copying_rows' | 'completed' | 'failed' | 'cancelled';
  currentTable?: string;
  processedTables: number;
  totalTables: number;
  transferredRows: number;
  currentTableRows?: number;
  currentTableTotalRows?: number;
  percent: number;
  elapsedMs: number;
  logLine?: string;
}

export interface DataTransferOptions {
  jobId?: string;
  sourceSessionId: string;
  sourceDatabase?: string;
  tables?: string[];
  targetType: 'connection' | 'file';
  targetSessionId?: string;
  targetDatabase?: string;
  targetFilePath?: string;
  dropTargetTable?: boolean;
  createTables?: boolean;
  copyRecords?: boolean;
  useExtendedInsert?: boolean;
  maxStatementSizeKb?: number;
  completeInsert?: boolean;
  useTransaction?: boolean;
  /**
   * PostgreSQL connection targets only: everything in one transaction, so a failed or cancelled
   * transfer changes nothing. Defaults to dropTargetTable.
   */
  allOrNothing?: boolean;
  convertObjectNameCase?: ObjectNameCaseMode;
  batchSize?: number;
  commitEveryRows?: number;
  onProgress?: (progress: DataTransferProgress) => void;
  logFilePath?: string;
}

export interface DataTransferResult {
  jobId?: string;
  success: boolean;
  tablesTransferred: number;
  rowsTransferred: number;
  targetFilePath?: string;
  elapsedMs: number;
  errors: string[];
  cancelled?: boolean;
  error?: string;
  logs?: string[];
  logFilePath?: string;
}

export interface JobControlResult {
  jobId: string;
  action: JobControlAction;
  applied: boolean;
  status?: 'running' | 'paused' | 'cancelled' | 'completed';
}

export interface DumpTransferApi {
  dumpSql: (options: SqlDumpOptions) => Promise<SqlDumpResult>;
  executeSqlFile: (options: SqlBatchExecuteOptions) => Promise<SqlBatchExecuteResult>;
  transferData: (options: DataTransferOptions) => Promise<DataTransferResult>;
  controlJob: (jobId: string, action: JobControlAction) => Promise<JobControlResult>;
  onTransferProgress?: (callback: (progress: DataTransferProgress) => void) => () => void;
}
