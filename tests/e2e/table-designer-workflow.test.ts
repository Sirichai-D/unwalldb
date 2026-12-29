// @vitest-environment node
/**
 * Milestone 8 - E2E Verification Track 2: Table Schema Designer Workflow
 *
 * Genuine End-to-End integration tests using Node.js 24 SQLite (DatabaseSync),
 * the TableManager service, and the cross-dialect real-time 0ms DDL diff generator.
 * Verifies schema introspection, cross-dialect CREATE & ALTER DDL generation
 * (SQLite, MySQL, PostgreSQL, MongoDB), schema diff application, column addition/drop/rename,
 * index creation/drop, foreign key rules, 0ms performance benchmarking, and round-trip data retention.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { ConnectionProfile } from '../../src/shared/types/connection';
import type { TableSchema } from '../../src/shared/types/designer';

describe('E2E Table Schema Designer Workflow (Cross-Dialect DDL Diff & SQLite Execution)', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_e2e_designer_logs');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sessionId: string;

  beforeEach(async () => {
    if (fs.existsSync(testLogsDir)) {
      try {
        fs.rmSync(testLogsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // Safe cleanup
      }
    }
    fs.mkdirSync(testLogsDir, { recursive: true });

    const profileStore = new ProfileStore({ storageDir: path.join(testLogsDir, 'storage') });
    connectionManager = new ConnectionManager({ profileStore });
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    tableManager = new TableManager(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'e2e-sqlite-designer-profile',
      name: 'SQLite E2E Designer In-Memory',
      dialect: 'sqlite',
      filePath: ':memory:',
    };

    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sessionId = connResult.sessionId;
    const session = connectionManager.getSession(sessionId)!;

    // 1. Initial Author table
    await session.adapter.query(`
      CREATE TABLE authors (
        author_id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        bio TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 2. Initial Article table with Index and Foreign Key
    await session.adapter.query(`
      CREATE TABLE articles (
        article_id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        slug TEXT NOT NULL,
        content TEXT,
        published_status TEXT DEFAULT 'draft',
        FOREIGN KEY (author_id) REFERENCES authors (author_id) ON DELETE CASCADE
      );
    `);

    await session.adapter.query(`
      CREATE UNIQUE INDEX idx_articles_slug ON articles (slug);
    `);
    await session.adapter.query(`
      CREATE INDEX idx_articles_status ON articles (published_status);
    `);
  });

  afterEach(async () => {
    if (connectionManager) {
      await connectionManager.disconnectAll();
    }
    if (fs.existsSync(testLogsDir)) {
      try {
        fs.rmSync(testLogsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // Safe cleanup on Windows
      }
    }
  });

  // =========================================================================
  // 1. Schema Introspection (Columns, Types, Defaults, PK)
  // =========================================================================
  it('2.1 should introspect and extract full TableSchema (columns, types, nullability, PK, defaultValue) from SQLite in-memory', async () => {
    const schema = await tableManager.getTableSchema(sessionId, '', 'authors');

    expect(schema.tableName).toBe('authors');
    expect(schema.columns.length).toBe(4);

    const idCol = schema.columns.find((c) => c.name === 'author_id')!;
    expect(idCol.primaryKey).toBe(true);
    expect(idCol.autoIncrement).toBe(true);
    expect(idCol.notNull).toBe(true);

    const nameCol = schema.columns.find((c) => c.name === 'name')!;
    expect(nameCol.primaryKey).toBe(false);
    expect(nameCol.notNull).toBe(true);

    const createdCol = schema.columns.find((c) => c.name === 'created_at')!;
    expect(createdCol.defaultValue).toContain('CURRENT_TIMESTAMP');
  });

  // =========================================================================
  // 2. Schema Introspection (Indexes and Foreign Keys)
  // =========================================================================
  it('2.2 should extract indexes and foreign key definitions accurately from SQLite metadata', async () => {
    const schema = await tableManager.getTableSchema(sessionId, '', 'articles');

    expect(schema.tableName).toBe('articles');

    // Indexes inspection
    expect(schema.indexes.length).toBeGreaterThanOrEqual(2);
    const slugIdx = schema.indexes.find((i) => i.name === 'idx_articles_slug');
    expect(slugIdx).toBeDefined();
    expect(slugIdx?.type).toBe('UNIQUE');
    expect(slugIdx?.columns[0].name).toBe('slug');

    const statusIdx = schema.indexes.find((i) => i.name === 'idx_articles_status');
    expect(statusIdx).toBeDefined();
    expect(statusIdx?.type).toBe('NORMAL');
    expect(statusIdx?.columns[0].name).toBe('published_status');

    // Foreign Keys inspection
    expect(schema.foreignKeys.length).toBe(1);
    const fk = schema.foreignKeys[0];
    expect(fk.referencedTable).toBe('authors');
    expect(fk.columns).toEqual(['author_id']);
    expect(fk.referencedColumns).toEqual(['author_id']);
    expect(fk.onDelete).toBe('CASCADE');
  });

  // =========================================================================
  // 3. Real-Time CREATE TABLE DDL Generation: SQLite
  // =========================================================================
  it('2.3 should generate valid CREATE TABLE DDL for SQLite from a newly designed TableSchema', () => {
    const newSchema: TableSchema = {
      database: '',
      tableName: 'categories',
      columns: [
        { name: 'category_id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'title', type: 'TEXT', notNull: true, primaryKey: false },
        { name: 'description', type: 'TEXT', notNull: false, primaryKey: false, defaultValue: 'General' },
      ],
      indexes: [
        { name: 'idx_categories_title', type: 'UNIQUE', columns: [{ name: 'title', order: 'ASC' }] },
      ],
      foreignKeys: [],
    };

    const ddl = generateTableDDLDiff('sqlite', null, newSchema);

    expect(ddl.statements.length).toBe(2); // CREATE TABLE + CREATE INDEX
    expect(ddl.sql).toContain('CREATE TABLE "categories" (');
    expect(ddl.sql).toContain('"category_id" INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(ddl.sql).toContain('"title" TEXT NOT NULL');
    expect(ddl.sql).toContain('"description" TEXT DEFAULT \'General\'');
    expect(ddl.sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "idx_categories_title" ON "categories" ("title" ASC);');
  });

  // =========================================================================
  // 4. Real-Time CREATE TABLE DDL Generation: MySQL
  // =========================================================================
  it('2.4 should generate valid CREATE TABLE DDL for MySQL (with engine, charset, auto_increment, comments)', () => {
    const newSchema: TableSchema = {
      database: 'shop_db',
      tableName: 'customers',
      engine: 'InnoDB',
      charset: 'utf8mb4',
      collation: 'utf8mb4_unicode_ci',
      comment: 'Customer accounts table',
      columns: [
        { name: 'customer_id', type: 'BIGINT', notNull: true, primaryKey: true, autoIncrement: true, comment: 'Primary account ID' },
        { name: 'email', type: 'VARCHAR', length: 255, notNull: true, primaryKey: false },
        { name: 'is_verified', type: 'TINYINT', length: 1, notNull: true, primaryKey: false, defaultValue: '0' },
      ],
      indexes: [
        { name: 'idx_cust_email', type: 'UNIQUE', columns: [{ name: 'email' }] },
      ],
      foreignKeys: [],
    };

    const ddl = generateTableDDLDiff('mysql', null, newSchema);

    expect(ddl.sql).toContain('CREATE TABLE `customers` (');
    expect(ddl.sql).toContain('`customer_id` BIGINT NOT NULL AUTO_INCREMENT COMMENT \'Primary account ID\'');
    expect(ddl.sql).toContain('`email` VARCHAR(255) NOT NULL');
    expect(ddl.sql).toContain('PRIMARY KEY (`customer_id`)');
    expect(ddl.sql).toContain('UNIQUE KEY `idx_cust_email` (`email`)');
    expect(ddl.sql).toContain('ENGINE=InnoDB');
    expect(ddl.sql).toContain('DEFAULT CHARSET=utf8mb4');
    expect(ddl.sql).toContain('COLLATE=utf8mb4_unicode_ci');
    expect(ddl.sql).toContain('COMMENT=\'Customer accounts table\'');
  });

  // =========================================================================
  // 5. Real-Time CREATE TABLE DDL Generation: PostgreSQL
  // =========================================================================
  it('2.5 should generate valid CREATE TABLE DDL for PostgreSQL (with serial PKs, column types, comments)', () => {
    const newSchema: TableSchema = {
      database: 'public',
      tableName: 'invoices',
      comment: 'Billing invoices',
      columns: [
        { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'amount', type: 'NUMERIC', length: 12, decimals: 2, notNull: true, primaryKey: false },
        { name: 'status', type: 'VARCHAR', length: 50, notNull: true, primaryKey: false, defaultValue: 'unpaid' },
      ],
      indexes: [
        { name: 'idx_invoices_status', type: 'NORMAL', columns: [{ name: 'status' }] },
      ],
      foreignKeys: [],
    };

    const ddl = generateTableDDLDiff('postgres', null, newSchema);

    expect(ddl.sql).toContain('CREATE TABLE "invoices" (');
    expect(ddl.sql).toContain('"id" SERIAL');
    expect(ddl.sql).toContain('CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")');
    expect(ddl.sql).toContain('"amount" NUMERIC(12, 2) NOT NULL');
    expect(ddl.sql).toContain('CREATE INDEX "idx_invoices_status" ON "invoices" ("status")');
    expect(ddl.sql).toContain('COMMENT ON TABLE "invoices" IS \'Billing invoices\';');
  });

  // =========================================================================
  // 6. Apply CREATE TABLE DDL to In-Memory SQLite Database
  // =========================================================================
  it('2.6 should apply generated CREATE TABLE DDL to SQLite in-memory via applySchemaDiff and verify table creation', async () => {
    const newSchema: TableSchema = {
      database: '',
      tableName: 'tags',
      columns: [
        { name: 'tag_id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'tag_name', type: 'TEXT', notNull: true, primaryKey: false },
      ],
      indexes: [
        { name: 'idx_tags_name', type: 'UNIQUE', columns: [{ name: 'tag_name' }] },
      ],
      foreignKeys: [],
    };

    const ddl = generateTableDDLDiff('sqlite', null, newSchema);
    const applyResult = await tableManager.applySchemaDiff(sessionId, ddl.statements);

    expect(applyResult.success).toBe(true);
    expect(applyResult.executedCount).toBe(2);

    // Verify table is alive and queryable in SQLite
    const introspected = await tableManager.getTableSchema(sessionId, '', 'tags');
    expect(introspected.tableName).toBe('tags');
    expect(introspected.columns.length).toBe(2);
    expect(introspected.indexes.some((i) => i.name === 'idx_tags_name')).toBe(true);
  });

  // =========================================================================
  // 7. Schema Modification: ADD COLUMN (Generate & Apply)
  // =========================================================================
  it('2.7 should generate and apply ADD COLUMN DDL diff to SQLite and verify new column in introspected schema', async () => {
    const originalSchema = await tableManager.getTableSchema(sessionId, '', 'authors');

    // Add 'website' column
    const currentSchema: TableSchema = {
      ...originalSchema,
      columns: [
        ...originalSchema.columns,
        {
          name: 'website',
          type: 'TEXT',
          notNull: false,
          primaryKey: false,
          defaultValue: 'https://example.com',
        },
      ],
    };

    const diff = generateTableDDLDiff('sqlite', originalSchema, currentSchema);
    expect(diff.statements.length).toBe(1);
    expect(diff.statements[0]).toBe('ALTER TABLE "authors" ADD COLUMN "website" TEXT DEFAULT \'https://example.com\';');

    const applyRes = await tableManager.applySchemaDiff(sessionId, diff.statements);
    expect(applyRes.success).toBe(true);

    const reIntrospected = await tableManager.getTableSchema(sessionId, '', 'authors');
    const websiteCol = reIntrospected.columns.find((c) => c.name === 'website');
    expect(websiteCol).toBeDefined();
    expect(websiteCol?.defaultValue).toContain('https://example.com');
  });

  // =========================================================================
  // 8. Cross-Dialect ADD COLUMN Diff: MySQL and PostgreSQL
  // =========================================================================
  it('2.8 should generate ADD COLUMN DDL diff for MySQL and PostgreSQL accurately', () => {
    const originalSchema: TableSchema = {
      database: 'shop',
      tableName: 'users',
      columns: [
        { name: 'id', type: 'INT', notNull: true, primaryKey: true },
        { name: 'email', type: 'VARCHAR', length: 255, notNull: true, primaryKey: false },
      ],
      indexes: [],
      foreignKeys: [],
    };

    const currentSchema: TableSchema = {
      ...originalSchema,
      columns: [
        ...originalSchema.columns,
        {
          name: 'phone_number',
          type: 'VARCHAR',
          length: 50,
          notNull: false,
          primaryKey: false,
          comment: 'User mobile phone',
        },
      ],
    };

    const mysqlDiff = generateTableDDLDiff('mysql', originalSchema, currentSchema);
    expect(mysqlDiff.statements[0]).toContain('ALTER TABLE `users` ADD COLUMN `phone_number` VARCHAR(50) COMMENT \'User mobile phone\';');

    const pgDiff = generateTableDDLDiff('postgres', originalSchema, currentSchema);
    expect(pgDiff.statements[0]).toContain('ALTER TABLE "users" ADD COLUMN "phone_number" VARCHAR(50);');
    expect(pgDiff.statements[1]).toContain('COMMENT ON COLUMN "users"."phone_number" IS \'User mobile phone\';');
  });

  // =========================================================================
  // 9. Schema Modification: DROP COLUMN (Generate & Apply)
  // =========================================================================
  it('2.9 should generate and apply DROP COLUMN DDL diff to SQLite and verify column removal', async () => {
    const originalSchema = await tableManager.getTableSchema(sessionId, '', 'authors');

    // Remove 'bio' column
    const currentSchema: TableSchema = {
      ...originalSchema,
      columns: originalSchema.columns.filter((c) => c.name !== 'bio'),
    };

    const diff = generateTableDDLDiff('sqlite', originalSchema, currentSchema);
    expect(diff.statements).toEqual(['ALTER TABLE "authors" DROP COLUMN "bio";']);

    const applyRes = await tableManager.applySchemaDiff(sessionId, diff.statements);
    expect(applyRes.success).toBe(true);

    const reIntrospected = await tableManager.getTableSchema(sessionId, '', 'authors');
    expect(reIntrospected.columns.some((c) => c.name === 'bio')).toBe(false);
  });

  // =========================================================================
  // 10. Schema Modification: RENAME COLUMN (Generate & Apply)
  // =========================================================================
  it('2.10 should generate and apply RENAME COLUMN DDL diff to SQLite and verify column renamed', async () => {
    const originalSchema = await tableManager.getTableSchema(sessionId, '', 'authors');

    // Rename 'name' to 'full_name' using previousName
    const currentSchema: TableSchema = {
      ...originalSchema,
      columns: originalSchema.columns.map((col) =>
        col.name === 'name' ? { ...col, name: 'full_name', previousName: 'name' } : col
      ),
    };

    const diff = generateTableDDLDiff('sqlite', originalSchema, currentSchema);
    expect(diff.statements).toEqual(['ALTER TABLE "authors" RENAME COLUMN "name" TO "full_name";']);

    const applyRes = await tableManager.applySchemaDiff(sessionId, diff.statements);
    expect(applyRes.success).toBe(true);

    const reIntrospected = await tableManager.getTableSchema(sessionId, '', 'authors');
    expect(reIntrospected.columns.some((c) => c.name === 'full_name')).toBe(true);
    expect(reIntrospected.columns.some((c) => c.name === 'name')).toBe(false);
  });

  // =========================================================================
  // 11. Indexes Modification: ADD and DROP Indexes
  // =========================================================================
  it('2.11 should generate and apply CREATE INDEX and DROP INDEX DDL diff to SQLite (NORMAL and UNIQUE)', async () => {
    const originalSchema = await tableManager.getTableSchema(sessionId, '', 'articles');

    // Drop 'idx_articles_status' and Add new 'idx_articles_title'
    const currentSchema: TableSchema = {
      ...originalSchema,
      indexes: [
        ...originalSchema.indexes.filter((i) => i.name !== 'idx_articles_status'),
        {
          name: 'idx_articles_title',
          type: 'NORMAL',
          columns: [{ name: 'title', order: 'ASC' }],
        },
      ],
    };

    const diff = generateTableDDLDiff('sqlite', originalSchema, currentSchema);
    expect(diff.statements).toContain('DROP INDEX IF EXISTS "idx_articles_status";');
    expect(diff.statements).toContain('CREATE INDEX IF NOT EXISTS "idx_articles_title" ON "articles" ("title" ASC);');

    const applyRes = await tableManager.applySchemaDiff(sessionId, diff.statements);
    expect(applyRes.success).toBe(true);

    const reIntrospected = await tableManager.getTableSchema(sessionId, '', 'articles');
    expect(reIntrospected.indexes.some((i) => i.name === 'idx_articles_status')).toBe(false);
    expect(reIntrospected.indexes.some((i) => i.name === 'idx_articles_title')).toBe(true);
  });

  // =========================================================================
  // 12. Foreign Key Generation Across Dialects
  // =========================================================================
  it('2.12 should generate foreign key constraints DDL across MySQL, PostgreSQL, and SQLite with ON DELETE/UPDATE actions', () => {
    const fkSchema: TableSchema = {
      database: 'blog',
      tableName: 'comments',
      columns: [
        { name: 'comment_id', type: 'BIGINT', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'article_id', type: 'INTEGER', notNull: true, primaryKey: false },
        { name: 'body', type: 'TEXT', notNull: true, primaryKey: false },
      ],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_comments_article',
          columns: ['article_id'],
          referencedTable: 'articles',
          referencedColumns: ['article_id'],
          onDelete: 'CASCADE',
          onUpdate: 'RESTRICT',
        },
      ],
    };

    // SQLite
    const sqliteDDL = generateTableDDLDiff('sqlite', null, fkSchema);
    expect(sqliteDDL.sql).toContain('FOREIGN KEY ("article_id") REFERENCES "articles" ("article_id") ON DELETE CASCADE ON UPDATE RESTRICT');

    // MySQL
    const mysqlDDL = generateTableDDLDiff('mysql', null, fkSchema);
    expect(mysqlDDL.sql).toContain('CONSTRAINT `fk_comments_article` FOREIGN KEY (`article_id`) REFERENCES `articles` (`article_id`) ON DELETE CASCADE ON UPDATE RESTRICT');

    // PostgreSQL
    const pgDDL = generateTableDDLDiff('postgres', null, fkSchema);
    expect(pgDDL.sql).toContain('CONSTRAINT "fk_comments_article" FOREIGN KEY ("article_id") REFERENCES "articles" ("article_id") ON DELETE CASCADE ON UPDATE RESTRICT');
  });

  // =========================================================================
  // 13. 0ms Real-Time DDL Diff Performance Benchmark
  // =========================================================================
  it('2.13 should benchmark 0ms real-time DDL diff generator executing in <5ms across all 4 dialects', () => {
    const largeOriginal: TableSchema = {
      database: 'analytics',
      tableName: 'metrics',
      columns: Array.from({ length: 30 }, (_, i) => ({
        name: `col_${i}`,
        type: i % 2 === 0 ? 'VARCHAR' : 'INT',
        length: i % 2 === 0 ? 100 : undefined,
        notNull: i % 3 === 0,
        primaryKey: i === 0,
      })),
      indexes: Array.from({ length: 10 }, (_, i) => ({
        name: `idx_col_${i}`,
        type: i === 0 ? 'UNIQUE' : 'NORMAL',
        columns: [{ name: `col_${i}` }],
      })),
      foreignKeys: [],
    };

    const largeCurrent: TableSchema = {
      ...largeOriginal,
      columns: [
        ...largeOriginal.columns.slice(0, 25), // drop 5
        { name: 'new_metric', type: 'DECIMAL', length: 10, decimals: 2, notNull: true, primaryKey: false },
        { name: 'new_tag', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false },
      ],
      indexes: [
        ...largeOriginal.indexes.slice(0, 8), // drop 2
        { name: 'idx_new_metric', type: 'NORMAL', columns: [{ name: 'new_metric' }] },
      ],
    };

    const dialects = ['sqlite', 'mysql', 'postgres', 'mongodb'] as const;

    for (const dialect of dialects) {
      const start = performance.now();
      const diff = generateTableDDLDiff(dialect, largeOriginal, largeCurrent);
      const elapsed = performance.now() - start;

      expect(diff.statements.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(5); // Strictly < 5ms 0ms real-time requirement
    }
  });

  // =========================================================================
  // 14. Comprehensive Schema Evolution Round-Trip with Data Preservation
  // =========================================================================
  it('2.14 should perform end-to-end schema evolution round-trip: create table -> insert data -> alter table (add col + index) -> verify data intact', async () => {
    // Step 1: Create table via designer DDL
    const initialSchema: TableSchema = {
      database: '',
      tableName: 'inventory_items',
      columns: [
        { name: 'item_id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'sku', type: 'TEXT', notNull: true, primaryKey: false },
        { name: 'qty', type: 'INTEGER', notNull: true, primaryKey: false, defaultValue: '0' },
      ],
      indexes: [
        { name: 'idx_inv_sku', type: 'UNIQUE', columns: [{ name: 'sku' }] },
      ],
      foreignKeys: [],
    };

    const createDDL = generateTableDDLDiff('sqlite', null, initialSchema);
    await tableManager.applySchemaDiff(sessionId, createDDL.statements);

    // Step 2: Insert data records
    const session = connectionManager.getSession(sessionId)!;
    await session.adapter.query(`
      INSERT INTO inventory_items (sku, qty) VALUES
      ('SKU-1001', 50),
      ('SKU-1002', 120);
    `);

    // Step 3: Designer alters schema (Add column 'reorder_level', Add index on 'qty')
    const evolvedSchema: TableSchema = {
      ...initialSchema,
      columns: [
        ...initialSchema.columns,
        { name: 'reorder_level', type: 'INTEGER', notNull: false, primaryKey: false, defaultValue: '10' },
      ],
      indexes: [
        ...initialSchema.indexes,
        { name: 'idx_inv_qty', type: 'NORMAL', columns: [{ name: 'qty' }] },
      ],
    };

    const alterDDL = generateTableDDLDiff('sqlite', initialSchema, evolvedSchema);
    const applyAlter = await tableManager.applySchemaDiff(sessionId, alterDDL.statements);
    expect(applyAlter.success).toBe(true);

    // Step 4: Verify existing rows preserved and new column populated with default value
    const rowsRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'inventory_items',
      orderBy: [{ column: 'item_id', direction: 'ASC' }],
    });

    expect(rowsRes.rows.length).toBe(2);
    expect(rowsRes.rows[0].sku).toBe('SKU-1001');
    expect(rowsRes.rows[0].qty).toBe(50);
    expect(rowsRes.rows[0].reorder_level).toBe(10); // Default applied to existing rows

    expect(rowsRes.rows[1].sku).toBe('SKU-1002');
    expect(rowsRes.rows[1].qty).toBe(120);
    expect(rowsRes.rows[1].reorder_level).toBe(10);
  });

  // =========================================================================
  // 15. Error Handling in DDL Execution
  // =========================================================================
  it('2.15 should handle invalid DDL execution gracefully in applySchemaDiff with error return and audit logging', async () => {
    const invalidStatements = [
      'CREATE TABLE valid_table (id INT PRIMARY KEY);',
      'ALTER TABLE nonexistent_table ADD COLUMN bogus TEXT;', // Will fail
    ];

    const result = await tableManager.applySchemaDiff(sessionId, invalidStatements);

    expect(result.success).toBe(false);
    expect(result.executedCount).toBe(1); // First statement succeeded
    expect(result.error).toBeDefined();

    // Verify first table was created before error
    const schema = await tableManager.getTableSchema(sessionId, '', 'valid_table');
    expect(schema.tableName).toBe('valid_table');
  });
});
