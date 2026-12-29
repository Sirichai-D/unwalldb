/**
 * Standard Charset and Collation Compatibility Catalog & Helpers
 * Supports MySQL, PostgreSQL, SQLite, and MongoDB.
 */
import type { DatabaseDialect } from '../types/database';

export const MYSQL_CHARSETS_AND_COLLATIONS: Record<string, string[]> = {
  utf8mb4: [
    'utf8mb4_0900_ai_ci',
    'utf8mb4_unicode_ci',
    'utf8mb4_general_ci',
    'utf8mb4_bin',
    'utf8mb4_0900_bin',
    'utf8mb4_thai_520_w2',
  ],
  utf8: [
    'utf8_general_ci',
    'utf8_unicode_ci',
    'utf8_bin',
  ],
  utf8mb3: [
    'utf8mb3_general_ci',
    'utf8mb3_unicode_ci',
    'utf8mb3_bin',
  ],
  latin1: [
    'latin1_swedish_ci',
    'latin1_general_ci',
    'latin1_bin',
    'latin1_german1_ci',
  ],
  tis620: [
    'tis620_thai_ci',
    'tis620_bin',
  ],
  ascii: [
    'ascii_general_ci',
    'ascii_bin',
  ],
  gbk: [
    'gbk_chinese_ci',
    'gbk_bin',
  ],
  big5: [
    'big5_chinese_ci',
    'big5_bin',
  ],
  binary: [
    'binary',
  ],
};

export const POSTGRES_ENCODINGS_AND_COLLATIONS: Record<string, string[]> = {
  UTF8: [
    'en_US.UTF-8',
    'th_TH.UTF-8',
    'C.UTF-8',
    'POSIX',
    'und-x-icu',
  ],
  LATIN1: [
    'en_US.ISO-8859-1',
    'POSIX',
    'C',
  ],
  WIN1252: [
    'en_US.WIN1252',
    'POSIX',
    'C',
  ],
  TIS620: [
    'th_TH.TIS620',
    'POSIX',
    'C',
  ],
  SQL_ASCII: [
    'POSIX',
    'C',
  ],
};

export const SQLITE_COLLATIONS: Record<string, string[]> = {
  BINARY: ['BINARY'],
  NOCASE: ['NOCASE'],
  RTRIM: ['RTRIM'],
};

export const MONGODB_COLLATIONS: Record<string, string[]> = {
  simple: ['simple'],
  en: ['en', 'en_US'],
  th: ['th'],
};

export const DEFAULT_CHARSETS: Record<DatabaseDialect, string> = {
  mysql: 'utf8mb4',
  postgres: 'UTF8',
  sqlite: 'BINARY',
  mongodb: 'simple',
};

export const DEFAULT_COLLATIONS: Record<DatabaseDialect, Record<string, string>> = {
  mysql: {
    utf8mb4: 'utf8mb4_0900_ai_ci',
    utf8: 'utf8_general_ci',
    utf8mb3: 'utf8mb3_general_ci',
    latin1: 'latin1_swedish_ci',
    tis620: 'tis620_thai_ci',
    ascii: 'ascii_general_ci',
    gbk: 'gbk_chinese_ci',
    big5: 'big5_chinese_ci',
    binary: 'binary',
  },
  postgres: {
    UTF8: 'en_US.UTF-8',
    LATIN1: 'en_US.ISO-8859-1',
    WIN1252: 'en_US.WIN1252',
    TIS620: 'th_TH.TIS620',
    SQL_ASCII: 'POSIX',
  },
  sqlite: {
    BINARY: 'BINARY',
    NOCASE: 'NOCASE',
    RTRIM: 'RTRIM',
  },
  mongodb: {
    simple: 'simple',
  },
};

export const CHARSET_COLLATION_MATRIX: Record<DatabaseDialect, Record<string, string[]>> = {
  mysql: MYSQL_CHARSETS_AND_COLLATIONS,
  postgres: POSTGRES_ENCODINGS_AND_COLLATIONS,
  sqlite: SQLITE_COLLATIONS,
  mongodb: MONGODB_COLLATIONS,
};

export const DIALECT_CHARSET_COLLATIONS = CHARSET_COLLATION_MATRIX;

export function getAvailableCharsets(dialect: DatabaseDialect): string[] {
  const matrix = CHARSET_COLLATION_MATRIX[dialect];
  return matrix ? Object.keys(matrix) : [];
}

export function getCollationsForCharset(dialect: DatabaseDialect, charset: string): string[] {
  const matrix = CHARSET_COLLATION_MATRIX[dialect];
  if (!matrix) return [];
  return matrix[charset] || [];
}

export function getDefaultCollation(dialect: DatabaseDialect, charset: string): string | undefined {
  const defaults = DEFAULT_COLLATIONS[dialect];
  return defaults ? defaults[charset] : undefined;
}

export function isValidCharsetCollation(dialect: DatabaseDialect, charset: string, collation: string): boolean {
  const available = getCollationsForCharset(dialect, charset);
  return available.includes(collation);
}

export function getCharsetCollations(dialect: DatabaseDialect): Record<string, string[]> {
  return CHARSET_COLLATION_MATRIX[dialect] || {};
}
