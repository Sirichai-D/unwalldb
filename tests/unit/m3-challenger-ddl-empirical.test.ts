// @vitest-environment node
/**
 * Milestone 3 Challenger Empirical Verification Suite
 * Adversarial and boundary challenge testing:
 * 1. SQL Injection Prevention in MySQL & PostgreSQL DDL Generators
 * 2. Charset & Collation Compatibility Validation across dialects
 * 3. SQLite Path & Windows DOS Device Reserved Names Validation
 * 4. PostgreSQL Connection Limits Validation (-1, positive ints, 0, negatives, floats, non-numbers)
 * 5. MongoDB Database & Collection Validation (reserved namespaces, illegal chars, capped specs)
 * 6. Secondary Parameter Boundary & Escape Stress Testing
 */

import { describe, it, expect } from 'vitest';
import {
  generateMySQLCreateDDL,
  generateMySQLDropDDL,
  validateMySQLIdentifier,
} from '../../src/main/services/database/ddl-generators/mysql-ddl';
import {
  generatePostgresCreateDDL,
  generatePostgresDropDDL,
  validatePostgresIdentifier,
} from '../../src/main/services/database/ddl-generators/postgres-ddl';
import {
  generateSQLiteCreateDDL,
  generateSQLiteDropDDL,
  validateSQLiteFilename,
} from '../../src/main/services/database/ddl-generators/sqlite-ddl';
import {
  generateMongoCreateDDL,
  validateMongoDatabaseName,
} from '../../src/main/services/database/ddl-generators/mongo-ddl';
import { translateDDLError } from '../../src/main/services/database/error-recovery';
import {
  isValidCharsetCollation,
  getDefaultCollation,
} from '../../src/shared/constants/charsets';

describe('Milestone 3 Challenger Empirical Verification Suite', () => {
  // =========================================================================
  // Dimension 1: SQL Injection Prevention in MySQL & PostgreSQL DDL Generators
  // =========================================================================
  describe('Dimension 1: SQL Injection Prevention in MySQL & PostgreSQL', () => {
    describe('MySQL Identifier Injection Defense', () => {
      const maliciousPayloads = [
        'app; DROP TABLE users;--',
        'app; TRUNCATE TABLE accounts; /*',
        'db\0injected',
        'db\r\ninjected',
        'app`name',
        '```',
        'db/**/comment',
        'db--comment',
        'db; SHOW TABLES;',
      ];

      maliciousPayloads.forEach((payload) => {
        it(`rejects malicious MySQL identifier: ${JSON.stringify(payload)}`, () => {
          const val = validateMySQLIdentifier(payload);
          expect(val.isValid).toBe(false);
          expect(val.error).toBeDefined();

          const ddl = generateMySQLCreateDDL({ name: payload });
          expect(ddl.isValid).toBe(false);
          expect(ddl.validationErrors).toBeDefined();
          expect(ddl.validationErrors!.length).toBeGreaterThan(0);
        });
      });

      it('safely escapes single quotes in MySQL database comments', () => {
        const ddl = generateMySQLCreateDDL({
          name: 'secure_db',
          comment: "Developer's \"special\" database -- with comments; and semicolons;",
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toContain("COMMENT = 'Developer''s \"special\" database -- with comments; and semicolons;'");
      });

      it('strictly accepts clean alpha-numeric and standard snake_case names', () => {
        const valids = ['crm_production', 'app_v2', 'unwalldb_2026', 'analytics'];
        valids.forEach((name) => {
          expect(validateMySQLIdentifier(name).isValid).toBe(true);
          const ddl = generateMySQLCreateDDL({ name });
          expect(ddl.isValid).toBe(true);
          expect(ddl.sql).toBe(`CREATE DATABASE \`${name}\`;`);
        });
      });
    });

    describe('PostgreSQL Identifier Injection Defense', () => {
      const maliciousPostgresPayloads = [
        'pg_db; DROP TABLE pg_shadow;--',
        'pg_db/*critical comment*/',
        'pg"injected',
        '"""',
        'crm\0zero',
        'crm\r\nline',
        'db; VACUUM FULL;',
        'db--admin',
      ];

      maliciousPostgresPayloads.forEach((payload) => {
        it(`rejects malicious PostgreSQL identifier: ${JSON.stringify(payload)}`, () => {
          const val = validatePostgresIdentifier(payload);
          expect(val.isValid).toBe(false);
          expect(val.error).toBeDefined();

          const ddl = generatePostgresCreateDDL({ name: payload });
          expect(ddl.isValid).toBe(false);
          expect(ddl.validationErrors).toBeDefined();
          expect(ddl.validationErrors!.length).toBeGreaterThan(0);
        });
      });

      it('safely escapes single quotes in PostgreSQL owner, encoding, and collation clauses', () => {
        const ddl = generatePostgresCreateDDL({
          name: 'safe_app',
          owner: "o'connor",
          encoding: "UTF'8",
          lcCollate: "en'US.UTF-8",
          lcCtype: "en'US.UTF-8",
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toContain("OWNER = 'o''connor'");
        expect(ddl.sql).toContain("ENCODING = 'UTF''8'");
        expect(ddl.sql).toContain("LC_COLLATE = 'en''US.UTF-8'");
        expect(ddl.sql).toContain("LC_CTYPE = 'en''US.UTF-8'");
      });
    });
  });

  // =========================================================================
  // Dimension 2: Charset & Collation Compatibility Validation
  // =========================================================================
  describe('Dimension 2: Charset & Collation Compatibility Matrix & Validation', () => {
    it('verifies valid MySQL charset and collation combinations', () => {
      // Thai language support
      const thaiResult = generateMySQLCreateDDL({
        name: 'thai_hr',
        charset: 'tis620',
        collation: 'tis620_thai_ci',
      });
      expect(thaiResult.isValid).toBe(true);
      expect(thaiResult.sql).toContain('CHARACTER SET tis620 COLLATE tis620_thai_ci');
      expect(isValidCharsetCollation('mysql', 'tis620', 'tis620_thai_ci')).toBe(true);

      // Modern utf8mb4 with Unicode 9.0 and Thai collation
      const utf8mb4Result = generateMySQLCreateDDL({
        name: 'modern_thai_db',
        charset: 'utf8mb4',
        collation: 'utf8mb4_0900_ai_ci',
      });
      expect(utf8mb4Result.isValid).toBe(true);
      expect(isValidCharsetCollation('mysql', 'utf8mb4', 'utf8mb4_0900_ai_ci')).toBe(true);
      expect(isValidCharsetCollation('mysql', 'utf8mb4', 'utf8mb4_thai_520_w2')).toBe(true);

      // Latin1 and ASCII
      expect(isValidCharsetCollation('mysql', 'latin1', 'latin1_swedish_ci')).toBe(true);
      expect(isValidCharsetCollation('mysql', 'ascii', 'ascii_general_ci')).toBe(true);
    });

    it('rejects incompatible MySQL charset and collation combinations', () => {
      // tis620 paired with utf8mb4 collation
      const incompatible1 = generateMySQLCreateDDL({
        name: 'bad_combo_1',
        charset: 'tis620',
        collation: 'utf8mb4_unicode_ci',
      });
      expect(incompatible1.isValid).toBe(false);
      expect(incompatible1.validationErrors?.[0]).toContain(
        "Collation 'utf8mb4_unicode_ci' is not valid for charset 'tis620'"
      );
      expect(isValidCharsetCollation('mysql', 'tis620', 'utf8mb4_unicode_ci')).toBe(false);

      // latin1 paired with tis620_thai_ci
      const incompatible2 = generateMySQLCreateDDL({
        name: 'bad_combo_2',
        charset: 'latin1',
        collation: 'tis620_thai_ci',
      });
      expect(incompatible2.isValid).toBe(false);
      expect(isValidCharsetCollation('mysql', 'latin1', 'tis620_thai_ci')).toBe(false);

      // utf8 paired with utf8mb4_0900_ai_ci
      const incompatible3 = generateMySQLCreateDDL({
        name: 'bad_combo_3',
        charset: 'utf8',
        collation: 'utf8mb4_0900_ai_ci',
      });
      expect(incompatible3.isValid).toBe(false);
      expect(isValidCharsetCollation('mysql', 'utf8', 'utf8mb4_0900_ai_ci')).toBe(false);
    });

    it('rejects unknown charsets when collation is checked', () => {
      const unknown = generateMySQLCreateDDL({
        name: 'unknown_cs',
        charset: 'fake_charset_xyz',
        collation: 'some_collation',
      });
      expect(unknown.isValid).toBe(false);
      expect(unknown.validationErrors?.[0]).toContain("Unknown charset: 'fake_charset_xyz'");
    });

    it('validates PostgreSQL encoding and collation helper catalog', () => {
      expect(isValidCharsetCollation('postgres', 'UTF8', 'th_TH.UTF-8')).toBe(true);
      expect(isValidCharsetCollation('postgres', 'UTF8', 'en_US.UTF-8')).toBe(true);
      expect(isValidCharsetCollation('postgres', 'TIS620', 'th_TH.TIS620')).toBe(true);
      expect(isValidCharsetCollation('postgres', 'TIS620', 'en_US.UTF-8')).toBe(false);
      expect(isValidCharsetCollation('postgres', 'LATIN1', 'th_TH.TIS620')).toBe(false);
    });

    it('verifies default collations for all dialects', () => {
      expect(getDefaultCollation('mysql', 'utf8mb4')).toBe('utf8mb4_0900_ai_ci');
      expect(getDefaultCollation('mysql', 'tis620')).toBe('tis620_thai_ci');
      expect(getDefaultCollation('postgres', 'UTF8')).toBe('en_US.UTF-8');
      expect(getDefaultCollation('postgres', 'TIS620')).toBe('th_TH.TIS620');
      expect(getDefaultCollation('sqlite', 'BINARY')).toBe('BINARY');
      expect(getDefaultCollation('mongodb', 'simple')).toBe('simple');
    });
  });

  // =========================================================================
  // Dimension 3: SQLite Path Validation & DOS Device Names
  // =========================================================================
  describe('Dimension 3: SQLite Path Validation & DOS Device Names', () => {
    describe('Windows DOS Device Reserved Names', () => {
      const dosReserved = [
        'CON', 'PRN', 'AUX', 'NUL',
        'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
        'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
      ];

      dosReserved.forEach((dev) => {
        it(`rejects DOS device reserved name: ${dev} in various formats`, () => {
          // Direct name with extension
          expect(validateSQLiteFilename(`${dev}.db`).isValid).toBe(false);
          // Lowercase
          expect(validateSQLiteFilename(`${dev.toLowerCase()}.sqlite`).isValid).toBe(false);
          // Without extension
          expect(validateSQLiteFilename(dev).isValid).toBe(false);
          // Nested path with backslashes
          expect(validateSQLiteFilename(`C:\\databases\\${dev}.sqlite3`).isValid).toBe(false);
          // Nested path with forward slashes
          expect(validateSQLiteFilename(`/tmp/databases/${dev.toLowerCase()}.db`).isValid).toBe(false);

          // Full DDL generator must mark invalid
          const ddl = generateSQLiteCreateDDL({
            name: 'test_db',
            filePath: `C:\\unwalldb\\${dev}.db`,
          });
          expect(ddl.isValid).toBe(false);
          expect(ddl.validationErrors?.[0]).toContain('reserved Windows device name');
        });
      });

      it('does NOT reject names that contain DOS names as substrings or extended numbers', () => {
        // COM10 is not a reserved DOS device (only COM1-9)
        expect(validateSQLiteFilename('COM10.db').isValid).toBe(true);
        expect(validateSQLiteFilename('LPT10.db').isValid).toBe(true);
        // Substrings
        expect(validateSQLiteFilename('CONCERT.db').isValid).toBe(true);
        expect(validateSQLiteFilename('AUXILIARY.sqlite').isValid).toBe(true);
        expect(validateSQLiteFilename('PRINTER_LOGS.db').isValid).toBe(true);
        expect(validateSQLiteFilename('NULLABLE_FIELDS.db').isValid).toBe(true);
      });
    });

    describe('Prohibited Windows Filename Characters', () => {
      const invalidCharPaths = [
        'data/db<bad>.sqlite',
        'data/db>bad.sqlite',
        'C:/data/bad:file.sqlite', // colon after drive
        'data/db"quote.sqlite',
        'data/db|pipe.sqlite',
        'data/db?question.sqlite',
        'data/db*star.sqlite',
      ];

      invalidCharPaths.forEach((path) => {
        it(`rejects prohibited Windows filesystem characters in: ${path}`, () => {
          const res = validateSQLiteFilename(path);
          expect(res.isValid).toBe(false);
          expect(res.error).toContain('characters prohibited on Windows');

          const ddl = generateSQLiteCreateDDL({ name: 'my_sqlite', filePath: path });
          expect(ddl.isValid).toBe(false);
        });
      });

      it('accepts valid Windows paths with standard drive letters and forward/backward slashes', () => {
        expect(validateSQLiteFilename('C:\\data\\valid.db').isValid).toBe(true);
        expect(validateSQLiteFilename('D:/storage/subfolder/store.sqlite3').isValid).toBe(true);
        expect(validateSQLiteFilename('E:\\a\\b\\c\\d.db').isValid).toBe(true);
        expect(validateSQLiteFilename('./relative/path.db').isValid).toBe(true);
        expect(validateSQLiteFilename('simple.db').isValid).toBe(true);
        expect(validateSQLiteFilename(':memory:').isValid).toBe(true);
      });
    });

    describe('Path Normalization in ATTACH Statements', () => {
      it('converts Windows backslashes to forward slashes in ATTACH statement', () => {
        const ddl = generateSQLiteCreateDDL({
          name: 'sales_archive',
          filePath: 'D:\\databases\\2026\\sales_archive.db',
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe("ATTACH DATABASE 'D:/databases/2026/sales_archive.db' AS \"sales_archive\";");
      });

      it('normalizes mixed slashes cleanly', () => {
        const ddl = generateSQLiteCreateDDL({
          name: 'mixed_path_db',
          filePath: 'C:\\databases/mixed\\nested/store.db',
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe("ATTACH DATABASE 'C:/databases/mixed/nested/store.db' AS \"mixed_path_db\";");
      });

      it('generates DETACH statement with double-quoted alias', () => {
        expect(generateSQLiteDropDDL('sales_archive')).toBe('DETACH DATABASE "sales_archive";');
      });
    });
  });

  // =========================================================================
  // Dimension 4: PostgreSQL Connection Limits Validation
  // =========================================================================
  describe('Dimension 4: PostgreSQL Connection Limits Validation', () => {
    it('accepts -1 for unlimited connection limit', () => {
      const ddl = generatePostgresCreateDDL({
        name: 'unlimited_db',
        connectionLimit: -1,
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toContain('CONNECTION LIMIT = -1');
    });

    it('accepts positive integers for connection limit', () => {
      [1, 10, 50, 100, 1000].forEach((limit) => {
        const ddl = generatePostgresCreateDDL({
          name: 'pool_db',
          connectionLimit: limit,
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toContain(`CONNECTION LIMIT = ${limit}`);
      });
    });

    it('rejects 0 as an invalid connection limit', () => {
      const ddl = generatePostgresCreateDDL({
        name: 'zero_db',
        connectionLimit: 0,
      });
      expect(ddl.isValid).toBe(false);
      expect(ddl.validationErrors).toBeDefined();
      expect(ddl.validationErrors?.[0]).toContain(
        'Connection limit must be a positive integer or -1 for unlimited'
      );
    });

    it('rejects negative integers other than -1', () => {
      [-2, -5, -10, -100].forEach((neg) => {
        const ddl = generatePostgresCreateDDL({
          name: 'neg_db',
          connectionLimit: neg,
        });
        expect(ddl.isValid).toBe(false);
        expect(ddl.validationErrors?.[0]).toContain(
          'Connection limit must be a positive integer or -1 for unlimited'
        );
      });
    });

    it('rejects fractional numbers (floats)', () => {
      [10.5, 0.5, 99.99, -1.5, 3.14159].forEach((fractional) => {
        const ddl = generatePostgresCreateDDL({
          name: 'float_db',
          connectionLimit: fractional,
        });
        expect(ddl.isValid).toBe(false);
        expect(ddl.validationErrors).toBeDefined();
        // Fractional numbers should fail integer check or positive check
        const hasIntegerOrPositiveError = ddl.validationErrors!.some(
          (err) => err.includes('integer') || err.includes('positive')
        );
        expect(hasIntegerOrPositiveError).toBe(true);
      });
    });

    it('rejects non-integer edge values like NaN and Infinity', () => {
      const ddlNan = generatePostgresCreateDDL({
        name: 'nan_db',
        connectionLimit: NaN,
      });
      expect(ddlNan.isValid).toBe(false);

      const ddlInf = generatePostgresCreateDDL({
        name: 'inf_db',
        connectionLimit: Infinity,
      });
      expect(ddlInf.isValid).toBe(false);
    });
  });

  // =========================================================================
  // Dimension 5: MongoDB Database & Collection Validation
  // =========================================================================
  describe('Dimension 5: MongoDB Database & Collection Validation', () => {
    describe('Reserved MongoDB Namespaces', () => {
      const reservedNames = ['admin', 'config', 'local'];

      reservedNames.forEach((reserved) => {
        it(`rejects reserved MongoDB namespace in exact and mixed casing: ${reserved}`, () => {
          expect(validateMongoDatabaseName(reserved).isValid).toBe(false);
          expect(validateMongoDatabaseName(reserved.toUpperCase()).isValid).toBe(false);
          expect(validateMongoDatabaseName(reserved.charAt(0).toUpperCase() + reserved.slice(1)).isValid).toBe(false);

          const ddl = generateMongoCreateDDL({ name: reserved });
          expect(ddl.isValid).toBe(false);
          expect(ddl.validationErrors?.[0]).toContain('reserved MongoDB database name');
        });
      });

      it('accepts database names that contain reserved words as prefixes or substrings', () => {
        expect(validateMongoDatabaseName('admin_portal').isValid).toBe(true);
        expect(validateMongoDatabaseName('app_configuration').isValid).toBe(true);
        expect(validateMongoDatabaseName('localization_data').isValid).toBe(true);
      });
    });

    describe('Prohibited Characters in MongoDB Database Names', () => {
      const prohibitedNames = [
        'db with spaces',
        'db\twith\ttab',
        'db\nwith\nnewline',
        'db.with.dot',
        'db$with$dollar',
        'db/with/slash',
        'db\\with\\backslash',
        'db\0with\0null',
      ];

      prohibitedNames.forEach((name) => {
        it(`rejects prohibited character in MongoDB database name: ${JSON.stringify(name)}`, () => {
          const val = validateMongoDatabaseName(name);
          expect(val.isValid).toBe(false);
          expect(val.error).toContain('cannot contain spaces, dots, slashes, or dollar signs');

          const ddl = generateMongoCreateDDL({ name });
          expect(ddl.isValid).toBe(false);
        });
      });
    });

    describe('Initial Collection & Capped Options', () => {
      it('generates standard use and createCollection with default collection name', () => {
        const ddl = generateMongoCreateDDL({ name: 'analytics_db' });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe('use analytics_db;\ndb.createCollection("default_collection");');
      });

      it('generates use and createCollection with custom initial collection', () => {
        const ddl = generateMongoCreateDDL({
          name: 'telemetry_store',
          initialCollection: 'device_events',
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe('use telemetry_store;\ndb.createCollection("device_events");');
      });

      it('rejects initial collections with dollar signs or system prefix', () => {
        expect(
          generateMongoCreateDDL({ name: 'store', initialCollection: 'system.indexes' }).isValid
        ).toBe(false);
        expect(
          generateMongoCreateDDL({ name: 'store', initialCollection: 'users$temp' }).isValid
        ).toBe(false);
      });

      it('generates capped collection options with both size and max documents', () => {
        const ddl = generateMongoCreateDDL({
          name: 'log_drain',
          initialCollection: 'syslog',
          isCapped: true,
          maxSizeBytes: 52428800, // 50MB
          maxDocuments: 100000,
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe(
          'use log_drain;\ndb.createCollection("syslog", { capped: true, size: 52428800, max: 100000 });'
        );
      });

      it('generates capped collection options with size only', () => {
        const ddl = generateMongoCreateDDL({
          name: 'metrics_ring',
          initialCollection: 'cpu_usage',
          isCapped: true,
          maxSizeBytes: 1048576, // 1MB
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe(
          'use metrics_ring;\ndb.createCollection("cpu_usage", { capped: true, size: 1048576 });'
        );
      });

      it('does NOT include capped options when isCapped is false or omitted', () => {
        const ddl = generateMongoCreateDDL({
          name: 'standard_store',
          initialCollection: 'orders',
          isCapped: false,
          maxSizeBytes: 1048576,
        });
        expect(ddl.isValid).toBe(true);
        expect(ddl.sql).toBe('use standard_store;\ndb.createCollection("orders");');
      });
    });
  });

  // =========================================================================
  // Dimension 6: Adversarial Boundary Stress & Injection Escapes (Empirical Findings)
  // =========================================================================
  describe('Dimension 6: Adversarial Boundary Stress & Injection Escapes', () => {
    it('documents secondary injection vector: unvalidated charset when collation is omitted in MySQL DDL', () => {
      // If charset contains injection and collation is undefined:
      const result = generateMySQLCreateDDL({
        name: 'valid_name',
        charset: 'utf8mb4; DROP TABLE users;--',
      });
      // Tier 5 hardening rejects unvalidated / malicious charsets:
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
    });

    it('documents secondary injection vector: template and tablespace raw interpolation in PostgreSQL DDL', () => {
      const resultTemplate = generatePostgresCreateDDL({
        name: 'valid_pg',
        template: 'template1; DROP TABLE users;--',
      });
      expect(resultTemplate.isValid).toBe(false);
      expect(resultTemplate.validationErrors).toBeDefined();

      const resultTablespace = generatePostgresCreateDDL({
        name: 'valid_pg',
        tablespace: 'fast; DROP TABLE users;--',
      });
      expect(resultTablespace.isValid).toBe(false);
      expect(resultTablespace.validationErrors).toBeDefined();
    });

    it('documents secondary injection vector: SQLite unescaped alias and single-quoted path', () => {
      const resultName = generateSQLiteCreateDDL({
        name: 'my_db"; DROP TABLE sensitive; --',
        filePath: 'C:/valid/path.db',
      });
      expect(resultName.isValid).toBe(false);
      expect(resultName.validationErrors).toBeDefined();

      const resultFilePath = generateSQLiteCreateDDL({
        name: 'valid_name',
        filePath: "C:/data/evil'; DROP TABLE sensitive; --.db",
      });
      expect(resultFilePath.sql).toContain("ATTACH DATABASE 'C:/data/evil''; DROP TABLE sensitive; --.db'");
    });

    it('documents secondary injection vector: MongoDB initialCollection quotation escape', () => {
      const resultCol = generateMongoCreateDDL({
        name: 'valid_db',
        initialCollection: 'col"); db.dropDatabase(); //',
      });
      expect(resultCol.isValid).toBe(false);
      expect(resultCol.validationErrors).toBeDefined();
    });
  });

  // =========================================================================
  // Dimension 7: Engine Error Recovery & Drop Database Safeguards
  // =========================================================================
  describe('Dimension 7: Engine Error Recovery & Drop Database Safeguards', () => {
    it('translates MySQL 1007 (duplicate database) into actionable guidance', () => {
      const translated = translateDDLError({ code: 1007 }, 'mysql', 'shop_db');
      expect(translated.errorCode).toBe(1007);
      expect(translated.isRecoverable).toBe(true);
      expect(translated.userMessage).toContain("Database 'shop_db' already exists on MySQL server");
      expect(translated.suggestedAction).toContain('specify a different database name');
    });

    it('translates MySQL 1008 (database does not exist for drop) with refresh advice', () => {
      const translated = translateDDLError({ code: 1008 }, 'mysql', 'ghost_db');
      expect(translated.errorCode).toBe(1008);
      expect(translated.isRecoverable).toBe(false);
      expect(translated.userMessage).toContain("Cannot drop database 'ghost_db'");
      expect(translated.suggestedAction).toContain('Refresh the connection catalog');
    });

    it('translates PostgreSQL 42P04 (duplicate database) with cluster-wide uniqueness explanation', () => {
      const translated = translateDDLError({ code: '42P04' }, 'postgres', 'shared_db');
      expect(translated.errorCode).toBe('42P04');
      expect(translated.isRecoverable).toBe(true);
      expect(translated.userMessage).toContain("Database 'shared_db' already exists in PostgreSQL cluster");
      expect(translated.suggestedAction).toContain('cluster-wide unique');
    });

    it('translates PostgreSQL 55006 (active connections) recommending tab closure or Force Drop', () => {
      const translated = translateDDLError({ code: '55006' }, 'postgres', 'busy_db');
      expect(translated.errorCode).toBe('55006');
      expect(translated.isRecoverable).toBe(true);
      expect(translated.userMessage).toContain('actively being accessed by other users');
      expect(translated.suggestedAction).toContain('Force Drop');
    });

    it('translates protected system database drop errors', () => {
      const translated = translateDDLError(
        { code: 'PROTECTED_SYSTEM_DATABASE' },
        'mongodb',
        'admin'
      );
      expect(translated.errorCode).toBe('PROTECTED_SYSTEM_DATABASE');
      expect(translated.isRecoverable).toBe(false);
      expect(translated.userMessage).toContain("Cannot drop protected system database 'admin'");
    });

    it('generates PostgreSQL drop statements with and without WITH (FORCE)', () => {
      expect(generatePostgresDropDDL('analytics', false)).toBe('DROP DATABASE "analytics";');
      expect(generatePostgresDropDDL('analytics', true)).toBe('DROP DATABASE "analytics" WITH (FORCE);');
    });

    it('generates MySQL and SQLite drop/detach statements', () => {
      expect(generateMySQLDropDDL('app_prod')).toBe('DROP DATABASE `app_prod`;');
      expect(generateSQLiteDropDDL('temp_store')).toBe('DETACH DATABASE "temp_store";');
    });
  });
});


