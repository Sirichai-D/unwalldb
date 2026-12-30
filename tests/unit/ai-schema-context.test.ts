// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { buildSchemaContext } from '../../src/main/services/ai/ai-schema-context';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

describe('AI schema context on SQLite', () => {
  let dir: string;
  let adapter: SQLiteAdapter;
  let tableManager: TableManager;
  let listSpy: any;
  let schemaSpy: any;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-aictx-'));
    const profile = { id: 'p', name: 'lite', dialect: 'sqlite' as const, filePath: path.join(dir, 'a.db') };
    adapter = new SQLiteAdapter();
    await adapter.connect(profile);
    for (const sql of [
      'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL DEFAULT \'hidden-default@x.com\')',
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), ref_parent INTEGER REFERENCES secrets, status "ENUM(\'a,b\',\'it\'\'s\')")',
      'CREATE TABLE secrets (id INTEGER PRIMARY KEY, token TEXT)',
      'CREATE INDEX orders_customer ON orders(customer_id)',
      'CREATE INDEX orders_expr ON orders(lower(status))',
    ]) await adapter.query(sql);
    const connectionManager = { getSessionFor: () => ({ id: 's', profile, adapter }) } as any;
    tableManager = new TableManager(connectionManager, new HistoryLogger({ customPath: path.join(dir, 'log.txt') }));
    listSpy = vi.spyOn(tableManager, 'listObjects');
    schemaSpy = vi.spyOn(tableManager, 'getTableSchema');
  });

  afterEach(async () => {
    await adapter.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const build = (over: Record<string, unknown> = {}) =>
    buildSchemaContext({
      tableManager, sessionId: 's', database: '', dialect: 'sqlite', providerKind: 'local',
      environment: 'dev', policy: 'selected-only', selectedTables: ['orders'], ...over,
    } as any);

  it('sql-only reads no metadata at all', async () => {
    const ctx = await build({ policy: 'sql-only', currentSql: 'SELECT * FROM orders' });
    expect(ctx.attachedTables).toEqual([]);
    expect(ctx.text).toBe('');
    expect(listSpy).not.toHaveBeenCalled();
    expect(schemaSpy).not.toHaveBeenCalled();
  });

  it('selected-only sends only the selected tables, without defaults or enum values', async () => {
    const ctx = await build({ currentSql: 'SELECT * FROM secrets' });
    expect(ctx.attachedTables).toEqual(['orders']);
    expect(ctx.text).toContain('customer_id INTEGER');
    expect(ctx.text).toContain('ENUM(2 values)');
    expect(ctx.text).toContain('orders_customer (customer_id)');
    expect(ctx.text).not.toContain('orders_expr');
    expect(ctx.text).not.toContain('token');
    expect(ctx.text).not.toContain('null');
  });

  it('never sends a default value', async () => {
    const ctx = await build({ selectedTables: ['customers'] });
    expect(ctx.text).toContain('email TEXT NOT NULL');
    expect(ctx.text).not.toContain('hidden-default');
  });

  it('adds referenced tables, and drops CTE and unknown names', async () => {
    const ctx = await build({
      policy: 'referenced-and-selected',
      currentSql: 'WITH recent AS (SELECT * FROM customers) SELECT * FROM recent JOIN nothing ON 1',
    });
    expect(ctx.attachedTables).toEqual(['orders', 'customers']);
  });

  it('matches a selected table exactly, not by its short name', async () => {
    const ctx = await build({ selectedTables: ['sales.orders'] });
    expect(ctx.attachedTables).toEqual([]);
  });

  it('external on prod is cut down to selected-only, external never gets all names', async () => {
    const prod = await build({
      providerKind: 'external', environment: 'prod', policy: 'referenced-and-selected', currentSql: 'SELECT * FROM customers',
    });
    expect(prod.effectivePolicy).toBe('selected-only');
    expect(prod.attachedTables).toEqual(['orders']);
    const all = await build({ providerKind: 'external', policy: 'all-names-local' });
    expect(all.effectivePolicy).toBe('selected-only');
    expect(all.text).not.toContain('secrets');
  });

  it('names only attached tables in foreign keys for an external provider', async () => {
    const external = await build({ providerKind: 'external' });
    expect(external.text).not.toContain('customers');
    expect(external.text).not.toContain('secrets');
    const local = await build();
    expect(local.text).toContain('customers');
    const both = await build({ providerKind: 'external', selectedTables: ['orders', 'customers'] });
    expect(both.text).toContain('(customer_id) -> customers(id)');
  });

  it('all-names-local lists every table name but details only the chosen ones', async () => {
    const ctx = await build({ policy: 'all-names-local' });
    expect(ctx.text).toContain('secrets');
    expect(ctx.text).not.toContain('token');
    expect(ctx.attachedTables).toEqual(['orders']);
  });
});

describe('AI schema context with server-shaped metadata', () => {
  const column = (name: string, type: string, extra = {}) => ({ name, type, notNull: false, primaryKey: false, ...extra });
  const manager = (objects: any[], schemas: Record<string, any>) => ({
    listObjects: vi.fn().mockResolvedValue(objects),
    getTableSchema: vi.fn(async (_s: string, _d: string, t: string) => schemas[t]),
  });
  const schema = (columns: any[], extra = {}) => ({
    database: 'd', tableName: 't', columns, indexes: [], foreignKeys: [],
    comment: 'table comment secret', engine: 'InnoDB', charset: 'utf8mb4', ...extra,
  });
  const build = (tableManager: any, over = {}) =>
    buildSchemaContext({
      tableManager, sessionId: 's', database: 'shop', dialect: 'mysql', providerKind: 'local',
      environment: 'dev', policy: 'referenced-and-selected', selectedTables: ['t'], ...over,
    } as any);

  it('writes MySQL enum/set by count and leaves out comments, enumValues and expression columns', async () => {
    const tm = manager([{ name: 't', kind: 'table', estimatedRows: 125000, comment: 'listed secret' }], {
      t: schema(
        [
          column('kind', 'ENUM', { length: "'alpha','be,ta','it''s'", comment: 'column secret', enumValues: ['gamma'] }),
          column('flags', 'SET', { length: "'r','w'" }),
          column('price', 'DECIMAL', { length: 10, decimals: 2 }),
          column('name', 'VARCHAR', { length: 255, defaultValue: "'dflt'" }),
        ],
        { indexes: [{ name: 'ix', type: 'UNIQUE', columns: [{ name: null }, { name: '(x)', expression: true }, { name: 'name' }], partialPredicate: 'pred secret' }] }
      ),
    });
    const ctx = await build(tm);
    expect(ctx.text).toContain('kind ENUM(3 values)');
    expect(ctx.text).toContain('flags SET(2 values)');
    expect(ctx.text).toContain('price DECIMAL(10,2)');
    expect(ctx.text).toContain('name VARCHAR(255)');
    expect(ctx.text).toContain('unique ix (name)');
    expect(ctx.text).toContain('~125,000 rows');
    expect(ctx.text).not.toMatch(/alpha|gamma|secret|dflt|InnoDB|utf8|null/);
  });

  it('turns row estimates into coarse labels for an external provider', async () => {
    for (const [rows, label] of [[10, 'small (<10k)'], [50000, 'medium (10k-100k)'], [125000, 'large (>100k)']] as const) {
      const tm = manager([{ name: 't', kind: 'table', estimatedRows: rows }], { t: schema([column('a', 'INT')]) });
      const ctx = await build(tm, { providerKind: 'external' });
      expect(ctx.text).toContain(label);
      expect(ctx.text).not.toContain(String(rows.toLocaleString('en-US')) + ' rows');
    }
  });

  it('flags PostGIS for PostgreSQL geometry only, and caps long types', async () => {
    const tm = manager([{ name: 'geo.t', kind: 'table' }], {
      'geo.t': schema([column('g', 'public.geometry(Point,4326)'), column('m', 'mood'), column('l', 'X'.repeat(200))]),
    });
    const ctx = await build(tm, { dialect: 'postgres', selectedTables: ['geo.t'] });
    expect(ctx.postgis).toBe(true);
    expect(ctx.text).toContain('m mood');
    expect(ctx.text).not.toContain('X'.repeat(61));
    const mysql = manager([{ name: 't', kind: 'table' }], { t: schema([column('g', 'GEOMETRY')]) });
    expect((await build(mysql)).postgis).toBe(false);
  });

  it('drops a MySQL name qualified with another database', async () => {
    const tm = manager([{ name: 'users', kind: 'table' }, { name: 'items', kind: 'table' }], {
      users: schema([column('a', 'INT')]), items: schema([column('a', 'INT')]),
    });
    const ctx = await build(tm, { selectedTables: [], currentSql: 'SELECT * FROM otherdb.users JOIN SHOP.items' });
    expect(ctx.attachedTables).toEqual(['items']);
  });

  it('keeps at most 10 tables, 200 names and 12,000 characters, cut at table boundaries', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `t${String(i).padStart(3, '0')}`);
    const wide = schema(Array.from({ length: 80 }, (_, i) => column(`column_number_${i}`, 'VARCHAR', { length: 255 })));
    const tm = manager(names.map((name) => ({ name, kind: 'table' })), Object.fromEntries(names.map((n) => [n, wide])));
    const ctx = await build(tm, { policy: 'all-names-local', selectedTables: names.slice(0, 15) });
    expect(tm.getTableSchema.mock.calls.length).toBeLessThanOrEqual(10);
    expect(ctx.text.length).toBeLessThanOrEqual(12000);
    expect(ctx.text).toContain('t199');
    expect(ctx.text).not.toContain('t200');
    expect(ctx.attachedTables.length).toBeGreaterThan(0);
    expect(ctx.attachedTables.length).toBeLessThan(10);
    expect(ctx.text.match(/^table /gm)).toHaveLength(ctx.attachedTables.length);
  });

  it('filters external foreign keys against what is left after the cut', async () => {
    const huge = schema(Array.from({ length: 600 }, (_, i) => column(`column_number_${i}`, 'VARCHAR', { length: 255 })));
    const tm = manager([{ name: 't', kind: 'table' }, { name: 'huge', kind: 'table' }], {
      t: schema([column('h', 'INT')], { foreignKeys: [{ name: 'fk', columns: ['h'], referencedTable: 'huge', referencedColumns: ['column_number_0'] }] }),
      huge,
    });
    const ctx = await build(tm, { providerKind: 'external', selectedTables: ['t', 'huge'], policy: 'selected-only' });
    expect(ctx.attachedTables).toEqual(['t']);
    expect(ctx.text).not.toContain('huge');
  });
});
