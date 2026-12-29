// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { generateSQLiteAlter, generateSQLiteCreate } from '../../src/shared/ddl/sqlite-table-ddl';
import { generatePostgresAlter } from '../../src/shared/ddl/postgres-table-ddl';
import type { TableSchema } from '../../src/shared/types/designer';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import * as path from 'node:path';
import * as fs from 'node:fs';

describe('Empirical Re-verification Stress Suite (Milestone 6 Remediation)', () => {
  // =========================================================================
  // Mission 1: SQLite ALTER statement ordering & node:sqlite execution
  // =========================================================================
  describe('Mission 1: SQLite DROP INDEX before DROP COLUMN & Real Execution', () => {
    let db: DatabaseSync;

    beforeEach(() => {
      db = new DatabaseSync(':memory:');
    });

    it('1.1 Drops multiple indexed columns with composite, unique, and normal indexes', () => {
      const orig: TableSchema = {
        database: 'main',
        tableName: 'multi_index_table',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'col_a', type: 'TEXT', notNull: false, primaryKey: false },
          { name: 'col_b', type: 'TEXT', notNull: false, primaryKey: false },
          { name: 'col_c', type: 'INTEGER', notNull: false, primaryKey: false },
          { name: 'col_keep', type: 'TEXT', notNull: true, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_normal_a', type: 'NORMAL', columns: [{ name: 'col_a' }] },
          { name: 'idx_unique_b', type: 'UNIQUE', columns: [{ name: 'col_b' }] },
          { name: 'idx_comp_bc', type: 'NORMAL', columns: [{ name: 'col_b' }, { name: 'col_c' }] },
        ],
        foreignKeys: [],
      };

      const createRes = generateSQLiteCreate(orig);
      for (const stmt of createRes.statements) {
        db.exec(stmt);
      }

      // Insert test records
      db.exec(`
        INSERT INTO multi_index_table (id, col_a, col_b, col_c, col_keep)
        VALUES (1, 'val_a', 'val_b', 42, 'keep_me');
      `);

      // Current schema: drop col_a, col_b, col_c and all their indexes, keep col_keep, add new_col
      const curr: TableSchema = {
        database: 'main',
        tableName: 'multi_index_table',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'col_keep', type: 'TEXT', notNull: true, primaryKey: false },
          { name: 'new_col', type: 'REAL', notNull: false, defaultValue: '3.14', primaryKey: false },
        ],
        indexes: [
          { name: 'idx_new_col', type: 'NORMAL', columns: [{ name: 'new_col' }] },
        ],
        foreignKeys: [],
      };

      const alterRes = generateSQLiteAlter(orig, curr);

      // Verify that all DROP INDEX statements appear before any DROP COLUMN statement
      const dropIndexIndices = alterRes.statements
        .map((s, idx) => (s.startsWith('DROP INDEX') ? idx : -1))
        .filter((idx) => idx !== -1);
      const dropColIndices = alterRes.statements
        .map((s, idx) => (s.includes('DROP COLUMN') ? idx : -1))
        .filter((idx) => idx !== -1);

      expect(dropIndexIndices.length).toBe(3);
      expect(dropColIndices.length).toBe(3);

      const maxDropIndexPos = Math.max(...dropIndexIndices);
      const minDropColPos = Math.min(...dropColIndices);

      expect(maxDropIndexPos).toBeLessThan(minDropColPos);

      // EMPIRICAL EXECUTION: Run all statements directly on SQLite DatabaseSync
      for (const stmt of alterRes.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }

      // Verify table state and row preservation
      const rows = db.prepare('SELECT * FROM multi_index_table;').all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(1);
      expect(rows[0].col_keep).toBe('keep_me');
      expect(rows[0].new_col).toBe(3.14);
      expect(rows[0].col_a).toBeUndefined();
      expect(rows[0].col_b).toBeUndefined();
      expect(rows[0].col_c).toBeUndefined();
    });

    it('1.2 Renames table AND drops indexed column in one ALTER sequence', () => {
      const orig: TableSchema = {
        database: 'main',
        tableName: 'old_orders',
        columns: [
          { name: 'order_id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'tracking_num', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [
          { name: 'idx_tracking', type: 'NORMAL', columns: [{ name: 'tracking_num' }] },
        ],
        foreignKeys: [],
      };

      for (const s of generateSQLiteCreate(orig).statements) {
        db.exec(s);
      }
      db.exec("INSERT INTO old_orders (order_id, tracking_num) VALUES (1001, 'TRK-999');");

      const curr: TableSchema = {
        database: 'main',
        tableName: 'new_orders',
        columns: [
          { name: 'order_id', type: 'INTEGER', notNull: true, primaryKey: true },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const alterRes = generateSQLiteAlter(orig, curr);

      // Verify sequence: Rename table -> Drop index -> Drop column
      const renameTableIdx = alterRes.statements.findIndex((s) => s.includes('RENAME TO "new_orders"'));
      const dropIdxIdx = alterRes.statements.findIndex((s) => s.includes('DROP INDEX'));
      const dropColIdx = alterRes.statements.findIndex((s) => s.includes('DROP COLUMN'));

      expect(renameTableIdx).toBeGreaterThanOrEqual(0);
      expect(dropIdxIdx).toBeGreaterThanOrEqual(0);
      expect(dropColIdx).toBeGreaterThanOrEqual(0);

      expect(renameTableIdx).toBeLessThan(dropIdxIdx);
      expect(dropIdxIdx).toBeLessThan(dropColIdx);

      // Execute on in-memory db
      for (const stmt of alterRes.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }

      const rows = db.prepare('SELECT * FROM new_orders;').all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0].order_id).toBe(1001);
      expect(rows[0].tracking_num).toBeUndefined();
    });
  });

  // =========================================================================
  // Mission 2: PostgreSQL ALTER Primary Key constraints
  // =========================================================================
  describe('Mission 2: PostgreSQL ALTER Primary Key constraints', () => {
    it('2.1 Generates DROP CONSTRAINT and ADD CONSTRAINT when PK changes from single to composite', () => {
      const orig: TableSchema = {
        database: 'postgres',
        tableName: 'departments',
        columns: [
          { name: 'tenant_id', type: 'INT', notNull: true, primaryKey: false },
          { name: 'dept_id', type: 'INT', notNull: true, primaryKey: true },
          { name: 'name', type: 'VARCHAR', length: 50, notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'postgres',
        tableName: 'departments',
        columns: [
          { name: 'tenant_id', type: 'INT', notNull: true, primaryKey: true },
          { name: 'dept_id', type: 'INT', notNull: true, primaryKey: true },
          { name: 'name', type: 'VARCHAR', length: 50, notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const res = generatePostgresAlter(orig, curr);
      expect(res.statements).toContain('ALTER TABLE "departments" DROP CONSTRAINT IF EXISTS "departments_pkey";');
      expect(res.statements).toContain('ALTER TABLE "departments" ADD CONSTRAINT "departments_pkey" PRIMARY KEY ("tenant_id", "dept_id");');
    });

    it('2.2 Generates DROP CONSTRAINT when primary key is removed entirely', () => {
      const orig: TableSchema = {
        database: 'postgres',
        tableName: 'raw_logs',
        columns: [
          { name: 'log_id', type: 'BIGINT', notNull: true, primaryKey: true },
          { name: 'message', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'postgres',
        tableName: 'raw_logs',
        columns: [
          { name: 'log_id', type: 'BIGINT', notNull: true, primaryKey: false },
          { name: 'message', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const res = generatePostgresAlter(orig, curr);
      expect(res.statements).toContain('ALTER TABLE "raw_logs" DROP CONSTRAINT IF EXISTS "raw_logs_pkey";');
      const addPkStmt = res.statements.find((s) => s.includes('ADD CONSTRAINT') && s.includes('PRIMARY KEY'));
      expect(addPkStmt).toBeUndefined();
    });

    it('2.3 Generates ADD CONSTRAINT when primary key is added to table that had none', () => {
      const orig: TableSchema = {
        database: 'postgres',
        tableName: 'events',
        columns: [
          { name: 'event_uuid', type: 'UUID', notNull: true, primaryKey: false },
          { name: 'event_type', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'postgres',
        tableName: 'events',
        columns: [
          { name: 'event_uuid', type: 'UUID', notNull: true, primaryKey: true },
          { name: 'event_type', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const res = generatePostgresAlter(orig, curr);
      const dropPkStmt = res.statements.find((s) => s.includes('DROP CONSTRAINT') && s.includes('pkey'));
      expect(dropPkStmt).toBeUndefined();
      expect(res.statements).toContain('ALTER TABLE "events" ADD CONSTRAINT "events_pkey" PRIMARY KEY ("event_uuid");');
    });

    it('2.4 Handles Thai unicode and reserved keywords in PK columns and table names', () => {
      const orig: TableSchema = {
        database: 'postgres',
        tableName: 'ตาราง_order',
        columns: [
          { name: 'select', type: 'INT', notNull: true, primaryKey: true },
          { name: 'รหัส สินค้า', type: 'VARCHAR', length: 30, notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'postgres',
        tableName: 'ตาราง_order',
        columns: [
          { name: 'select', type: 'INT', notNull: true, primaryKey: false },
          { name: 'รหัส สินค้า', type: 'VARCHAR', length: 30, notNull: true, primaryKey: true },
        ],
        indexes: [],
        foreignKeys: [],
      };

      const res = generatePostgresAlter(orig, curr);
      expect(res.statements).toContain('ALTER TABLE "ตาราง_order" DROP CONSTRAINT IF EXISTS "ตาราง_order_pkey";');
      expect(res.statements).toContain('ALTER TABLE "ตาราง_order" ADD CONSTRAINT "ตาราง_order_pkey" PRIMARY KEY ("รหัส สินค้า");');
    });
  });

  // =========================================================================
  // Mission 3: SQLite getTableSchema sqlite_autoindex_* filtering
  // =========================================================================
  describe('Mission 3: SQLite getTableSchema filters sqlite_autoindex_*', () => {
    const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_m6_stress_logs');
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
        id: 'sqlite-m6-stress',
        name: 'SQLite Stress Test',
        dialect: 'sqlite' as const,
        filePath: ':memory:',
      };
      await connectionManager.saveProfile(profile);
      const conn = await connectionManager.connect(profile.id);
      sessionId = conn.sessionId;
    });

    it('3.1 Filters out autoindexes from both PRIMARY KEY and UNIQUE column constraints, but keeps user-defined indexes', async () => {
      const session = connectionManager.getSession(sessionId)!;
      // In SQLite, UNIQUE column creates sqlite_autoindex_table_1 (origin: 'u')
      // PRIMARY KEY column creates sqlite_autoindex_table_2 (origin: 'pk')
      await session.adapter.query(`
        CREATE TABLE customers (
          cust_id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          phone TEXT,
          status TEXT
        );
      `);
      // User creates normal and unique indexes
      await session.adapter.query('CREATE INDEX idx_customers_phone ON customers (phone);');
      await session.adapter.query('CREATE UNIQUE INDEX idx_customers_status ON customers (status);');

      const schema = await tableManager.getTableSchema(sessionId, 'main', 'customers');

      expect(schema.tableName).toBe('customers');
      expect(schema.columns).toHaveLength(4);

      // Verify that NO index starts with sqlite_autoindex_
      const autoIndexes = schema.indexes.filter((i) => i.name.startsWith('sqlite_autoindex_'));
      expect(autoIndexes).toHaveLength(0);

      // Verify that user-defined indexes are preserved
      const userIndexNames = schema.indexes.map((i) => i.name);
      expect(userIndexNames).toContain('idx_customers_phone');
      expect(userIndexNames).toContain('idx_customers_status');
      expect(schema.indexes).toHaveLength(2);

      // Verify round-trip DDL generation: Re-generating CREATE TABLE from this schema
      // must NOT include CREATE INDEX ... "sqlite_autoindex_..." and must execute cleanly on SQLite
      const roundTripDdl = generateSQLiteCreate(schema);
      const db = new DatabaseSync(':memory:');
      for (const stmt of roundTripDdl.statements) {
        expect(() => db.exec(stmt)).not.toThrow();
      }
    });

    it('3.2 Composite PRIMARY KEY table also has zero leaked autoindexes in schema.indexes', async () => {
      const session = connectionManager.getSession(sessionId)!;
      await session.adapter.query(`
        CREATE TABLE composite_store (
          shop_id INTEGER,
          item_sku TEXT,
          stock INTEGER DEFAULT 0,
          PRIMARY KEY (shop_id, item_sku)
        );
      `);

      const schema = await tableManager.getTableSchema(sessionId, 'main', 'composite_store');
      expect(schema.tableName).toBe('composite_store');
      expect(schema.indexes).toHaveLength(0);

      // Primary keys are properly detected on the columns
      const pkCols = schema.columns.filter((c) => c.primaryKey).map((c) => c.name);
      expect(pkCols).toEqual(['shop_id', 'item_sku']);
    });
  });
});
