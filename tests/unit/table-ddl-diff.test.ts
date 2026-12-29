import { describe, it, expect } from 'vitest';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { TableSchema } from '../../src/shared/types/designer';

describe('Table DDL Diff Generator Unit Suite', () => {
  // ==========================================================================
  // MySQL Suite
  // ==========================================================================
  describe('MySQL DDL Generation', () => {
    it('generates CREATE TABLE with PK, AUTO_INCREMENT, Indexes, FK, and Table Options', () => {
      const schema: TableSchema = {
        database: 'shop_db',
        tableName: 'orders',
        columns: [
          { name: 'id', type: 'BIGINT', notNull: true, primaryKey: true, autoIncrement: true, comment: 'Order ID' },
          { name: 'user_id', type: 'INT', notNull: true, primaryKey: false },
          { name: 'order_number', type: 'VARCHAR', length: 64, notNull: true, primaryKey: false },
          { name: 'amount', type: 'DECIMAL', length: 10, decimals: 2, notNull: true, defaultValue: '0.00', primaryKey: false },
          { name: 'status', type: 'VARCHAR', length: 20, notNull: true, defaultValue: "'PENDING'", primaryKey: false },
          { name: 'notes', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_order_number', type: 'UNIQUE', columns: [{ name: 'order_number', order: 'ASC' }] },
          { name: 'idx_user_status', type: 'NORMAL', columns: [{ name: 'user_id' }, { name: 'status' }] },
        ],
        foreignKeys: [
          {
            name: 'fk_orders_user',
            columns: ['user_id'],
            referencedTable: 'users',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'RESTRICT',
          },
        ],
        engine: 'InnoDB',
        charset: 'utf8mb4',
        collation: 'utf8mb4_unicode_ci',
        comment: 'Customer orders table',
      };

      const result = generateTableDDLDiff('mysql', null, schema);

      expect(result.sql).toContain('CREATE TABLE `orders` (');
      expect(result.sql).toContain('`id` BIGINT NOT NULL AUTO_INCREMENT COMMENT \'Order ID\'');
      expect(result.sql).toContain('`order_number` VARCHAR(64) NOT NULL');
      expect(result.sql).toContain('`amount` DECIMAL(10,2) NOT NULL DEFAULT \'0.00\'');
      expect(result.sql).toContain('PRIMARY KEY (`id`)');
      expect(result.sql).toContain('UNIQUE KEY `idx_order_number` (`order_number` ASC)');
      expect(result.sql).toContain('KEY `idx_user_status` (`user_id`, `status`)');
      expect(result.sql).toContain('CONSTRAINT `fk_orders_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT');
      expect(result.sql).toContain('ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT=\'Customer orders table\';');
      expect(result.isComplexAlter).toBe(false);
    });

    it('generates ALTER TABLE with ADD, DROP, RENAME, and MODIFY columns', () => {
      const original: TableSchema = {
        database: 'shop_db',
        tableName: 'users',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true },
          { name: 'legacy_col', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
          { name: 'email', type: 'VARCHAR', length: 100, notNull: true, primaryKey: false },
          { name: 'old_nickname', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_legacy', type: 'NORMAL', columns: [{ name: 'legacy_col' }] },
        ],
        foreignKeys: [],
      };

      const current: TableSchema = {
        database: 'shop_db',
        tableName: 'users',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true },
          // legacy_col is dropped
          // email type changed to 255 and not null kept
          { name: 'email', type: 'VARCHAR', length: 255, notNull: true, primaryKey: false },
          // old_nickname renamed to display_name
          { name: 'display_name', previousName: 'old_nickname', type: 'VARCHAR', length: 100, notNull: false, primaryKey: false },
          // new column added
          { name: 'is_active', type: 'TINYINT', length: 1, notNull: true, defaultValue: '1', primaryKey: false },
        ],
        indexes: [
          // idx_legacy dropped, idx_email added
          { name: 'idx_email', type: 'UNIQUE', columns: [{ name: 'email' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('mysql', original, current);

      expect(result.statements).toContain('ALTER TABLE `users` RENAME COLUMN `old_nickname` TO `display_name`;');
      expect(result.statements).toContain('ALTER TABLE `users` DROP COLUMN `legacy_col`;');
      expect(result.statements).toContain('ALTER TABLE `users` ADD COLUMN `is_active` TINYINT(1) NOT NULL DEFAULT \'1\';');
      expect(result.statements).toContain('ALTER TABLE `users` MODIFY COLUMN `email` VARCHAR(255) NOT NULL;');
      expect(result.statements).toContain('ALTER TABLE `users` DROP INDEX `idx_legacy`;');
      expect(result.statements).toContain('ALTER TABLE `users` ADD UNIQUE INDEX `idx_email` (`email`);');
    });

    it('handles table renaming and PK changes in MySQL', () => {
      const original: TableSchema = {
        database: 'test',
        tableName: 't_old',
        columns: [{ name: 'c1', type: 'INT', notNull: true, primaryKey: true }],
        indexes: [],
        foreignKeys: [],
      };
      const current: TableSchema = {
        database: 'test',
        tableName: 't_new',
        columns: [
          { name: 'c1', type: 'INT', notNull: true, primaryKey: false },
          { name: 'c2', type: 'VARCHAR', length: 30, notNull: true, primaryKey: true },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('mysql', original, current);
      expect(result.statements).toContain('ALTER TABLE `t_old` RENAME TO `t_new`;');
      expect(result.statements).toContain('ALTER TABLE `t_new` DROP PRIMARY KEY;');
      expect(result.statements).toContain('ALTER TABLE `t_new` ADD PRIMARY KEY (`c2`);');
    });
  });

  // ==========================================================================
  // PostgreSQL Suite
  // ==========================================================================
  describe('PostgreSQL DDL Generation', () => {
    it('generates CREATE TABLE with SERIAL, comments, separate index statements', () => {
      const schema: TableSchema = {
        database: 'app',
        tableName: 'articles',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true, autoIncrement: true, comment: 'Primary art id' },
          { name: 'title', type: 'VARCHAR', length: 200, notNull: true, primaryKey: false },
          { name: 'slug', type: 'TEXT', notNull: true, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_articles_slug', type: 'UNIQUE', columns: [{ name: 'slug' }] },
        ],
        foreignKeys: [],
        comment: 'Blog articles storage',
      };

      const result = generateTableDDLDiff('postgres', null, schema);

      expect(result.statements[0]).toContain('CREATE TABLE "articles" (');
      expect(result.statements[0]).toContain('"id" SERIAL');
      expect(result.statements[0]).toContain('"title" VARCHAR(200) NOT NULL');
      expect(result.statements[0]).toContain('CONSTRAINT "articles_pkey" PRIMARY KEY ("id")');
      expect(result.statements).toContain('CREATE UNIQUE INDEX "idx_articles_slug" ON "articles" ("slug");');
      expect(result.statements).toContain('COMMENT ON TABLE "articles" IS \'Blog articles storage\';');
      expect(result.statements).toContain('COMMENT ON COLUMN "articles"."id" IS \'Primary art id\';');
    });

    it('generates ALTER TABLE with ALTER COLUMN TYPE, SET NOT NULL, DROP DEFAULT', () => {
      const original: TableSchema = {
        database: 'app',
        tableName: 'products',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true },
          { name: 'sku', type: 'VARCHAR', length: 20, notNull: false, defaultValue: "'TEMP'", primaryKey: false },
          { name: 'price', type: 'INT', notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const current: TableSchema = {
        database: 'app',
        tableName: 'products',
        columns: [
          { name: 'id', type: 'INT', notNull: true, primaryKey: true },
          // sku made NOT NULL, default dropped
          { name: 'sku', type: 'VARCHAR', length: 50, notNull: true, defaultValue: '', primaryKey: false },
          // price type changed to NUMERIC
          { name: 'price', type: 'NUMERIC', length: 12, decimals: 2, notNull: true, primaryKey: false },
          // brand added
          { name: 'brand', type: 'VARCHAR', length: 100, notNull: false, primaryKey: false, comment: 'Brand name' },
        ],
        indexes: [
          { name: 'idx_products_sku', type: 'UNIQUE', columns: [{ name: 'sku' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('postgres', original, current);

      expect(result.statements).toContain('ALTER TABLE "products" ADD COLUMN "brand" VARCHAR(100);');
      expect(result.statements).toContain('COMMENT ON COLUMN "products"."brand" IS \'Brand name\';');
      expect(result.statements).toContain('ALTER TABLE "products" ALTER COLUMN "sku" TYPE VARCHAR(50);');
      expect(result.statements).toContain('ALTER TABLE "products" ALTER COLUMN "sku" SET NOT NULL;');
      expect(result.statements).toContain('ALTER TABLE "products" ALTER COLUMN "sku" DROP DEFAULT;');
      expect(result.statements).toContain('ALTER TABLE "products" ALTER COLUMN "price" TYPE NUMERIC(12, 2);');
      expect(result.statements).toContain('CREATE UNIQUE INDEX "idx_products_sku" ON "products" ("sku");');
    });
  });

  // ==========================================================================
  // SQLite Suite (Native Node 24 3.49+)
  // ==========================================================================
  describe('SQLite DDL Generation (Native Node 24 Direct ALTER)', () => {
    it('generates CREATE TABLE with INTEGER PRIMARY KEY AUTOINCREMENT and separate indexes', () => {
      const schema: TableSchema = {
        database: 'main',
        tableName: 'tasks',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
          { name: 'title', type: 'TEXT', notNull: true, primaryKey: false },
          { name: 'done', type: 'INTEGER', notNull: true, defaultValue: '0', primaryKey: false },
        ],
        indexes: [
          { name: 'idx_tasks_done', type: 'NORMAL', columns: [{ name: 'done' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('sqlite', null, schema);

      expect(result.statements[0]).toContain('CREATE TABLE "tasks" (');
      expect(result.statements[0]).toContain('"id" INTEGER PRIMARY KEY AUTOINCREMENT');
      expect(result.statements[0]).toContain('"title" TEXT NOT NULL');
      expect(result.statements[0]).toContain('"done" INTEGER NOT NULL DEFAULT \'0\'');
      expect(result.statements).toContain('CREATE INDEX IF NOT EXISTS "idx_tasks_done" ON "tasks" ("done");');
      expect(result.isComplexAlter).toBe(false);
    });

    it('generates direct Native SQLite ALTER TABLE statements for ADD, DROP, RENAME column', () => {
      const original: TableSchema = {
        database: 'main',
        tableName: 'notes',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'old_text', type: 'TEXT', notNull: true, primaryKey: false },
          { name: 'deprecated_flag', type: 'INTEGER', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const current: TableSchema = {
        database: 'main',
        tableName: 'notes',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          // old_text renamed to content
          { name: 'content', previousName: 'old_text', type: 'TEXT', notNull: true, primaryKey: false },
          // deprecated_flag dropped
          // new tag column added
          { name: 'tag', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_notes_tag', type: 'NORMAL', columns: [{ name: 'tag' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('sqlite', original, current);

      // Verify native statements are generated without 12-step recreation pattern
      expect(result.statements).toContain('ALTER TABLE "notes" RENAME COLUMN "old_text" TO "content";');
      expect(result.statements).toContain('ALTER TABLE "notes" DROP COLUMN "deprecated_flag";');
      expect(result.statements).toContain('ALTER TABLE "notes" ADD COLUMN "tag" TEXT;');
      expect(result.statements).toContain('CREATE INDEX IF NOT EXISTS "idx_notes_tag" ON "notes" ("tag");');
      expect(result.isComplexAlter).toBe(false);
    });

    it('emits a warning comment if user modifies column type in SQLite', () => {
      const original: TableSchema = {
        database: 'main',
        tableName: 'items',
        columns: [{ name: 'qty', type: 'TEXT', notNull: false, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };
      const current: TableSchema = {
        database: 'main',
        tableName: 'items',
        columns: [{ name: 'qty', type: 'INTEGER', notNull: false, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('sqlite', original, current);
      expect(result.warnings).toBeDefined();
      expect(result.warnings![0]).toContain('SQLite does not natively support altering column types');
      expect(result.sql).toContain('-- Note: Column \'qty\': SQLite does not natively support altering column types');
    });
    it('handles composite PK without autoincrement in SQLite', () => {
      const schema: TableSchema = {
        database: 'main',
        tableName: 'order_items',
        columns: [
          { name: 'order_id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'item_id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'qty', type: 'INTEGER', notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const result = generateTableDDLDiff('sqlite', null, schema);
      expect(result.sql).toContain('PRIMARY KEY ("order_id", "item_id")');
    });

    it('handles SQLite table rename', () => {
      const original: TableSchema = {
        database: 'main',
        tableName: 'old_tbl',
        columns: [{ name: 'id', type: 'INTEGER', notNull: true, primaryKey: true }],
        indexes: [],
        foreignKeys: [],
      };
      const current: TableSchema = {
        database: 'main',
        tableName: 'new_tbl',
        columns: [{ name: 'id', type: 'INTEGER', notNull: true, primaryKey: true }],
        indexes: [],
        foreignKeys: [],
      };
      const result = generateTableDDLDiff('sqlite', original, current);
      expect(result.statements).toContain('ALTER TABLE "old_tbl" RENAME TO "new_tbl";');
    });
  });

  // ==========================================================================
  // MongoDB Suite (Basic $jsonSchema)
  // ==========================================================================
  describe('MongoDB $jsonSchema Generation', () => {
    it('generates createCollection with $jsonSchema validator mapping BSON types', () => {
      const schema: TableSchema = {
        database: 'app',
        tableName: 'customers',
        columns: [
          { name: '_id', type: 'OBJECTID', notNull: true, primaryKey: true },
          { name: 'username', type: 'VARCHAR', length: 50, notNull: true, primaryKey: false, comment: 'Unique login' },
          { name: 'age', type: 'INT', notNull: false, primaryKey: false },
          { name: 'balance', type: 'DOUBLE', notNull: false, primaryKey: false },
          { name: 'isActive', type: 'BOOLEAN', notNull: true, primaryKey: false },
          { name: 'createdAt', type: 'DATETIME', notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_username', type: 'UNIQUE', columns: [{ name: 'username' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('mongodb', null, schema);

      expect(result.sql).toContain('db.createCollection("customers"');
      expect(result.sql).toContain('"$jsonSchema"');
      expect(result.sql).toContain('"required": [');
      expect(result.sql).toContain('"_id"');
      expect(result.sql).toContain('"username"');
      expect(result.sql).toContain('"isActive"');
      expect(result.sql).toContain('"bsonType": "objectId"');
      expect(result.sql).toContain('"bsonType": "int"');
      expect(result.sql).toContain('"bsonType": "double"');
      expect(result.sql).toContain('"bsonType": "bool"');
      expect(result.sql).toContain('"bsonType": "date"');
      expect(result.sql).toContain('db.customers.createIndex({"username":1}, {"name":"idx_username","unique":true});');
    });

    it('generates collMod validator command when altering MongoDB schema', () => {
      const original: TableSchema = {
        database: 'app',
        tableName: 'customers',
        columns: [
          { name: 'name', type: 'VARCHAR', notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const current: TableSchema = {
        database: 'app',
        tableName: 'customers',
        columns: [
          { name: 'name', type: 'VARCHAR', notNull: true, primaryKey: false },
          { name: 'email', type: 'VARCHAR', notNull: true, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_email', type: 'UNIQUE', columns: [{ name: 'email' }] },
        ],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('mongodb', original, current);

      expect(result.sql).toContain('db.runCommand(');
      expect(result.sql).toContain('"collMod": "customers"');
      expect(result.sql).toContain('"email"');
      expect(result.sql).toContain('db.customers.createIndex({"email":1}, {"name":"idx_email","unique":true});');
    });
  });

  // ==========================================================================
  // Edge Cases & Robustness
  // ==========================================================================
  describe('Edge Cases & Robustness', () => {
    it('handles special characters and spaces in identifiers safely', () => {
      const schema: TableSchema = {
        database: 'test',
        tableName: 'order details & items',
        columns: [
          { name: 'item `code`', type: 'VARCHAR', length: 50, notNull: true, primaryKey: true },
          { name: 'price "usd"', type: 'DECIMAL', length: 10, decimals: 2, notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const mysqlRes = generateTableDDLDiff('mysql', null, schema);
      expect(mysqlRes.sql).toContain('`order details & items`');
      expect(mysqlRes.sql).toContain('`item ``code```');

      const pgRes = generateTableDDLDiff('postgres', null, schema);
      expect(pgRes.sql).toContain('"order details & items"');
      expect(pgRes.sql).toContain('"price ""usd"""');
    });

    it('returns empty result when schema is invalid or has no table name', () => {
      const result = generateTableDDLDiff('sqlite', null, {
        database: 'main',
        tableName: '',
        columns: [],
        indexes: [],
        foreignKeys: [],
      });
      expect(result.sql).toBe('');
      expect(result.statements).toHaveLength(0);
    });

    it('returns empty statements when no changes between original and current', () => {
      const schema: TableSchema = {
        database: 'main',
        tableName: 't1',
        columns: [{ name: 'id', type: 'INT', notNull: true, primaryKey: true }],
        indexes: [],
        foreignKeys: [],
      };
      const result = generateTableDDLDiff('mysql', schema, schema);
      expect(result.statements).toHaveLength(0);
    });
  });
});
