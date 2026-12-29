import type { DatabaseDialect } from './connection';

export interface TableColumnDefinition {
  name: string;
  type: string;
  length?: number | string;
  decimals?: number;
  notNull: boolean;
  defaultValue?: string | null;
  primaryKey: boolean;
  /** Position in the primary key, from 1, as the server has it */
  primaryKeyOrder?: number;
  /** MySQL: only this much of the value is in the primary key */
  primaryKeyPrefix?: number;
  /** PostgreSQL: `defaultValue` is SQL as the server wrote it, not text to quote */
  defaultIsExpression?: boolean;
  autoIncrement?: boolean;
  comment?: string;
  enumValues?: string[];
  /** MySQL column attributes: read from the server so MODIFY does not silently drop them */
  unsigned?: boolean;
  zerofill?: boolean;
  onUpdate?: string;
  /** Computed by the server; the designer never rewrites it */
  generated?: boolean;
  /** MySQL: what a generated column computes, used to create it again */
  generationExpression?: string;
  generatedStored?: boolean;
  /** Only set when it differs from the table's collation */
  collation?: string;
  previousName?: string;
}

export interface TableIndexDefinition {
  name: string;
  type: 'PRIMARY' | 'UNIQUE' | 'NORMAL' | 'FULLTEXT' | 'SPATIAL';
  /** `expression`: `name` is SQL (an expression, or a column with its operator class), not a column name */
  columns: { name: string; order?: 'ASC' | 'DESC'; prefixLength?: number; nulls?: 'FIRST' | 'LAST'; expression?: boolean }[];
  method?: 'BTREE' | 'HASH' | 'GIN' | 'GIST';
  partialPredicate?: string;
  comment?: string;
}

export interface TableForeignKeyDefinition {
  name: string;
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  onDelete?: 'CASCADE' | 'SET NULL' | 'NO ACTION' | 'RESTRICT' | 'SET DEFAULT';
  onUpdate?: 'CASCADE' | 'SET NULL' | 'NO ACTION' | 'RESTRICT' | 'SET DEFAULT';
}

export interface TableSchema {
  database: string;
  tableName: string;
  columns: TableColumnDefinition[];
  indexes: TableIndexDefinition[];
  foreignKeys: TableForeignKeyDefinition[];
  comment?: string;
  engine?: string;
  charset?: string;
  collation?: string;
}

export interface DDLDiffResult {
  sql: string;
  statements: string[];
  isComplexAlter: boolean;
  warnings?: string[];
}

export interface DesignerApi {
  getTableSchema: (sessionId: string, database: string, table: string) => Promise<TableSchema>;
  generateDDLDiff: (
    dialect: DatabaseDialect,
    original: TableSchema | null,
    current: TableSchema
  ) => Promise<DDLDiffResult>;
  applySchemaDiff: (
    sessionId: string,
    ddlStatements: string[],
    database?: string
  ) => Promise<{ success: boolean; executedCount: number; error?: string }>;
}
