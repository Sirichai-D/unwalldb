// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';
import {
  sanitizeOrValidateDbName,
  validateWindowsSqliteFilename,
  validateMySQLCharsetCollation,
  validateConnectionLimit,
} from '../../fixtures/database-fixtures';

describe('Tier 2: Database DDL Boundary & Corner Cases', () => {
  let mockApi: UnwalldbApi;

  beforeEach(() => {
    mockApi = createElectronMock();
  });

  // =========================================================================
  // Area 1: SQL Injection Sanitization in Database Names
  // =========================================================================
  describe('SQL Injection Prevention in Identifiers', () => {

    it('2.3.1 should reject database names with SQL statement termination (; DROP TABLE...)', () => {
      const maliciousName = 'testdb; DROP TABLE users;--';
      const result = sanitizeOrValidateDbName(maliciousName);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('illegal or malicious characters');
    });

    it('2.3.2 should reject backtick escapes attempted in MySQL database name', () => {
      const maliciousName = 'test`db`--';
      const result = sanitizeOrValidateDbName(maliciousName);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('illegal or malicious characters');
    });

    it('2.3.3 should reject SQL block comment injections (/* comment */)', () => {
      const maliciousName = 'db/*inject*/name';
      const result = sanitizeOrValidateDbName(maliciousName);
      expect(result.isValid).toBe(false);
    });

    it('2.3.4 should properly quote and escape valid special characters in PostgreSQL', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', {
        name: 'crm_staging-2026$test',
      });

      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "crm_staging-2026$test";');
    });
  });

  // =========================================================================
  // Area 2: Illegal Windows Filesystem Characters for SQLite Files
  // =========================================================================
  describe('Windows Illegal Filenames for SQLite', () => {
    it('2.3.5 should reject Windows reserved device names (CON.db, AUX.db, PRN.db, NUL.db)', () => {
      expect(validateWindowsSqliteFilename('con.db').isValid).toBe(false);
      expect(validateWindowsSqliteFilename('aux.sqlite').isValid).toBe(false);
      expect(validateWindowsSqliteFilename('prn.db').isValid).toBe(false);
      expect(validateWindowsSqliteFilename('nul.db').isValid).toBe(false);
    });

    it('2.3.6 should reject filenames containing colons, question marks, or asterisks', () => {
      expect(validateWindowsSqliteFilename('bad:name.db').isValid).toBe(false);
      expect(validateWindowsSqliteFilename('query?.sqlite').isValid).toBe(false);
      expect(validateWindowsSqliteFilename('wildcard*.db').isValid).toBe(false);
    });

    it('2.3.7 should accept valid Windows absolute and relative database paths', () => {
      expect(validateWindowsSqliteFilename('C:/unwalldb/data/production.db').isValid).toBe(true);
      expect(validateWindowsSqliteFilename('local_cache.sqlite3').isValid).toBe(true);
    });
  });

  // =========================================================================
  // Area 3: Charset and Collation Incompatibility in MySQL
  // =========================================================================
  describe('Charset / Collation Compatibility Matrix', () => {
    it('2.3.8 should reject incompatible pairing of tis620 charset with utf8mb4_unicode_ci collation', async () => {
      const matrix = await mockApi.database.getCharsetCollations('mysql');
      const result = validateMySQLCharsetCollation('tis620', 'utf8mb4_unicode_ci', matrix);

      expect(result.isValid).toBe(false);
      expect(result.error).toContain('Collation \'utf8mb4_unicode_ci\' is not valid for charset \'tis620\'');
    });

    it('2.3.9 should reject incompatible pairing of latin1 charset with utf8mb4_0900_ai_ci collation', async () => {
      const matrix = await mockApi.database.getCharsetCollations('mysql');
      const result = validateMySQLCharsetCollation('latin1', 'utf8mb4_0900_ai_ci', matrix);

      expect(result.isValid).toBe(false);
    });

    it('2.3.10 should accept compatible pairings (utf8mb4 + utf8mb4_0900_ai_ci, tis620 + tis620_thai_ci)', async () => {
      const matrix = await mockApi.database.getCharsetCollations('mysql');
      expect(validateMySQLCharsetCollation('utf8mb4', 'utf8mb4_0900_ai_ci', matrix).isValid).toBe(true);
      expect(validateMySQLCharsetCollation('tis620', 'tis620_thai_ci', matrix).isValid).toBe(true);
    });
  });

  // =========================================================================
  // Area 4: PostgreSQL Connection Limit Boundaries
  // =========================================================================
  describe('PostgreSQL Connection Limit Boundaries', () => {
    it('2.3.11 should reject connection limit <= 0 other than -1', () => {
      expect(validateConnectionLimit(0).isValid).toBe(false);
      expect(validateConnectionLimit(-5).isValid).toBe(false);
    });

    it('2.3.12 should reject non-integer fractional connection limits', () => {
      expect(validateConnectionLimit(10.5).isValid).toBe(false);
    });

    it('2.3.13 should accept -1 (unlimited) and positive integers', () => {
      expect(validateConnectionLimit(-1).isValid).toBe(true);
      expect(validateConnectionLimit(100).isValid).toBe(true);
    });
  });

  // =========================================================================
  // Area 5: SQL Reserved Keywords as Database Names
  // =========================================================================
  describe('SQL Reserved Keywords Quoting', () => {
    it('2.3.14 should safely quote reserved keyword "SELECT" with backticks in MySQL', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mysql', { name: 'SELECT' });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE `SELECT`;');
    });

    it('2.3.15 should safely quote reserved keyword "DATABASE" with double quotes in PostgreSQL', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', { name: 'DATABASE' });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "DATABASE";');
    });

    it('2.3.16 should safely quote reserved keywords "ORDER" and "GROUP" in SQLite ATTACH statement', async () => {
      const ddl = await mockApi.database.generateCreateDDL('sqlite', {
        name: 'ORDER',
        filePath: 'C:/data/order.db',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('ATTACH DATABASE \'C:/data/order.db\' AS "ORDER";');
    });
  });
});
