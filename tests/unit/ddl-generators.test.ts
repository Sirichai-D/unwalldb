// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { formatMySQLColumn, generateMySQLCreate } from '../../src/shared/ddl/mysql-table-ddl';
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

describe('Unit: DDL Generators Suite', () => {
  // =========================================================================
  // 1. MySQL DDL Generator
  // =========================================================================
  describe('MySQL DDL Generator', () => {
    it('generates standard CREATE DATABASE statement with backtick quoting', () => {
      const result = generateMySQLCreateDDL({ name: 'app_production' });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('CREATE DATABASE `app_production`;');
      expect(result.dialect).toBe('mysql');
    });

    it('generates CREATE DATABASE with CHARACTER SET and COLLATE', () => {
      const result = generateMySQLCreateDDL({
        name: 'app_utf8mb4',
        charset: 'utf8mb4',
        collation: 'utf8mb4_0900_ai_ci',
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe(
        'CREATE DATABASE `app_utf8mb4` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;'
      );
    });

    it('supports Thai language charset tis620 and collation tis620_thai_ci', () => {
      const result = generateMySQLCreateDDL({
        name: 'thai_legacy_system',
        charset: 'tis620',
        collation: 'tis620_thai_ci',
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe(
        'CREATE DATABASE `thai_legacy_system` CHARACTER SET tis620 COLLATE tis620_thai_ci;'
      );
    });

    it('detects incompatible charset and collation combinations', () => {
      const result = generateMySQLCreateDDL({
        name: 'incompatible_db',
        charset: 'tis620',
        collation: 'utf8mb4_unicode_ci',
      });
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
      expect(result.validationErrors?.[0]).toContain("Collation 'utf8mb4_unicode_ci' is not valid for charset 'tis620'");
    });

    it('supports DEFAULT ENCRYPTION and escaped COMMENTS', () => {
      const result = generateMySQLCreateDDL({
        name: 'secure_tenant',
        encryption: 'Y',
        comment: "Tenant's private data",
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe(
        "CREATE DATABASE `secure_tenant` ENCRYPTION = 'Y' COMMENT = 'Tenant''s private data';"
      );
    });

    it('validates identifier against SQL injection attacks', () => {
      expect(validateMySQLIdentifier('test; DROP TABLE users;--').isValid).toBe(false);
      expect(validateMySQLIdentifier('db/*comment*/name').isValid).toBe(false);
      expect(validateMySQLIdentifier('test`name').isValid).toBe(false);
      expect(validateMySQLIdentifier('').isValid).toBe(false);
      expect(validateMySQLIdentifier('   ').isValid).toBe(false);
    });

    it('generates DROP DATABASE statement', () => {
      expect(generateMySQLDropDDL('my_test_db')).toBe('DROP DATABASE `my_test_db`;');
    });
  });

  // =========================================================================
  // 2. PostgreSQL DDL Generator
  // =========================================================================
  describe('PostgreSQL DDL Generator', () => {
    it('generates standard CREATE DATABASE with double-quoted identifier', () => {
      const result = generatePostgresCreateDDL({ name: 'analytics_db' });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('CREATE DATABASE "analytics_db";');
      expect(result.dialect).toBe('postgres');
    });

    it('generates CREATE DATABASE with OWNER, ENCODING, TEMPLATE, TABLESPACE', () => {
      const result = generatePostgresCreateDDL({
        name: 'tenant_db',
        owner: 'dba_role',
        encoding: 'UTF8',
        template: 'template1',
        tablespace: 'fast_nvme',
        lcCollate: 'en_US.UTF-8',
        connectionLimit: 100,
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe(
        'CREATE DATABASE "tenant_db" WITH OWNER = \'dba_role\' ENCODING = \'UTF8\' TEMPLATE = template1 TABLESPACE = fast_nvme LC_COLLATE = \'en_US.UTF-8\' CONNECTION LIMIT = 100;'
      );
    });

    it('supports connectionLimit of -1 for unlimited connections', () => {
      const result = generatePostgresCreateDDL({
        name: 'unlimited_pool',
        connectionLimit: -1,
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('CREATE DATABASE "unlimited_pool" WITH CONNECTION LIMIT = -1;');
    });

    it('rejects invalid connectionLimit values (0, negative other than -1, floats)', () => {
      const resZero = generatePostgresCreateDDL({ name: 'zero_db', connectionLimit: 0 });
      expect(resZero.isValid).toBe(false);
      expect(resZero.validationErrors?.[0]).toContain('Connection limit must be a positive integer or -1 for unlimited');

      const resNeg = generatePostgresCreateDDL({ name: 'neg_db', connectionLimit: -5 });
      expect(resNeg.isValid).toBe(false);

      const resFloat = generatePostgresCreateDDL({ name: 'float_db', connectionLimit: 10.5 });
      expect(resFloat.isValid).toBe(false);
      expect(resFloat.validationErrors?.[0]).toContain('Connection limit must be an integer');
    });

    it('quotes valid special characters in PostgreSQL identifier', () => {
      const result = generatePostgresCreateDDL({ name: 'crm_staging-2026$test' });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('CREATE DATABASE "crm_staging-2026$test";');
    });

    it('rejects identifiers with malicious SQL injection or double quotes', () => {
      expect(validatePostgresIdentifier('db; DROP TABLE schema;--').isValid).toBe(false);
      expect(validatePostgresIdentifier('db"name').isValid).toBe(false);
      expect(validatePostgresIdentifier('/*inject*/db').isValid).toBe(false);
    });

    it('generates standard and force DROP DATABASE statements', () => {
      expect(generatePostgresDropDDL('crm_db')).toBe('DROP DATABASE "crm_db";');
      expect(generatePostgresDropDDL('crm_db', true)).toBe('DROP DATABASE "crm_db" WITH (FORCE);');
    });
  });

  // =========================================================================
  // 3. SQLite DDL Generator
  // =========================================================================
  describe('SQLite DDL Generator', () => {
    it('generates ATTACH DATABASE statement with normalized path and alias', () => {
      const result = generateSQLiteCreateDDL({
        name: 'accounting',
        filePath: 'C:\\unwalldb\\data\\accounting.db',
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe("ATTACH DATABASE 'C:/unwalldb/data/accounting.db' AS \"accounting\";");
      expect(result.dialect).toBe('sqlite');
    });

    it('normalizes Windows backslashes to forward slashes', () => {
      const result = generateSQLiteCreateDDL({
        name: 'local_db',
        filePath: 'D:\\databases\\nested\\store.sqlite3',
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe("ATTACH DATABASE 'D:/databases/nested/store.sqlite3' AS \"local_db\";");
    });

    it('rejects Windows reserved device filenames', () => {
      expect(validateSQLiteFilename('con.db').isValid).toBe(false);
      expect(validateSQLiteFilename('PRN.sqlite').isValid).toBe(false);
      expect(validateSQLiteFilename('aux.db').isValid).toBe(false);
      expect(validateSQLiteFilename('NUL.db').isValid).toBe(false);
      expect(validateSQLiteFilename('C:/temp/com1.db').isValid).toBe(false);
      expect(validateSQLiteFilename('D:\\files\\lpt2.db').isValid).toBe(false);
    });

    it('rejects Windows prohibited filesystem characters in path', () => {
      expect(validateSQLiteFilename('test<bad>.db').isValid).toBe(false);
      expect(validateSQLiteFilename('bad:name.db').isValid).toBe(false);
      expect(validateSQLiteFilename('query?.db').isValid).toBe(false);
      expect(validateSQLiteFilename('wildcard*.db').isValid).toBe(false);
      expect(validateSQLiteFilename('pipe|file.db').isValid).toBe(false);
    });

    it('accepts valid absolute and relative database paths', () => {
      expect(validateSQLiteFilename('C:/databases/app.db').isValid).toBe(true);
      expect(validateSQLiteFilename('app.db').isValid).toBe(true);
      expect(validateSQLiteFilename(':memory:').isValid).toBe(true);
    });

    it('generates DETACH DATABASE statement', () => {
      expect(generateSQLiteDropDDL('secondary_db')).toBe('DETACH DATABASE "secondary_db";');
    });
  });

  // =========================================================================
  // 4. MongoDB DDL Generator
  // =========================================================================
  describe('MongoDB DDL Generator', () => {
    it('generates use database and createCollection statements', () => {
      const result = generateMongoCreateDDL({
        name: 'audit_logs',
        initialCollection: 'events',
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('use audit_logs;\ndb.createCollection("events");');
      expect(result.dialect).toBe('mongodb');
    });

    it('defaults initial collection name to default_collection if omitted', () => {
      const result = generateMongoCreateDDL({ name: 'metrics_db' });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe('use metrics_db;\ndb.createCollection("default_collection");');
    });

    it('generates capped collection options (capped: true, size, max)', () => {
      const result = generateMongoCreateDDL({
        name: 'capped_store',
        initialCollection: 'traffic',
        isCapped: true,
        maxSizeBytes: 10485760, // 10MB
        maxDocuments: 50000,
      });
      expect(result.isValid).toBe(true);
      expect(result.sql).toBe(
        'use capped_store;\ndb.createCollection("traffic", { capped: true, size: 10485760, max: 50000 });'
      );
    });

    it('rejects reserved MongoDB system database names', () => {
      expect(validateMongoDatabaseName('admin').isValid).toBe(false);
      expect(validateMongoDatabaseName('config').isValid).toBe(false);
      expect(validateMongoDatabaseName('local').isValid).toBe(false);
      expect(validateMongoDatabaseName('ADMIN').isValid).toBe(false);
    });

    it('rejects illegal characters in MongoDB database name', () => {
      expect(validateMongoDatabaseName('db with spaces').isValid).toBe(false);
      expect(validateMongoDatabaseName('db.dotted').isValid).toBe(false);
      expect(validateMongoDatabaseName('db/slash').isValid).toBe(false);
      expect(validateMongoDatabaseName('db$dollar').isValid).toBe(false);
    });

    it('rejects invalid collection names (system prefix or dollar signs)', () => {
      const resultSystem = generateMongoCreateDDL({
        name: 'valid_db',
        initialCollection: 'system.users',
      });
      expect(resultSystem.isValid).toBe(false);

      const resultDollar = generateMongoCreateDDL({
        name: 'valid_db',
        initialCollection: 'col$invalid',
      });
      expect(resultDollar.isValid).toBe(false);
    });
  });

  describe('MySQL Row Size Overflow Protection & ENUM Preservation', () => {
    it('keeps all VARCHAR(4000) columns intact for utf8mb3 tables under 65500 bytes and promotes only when utf8mb4 exceeds 65500 bytes', () => {
      // 5 * 4000 + 1125 = 21,125 chars -> ~63,465 bytes in utf8mb3 (<= 65500), ~84,500 bytes in utf8mb4 (> 65500)
      const wideCols = [
        ...Array.from({ length: 5 }, (_, i) => ({
          name: `col_${i}`,
          type: 'VARCHAR',
          length: 4000,
          notNull: false,
          primaryKey: false,
          defaultValue: '',
        })),
        {
          name: 'col_extra',
          type: 'VARCHAR',
          length: 1125,
          notNull: false,
          primaryKey: false,
          defaultValue: '',
        },
      ];

      const baseSchema = {
        database: 'test_db',
        tableName: 'wide_table_234',
        columns: [
          {
            name: 'id',
            type: 'VARCHAR',
            length: 64,
            notNull: true,
            primaryKey: true,
          },
          ...wideCols,
        ],
        indexes: [
          {
            name: 'idx_col_0',
            type: 'NORMAL' as const,
            columns: [{ name: 'col_0', order: 'ASC' as const }],
          },
        ],
        foreignKeys: [],
      };

      // 1. utf8mb3 (~63,465 bytes <= 65,500) keeps all VARCHAR(4000) intact
      const utf8mb3Ddl = generateMySQLCreate({ ...baseSchema, charset: 'utf8mb3' });
      expect(utf8mb3Ddl.sql).toContain('`col_0` VARCHAR(4000)');
      expect(utf8mb3Ddl.sql).toContain('`col_1` VARCHAR(4000)');
      expect(utf8mb3Ddl.sql).not.toContain('TEXT');

      // 2. utf8mb4 (~84,500 bytes > 65,500) promotes widest non-indexed VARCHAR(4000) to TEXT without DEFAULT
      const utf8mb4Ddl = generateMySQLCreate({ ...baseSchema, charset: 'utf8mb4' });
      // Original schema columns must not be mutated
      expect(baseSchema.columns[2].type).toBe('VARCHAR');
      // Indexed col_0 and PK id remain VARCHAR
      expect(utf8mb4Ddl.sql).toContain('`id` VARCHAR(64) NOT NULL');
      expect(utf8mb4Ddl.sql).toContain('`col_0` VARCHAR(4000)');
      // Widest non-indexed VARCHAR(4000) columns promoted to TEXT without DEFAULT
      expect(utf8mb4Ddl.sql).toContain('`col_1` TEXT');
      expect(utf8mb4Ddl.sql).not.toContain('`col_1` TEXT DEFAULT');
    });

    it('preserves multi-value ENUM in formatMySQLColumn and generateMySQLCreate', () => {
      const enumCol = {
        name: 'status',
        type: 'ENUM',
        length: "'active','split','cancelled'",
        notNull: true,
        primaryKey: false,
        defaultValue: 'active',
      };

      expect(formatMySQLColumn(enumCol)).toBe(
        "`status` ENUM('active','split','cancelled') NOT NULL DEFAULT 'active'"
      );

      const ddl = generateMySQLCreate({
        database: 'test_db',
        tableName: 'orders',
        columns: [enumCol],
        indexes: [],
        foreignKeys: [],
      });
      expect(ddl.sql).toContain("`status` ENUM('active','split','cancelled') NOT NULL DEFAULT 'active'");
    });
  });
});
