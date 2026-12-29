// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import { generateMySQLCreate, generateMySQLAlter } from '../../src/shared/ddl/mysql-table-ddl';
import { generatePostgresCreate, generatePostgresAlter } from '../../src/shared/ddl/postgres-table-ddl';
import type { TableSchema } from '../../src/shared/types/designer';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import * as path from 'node:path';
import * as fs from 'node:fs';

describe('Empirical Adversarial Verification: Milestone 6 (DDL Dialect Stress)', () => {
  // ==========================================================================
  // Section 1: SQLite Executability on In-memory `node:sqlite DatabaseSync`
  // ==========================================================================
  describe('1. SQLite Direct Executability on node:sqlite DatabaseSync', () => {
    let db: DatabaseSync;

    beforeEach(() => {
      db = new DatabaseSync(':memory:');
    });

    it('1.1 Executes generated CREATE TABLE with reserved keywords, spaces, Thai unicode, composite PK, FK, and single quotes in defaults 100% without error', () => {
      // Create parent referenced table first
      const parentSchema: TableSchema = {
        database: 'main',
        tableName: 'parent_categories',
        columns: [
          { name: 'category_id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
          { name: 'name', type: 'TEXT', notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const parentDdl = generateTableDDLDiff('sqlite', null, parentSchema);
      for (const stmt of parentDdl.statements) {
        db.exec(stmt);
      }
      db.exec("INSERT INTO parent_categories (name) VALUES ('Electronics');");

      // Adversarial Child Table
      const complexSchema: TableSchema = {
        database: 'main',
        tableName: 'ตาราง_สินค้า & orders',
        columns: [
          // Composite PK 1
          { name: 'tenant id', type: 'INTEGER', notNull: true, primaryKey: true },
          // Composite PK 2
          { name: 'รหัส_สินค้า', type: 'TEXT', notNull: true, primaryKey: true },
          // Reserved keyword column
          { name: 'select', type: 'TEXT', notNull: false, defaultValue: 'normal', primaryKey: false },
          // Reserved keyword column with single quote in default value
          { name: 'order', type: 'TEXT', notNull: true, defaultValue: "O'Connor's Special", primaryKey: false },
          // Column with spaces and Thai characters
          { name: 'ชื่อ สินค้า ภาษาไทย', type: 'TEXT', notNull: true, defaultValue: 'ของขวัญ 🎁', primaryKey: false },
          // Column with CURRENT_TIMESTAMP default
          { name: 'created_at', type: 'DATETIME', notNull: true, defaultValue: 'CURRENT_TIMESTAMP', primaryKey: false },
          // Column with NULL default
          { name: 'notes', type: 'TEXT', notNull: false, defaultValue: 'NULL', primaryKey: false },
          // Foreign key column
          { name: 'cat_fk_id', type: 'INTEGER', notNull: false, primaryKey: false },
        ],
        indexes: [
          // Index on spaces + reserved keyword
          { name: 'idx_order_status', type: 'NORMAL', columns: [{ name: 'order', order: 'ASC' }] },
          // Unique index on Thai column
          { name: 'idx_thai_name_unique', type: 'UNIQUE', columns: [{ name: 'ชื่อ สินค้า ภาษาไทย' }] },
          // Partial index with WHERE predicate
          {
            name: 'idx_active_select',
            type: 'NORMAL',
            columns: [{ name: 'tenant id' }],
            partialPredicate: '"select" IS NOT NULL',
          },
        ],
        foreignKeys: [
          {
            name: 'fk_product_category',
            columns: ['cat_fk_id'],
            referencedTable: 'parent_categories',
            referencedColumns: ['category_id'],
            onDelete: 'CASCADE',
            onUpdate: 'RESTRICT',
          },
        ],
      };

      const result = generateTableDDLDiff('sqlite', null, complexSchema);

      // Verify statements were generated
      expect(result.statements.length).toBeGreaterThanOrEqual(1);

      // EMPIRICAL EXECUTION: Run all statements directly on real SQLite DatabaseSync!
      for (const stmt of result.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }

      // EMPIRICAL VERIFICATION: Insert real data into the table
      const insertSql = `
        INSERT INTO "ตาราง_สินค้า & orders"
        ("tenant id", "รหัส_สินค้า", "select", "order", "ชื่อ สินค้า ภาษาไทย", "cat_fk_id")
        VALUES (101, 'SKU-001', 'custom', 'O''Reilly', 'คอมพิวเตอร์ 💻', 1);
      `;
      expect(() => db.exec(insertSql)).not.toThrow();

      // Query data back and verify values match
      const selectSql = 'SELECT * FROM "ตาราง_สินค้า & orders" WHERE "tenant id" = 101;';
      const rows = db.prepare(selectSql).all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0]['tenant id']).toBe(101);
      expect(rows[0]['รหัส_สินค้า']).toBe('SKU-001');
      expect(rows[0]['order']).toBe("O'Reilly");
      expect(rows[0]['ชื่อ สินค้า ภาษาไทย']).toBe('คอมพิวเตอร์ 💻');
      expect(rows[0]['notes']).toBeNull();
      expect(rows[0]['created_at']).toBeDefined();
    });

    it('1.2 Executes standard SQLite ALTER TABLE (RENAME TABLE, RENAME COLUMN, DROP unindexed COLUMN, ADD COLUMN) on populated database', () => {
      // 1. Initial table
      const initialSchema: TableSchema = {
        database: 'main',
        tableName: 'old_inventory',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'item code', type: 'TEXT', notNull: true, primaryKey: false },
          { name: 'legacy_price', type: 'REAL', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const createDdl = generateTableDDLDiff('sqlite', null, initialSchema);
      for (const stmt of createDdl.statements) {
        db.exec(stmt);
      }

      // Populate rows before ALTER
      db.exec("INSERT INTO old_inventory (id, \"item code\", legacy_price) VALUES (1, 'ITEM-A', 99.50);");
      db.exec("INSERT INTO old_inventory (id, \"item code\", legacy_price) VALUES (2, 'ITEM-B', 150.00);");

      // 2. Modified table:
      // - Rename table: old_inventory -> new_inventory
      // - Rename column: "item code" -> "sku_code"
      // - Drop column: legacy_price
      // - Add column: "ราคา ปัจจุบัน" REAL DEFAULT 0.00
      // - Add column: "is_active" INTEGER NOT NULL DEFAULT 1
      // - Add index: idx_sku_unique
      const modifiedSchema: TableSchema = {
        database: 'main',
        tableName: 'new_inventory',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'sku_code', previousName: 'item code', type: 'TEXT', notNull: true, primaryKey: false },
          { name: 'ราคา ปัจจุบัน', type: 'REAL', notNull: false, defaultValue: '0.00', primaryKey: false },
          { name: 'is_active', type: 'INTEGER', notNull: true, defaultValue: '1', primaryKey: false },
        ],
        indexes: [
          { name: 'idx_sku_unique', type: 'UNIQUE', columns: [{ name: 'sku_code' }] },
        ],
        foreignKeys: [],
      };

      const alterDdl = generateTableDDLDiff('sqlite', initialSchema, modifiedSchema);

      expect(alterDdl.statements).toContain('ALTER TABLE "old_inventory" RENAME TO "new_inventory";');
      expect(alterDdl.statements).toContain('ALTER TABLE "new_inventory" RENAME COLUMN "item code" TO "sku_code";');
      expect(alterDdl.statements).toContain('ALTER TABLE "new_inventory" DROP COLUMN "legacy_price";');
      expect(alterDdl.statements).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "idx_sku_unique" ON "new_inventory" ("sku_code");');

      // EMPIRICAL EXECUTION: Run all ALTER statements directly on the populated SQLite database!
      for (const stmt of alterDdl.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }

      // EMPIRICAL VERIFICATION: Inspect table info
      const columns = db.prepare("PRAGMA table_info('new_inventory');").all() as any[];
      const colNames = columns.map((c) => c.name);

      expect(colNames).toContain('id');
      expect(colNames).toContain('sku_code');
      expect(colNames).toContain('ราคา ปัจจุบัน');
      expect(colNames).toContain('is_active');
      expect(colNames).not.toContain('item code');
      expect(colNames).not.toContain('legacy_price');

      // Verify existing rows were preserved through ALTER TABLE
      const rows = db.prepare('SELECT * FROM "new_inventory" ORDER BY id ASC;').all() as any[];
      expect(rows).toHaveLength(2);
      expect(rows[0].id).toBe(1);
      expect(rows[0].sku_code).toBe('ITEM-A');
      expect(rows[0].is_active).toBe(1);
      expect(rows[1].id).toBe(2);
      expect(rows[1].sku_code).toBe('ITEM-B');
      expect(rows[1].is_active).toBe(1);
    });

    it('1.3 Proves SQLite DROP COLUMN succeeds without error when dropping an indexed column because generator emits DROP INDEX before DROP COLUMN', () => {
      // Setup table with an indexed column
      const orig: TableSchema = {
        database: 'main',
        tableName: 'tbl_with_index',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'tag', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_tag', type: 'NORMAL', columns: [{ name: 'tag' }] },
        ],
        foreignKeys: [],
      };

      const createDdl = generateTableDDLDiff('sqlite', null, orig);
      for (const s of createDdl.statements) {
        db.exec(s);
      }

      // Modified: both 'tag' column and 'idx_tag' index are dropped
      const curr: TableSchema = {
        database: 'main',
        tableName: 'tbl_with_index',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const alterDdl = generateTableDDLDiff('sqlite', orig, curr);

      const dropColIndex = alterDdl.statements.findIndex((s) => s.includes('DROP COLUMN "tag"'));
      const dropIdxIndex = alterDdl.statements.findIndex((s) => s.includes('DROP INDEX'));
      expect(dropColIndex).toBeGreaterThanOrEqual(0);
      expect(dropIdxIndex).toBeGreaterThanOrEqual(0);

      // Generator puts DROP INDEX before DROP COLUMN (prevents SQLite index integrity error):
      expect(dropIdxIndex).toBeLessThan(dropColIndex);

      // EMPIRICAL VERIFICATION: Executing statements in generated order succeeds cleanly!
      for (const stmt of alterDdl.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }
    });

    it('1.4 SQLite warning comments for unsupported type alterations execute safely without throwing', () => {
      const orig: TableSchema = {
        database: 'main',
        tableName: 'tbl_types',
        columns: [{ name: 'score', type: 'TEXT', notNull: false, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'main',
        tableName: 'tbl_types',
        columns: [{ name: 'score', type: 'INTEGER', notNull: true, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('sqlite', orig, curr);
      expect(result.warnings).toBeDefined();
      expect(result.warnings!.length).toBeGreaterThan(0);

      // In statements array, warnings are formatted as `-- Note: ...`
      const commentStmt = result.statements.find((s) => s.startsWith('--'));
      expect(commentStmt).toBeDefined();

      // Executing SQL comment statements in node:sqlite should be a no-op and never throw
      expect(() => db.exec(commentStmt!)).not.toThrow();
    });
  });

  // ==========================================================================
  // Section 2: MySQL & PostgreSQL Dialect Stress
  // ==========================================================================
  describe('2. MySQL & PostgreSQL Dialect Stress (Keywords, Unicode, Composite PK, Quoting)', () => {
    describe('2.1 MySQL Stress', () => {
      it('handles all reserved keywords as table and column names with proper backtick escaping', () => {
        const schema: TableSchema = {
          database: 'shop_db',
          tableName: 'order', // reserved
          columns: [
            { name: 'select', type: 'INT', notNull: true, primaryKey: true },
            { name: 'from', type: 'VARCHAR', length: 100, notNull: true, primaryKey: false },
            { name: 'where', type: 'TEXT', notNull: false, primaryKey: false },
            { name: 'group', type: 'INT', notNull: false, primaryKey: false },
            { name: 'table', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
            { name: 'join', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
            { name: 'key', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
          ],
          indexes: [
            { name: 'idx_order_group', type: 'NORMAL', columns: [{ name: 'group' }] },
          ],
          foreignKeys: [],
        };

        const result = generateMySQLCreate(schema);
        expect(result.sql).toContain('CREATE TABLE `order` (');
        expect(result.sql).toContain('`select` INT NOT NULL');
        expect(result.sql).toContain('`from` VARCHAR(100) NOT NULL');
        expect(result.sql).toContain('`where` TEXT');
        expect(result.sql).toContain('`group` INT');
        expect(result.sql).toContain('`table` VARCHAR(50)');
        expect(result.sql).toContain('`join` VARCHAR(50)');
        expect(result.sql).toContain('`key` VARCHAR(50)');
        expect(result.sql).toContain('PRIMARY KEY (`select`)');
        expect(result.sql).toContain('KEY `idx_order_group` (`group`)');
      });

      it('handles Thai characters, spaces, and escaped backticks in MySQL identifiers', () => {
        const schema: TableSchema = {
          database: 'คลังสินค้า',
          tableName: 'ข้อมูล ลูกค้า `vip`',
          columns: [
            { name: 'รหัส ประจำตัว', type: 'INT', notNull: true, primaryKey: true },
            { name: 'ชื่อ `เล่น`', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generateMySQLCreate(schema);
        expect(result.sql).toContain('CREATE TABLE `ข้อมูล ลูกค้า ``vip``` (');
        expect(result.sql).toContain('`รหัส ประจำตัว` INT NOT NULL');
        expect(result.sql).toContain('`ชื่อ ``เล่น``` VARCHAR(50)');
        expect(result.sql).toContain('PRIMARY KEY (`รหัส ประจำตัว`)');
      });

      it('escapes single quotes correctly in MySQL default values and comments', () => {
        const schema: TableSchema = {
          database: 'test',
          tableName: 'quotes_test',
          columns: [
            {
              name: 'title',
              type: 'VARCHAR',
              length: 100,
              notNull: true,
              defaultValue: "O'Reilly's \"C++\" Guide",
              comment: "Author's pick",
              primaryKey: false,
            },
          ],
          indexes: [],
          foreignKeys: [],
          comment: "Table's metadata",
        };

        const result = generateMySQLCreate(schema);
        expect(result.sql).toContain("DEFAULT 'O''Reilly''s \"C++\" Guide'");
        expect(result.sql).toContain("COMMENT 'Author''s pick'");
        expect(result.sql).toContain("COMMENT='Table''s metadata'");
      });

      it('handles 3-column Composite Primary Key and alter PK correctly in MySQL', () => {
        const orig: TableSchema = {
          database: 'corp',
          tableName: 'employee_roles',
          columns: [
            { name: 'company_id', type: 'INT', notNull: true, primaryKey: true },
            { name: 'dept_id', type: 'INT', notNull: true, primaryKey: true },
            { name: 'role_id', type: 'INT', notNull: true, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };
        const curr: TableSchema = {
          database: 'corp',
          tableName: 'employee_roles',
          columns: [
            { name: 'company_id', type: 'INT', notNull: true, primaryKey: true },
            { name: 'dept_id', type: 'INT', notNull: true, primaryKey: true },
            { name: 'role_id', type: 'INT', notNull: true, primaryKey: true }, // Added to PK
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generateMySQLAlter(orig, curr);
        expect(result.statements).toContain('ALTER TABLE `employee_roles` DROP PRIMARY KEY;');
        expect(result.statements).toContain('ALTER TABLE `employee_roles` ADD PRIMARY KEY (`company_id`, `dept_id`, `role_id`);');
      });
    });

    describe('2.2 PostgreSQL Stress', () => {
      it('handles all reserved keywords as table and column names with double quotes in PostgreSQL', () => {
        const schema: TableSchema = {
          database: 'app',
          tableName: 'user', // PostgreSQL reserved keyword
          columns: [
            { name: 'select', type: 'INT', notNull: true, primaryKey: true },
            { name: 'table', type: 'VARCHAR', length: 100, notNull: true, primaryKey: false },
            { name: 'order', type: 'INT', notNull: false, primaryKey: false },
            { name: 'limit', type: 'INT', notNull: false, primaryKey: false },
            { name: 'check', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
            { name: 'constraint', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generatePostgresCreate(schema);
        expect(result.sql).toContain('CREATE TABLE "user" (');
        expect(result.sql).toContain('"select" INT NOT NULL');
        expect(result.sql).toContain('"table" VARCHAR(100) NOT NULL');
        expect(result.sql).toContain('"order" INT');
        expect(result.sql).toContain('"limit" INT');
        expect(result.sql).toContain('"check" VARCHAR(50)');
        expect(result.sql).toContain('"constraint" VARCHAR(50)');
        expect(result.sql).toContain('CONSTRAINT "user_pkey" PRIMARY KEY ("select")');
      });

      it('handles Thai characters, spaces, and escaped double quotes in PostgreSQL identifiers', () => {
        const schema: TableSchema = {
          database: 'app',
          tableName: 'ข้อมูล "ผู้ใช้"',
          columns: [
            { name: 'รหัส บัญชี', type: 'INT', notNull: true, primaryKey: true },
            { name: 'ชื่อ "เต็ม"', type: 'VARCHAR', length: 100, notNull: false, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generatePostgresCreate(schema);
        expect(result.sql).toContain('CREATE TABLE "ข้อมูล ""ผู้ใช้""" (');
        expect(result.sql).toContain('"รหัส บัญชี" INT NOT NULL');
        expect(result.sql).toContain('"ชื่อ ""เต็ม""" VARCHAR(100)');
      });

      it('escapes single quotes in PostgreSQL column comments, table comments, and default values', () => {
        const schema: TableSchema = {
          database: 'app',
          tableName: 'pg_quotes',
          columns: [
            {
              name: 'val',
              type: 'VARCHAR',
              length: 50,
              notNull: true,
              defaultValue: "Don't stop",
              comment: "Tom's column",
              primaryKey: false,
            },
          ],
          indexes: [],
          foreignKeys: [],
          comment: "It's a table",
        };

        const result = generatePostgresCreate(schema);
        expect(result.sql).toContain("DEFAULT 'Don''t stop'");
        expect(result.statements).toContain('COMMENT ON TABLE "pg_quotes" IS \'It\'\'s a table\';');
        expect(result.statements).toContain('COMMENT ON COLUMN "pg_quotes"."val" IS \'Tom\'\'s column\';');
      });

      it('generates correct PostgreSQL composite PK syntax in CREATE TABLE', () => {
        const schema: TableSchema = {
          database: 'app',
          tableName: 'project_members',
          columns: [
            { name: 'project_id', type: 'BIGINT', notNull: true, primaryKey: true },
            { name: 'user_id', type: 'BIGINT', notNull: true, primaryKey: true },
            { name: 'role', type: 'VARCHAR', length: 30, notNull: true, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generatePostgresCreate(schema);
        expect(result.sql).toContain('CONSTRAINT "project_members_pkey" PRIMARY KEY ("project_id", "user_id")');
      });

      it('generates PostgreSQL ALTER TABLE with column TYPE, SET NOT NULL, DROP NOT NULL, SET DEFAULT, DROP DEFAULT', () => {
        const orig: TableSchema = {
          database: 'app',
          tableName: 'metrics',
          columns: [
            { name: 'id', type: 'INT', notNull: true, primaryKey: true },
            { name: 'rate', type: 'INT', notNull: true, defaultValue: '10', primaryKey: false },
            { name: 'status', type: 'VARCHAR', length: 10, notNull: false, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };
        const curr: TableSchema = {
          database: 'app',
          tableName: 'metrics',
          columns: [
            { name: 'id', type: 'INT', notNull: true, primaryKey: true },
            // rate changed to NUMERIC(10,4), default dropped, nullable
            { name: 'rate', type: 'NUMERIC', length: 10, decimals: 4, notNull: false, defaultValue: '', primaryKey: false },
            // status made NOT NULL, default added
            { name: 'status', type: 'VARCHAR', length: 20, notNull: true, defaultValue: "'ACTIVE'", primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generatePostgresAlter(orig, curr);
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "rate" TYPE NUMERIC(10, 4);');
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "rate" DROP NOT NULL;');
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "rate" DROP DEFAULT;');
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "status" TYPE VARCHAR(20);');
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "status" SET NOT NULL;');
        expect(result.statements).toContain('ALTER TABLE "metrics" ALTER COLUMN "status" SET DEFAULT \'ACTIVE\';');
      });

      it('2.3 Generates PostgreSQL ALTER TABLE with Primary Key alterations (DROP CONSTRAINT and ADD CONSTRAINT)', () => {
        const orig: TableSchema = {
          database: 'app',
          tableName: 'accounts',
          columns: [
            { name: 'old_pk', type: 'INT', notNull: true, primaryKey: true },
            { name: 'new_pk', type: 'VARCHAR', length: 64, notNull: true, primaryKey: false },
          ],
          indexes: [],
          foreignKeys: [],
        };
        const curr: TableSchema = {
          database: 'app',
          tableName: 'accounts',
          columns: [
            { name: 'old_pk', type: 'INT', notNull: true, primaryKey: false },
            { name: 'new_pk', type: 'VARCHAR', length: 64, notNull: true, primaryKey: true },
          ],
          indexes: [],
          foreignKeys: [],
        };

        const result = generatePostgresAlter(orig, curr);

        const pkDrop = result.statements.find((s) => s.includes('DROP CONSTRAINT') && s.includes('pkey'));
        const pkAdd = result.statements.find((s) => s.includes('ADD CONSTRAINT') && s.includes('PRIMARY KEY'));

        expect(pkDrop).toBeDefined();
        expect(pkDrop).toBe('ALTER TABLE "accounts" DROP CONSTRAINT IF EXISTS "accounts_pkey";');
        expect(pkAdd).toBeDefined();
        expect(pkAdd).toBe('ALTER TABLE "accounts" ADD CONSTRAINT "accounts_pkey" PRIMARY KEY ("new_pk");');
      });
    });
  });

  // ==========================================================================
  // Section 3: Diff Integrity (No-Op Diff)
  // ==========================================================================
  describe('3. Diff Integrity (No-Op Diff produces 0 empty/spurious DDL statements)', () => {
    const baselineSchema: TableSchema = {
      database: 'production',
      tableName: 'accounts',
      columns: [
        { name: 'id', type: 'BIGINT', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'account_number', type: 'VARCHAR', length: 50, notNull: true, primaryKey: false },
        { name: 'balance', type: 'DECIMAL', length: 15, decimals: 2, notNull: true, defaultValue: '0.00', primaryKey: false },
        { name: 'status', type: 'VARCHAR', length: 20, notNull: true, defaultValue: "'ACTIVE'", primaryKey: false },
      ],
      indexes: [
        { name: 'idx_account_no', type: 'UNIQUE', columns: [{ name: 'account_number' }] },
      ],
      foreignKeys: [],
      comment: 'Customer accounts table',
    };

    it('3.1 SQLite: exactly identical schema produces 0 statements and empty SQL', () => {
      const clonedSchema: TableSchema = JSON.parse(JSON.stringify(baselineSchema));
      const result = generateTableDDLDiff('sqlite', baselineSchema, clonedSchema);

      expect(result.statements).toHaveLength(0);
      expect(result.sql).toBe('');
      expect(result.warnings).toBeUndefined();
    });

    it('3.2 MySQL: exactly identical schema produces 0 statements and empty SQL', () => {
      const clonedSchema: TableSchema = JSON.parse(JSON.stringify(baselineSchema));
      const result = generateTableDDLDiff('mysql', baselineSchema, clonedSchema);

      expect(result.statements).toHaveLength(0);
      expect(result.sql).toBe('');
    });

    it('3.3 PostgreSQL: exactly identical schema produces 0 statements and empty SQL', () => {
      const clonedSchema: TableSchema = JSON.parse(JSON.stringify(baselineSchema));
      const result = generateTableDDLDiff('postgres', baselineSchema, clonedSchema);

      expect(result.statements).toHaveLength(0);
      expect(result.sql).toBe('');
    });

    it('3.4 Same reference (original === current) produces empty diff across all relational dialects', () => {
      for (const dialect of ['sqlite', 'mysql', 'postgres'] as const) {
        const result = generateTableDDLDiff(dialect, baselineSchema, baselineSchema);
        expect(result.statements).toHaveLength(0);
        expect(result.sql).toBe('');
      }
    });
  });

  // ==========================================================================
  // Section 4: TableManager Service Integration Verification
  // ==========================================================================
  describe('4. TableManager Service Integration Verification', () => {
    const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_m6_adversarial_logs');
    let connectionManager: ConnectionManager;
    let historyLogger: HistoryLogger;
    let tableManager: TableManager;
    let sessionId: string;

    beforeEach(async () => {
      if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });

      connectionManager = new ConnectionManager();
      historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
      tableManager = new TableManager(connectionManager, historyLogger);

      const profile = {
        id: 'sqlite-m6-adv',
        name: 'SQLite M6 Test',
        dialect: 'sqlite' as const,
        filePath: ':memory:',
      };
      await connectionManager.saveProfile(profile);
      const conn = await connectionManager.connect(profile.id);
      sessionId = conn.sessionId;
    });

    it('4.1 TableManager.applySchemaDiff executes DDL array and skips comments cleanly with audit logging', async () => {
      const ddlStatements = [
        'CREATE TABLE test_manager (id INTEGER PRIMARY KEY, name TEXT);',
        '-- Note: Informational warning comment should be skipped',
        'ALTER TABLE test_manager ADD COLUMN age INTEGER DEFAULT 0;',
        '', // Empty string should be skipped
      ];

      const res = await tableManager.applySchemaDiff(sessionId, ddlStatements);
      expect(res.success).toBe(true);
      expect(res.executedCount).toBe(2);

      // Give HistoryLogger asynchronous queue time to flush to disk
      await new Promise((resolve) => setTimeout(resolve, 80));

      const logFile = path.join(testLogsDir, 'LogHistory.txt');
      expect(fs.existsSync(logFile)).toBe(true);
      const logContent = fs.readFileSync(logFile, 'utf-8');
      expect(logContent).toContain('SCHEMA_DIFF_DDL');
      expect(logContent).toContain('CREATE TABLE test_manager');
      expect(logContent).toContain('ALTER TABLE test_manager ADD COLUMN age');
    });

    it('4.2 Filters out internal autoindexes (sqlite_autoindex_*) from TableManager.getTableSchema in SQLite', async () => {
      const session = connectionManager.getSession(sessionId)!;
      await session.adapter.query(`
        CREATE TABLE books (
          isbn TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          price REAL DEFAULT 0.0
        );
      `);
      await session.adapter.query('CREATE INDEX idx_books_title ON books (title);');

      const schema = await tableManager.getTableSchema(sessionId, 'main', 'books');
      expect(schema.tableName).toBe('books');
      expect(schema.columns).toHaveLength(3);

      const userIdx = schema.indexes.find((i) => i.name === 'idx_books_title');
      expect(userIdx).toBeDefined();

      // EMPIRICAL VERIFICATION:
      // While SQLite PRAGMA index_list returns sqlite_autoindex_books_1,
      // TableManager filters it out so it does not leak into user indexes:
      const autoIdx = schema.indexes.find((i) => i.name.startsWith('sqlite_autoindex_'));
      expect(autoIdx).toBeUndefined();
    });
  });
});
