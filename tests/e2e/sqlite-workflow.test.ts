// @vitest-environment node
// Convenience Root Runner for SQLite E2E Acceptance Workflow
// Direct mapping to Acceptance Criterion:
// "SQLite local database creation, table schema inspection, and query execution pass via automated tests."

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { SQLiteFixture, createSQLiteFixture } from '../fixtures/sqlite-fixture';

describe('E2E Root Runner: SQLite Local Workflow Acceptance', () => {
  let db: SQLiteFixture;
  let attachedDbPath: string;

  beforeEach(() => {
    const runId = crypto.randomUUID();
    const tempDir = path.join(os.tmpdir(), `unwalldb-root-sqlite-${runId}`);
    fs.mkdirSync(tempDir, { recursive: true });

    const mainDbPath = path.join(tempDir, 'unwalldb-primary.db');
    attachedDbPath = path.join(tempDir, 'unwalldb-attached.db');

    db = createSQLiteFixture({
      filePath: mainDbPath,
      enableWAL: true,
      pageSize: 4096,
    });
  });

  afterEach(() => {
    if (db) {
      db.teardown();
    }
    if (fs.existsSync(attachedDbPath)) {
      try {
        fs.unlinkSync(attachedDbPath);
      } catch {
        // Safe cleanup
      }
    }
  });

  it('verifies live SQLite local file creation, WAL mode, table creation, schema inspection, query execution, and attach database', () => {
    // 1. Verify file exists on disk and WAL pragma is active
    expect(fs.existsSync(db.filePath)).toBe(true);
    expect(String(db.getPragma('journal_mode')).toLowerCase()).toBe('wal');
    expect(Number(db.getPragma('page_size'))).toBe(4096);

    // 2. Execute table DDL
    db.exec(`
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL
      );
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        total REAL NOT NULL,
        status TEXT NOT NULL,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);

    // 3. Inspect schema via PRAGMA table_info
    const customerSchema = db.getTableSchema('customers');
    expect(customerSchema.length).toBe(3);
    expect(customerSchema.find((c) => c.name === 'id')?.pk).toBe(1);
    expect(customerSchema.find((c) => c.name === 'name')?.notnull).toBe(1);

    const orderSchema = db.getTableSchema('orders');
    expect(orderSchema.length).toBe(4);
    expect(orderSchema.map((c) => c.name)).toEqual(['id', 'customer_id', 'total', 'status']);

    // 4. Insert records
    db.insert('customers', [
      { name: 'Acme Corp', email: 'contact@acme.com' },
      { name: 'Beta Industries', email: 'info@beta.com' },
    ]);
    db.insert('orders', [
      { customer_id: 1, total: 1250.5, status: 'completed' },
      { customer_id: 1, total: 340.0, status: 'completed' },
      { customer_id: 2, total: 890.0, status: 'pending' },
    ]);

    // 5. Query execution with JOIN and aggregation
    const report = db.query<{ name: string; total_spent: number; order_count: number }>(`
      SELECT 
        c.name,
        ROUND(SUM(o.total), 2) as total_spent,
        COUNT(o.id) as order_count
      FROM customers c
      JOIN orders o ON c.id = o.customer_id
      WHERE o.status = 'completed'
      GROUP BY c.id, c.name;
    `);

    expect(report.length).toBe(1);
    expect(report[0].name).toBe('Acme Corp');
    expect(report[0].total_spent).toBe(1590.5);
    expect(report[0].order_count).toBe(2);

    // 6. Test ATTACH DATABASE
    db.attachDatabase(attachedDbPath, 'archive');
    db.exec('CREATE TABLE archive.audit_summary (total_revenue REAL);');
    db.exec('INSERT INTO archive.audit_summary VALUES (1590.5);');

    const archiveRows = db.query<{ total_revenue: number }>('SELECT total_revenue FROM archive.audit_summary;');
    expect(archiveRows.length).toBe(1);
    expect(archiveRows[0].total_revenue).toBe(1590.5);

    db.detachDatabase('archive');
  });
});
