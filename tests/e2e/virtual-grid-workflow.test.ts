// @vitest-environment node
/**
 * Milestone 8 - E2E Verification Track 1: Virtual Data Grid Workflow
 *
 * Genuine End-to-End integration tests using Node.js 24 native SQLite (DatabaseSync)
 * and the backend TableManager service.
 * Verifies querying, pagination, multi-column sorting, rich filtering,
 * inline cell edits with partial UPDATE generation, composite PK targeting,
 * no-PK fallback, SQL injection defenses, table statistics, and high-volume batching.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('E2E Virtual Data Grid Workflow (Node.js 24 SQLite DatabaseSync)', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_e2e_grid_logs');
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
      id: 'e2e-sqlite-grid-profile',
      name: 'SQLite E2E Grid In-Memory',
      dialect: 'sqlite',
      filePath: ':memory:',
    };

    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sessionId = connResult.sessionId;
    const session = connectionManager.getSession(sessionId)!;

    // 1. Products table (Single PK: id)
    await session.adapter.query(`
      CREATE TABLE products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT,
        price REAL NOT NULL,
        stock INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        description TEXT
      );
    `);

    await session.adapter.query(`
      INSERT INTO products (id, name, category, price, stock, is_active, description) VALUES
      (1, 'Mechanical Keyboard RGB', 'Peripherals', 129.99, 45, 1, 'Cherry MX switches with backlight'),
      (2, 'Wireless Ergonomic Mouse', 'Peripherals', 59.50, 120, 1, 'Rechargeable 2.4GHz + Bluetooth'),
      (3, 'UltraWide 34-inch Monitor', 'Displays', 499.00, 15, 1, 'WQHD 144Hz IPS curved panel'),
      (4, 'Noise-Cancelling Headphones', 'Audio', 199.99, 30, 1, 'Active noise cancellation ANC'),
      (5, 'Smart LED Desk Lamp', 'Furniture', 39.99, 80, 1, 'Color temperature control & timer'),
      (6, 'USB-C Multiport Dock', 'Accessories', 79.00, 60, 0, '10-in-1 HDMI 4K PD 100W'),
      (7, 'เก้าอี้เพื่อสุขภาพ Ergonomic Chair', 'Furniture', 350.00, 10, 1, 'ปรับระดับได้ Lumbar Support 🇹🇭'),
      (8, '4K Webcam with Microphone', 'Accessories', 89.90, 50, 1, 'Dual stereo mics and privacy cover'),
      (9, 'Refurbished Studio Monitor', 'Audio', 150.00, 0, 0, NULL),
      (10, 'Draft Product Placeholder', 'Accessories', 10.00, NULL, 0, NULL);
    `);

    // 2. Order Items table (Composite PK: order_id + item_id)
    await session.adapter.query(`
      CREATE TABLE order_items (
        order_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        unit_price REAL NOT NULL,
        quantity INTEGER NOT NULL,
        discount REAL DEFAULT 0.0,
        PRIMARY KEY (order_id, item_id)
      );
    `);

    await session.adapter.query(`
      INSERT INTO order_items (order_id, item_id, product_name, unit_price, quantity, discount) VALUES
      (1001, 1, 'Mechanical Keyboard RGB', 129.99, 2, 0.10),
      (1001, 2, 'Wireless Ergonomic Mouse', 59.50, 1, 0.00),
      (1002, 1, 'UltraWide 34-inch Monitor', 499.00, 1, 0.05),
      (1002, 2, 'USB-C Multiport Dock', 79.00, 2, 0.00),
      (1003, 1, 'Noise-Cancelling Headphones', 199.99, 1, 0.15);
    `);

    // 3. System Events table (NO Primary Key)
    await session.adapter.query(`
      CREATE TABLE system_events (
        event_time TEXT NOT NULL,
        event_type TEXT NOT NULL,
        user_name TEXT,
        ip_address TEXT,
        payload TEXT
      );
    `);

    await session.adapter.query(`
      INSERT INTO system_events (event_time, event_type, user_name, ip_address, payload) VALUES
      ('2026-11-13 01:00:00', 'LOGIN', 'alice', '192.168.1.10', '{"os": "Windows 11"}'),
      ('2026-11-13 01:05:00', 'UPDATE', 'alice', '192.168.1.10', '{"table": "products"}'),
      ('2026-11-13 01:10:00', 'LOGOUT', 'alice', '192.168.1.10', NULL),
      ('2026-11-13 02:00:00', 'LOGIN', 'somchai', '10.0.0.5', '{"os": "macOS Sonoma"}'),
      ('2026-11-13 02:30:00', 'QUERY', 'guest', NULL, NULL);
    `);

    // 4. Sensitive Vault table (Guarded table for SQL injection tests)
    await session.adapter.query(`
      CREATE TABLE sensitive_vault (
        vault_key TEXT PRIMARY KEY,
        secret_payload TEXT NOT NULL
      );
    `);

    await session.adapter.query(`
      INSERT INTO sensitive_vault (vault_key, secret_payload) VALUES
      ('MASTER_KEY', 'vault_master_secret_key_9999'),
      ('SSH_PASSPHRASE', 'top_secret_ssh_tunnel_passphrase');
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
  // 1. Query & Metadata Introspection
  // =========================================================================
  it('1.1 should query table data and return structured rows, column metadata, primaryKeys, and totalRowCount', async () => {
    const res = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      page: 1,
      limit: 10,
    });

    expect(res.rows.length).toBe(10);
    expect(res.totalRowCount).toBe(10);
    expect(res.primaryKeys).toEqual(['id']);
    expect(res.page).toBe(1);
    expect(res.limit).toBe(10);
    expect(res.executionTimeMs).toBeGreaterThanOrEqual(0);

    const colNames = res.columns.map((c) => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('name');
    expect(colNames).toContain('category');
    expect(colNames).toContain('price');
    expect(colNames).toContain('stock');
    expect(colNames).toContain('is_active');
    expect(colNames).toContain('description');

    const idCol = res.columns.find((c) => c.name === 'id')!;
    expect(idCol.isPrimaryKey).toBe(true);
    expect(idCol.nullable).toBe(false);
  });

  // =========================================================================
  // 2. Pagination (LIMIT / OFFSET)
  // =========================================================================
  it('1.2 should paginate table data correctly across multiple pages with accurate offsets', async () => {
    const page1 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      page: 1,
      limit: 3,
    });

    const page2 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      page: 2,
      limit: 3,
    });

    const page4 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      page: 4,
      limit: 3,
    });

    expect(page1.rows.length).toBe(3);
    expect(page1.rows[0].id).toBe(1);
    expect(page1.rows[2].id).toBe(3);

    expect(page2.rows.length).toBe(3);
    expect(page2.rows[0].id).toBe(4);
    expect(page2.rows[2].id).toBe(6);

    expect(page4.rows.length).toBe(1);
    expect(page4.rows[0].id).toBe(10);

    expect(page1.totalRowCount).toBe(10);
    expect(page2.totalRowCount).toBe(10);
    expect(page4.totalRowCount).toBe(10);
  });

  // =========================================================================
  // 3. Column Sorting (ASC / DESC)
  // =========================================================================
  it('1.3 should sort columns dynamically in ASC and DESC directions (handling numeric and text sorting)', async () => {
    // Sort by price DESC
    const sortDesc = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      limit: 5,
      orderBy: [{ column: 'price', direction: 'DESC' }],
    });

    expect(sortDesc.rows[0].name).toBe('UltraWide 34-inch Monitor');
    expect(sortDesc.rows[0].price).toBe(499.00);
    expect(sortDesc.rows[1].price).toBe(350.00);

    // Sort by name ASC
    const sortAsc = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      limit: 5,
      orderBy: [{ column: 'name', direction: 'ASC' }],
    });

    expect(sortAsc.rows[0].name).toBe('4K Webcam with Microphone');
    for (let i = 0; i < sortAsc.rows.length - 1; i++) {
      expect(String(sortAsc.rows[i].name).localeCompare(String(sortAsc.rows[i + 1].name))).toBeLessThanOrEqual(0);
    }
  });

  // =========================================================================
  // 4. Multi-Column Sorting
  // =========================================================================
  it('1.4 should support multi-column sorting (e.g. category ASC, price DESC)', async () => {
    const res = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      orderBy: [
        { column: 'category', direction: 'ASC' },
        { column: 'price', direction: 'DESC' },
      ],
    });

    expect(res.rows.length).toBe(10);
    // 'Accessories' should come first, with higher price first: 89.90 then 79.00 then 10.00
    const accessories = res.rows.filter((r) => r.category === 'Accessories');
    expect(accessories.length).toBe(3);
    expect(accessories[0].price).toBe(89.90);
    expect(accessories[1].price).toBe(79.00);
    expect(accessories[2].price).toBe(10.00);
  });

  // =========================================================================
  // 5. Relational Filtering (=, !=, >, <, >=, <=)
  // =========================================================================
  it('1.5 should filter rows using equality and relational operators (=, !=, >, <, >=, <=)', async () => {
    const eqRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'category', operator: '=', value: 'Peripherals' }],
    });
    expect(eqRes.rows.length).toBe(2);

    const neqRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'is_active', operator: '!=', value: 1 }],
    });
    expect(neqRes.rows.length).toBe(3);

    const gtRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'price', operator: '>=', value: 199.99 }],
    });
    expect(gtRes.rows.length).toBe(3);
    expect(gtRes.rows.map((r) => r.id).sort((a, b) => a - b)).toEqual([3, 4, 7]);
  });

  // =========================================================================
  // 6. Pattern Matching & Set Filtering (LIKE, IN)
  // =========================================================================
  it('1.6 should filter rows using pattern matching (LIKE) and set inclusion (IN)', async () => {
    const likeRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'description', operator: 'LIKE', value: '%Bluetooth%' }],
    });
    expect(likeRes.rows.length).toBe(1);
    expect(likeRes.rows[0].id).toBe(2);

    const inRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'category', operator: 'IN', value: ['Audio', 'Displays'] }],
    });
    expect(inRes.rows.length).toBe(3);
    const inNames = inRes.rows.map((r) => r.name);
    expect(inNames).toContain('UltraWide 34-inch Monitor');
    expect(inNames).toContain('Noise-Cancelling Headphones');
    expect(inNames).toContain('Refurbished Studio Monitor');
  });

  // =========================================================================
  // 7. Null Checks (IS NULL, IS NOT NULL)
  // =========================================================================
  it('1.7 should filter rows using null checks (IS NULL and IS NOT NULL)', async () => {
    const nullRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'description', operator: 'IS NULL', value: null }],
    });
    expect(nullRes.rows.length).toBe(2);
    expect(nullRes.rows.map((r) => r.id).sort((a, b) => a - b)).toEqual([9, 10]);

    const notNullRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'description', operator: 'IS NOT NULL', value: null }],
    });
    expect(notNullRes.rows.length).toBe(8);
  });

  // =========================================================================
  // 8. Multi-Condition Combined Filtering
  // =========================================================================
  it('1.8 should handle multiple combined filter rules simultaneously (AND conjunction logic)', async () => {
    const res = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [
        { column: 'is_active', operator: '=', value: 1 },
        { column: 'stock', operator: '>', value: 20 },
        { column: 'price', operator: '<', value: 100 },
      ],
    });

    expect(res.rows.length).toBe(3);
    const ids = res.rows.map((r) => r.id).sort((a, b) => a - b);
    expect(ids).toEqual([2, 5, 8]);
  });

  // =========================================================================
  // 9. Full-Text Search Query Filter
  // =========================================================================
  it('1.9 should execute text search across columns matching substrings safely including Unicode', async () => {
    // English search
    const engRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      searchQuery: 'Dock',
    });
    expect(engRes.rows.length).toBe(1);
    expect(engRes.rows[0].id).toBe(6);

    // Thai Unicode search
    const thaiRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      searchQuery: 'เก้าอี้เพื่อสุขภาพ',
    });
    expect(thaiRes.rows.length).toBe(1);
    expect(thaiRes.rows[0].id).toBe(7);
    expect(thaiRes.rows[0].name).toContain('Ergonomic Chair');
  });

  // =========================================================================
  // 10. Inline Cell Editing: Single Primary Key Targeting
  // =========================================================================
  it('1.10 should generate and apply partial UPDATE targeting modified columns with single primary key', async () => {
    const updateResult = await tableManager.updateTableRow({
      sessionId,
      database: '',
      table: 'products',
      primaryKeyValues: { id: 1 },
      changes: {
        price: 139.99,
        stock: 52,
      },
    });

    expect(updateResult.success).toBe(true);
    expect(updateResult.affectedRows).toBe(1);
    expect(updateResult.sqlExecuted).toContain('UPDATE "products" SET');
    expect(updateResult.sqlExecuted).toContain('"price" = ?');
    expect(updateResult.sqlExecuted).toContain('"stock" = ?');
    expect(updateResult.sqlExecuted).toContain('WHERE "id" = ?');

    // Verify database state has been mutated for changed columns and preserved for others
    const verifyRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'id', operator: '=', value: 1 }],
    });

    expect(verifyRes.rows[0].price).toBe(139.99);
    expect(verifyRes.rows[0].stock).toBe(52);
    expect(verifyRes.rows[0].name).toBe('Mechanical Keyboard RGB'); // Untouched column preserved
    expect(verifyRes.rows[0].category).toBe('Peripherals');
  });

  // =========================================================================
  // 11. Inline Cell Editing: Composite Primary Key Targeting
  // =========================================================================
  it('1.11 should generate and apply partial UPDATE targeting composite primary keys (order_id + item_id)', async () => {
    const updateResult = await tableManager.updateTableRow({
      sessionId,
      database: '',
      table: 'order_items',
      primaryKeyValues: { order_id: 1001, item_id: 2 },
      changes: {
        quantity: 5,
        discount: 0.15,
      },
    });

    expect(updateResult.success).toBe(true);
    expect(updateResult.affectedRows).toBe(1);
    expect(updateResult.sqlExecuted).toContain('WHERE "order_id" = ? AND "item_id" = ?');

    const verifyRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'order_items',
      filters: [
        { column: 'order_id', operator: '=', value: 1001 },
        { column: 'item_id', operator: '=', value: 2 },
      ],
    });

    expect(verifyRes.rows[0].quantity).toBe(5);
    expect(verifyRes.rows[0].discount).toBe(0.15);
    expect(verifyRes.rows[0].product_name).toBe('Wireless Ergonomic Mouse');
  });

  // =========================================================================
  // 12. Inline Cell Editing: Table WITHOUT Primary Key (oldValues Fallback)
  // =========================================================================
  it('1.12 should update row in table without primary key using oldValues fallback WHERE matching', async () => {
    const updateResult = await tableManager.updateTableRow({
      sessionId,
      database: '',
      table: 'system_events',
      primaryKeyValues: {},
      oldValues: {
        event_time: '2026-11-13 02:30:00',
        event_type: 'QUERY',
        user_name: 'guest',
        ip_address: null,
      },
      changes: {
        user_name: 'guest_promoted',
        ip_address: '10.0.0.99',
      },
    });

    expect(updateResult.success).toBe(true);
    expect(updateResult.affectedRows).toBe(1);
    expect(updateResult.sqlExecuted).toContain('"ip_address" IS NULL');

    const verifyRes = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'system_events',
      filters: [{ column: 'event_time', operator: '=', value: '2026-11-13 02:30:00' }],
    });

    expect(verifyRes.rows[0].user_name).toBe('guest_promoted');
    expect(verifyRes.rows[0].ip_address).toBe('10.0.0.99');
  });

  // =========================================================================
  // 13. SQL Injection Defense
  // =========================================================================
  it('1.13 should defend against SQL injection attacks in filter values, sort columns, and dirty update payloads', async () => {
    // 13.1 SQL Injection via filter value: "' OR '1'='1"
    const injFilter = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'name', operator: '=', value: "' OR '1'='1" }],
    });
    // Parameterized query: should find 0 rows, not return all rows
    expect(injFilter.rows.length).toBe(0);

    // 13.2 SQL Injection via drop table attack in filter
    const dropFilter = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'category', operator: '=', value: "'; DROP TABLE sensitive_vault; --" }],
    });
    expect(dropFilter.rows.length).toBe(0);

    // Verify sensitive_vault was NOT dropped
    const vaultCheck = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'sensitive_vault',
    });
    expect(vaultCheck.rows.length).toBe(2);

    // 13.3 SQL Injection in update payload value
    const updateInj = await tableManager.updateTableRow({
      sessionId,
      database: '',
      table: 'products',
      primaryKeyValues: { id: 2 },
      changes: {
        description: "'; DROP TABLE sensitive_vault; --",
      },
    });
    expect(updateInj.success).toBe(true);

    const vaultCheck2 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'sensitive_vault',
    });
    expect(vaultCheck2.rows.length).toBe(2);

    const verifyRow = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'products',
      filters: [{ column: 'id', operator: '=', value: 2 }],
    });
    expect(verifyRow.rows[0].description).toBe("'; DROP TABLE sensitive_vault; --");
  });

  // =========================================================================
  // 14. Quick Column Profiling / Table Statistics (`getTableStats`)
  // =========================================================================
  it('1.14 should compute accurate table statistics and column profiling (null counts, min, max, avg, sum)', async () => {
    const stats = await tableManager.getTableStats(sessionId, '', 'products');

    expect(stats.totalRows).toBe(10);
    expect(stats.executionTimeMs).toBeGreaterThanOrEqual(0);

    const priceStats = stats.columnStats.price;
    expect(priceStats.nullCount).toBe(0);
    expect(priceStats.nullPercentage).toBe(0);
    expect(priceStats.min).toBe(10);
    expect(priceStats.max).toBe(499);
    expect(priceStats.avg).toBeGreaterThan(0);
    expect(priceStats.sum).toBeGreaterThan(0);

    const descStats = stats.columnStats.description;
    expect(descStats.nullCount).toBe(2);
    expect(descStats.nullPercentage).toBe(20.0);
  });

  // =========================================================================
  // 15. High-Volume Row Streaming & Pagination Latency Verification
  // =========================================================================
  it('1.15 should handle bulk row ingestion and streaming pagination for large datasets (1,000+ rows) with fast latency', async () => {
    const session = connectionManager.getSession(sessionId)!;

    // Create high-volume table
    await session.adapter.query(`
      CREATE TABLE stress_sensor_readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        temperature REAL NOT NULL,
        humidity REAL NOT NULL,
        timestamp INTEGER NOT NULL
      );
    `);

    // Ingest 1,500 rows in batch transactions
    await session.adapter.query('BEGIN TRANSACTION;');
    for (let batch = 0; batch < 15; batch++) {
      const values: string[] = [];
      for (let i = 1; i <= 100; i++) {
        const id = batch * 100 + i;
        const temp = (20 + (id % 15) + (id % 7) * 0.1).toFixed(2);
        const hum = (40 + (id % 30)).toFixed(1);
        const ts = 1700000000 + id * 10;
        values.push(`('DEV_${(id % 10).toString().padStart(3, '0')}', ${temp}, ${hum}, ${ts})`);
      }
      await session.adapter.query(`
        INSERT INTO stress_sensor_readings (device_id, temperature, humidity, timestamp)
        VALUES ${values.join(', ')};
      `);
    }
    await session.adapter.query('COMMIT;');

    // Query with chunked LIMIT of 100 rows
    const chunk1 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'stress_sensor_readings',
      page: 1,
      limit: 100,
    });

    expect(chunk1.totalRowCount).toBe(1500);
    expect(chunk1.rows.length).toBe(100);
    expect(chunk1.executionTimeMs).toBeLessThan(100); // Fast in-memory query

    // Query 15th chunk (last 100 rows)
    const chunk15 = await tableManager.queryTableData({
      sessionId,
      database: '',
      table: 'stress_sensor_readings',
      page: 15,
      limit: 100,
      orderBy: [{ column: 'id', direction: 'ASC' }],
    });

    expect(chunk15.rows.length).toBe(100);
    expect(chunk15.rows[0].id).toBe(1401);
    expect(chunk15.rows[99].id).toBe(1500);
  });
});
