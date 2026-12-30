// @vitest-environment node
/**
 * G3: Explain as a tree. SQLite uses a temp file; MySQL and PostgreSQL need throwaway servers in
 * UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL and create and drop only `unwalldb_r6_g3`.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ app: {}, safeStorage: {}, dialog: {}, BrowserWindow: class {} }));

import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ExplainPlanNode, QueryExplainResponse } from '../../src/shared/types/query';

const DB = 'unwalldb_r6_g3';
const SERVERS = { mysql: process.env.UNWALLDB_TEST_MYSQL_URL, postgres: process.env.UNWALLDB_TEST_PG_URL };

let dir: string;
let manager: ConnectionManager;
let executor: QueryExecutor;

function setUp() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-g3-'));
  manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: path.join(dir, 'profiles') }) });
  executor = new QueryExecutor(manager, new HistoryLogger(path.join(dir, 'logs')));
}
async function tearDown() {
  await manager.disconnectAll();
  fs.rmSync(dir, { recursive: true, force: true });
}
async function open(id: string, profile: Record<string, unknown>) {
  await manager.saveProfile({ id, name: id, ...profile } as any);
  return (await manager.connect(id)).sessionId;
}

const ok = (plan: QueryExplainResponse) => {
  expect(plan.error).toBeUndefined();
  expect(plan.success).toBe(true);
  return plan;
};
/** Every node but the roots hangs under a node listed before it */
function expectTree(nodes: ExplainPlanNode[], children = 2) {
  const seen = new Set<unknown>();
  for (const node of nodes) {
    if (node.parentId !== undefined) expect(seen.has(node.parentId)).toBe(true);
    seen.add(node.id);
  }
  expect(nodes.filter((n) => n.parentId !== undefined).length).toBeGreaterThanOrEqual(children);
}
const total = (nodes: ExplainPlanNode[], key: 'ownCost' | 'costShare') => nodes.reduce((sum, n) => sum + (n[key] ?? 0), 0);

const JOIN =
  'SELECT c.name, o.total FROM customers c JOIN orders o ON o.cid = c.id WHERE o.total > (SELECT AVG(total) FROM orders)';

describe('SQLite explain tree', () => {
  let sessionId: string;
  beforeAll(async () => {
    setUp();
    sessionId = await open('g3-lite', { dialect: 'sqlite', database: path.join(dir, 'lite.db') });
    const run = (sql: string) => manager.getSession(sessionId)!.adapter.query(sql);
    await run('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, city TEXT)');
    await run('CREATE TABLE orders (id INTEGER PRIMARY KEY, cid INTEGER, total INTEGER)');
  });
  afterAll(tearDown);

  it('gives the plan of a join with a subquery as a tree, with no costs', async () => {
    const plan = ok(await executor.explain({ sessionId, sql: JOIN }));
    // the subquery under its parent
    expectTree(plan.nodes, 1);
    expect(plan.nodes.every((n) => n.costShare === undefined)).toBe(true);
    expect(plan.measurable).toBeFalsy();
  });
});

describe.each(['mysql', 'postgres'] as const)('%s explain', (dialect) => {
  describe.skipIf(!SERVERS[dialect])('against a server', () => {
    const url = SERVERS[dialect] ? new URL(SERVERS[dialect]!) : undefined;
    const mysql = dialect === 'mysql';
    let adminId: string;
    let sessionId: string;
    const server = () => ({
      dialect,
      host: url!.hostname,
      port: Number(url!.port),
      username: decodeURIComponent(url!.username),
      password: decodeURIComponent(url!.password),
    });
    const run = async (sql: string, id = sessionId) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;
    const explain = (sql: string, extra: Record<string, unknown> = {}) =>
      executor.explain({ sessionId, database: DB, editorId: 'tab1', sql, ...extra });
    const state = async () => JSON.stringify(await run('SELECT COUNT(*) AS n, SUM(total) AS s FROM orders'));
    const dropDb = () => run(`DROP DATABASE IF EXISTS ${DB}${mysql ? '' : ' WITH (FORCE)'}`, adminId);

    beforeAll(async () => {
      setUp();
      adminId = await open(`g3-${dialect}-admin`, { ...server(), database: 'unwalldb_stress_tmp' });
      await dropDb();
      await run(`CREATE DATABASE ${DB}`, adminId);
      sessionId = await open(`g3-${dialect}`, { ...server(), database: DB });
      const series = (n: number) =>
        mysql
          ? `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n}) SELECT i FROM s`
          : `SELECT i FROM generate_series(1, ${n}) AS s(i)`;
      if (mysql) await run('SET SESSION cte_max_recursion_depth = 100000');
      await run('CREATE TABLE customers (id INT PRIMARY KEY, name VARCHAR(20), city VARCHAR(20), zip VARCHAR(20))');
      await run('CREATE TABLE orders (id INT PRIMARY KEY, cid INT, total INT)');
      await run('CREATE INDEX customers_zip ON customers (zip)');
      await run('CREATE INDEX orders_cid ON orders (cid)');
      const insert = (table: string, values: string, n: number) =>
        run(`INSERT INTO ${table} SELECT ${values} FROM (${series(n)}) AS g`);
      const text = (e: string) => (mysql ? `CONCAT('v', ${e})` : `'v' || (${e})`);
      await insert('customers', `i, ${text('i')}, ${text('i % 500')}, ${text('i % 500')}`, 5000);
      await insert('orders', 'i, i % 5000 + 1, i % 100', 5000);
      await run(mysql ? 'ANALYZE TABLE customers, orders' : 'ANALYZE');
    }, 60_000);
    afterAll(async () => {
      await dropDb().catch(() => {});
      await tearDown();
    });

    it('gives the plan of a join with a subquery as a tree whose own costs add up', async () => {
      const plan = ok(await explain(JOIN));
      expectTree(plan.nodes);
      expect(total(plan.nodes, 'costShare')).toBeCloseTo(1, 5);
      const json = (await run(mysql ? `EXPLAIN FORMAT=JSON ${JOIN}` : `EXPLAIN (FORMAT JSON) ${JOIN}`))[0];
      const raw = Object.values(json)[0] as any;
      const expected = mysql
        ? [...String(raw).matchAll(/"query_cost": "([\d.]+)"/g)].reduce((sum, m) => sum + Number(m[1]), 0)
        : (typeof raw === 'string' ? JSON.parse(raw) : raw)[0].Plan['Total Cost'];
      expect(total(plan.nodes, 'ownCost')).toBeCloseTo(expected, 1);
      expect(plan.measurable).toBe(true);
      expect(plan.measured).toBeFalsy();
    });

    it('names the filtered column of a full scan', async () => {
      const plan = ok(await explain("SELECT * FROM customers c WHERE c.city = 'v7'"));
      expect(plan.hasFullTableScan).toBe(true);
      expect(plan.hints).toHaveLength(1);
      expect(plan.hints![0]).toMatch(/^Reads all ~[45]\d{3} rows of c\w*; an index on column "city" may help/);
    });

    it.each([
      "SELECT * FROM customers WHERE UPPER(city) = 'V7'",
      "SELECT * FROM customers WHERE city <> 'v7'",
      "SELECT * FROM customers WHERE city = 'v7' OR name = 'v7'",
      "SELECT * FROM customers WHERE name LIKE '%7'",
      // zip is indexed, and a scan the server chose anyway is not helped by another index
      "SELECT * FROM customers IGNORE_INDEX WHERE zip = 'v7'",
      'SELECT * FROM customers',
    ])('names no column for %s', async (statement) => {
      const sql = statement.replace(' IGNORE_INDEX', mysql ? ' IGNORE INDEX (customers_zip)' : '');
      // on the tab's connection, where PostgreSQL is told to leave the indexes alone
      const tab = (s: string) => executor.execute({ sessionId, database: DB, editorId: 'tab1', sql: s });
      if (!mysql) await tab('SET enable_indexscan = off; SET enable_bitmapscan = off');
      const plan = ok(await explain(sql));
      if (!mysql) await tab('RESET enable_indexscan; RESET enable_bitmapscan');
      expect(plan.hasFullTableScan).toBe(true);
      expect(plan.hints).toEqual([]);
      expect(plan.warnings.join(' ')).not.toMatch(/index/i);
    });

    it('adds up the own costs of a derived table, a group and a sort', async () => {
      const sql = 'SELECT d.cid, COUNT(*) AS n FROM (SELECT cid, SUM(total) AS t FROM orders GROUP BY cid) d GROUP BY d.cid ORDER BY n';
      const plan = ok(await explain(sql));
      expectTree(plan.nodes);
      const json = (await run(mysql ? `EXPLAIN FORMAT=JSON ${sql}` : `EXPLAIN (FORMAT JSON) ${sql}`))[0];
      const raw = Object.values(json)[0] as any;
      // MySQL counts each block for itself
      const expected = mysql
        ? [...String(raw).matchAll(/"query_cost": "([\d.]+)"/g)].reduce((sum, m) => sum + Number(m[1]), 0)
        : (typeof raw === 'string' ? JSON.parse(raw) : raw)[0].Plan['Total Cost'];
      expect(total(plan.nodes, 'ownCost')).toBeCloseTo(expected, 1);
    });

    it('measures a SELECT and shows estimated and actual rows', async () => {
      const plan = ok(await explain(JOIN, { analyze: true }));
      expect(plan.measured).toBe(true);
      expectTree(plan.nodes);
      expect(plan.nodes.some((n) => n.actualRows !== undefined && n.rows !== undefined && n.loops! > 0)).toBe(true);
    });

    it.each(['EXPLAIN ', 'EXPLAIN ANALYZE ', ''])('gives a tree for a typed "%s"', async (prefix) => {
      const plan = ok(await explain(`${prefix}${JOIN}`));
      expectTree(plan.nodes);
      expect(Boolean(plan.measured)).toBe(prefix.includes('ANALYZE'));
    });

    it('points out an estimate that is far from the truth', async () => {
      await run('CREATE TABLE skew (id INT PRIMARY KEY, kind INT, flag INT)');
      if (mysql) await run('ALTER TABLE skew STATS_AUTO_RECALC = 0');
      else await run('ALTER TABLE skew SET (autovacuum_enabled = false)');
      await run('INSERT INTO skew SELECT id, 0, 0 FROM orders');
      await run(mysql ? 'ANALYZE TABLE skew' : 'ANALYZE skew');
      await run('UPDATE skew SET kind = 1, flag = 1 WHERE id <= 4000');
      const plan = ok(await explain('SELECT * FROM skew WHERE kind = 1 AND flag = 1', { analyze: true }));
      expect((plan.hints ?? []).join(' ')).toMatch(/Estimated [\d,]+ rows?, got 4,000/);
    });

    const WRITES = [
      'EXPLAIN ANALYZE UPDATE orders SET total = total + 1',
      'ANALYZE UPDATE orders SET total = total + 1',
      'EXPLAIN ANALYZE DELETE FROM orders',
      ...(mysql
        ? [
            'EXPLAIN /*!80018 ANALYZE */ DELETE o FROM orders o',
            'EXPLAIN ANALYZE FORMAT=TREE DELETE o FROM orders o',
          ]
        : [
            'EXPLAIN (ANALYZE) UPDATE orders SET total = total + 1',
            'EXPLAIN ANALYZE INSERT INTO orders VALUES (999999, 1, 1)',
            'EXPLAIN ANALYZE WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone',
          ]),
    ];
    it.each(WRITES)('refuses %s and changes nothing', async (sql) => {
      const before = await state();
      const plan = await explain(sql);
      expect(await state()).toBe(before);
      expect(plan.success).toBe(false);
      expect(plan.error).toMatch(/only read-only statements/);
    });

    it.each([
      'UPDATE orders SET total = total + 1',
      'DELETE FROM orders',
      'INSERT INTO orders VALUES (999999, 1, 1)',
      ...(mysql ? [] : ['WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone']),
    ])('refuses to measure %s, but still explains it', async (sql) => {
      const before = await state();
      const refused = await explain(sql, { analyze: true });
      expect(refused.success).toBe(false);
      expect(refused.error).toMatch(/only read-only statements/);
      const plan = ok(await explain(sql));
      expect(plan.measurable).toBeFalsy();
      expect(await state()).toBe(before);
    });

    it('lets the server stop a write made by a function while measuring', async () => {
      await run(
        mysql
          ? 'CREATE FUNCTION wipe() RETURNS INT DETERMINISTIC MODIFIES SQL DATA BEGIN DELETE FROM orders; RETURN 1; END'
          : 'CREATE FUNCTION wipe() RETURNS INT LANGUAGE sql AS $$ DELETE FROM orders; SELECT 1 $$'
      );
      const before = await state();
      const plan = await explain('SELECT wipe()', { analyze: true });
      expect(await state()).toBe(before);
      expect(plan.success).toBe(false);
      expect(plan.error).toMatch(/read.only/i);
    });
  });
});
