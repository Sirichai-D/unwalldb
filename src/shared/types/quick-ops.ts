/**
 * Shared Type Definitions for Quick Table Operations (Milestone 7)
 * Defines contracts for Duplicate Table, Truncate Table, and Table Maintenance.
 */

import type { DatabaseDialect } from './connection';

export type DuplicateTableMode = 'structure_only' | 'structure_and_data';

export interface DuplicateTableOptions {
  sessionId?: string;
  sourceSessionId?: string;
  database?: string;
  sourceDatabase?: string;
  table?: string;
  sourceTable?: string;
  targetDatabase?: string;
  targetTable: string;
  mode: DuplicateTableMode;
}

export interface DuplicateTableResult {
  success: boolean;
  sqlExecuted: string;
  affectedRows?: number;
  executionTimeMs?: number;
  error?: string;
}

export interface TruncateTableOptions {
  sessionId: string;
  database: string;
  table: string;
  bypassForeignKeyChecks?: boolean;
}

export interface TruncateTableResult {
  success: boolean;
  sqlExecuted: string;
  affectedRows?: number;
  executionTimeMs?: number;
  error?: string;
}

export type TableMaintenanceOperation =
  | 'ANALYZE'
  | 'CHECK'
  | 'OPTIMIZE'
  | 'REPAIR'
  | 'VACUUM';

export interface TableMaintenanceOptions {
  sessionId: string;
  database: string;
  table: string;
  operation: TableMaintenanceOperation;
}

export interface TableMaintenanceRow {
  op?: string;
  status?: string;
  message?: string;
  Table?: string;
  Op?: string;
  Msg_type?: string;
  Msg_text?: string;
  [key: string]: any;
}

export interface TableMaintenanceResult {
  success: boolean;
  resultRows: TableMaintenanceRow[];
  executionTimeMs?: number;
  error?: string;
}

export interface MaintenanceCapabilityResult {
  dialect: DatabaseDialect;
  supportedOperations: TableMaintenanceOperation[];
  operationMatrix: Record<
    TableMaintenanceOperation,
    { supported: boolean; description: string; hint?: string }
  >;
}

export interface QuickOpsApi {
  duplicateTable: (options: DuplicateTableOptions) => Promise<DuplicateTableResult>;
  truncateTable: (options: TruncateTableOptions) => Promise<TruncateTableResult>;
  maintainTable: (options: TableMaintenanceOptions) => Promise<TableMaintenanceResult>;
  getCapabilities?: (dialect: DatabaseDialect) => Promise<MaintenanceCapabilityResult>;
}

export const DIALECT_MAINTENANCE_CAPABILITIES: Record<
  DatabaseDialect,
  Record<TableMaintenanceOperation, { supported: boolean; description: string; hint?: string }>
> = {
  mysql: {
    ANALYZE: { supported: true, description: 'Updates key distribution statistics for the table.' },
    CHECK: { supported: true, description: 'Checks table for errors in data and index pages.' },
    OPTIMIZE: { supported: true, description: 'Reorganizes physical storage of table data and associated indexes.' },
    REPAIR: { supported: true, description: 'Repairs a corrupted MyISAM/Aria table (limited support for InnoDB).' },
    VACUUM: { supported: false, description: 'Not supported in MySQL. Use OPTIMIZE TABLE instead.', hint: 'Use OPTIMIZE TABLE instead' },
  },
  postgres: {
    ANALYZE: { supported: true, description: 'Collects statistics about contents of table for query planner.' },
    CHECK: { supported: false, description: 'PostgreSQL does not provide a CHECK TABLE command.', hint: 'Not supported in PostgreSQL' },
    OPTIMIZE: { supported: false, description: 'PostgreSQL does not use OPTIMIZE TABLE. Use VACUUM instead.', hint: 'Use VACUUM instead' },
    REPAIR: { supported: false, description: 'Not supported. PostgreSQL uses WAL crash recovery.', hint: 'Not supported in PostgreSQL' },
    VACUUM: { supported: true, description: 'Reclaims storage occupied by dead tuples.' },
  },
  sqlite: {
    ANALYZE: { supported: true, description: 'Gathers statistics about tables and indexes (PRAGMA analyze).' },
    CHECK: { supported: true, description: 'Performs integrity checks on table pages (PRAGMA quick_check).' },
    OPTIMIZE: { supported: true, description: 'Runs internal query planner optimization (PRAGMA optimize).' },
    REPAIR: { supported: false, description: 'SQLite does not support REPAIR TABLE.', hint: 'Not supported in SQLite' },
    VACUUM: { supported: true, description: 'Rebuilds the database file to reclaim unused space.' },
  },
  mongodb: {
    ANALYZE: { supported: true, description: 'Collects collection and index statistics (collStats).' },
    CHECK: { supported: true, description: 'Validates collection structure and indexes (validate).' },
    OPTIMIZE: { supported: true, description: 'Compacts collection storage and rebuilds indexes (compact).' },
    REPAIR: { supported: false, description: 'Collection-level repair is not standard in MongoDB.', hint: 'Use repairDatabase on server' },
    VACUUM: { supported: false, description: 'MongoDB uses compact command instead of VACUUM.', hint: 'Use OPTIMIZE (compact)' },
  },
};
