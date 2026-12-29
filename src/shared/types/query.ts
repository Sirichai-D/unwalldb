/**
 * Query Execution Engine & Direct Result Export Types (Phase 3)
 */

export type ExportFormat = 'csv' | 'json' | 'sql' | 'xlsx' | 'xls';

export interface QueryExecuteOptions {
  queryId?: string;
  sessionId: string;
  database?: string;
  /** The SQL editor tab: on MySQL / PostgreSQL it runs on a connection of its own */
  editorId?: string;
  sql: string;
  limit?: number;
  defaultRowLimit?: number;
  /** Display row cap; used when neither limit nor defaultRowLimit is set. */
  displayLimit?: number;
  queryTimeoutMs?: number;
  confirmedDangerous?: boolean;
  /** Explain only: run the statement and report actual rows and time (read-only statements) */
  analyze?: boolean;
}

export interface QueryColumnMeta {
  name: string;
  type?: string;
}

export interface QueryStatementResult {
  statementIndex: number;
  sql: string;
  rows: Record<string, any>[];
  /** Set only when the real total is known (i.e. the result was not truncated). */
  totalRowCount?: number;
  columns: QueryColumnMeta[];
  affectedRows?: number;
  insertId?: number | bigint;
  executionTimeMs: number;
  error?: string;
  errorCode?: string | number;
  truncated?: boolean;
  appliedLimit?: number;
}

export interface QueryExecutionResponse {
  queryId: string;
  success: boolean;
  totalExecutionTimeMs: number;
  results: QueryStatementResult[];
  error?: string;
  cancelled?: boolean;
  /** Set when the tab's connection was replaced, so what was open on the old one is gone */
  connectionNotice?: string;
  requiresConfirmation?: boolean;
  warningMessage?: string;
}

export interface QueryCancelResponse {
  queryId: string;
  cancelled: boolean;
}

export interface ExportPayload {
  format: ExportFormat;
  rows: Record<string, any>[];
  columns?: string[];
  tableName?: string;
  dialect?: 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
  filePath?: string;
}

export interface ExportResult {
  success: boolean;
  filePath?: string;
  rowCount?: number;
  fileSizeBytes?: number;
  /** XLS / XLSX only: cells cut to Excel's 32,767-character limit. */
  truncatedCells?: number;
  cancelled?: boolean;
  error?: string;
}

export interface ExplainPlanNode {
  id?: string | number;
  operation: string;
  target?: string;
  isFullScan: boolean;
  rows?: number;
  cost?: number;
  extra?: string;
  /** The `id` of the node this one feeds; parents come before their children */
  parentId?: string | number;
  /** This node's cost without its children's, and its part of the plan's total (0..1) */
  ownCost?: number;
  costShare?: number;
  /** From a measured plan: rows and time per loop */
  actualRows?: number;
  loops?: number;
  actualTimeMs?: number;
  raw: Record<string, any>;
}

export interface QueryExplainResponse {
  success: boolean;
  sql: string;
  dialect: 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
  nodes: ExplainPlanNode[];
  hasFullTableScan: boolean;
  warnings: string[];
  rawRows: Record<string, any>[];
  executionTimeMs: number;
  error?: string;
  cancelled?: boolean;
  hints?: string[];
  /** The statement only reads and the server can measure it (`analyze`) */
  measurable?: boolean;
  /** The plan was measured: the statement ran */
  measured?: boolean;
}

export interface SqlFileOpenResult {
  success: boolean;
  filePath?: string;
  content?: string;
  cancelled?: boolean;
  error?: string;
}

export interface SqlFileSavePayload {
  filePath?: string;
  content: string;
  defaultFileName?: string;
}

export interface SqlFileSaveResult {
  success: boolean;
  filePath?: string;
  fileSizeBytes?: number;
  cancelled?: boolean;
  error?: string;
}

export interface QueryApi {
  execute: (options: QueryExecuteOptions) => Promise<QueryExecutionResponse>;
  cancel: (queryId: string) => Promise<QueryCancelResponse>;
  /** Closes the tab's own connection; safe to call for a tab that has none */
  releaseEditor: (sessionId: string, editorId: string) => Promise<void>;
  explain: (options: QueryExecuteOptions) => Promise<QueryExplainResponse>;
  openSqlFile: (filePath?: string) => Promise<SqlFileOpenResult>;
  saveSqlFile: (payload: SqlFileSavePayload) => Promise<SqlFileSaveResult>;
}

export interface QueryExportPayload {
  /** Lets QueryApi.cancel stop the export. */
  queryId?: string;
  sessionId: string;
  database?: string;
  editorId?: string;
  sql: string;
  statementIndex?: number;
  format: ExportFormat;
  tableName?: string;
  dialect?: 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
  filePath?: string;
}

export interface QueryExportProgress {
  queryId: string;
  rowCount: number;
}

export interface ExportApi {
  exportResult: (payload: ExportPayload) => Promise<ExportResult>;
  exportQueryResult?: (payload: QueryExportPayload) => Promise<ExportResult>;
  onQueryExportProgress?: (callback: (progress: QueryExportProgress) => void) => () => void;
}
