import type { DatabaseDialect } from '../types/connection';
import type { TableSchema, DDLDiffResult } from '../types/designer';
import { generateMySQLCreate, generateMySQLAlter, formatMySQLColumn } from './mysql-table-ddl';
import { generatePostgresCreate, generatePostgresAlter, formatPostgresColumn } from './postgres-table-ddl';
import { generateSQLiteCreate, generateSQLiteAlter, formatSQLiteColumn } from './sqlite-table-ddl';
import { generateMongoCreate, generateMongoAlter } from './mongo-table-ddl';

export {
  generateMySQLCreate,
  generateMySQLAlter,
  formatMySQLColumn,
  generatePostgresCreate,
  generatePostgresAlter,
  formatPostgresColumn,
  generateSQLiteCreate,
  generateSQLiteAlter,
  formatSQLiteColumn,
  generateMongoCreate,
  generateMongoAlter,
};

export function generateTableDDLDiff(
  dialect: DatabaseDialect,
  original: TableSchema | null,
  current: TableSchema
): DDLDiffResult {
  if (!current || !current.tableName) {
    return {
      sql: '',
      statements: [],
      isComplexAlter: false,
    };
  }

  switch (dialect) {
    case 'mysql':
      return original ? generateMySQLAlter(original, current) : generateMySQLCreate(current);
    case 'postgres':
      return original ? generatePostgresAlter(original, current) : generatePostgresCreate(current);
    case 'sqlite':
      return original ? generateSQLiteAlter(original, current) : generateSQLiteCreate(current);
    case 'mongodb':
      return original ? generateMongoAlter(original, current) : generateMongoCreate(current);
    default:
      return original ? generateSQLiteAlter(original, current) : generateSQLiteCreate(current);
  }
}
