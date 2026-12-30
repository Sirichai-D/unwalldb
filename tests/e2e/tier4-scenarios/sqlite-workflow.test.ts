// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { SQLiteFixture, createSQLiteFixture } from '../../fixtures/sqlite-fixture';

describe('Tier 4 Scenario 1: SQLite Full Local Workflow & Acceptance Criteria', () => {
  let mainDb: SQLiteFixture;
  let secondaryDbPath: string;

  beforeEach(() => {
    const runId = crypto.randomUUID();
    const tempDir = path.join(os.tmpdir(), `unwalldb-e2e-${runId}`);
    fs.mkdirSync(tempDir, { recursive: true });

    const mainDbPath = path.join(tempDir, 'main-workflow.db');
    secondaryDbPath = path.join(tempDir, 'analytics-attached.db');

    mainDb = createSQLiteFixture({
      filePath: mainDbPath,
      enableWAL: true,
      pageSize: 4096,
    });
  });

  afterEach(() => {
    if (mainDb) {
      mainDb.teardown();
    }
    if (fs.existsSync(secondaryDbPath)) {
      try {
        fs.unlinkSync(secondaryDbPath);
      } catch {
        // Safe file cleanup
      }
    }
  });

  it('4.1.1 should create a live SQLite disk database and configure WAL journal mode', () => {
    expect(fs.existsSync(mainDb.filePath)).toBe(true);

    const journalMode = mainDb.getPragma('journal_mode');
    expect(String(journalMode).toLowerCase()).toBe('wal');

    const pageSize = mainDb.getPragma('page_size');
    expect(Number(pageSize)).toBe(4096);
  });

  it('4.1.2 should create tables and inspect schemas via PRAGMA table_info and sqlite_master', () => {
    // 1. Create customers table
    mainDb.exec(`
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // 2. Create orders table with foreign key
    mainDb.exec(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        total REAL NOT NULL,
        status TEXT NOT NULL,
        order_date TEXT NOT NULL,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);

    // 3. Inspect sqlite_master for created tables
    const tableList = mainDb.listTables();
    expect(tableList).toContain('customers');
    expect(tableList).toContain('orders');

    // 4. Introspect customer table schema via PRAGMA table_info
    const customerSchema = mainDb.getTableSchema('customers');
    expect(customerSchema.length).toBe(4);

    const colNames = customerSchema.map((c) => c.name);
    expect(colNames).toEqual(['id', 'name', 'email', 'created_at']);

    const idCol = customerSchema.find((c) => c.name === 'id')!;
    expect(idCol.type.toUpperCase()).toBe('INTEGER');
    expect(idCol.pk).toBe(1);

    const nameCol = customerSchema.find((c) => c.name === 'name')!;
    expect(nameCol.notnull).toBe(1);

    // 5. Introspect orders table schema
    const orderSchema = mainDb.getTableSchema('orders');
    expect(orderSchema.length).toBe(5);
    const orderCols = orderSchema.map((c) => c.name);
    expect(orderCols).toEqual(['id', 'customer_id', 'total', 'status', 'order_date']);
  });

  it('4.1.3 should bulk insert 100 customer records and 250 orders with foreign keys', () => {
    mainDb.exec(`
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        total REAL NOT NULL,
        status TEXT NOT NULL,
        order_date TEXT NOT NULL
      );
    `);

    // Generate 100 customers
    const customerRows = Array.from({ length: 100 }, (_, i) => ({
      name: `Customer ${i + 1}`,
      email: `customer_${i + 1}@unwalldb.dev`,
      created_at: new Date(2026, 0, 1 + (i % 30)).toISOString(),
    }));
    const insertedCustomers = mainDb.insert('customers', customerRows);
    expect(insertedCustomers).toBe(100);

    // Generate 250 orders
    const statuses = ['completed', 'pending', 'shipped', 'cancelled'];
    const orderRows = Array.from({ length: 250 }, (_, i) => ({
      customer_id: (i % 100) + 1,
      total: Number(((i * 13.7) % 500 + 10).toFixed(2)),
      status: statuses[i % statuses.length],
      order_date: new Date(2026, 1, 1 + (i % 28)).toISOString(),
    }));
    const insertedOrders = mainDb.insert('orders', orderRows);
    expect(insertedOrders).toBe(250);

    // Verify row counts
    const customerCount = mainDb.queryOne<{ count: number }>('SELECT count(*) as count FROM customers')!;
    expect(customerCount.count).toBe(100);

    const orderCount = mainDb.queryOne<{ count: number }>('SELECT count(*) as count FROM orders')!;
    expect(orderCount.count).toBe(250);
  });

  it('4.1.4 should execute complex analytical query (JOIN, GROUP BY, SUM, HAVING, ORDER BY, LIMIT)', () => {
    // Setup tables and seed data
    mainDb.exec(`
      CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT);
      CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER, total REAL, status TEXT);
    `);

    mainDb.insert('customers', [
      { name: 'Alice Enterprise', email: 'alice@corp.com' },
      { name: 'Bob Logistics', email: 'bob@logistic.com' },
      { name: 'Charlie Retail', email: 'charlie@shop.com' },
      { name: 'Diana Tech', email: 'diana@tech.io' },
    ]);

    mainDb.insert('orders', [
      { customer_id: 1, total: 1500.0, status: 'completed' },
      { customer_id: 1, total: 2500.0, status: 'completed' },
      { customer_id: 1, total: 400.0, status: 'pending' },
      { customer_id: 2, total: 8000.0, status: 'completed' },
      { customer_id: 3, total: 300.0, status: 'cancelled' },
      { customer_id: 4, total: 1200.0, status: 'completed' },
      { customer_id: 4, total: 1800.0, status: 'completed' },
    ]);

    // Analytical query: calculate revenue per customer for completed orders
    const querySql = `
      SELECT 
        c.id,
        c.name,
        COUNT(o.id) as order_count,
        ROUND(SUM(o.total), 2) as revenue
      FROM customers c
      JOIN orders o ON c.id = o.customer_id
      WHERE o.status = 'completed'
      GROUP BY c.id, c.name
      HAVING revenue > 1000
      ORDER BY revenue DESC
      LIMIT 10;
    `;

    const results = mainDb.query<{ id: number; name: string; order_count: number; revenue: number }>(querySql);

    expect(results.length).toBe(3);
    // Rank 1: Bob Logistics (8000.0)
    expect(results[0].name).toBe('Bob Logistics');
    expect(results[0].revenue).toBe(8000.0);
    expect(results[0].order_count).toBe(1);

    // Rank 2: Alice Enterprise (1500 + 2500 = 4000.0)
    expect(results[1].name).toBe('Alice Enterprise');
    expect(results[1].revenue).toBe(4000.0);
    expect(results[1].order_count).toBe(2);

    // Rank 3: Diana Tech (1200 + 1800 = 3000.0)
    expect(results[2].name).toBe('Diana Tech');
    expect(results[2].revenue).toBe(3000.0);
    expect(results[2].order_count).toBe(2);
  });

  it('4.1.5 should attach second database, transfer aggregated summary across databases, and detach cleanly', () => {
    // 1. Prepare main database
    mainDb.exec(`
      CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL, category TEXT);
    `);
    mainDb.insert('orders', [
      { id: 1, customer_id: 10, amount: 250.0, category: 'hardware' },
      { id: 2, customer_id: 20, amount: 150.0, category: 'software' },
      { id: 3, customer_id: 10, amount: 500.0, category: 'hardware' },
    ]);

    // 2. Attach secondary database
    mainDb.attachDatabase(secondaryDbPath, 'analytics');

    // 3. Create table in attached database
    mainDb.exec(`
      CREATE TABLE analytics.category_summary (
        category TEXT PRIMARY KEY,
        order_count INTEGER,
        total_amount REAL
      );
    `);

    // 4. Cross-database INSERT ... SELECT from main to analytics
    mainDb.exec(`
      INSERT INTO analytics.category_summary (category, order_count, total_amount)
      SELECT category, count(*), sum(amount)
      FROM main.orders
      GROUP BY category;
    `);

    // 5. Query attached database table
    const summaries = mainDb.query<{ category: string; order_count: number; total_amount: number }>(
      'SELECT * FROM analytics.category_summary ORDER BY category;'
    );

    expect(summaries.length).toBe(2);
    expect(summaries[0].category).toBe('hardware');
    expect(summaries[0].total_amount).toBe(750.0);
    expect(summaries[0].order_count).toBe(2);

    expect(summaries[1].category).toBe('software');
    expect(summaries[1].total_amount).toBe(150.0);
    expect(summaries[1].order_count).toBe(1);

    // 6. Detach database cleanly
    mainDb.detachDatabase('analytics');

    // 7. Verifying query to detached database now fails as expected
    expect(() => mainDb.query('SELECT * FROM analytics.category_summary')).toThrow();
  });
});
