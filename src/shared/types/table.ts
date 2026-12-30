/**
 * Table Data Viewer & Virtual Grid Interfaces for UnwallDB (Milestone 5)
 */

export interface TableColumnMeta {
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  defaultValue?: any;
  length?: number | string;
  primaryKey?: boolean;
  notNull?: boolean;
}

export type FilterOperator =
  | '='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'LIKE'
  | 'NOT LIKE'
  | 'CONTAINS'
  | 'IN'
  | 'NOT IN'
  | 'IS NULL'
  | 'IS NOT NULL';

export interface TableFilterRule {
  id?: string;
  column: string;
  operator: FilterOperator;
  value?: any;
  enabled?: boolean;
}

export interface TableSortRule {
  column: string;
  direction: 'ASC' | 'DESC';
}

/** All Rows reads at most this many: the grid's rows cannot be scrolled past about 838,000 in Chromium */
export const SHOW_ALL_MAX_ROWS = 800_000;

export interface TableQueryOptions {
  sessionId: string;
  database: string;
  table: string;
  page?: number;
  limit?: number;
  offset?: number;
  orderBy?: TableSortRule[];
  filters?: TableFilterRule[];
  searchQuery?: string;
  exactCount?: boolean;
  /** For reads that do not show a total: the rows are not counted */
  skipCount?: boolean;
  /** Lets QueryApi.cancel stop the load */
  queryId?: string;
}

export interface TableQueryResult<T = Record<string, any>> {
  rows: T[];
  columns: TableColumnMeta[];
  primaryKeys: string[];
  totalRowCount: number;
  page: number;
  limit: number;
  executionTimeMs: number;
  isEstimatedCount?: boolean;
  hasMore?: boolean;
}

export interface TableUpdateCellPayload {
  sessionId: string;
  database: string;
  table: string;
  primaryKeyValues: Record<string, any>;
  changes: Record<string, any>;
  oldValues?: Record<string, any>;
}

export interface TableUpdateResult {
  success: boolean;
  affectedRows: number;
  sqlExecuted: string;
  error?: string;
}

export interface TableInsertResult {
  success: boolean;
  insertId?: any;
  affectedRows: number;
  sqlExecuted: string;
  error?: string;
}

export interface TableDeleteResult {
  success: boolean;
  affectedRows: number;
  sqlExecuted: string;
  error?: string;
}

/** One staged grid change. `oldValues` is the row as loaded, used to find it when the table has no primary key. */
export type TableChangeOperation =
  | { kind: 'update'; primaryKeyValues: Record<string, any>; oldValues: Record<string, any>; changes: Record<string, any> }
  | { kind: 'insert'; values: Record<string, any> }
  | { kind: 'delete'; primaryKeyValues: Record<string, any>; oldValues: Record<string, any> };

export interface TableApplyChangesPayload {
  sessionId: string;
  database: string;
  table: string;
  operations: TableChangeOperation[];
}

/** All operations run in one transaction: either every one is saved, or none is. */
export interface TableApplyChangesResult {
  success: boolean;
  /** Operations saved: all of them on success, 0 on failure */
  appliedCount: number;
  /** Index into `operations` of the one that failed */
  failedIndex?: number;
  error?: string;
  statements: string[];
}

export interface ColumnStatSummary {
  nullCount: number;
  nullPercentage: number;
  /** Left out when the table is too large to count distinct values */
  uniqueCount?: number;
  min?: any;
  max?: any;
  sum?: number;
  avg?: number;
}

export interface TableStats {
  totalRows: number;
  columnStats: Record<string, ColumnStatSummary>;
  executionTimeMs?: number;
}

export interface DatabaseObjectSummary {
  name: string;
  kind: 'table' | 'view' | 'routine' | 'trigger' | 'event' | 'collection';
  schema?: string;
  estimatedRows?: number;
  engine?: string;
  comment?: string;
}

export interface TableApi {
  queryTableData: (options: TableQueryOptions) => Promise<TableQueryResult>;
  updateTableRow: (payload: TableUpdateCellPayload) => Promise<TableUpdateResult>;
  insertTableRow: (
    sessionId: string,
    database: string,
    table: string,
    row: Record<string, any>
  ) => Promise<TableInsertResult>;
  deleteTableRows: (
    sessionId: string,
    database: string,
    table: string,
    pkList: Record<string, any>[]
  ) => Promise<TableDeleteResult>;
  applyTableChanges: (payload: TableApplyChangesPayload) => Promise<TableApplyChangesResult>;
  getTableStats: (sessionId: string, database: string, table: string) => Promise<TableStats>;
  listObjects?: (
    sessionId: string,
    database: string,
    schema?: string
  ) => Promise<DatabaseObjectSummary[]>;
}

// -------------------------------------------------------------
// Staged In-Memory Editing Models & Helpers
// -------------------------------------------------------------

export type StagedRowStatus = 'clean' | 'modified' | 'deleted' | 'inserted';

export interface StagedCellChange {
  columnName: string;
  originalValue: any;
  currentValue: any;
  isDirty: boolean;
  updatedAt: number;
}

export interface StagedRowState {
  rowKey: string;
  rowIndex: number;
  primaryKeyValues: Record<string, any>;
  originalRow: Record<string, any>;
  stagedCells: Record<string, StagedCellChange>;
  status: StagedRowStatus;
  stagedAt: number;
}

export type DirtyRowMap = Map<string, StagedRowState>;

export interface StagedSummary {
  modifiedRowsCount: number;
  dirtyCellsCount: number;
  deletedRowsCount: number;
  insertedRowsCount: number;
  totalDirtyCount: number;
}

/**
 * Resolves a deterministic row key from primary keys or row index
 */
export function resolveRowKey(
  row: Record<string, any>,
  primaryKeys: string[],
  rowIndex: number
): string {
  if (primaryKeys && primaryKeys.length > 0) {
    return primaryKeys.map((pk) => `${pk}:${String(row[pk] ?? 'NULL')}`).join('|');
  }
  return `__row_${rowIndex}__`;
}

/**
 * Checks if two values are equal (handling null, undefined, dates, and primitives)
 */
export function areValuesEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}
