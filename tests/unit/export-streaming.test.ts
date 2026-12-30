// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { QueryExecutor, applySafeSelectLimit, isWriteOrDdlStatement } from '../../src/main/services/query/query-executor';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { MySQLAdapter } from '../../src/main/services/connection/adapters/mysql-adapter';
import { PostgresAdapter } from '../../src/main/services/connection/adapters/postgres-adapter';
import type { ConnectionProfile, IDatabaseAdapter } from '../../src/shared/types/connection';

const ROWS = 100_000;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-export-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function executorFor(adapter: IDatabaseAdapter, profile: ConnectionProfile): QueryExecutor {
  const session = { sessionId: 's1', profileId: profile.id, profile, adapter };
  const manager = {
    getSession: (id: string) => (id === 's1' ? session : undefined),
    getSessionFor: (id: string) => (id === 's1' ? session : undefined),
  } as any;
  const logger = { logSuccess: async () => {}, logError: async () => {} } as any;
  return new QueryExecutor(manager, logger);
}

function csvLines(file: string): string[] {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
}

function expectSequence(file: string, count: number): void {
  const lines = csvLines(file);
  expect(lines.length).toBe(count + 1);
  for (let i = 1; i <= count; i++) {
    if (Number(lines[i].split(',')[0]) !== i) throw new Error(`Row ${i} is "${lines[i]}"`);
  }
}

/** Cancels from inside the second batch, when the .part file already holds data. */
async function exportAndCancel(executor: QueryExecutor, adapter: IDatabaseAdapter, sql: string) {
  const target = path.join(dir, 'out.csv');
  fs.writeFileSync(target, 'previous content');
  const original = adapter.streamQuery!.bind(adapter);
  let partSizeAtCancel = 0;
  let batches = 0;
  adapter.streamQuery = (text, onBatch, options) =>
    original(
      text,
      async (rows, columns) => {
        await onBatch(rows, columns);
        if (++batches === 2) {
          partSizeAtCancel = fs.statSync(`${target}.part`).size;
          executor.cancel('exp-1');
        }
      },
      options
    );
  const result = await executor.exportQueryResult({
    queryId: 'exp-1',
    sessionId: 's1',
    sql,
    format: 'csv',
    filePath: target,
  });
  adapter.streamQuery = original;

  expect(result).toEqual({ success: false, cancelled: true });
  expect(partSizeAtCancel).toBeGreaterThan(0);
  expect(batches).toBe(2);
  expect(fs.existsSync(`${target}.part`)).toBe(false);
  expect(fs.readFileSync(target, 'utf8')).toBe('previous content');
}

describe('Streaming export (SQLite)', () => {
  const profile = { id: 'p', name: 'lite', dialect: 'sqlite', filePath: ':memory:' } as ConnectionProfile;
  let adapter: SQLiteAdapter;
  let executor: QueryExecutor;

  beforeAll(async () => {
    adapter = new SQLiteAdapter();
    await adapter.connect(profile);
    await adapter.query('CREATE TABLE w2_rows (id INTEGER PRIMARY KEY, name TEXT)');
    await adapter.query(
      `INSERT INTO w2_rows WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ${ROWS}) SELECT n, 'row ' || n FROM s`
    );
    executor = executorFor(adapter, profile);
  });
  afterAll(async () => {
    await adapter.disconnect();
  });

  const run = (sql: string, format: 'csv' | 'json' | 'sql' | 'xlsx' = 'csv') =>
    executor.exportQueryResult({ sessionId: 's1', sql, format, tableName: 't', filePath: path.join(dir, `out.${format}`) });

  it('writes every row once, in order', async () => {
    const result = await run('SELECT id, name FROM w2_rows ORDER BY id');
    expect(result).toMatchObject({ success: true, rowCount: ROWS });
    expectSequence(result.filePath!, ROWS);
    expect(fs.existsSync(`${result.filePath}.part`)).toBe(false);
  });

  it('produces valid JSON and SQL across batch boundaries', async () => {
    const json = await run('SELECT id FROM w2_rows ORDER BY id LIMIT 12000', 'json');
    const parsed = JSON.parse(fs.readFileSync(json.filePath!, 'utf8'));
    expect(parsed.length).toBe(12000);
    expect(parsed[11999].id).toBe(12000);

    const sql = await run('SELECT id FROM w2_rows ORDER BY id LIMIT 12000', 'sql');
    const text = fs.readFileSync(sql.filePath!, 'utf8');
    expect(text.match(/^\s*\(\d+\)[,;]/gm)?.length).toBe(12000);
  });

  it('keeps duplicate column names and writes a header for an empty result', async () => {
    const dup = await run('SELECT id, id FROM w2_rows ORDER BY 1 LIMIT 2');
    expect(csvLines(dup.filePath!)).toEqual(['id,id_1', '1,1', '2,2']);

    const empty = await run('SELECT id, name FROM w2_rows WHERE id < 0');
    expect(empty).toMatchObject({ success: true, rowCount: 0 });
    expect(csvLines(empty.filePath!)).toEqual(['id,name']);
  });

  it('cancel leaves no .part and keeps the existing target; the session still works', async () => {
    await exportAndCancel(executor, adapter, 'SELECT id, name FROM w2_rows ORDER BY id');
    expect((await adapter.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  });

  describe('progress', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** One row per batch; `times[i]` is the clock when batch i arrives. */
    async function progressFor(times: number[], queryId: string | undefined, cancelAfter?: number) {
      const send = vi.fn();
      const window = { isDestroyed: () => false, webContents: { send } } as any;
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      vi.spyOn(adapter, 'streamQuery').mockImplementation(async (_sql, onBatch) => {
        for (let i = 0; i < times.length; i++) {
          now = times[i];
          await onBatch([{ id: i }], ['id']);
          if (i + 1 === cancelAfter) executor.cancel(queryId!);
        }
      });
      const result = await executor.exportQueryResult(
        { queryId, sessionId: 's1', sql: 'SELECT 1', format: 'csv', filePath: path.join(dir, 'p.csv') },
        window
      );
      return { result, send };
    }

    const sent = (rowCount: number) => ['unwalldb:result:export-query-progress', { queryId: 'exp-p', rowCount }];

    it('sends the first batch at once, then at most one update per 250 ms', async () => {
      const { result, send } = await progressFor([1000, 1100, 1250, 1400, 1500], 'exp-p');
      expect(result).toMatchObject({ success: true, rowCount: 5 });
      expect(send.mock.calls).toEqual([sent(1), sent(3), sent(5)]);
    });

    it('sends only once while the clock stands still', async () => {
      const { send } = await progressFor([1000, 1000, 1000], 'exp-p');
      expect(send.mock.calls).toEqual([sent(1)]);
    });

    it('sends nothing without a queryId', async () => {
      const { result, send } = await progressFor([1000, 2000], undefined);
      expect(result).toMatchObject({ success: true, rowCount: 2 });
      expect(send).not.toHaveBeenCalled();
    });

    it('stops sending once the export is cancelled', async () => {
      const { result, send } = await progressFor([1000, 2000, 3000], 'exp-p', 1);
      expect(result).toEqual({ success: false, cancelled: true });
      expect(send.mock.calls).toEqual([sent(1)]);
    });
  });

  it('returns rows for WITH queries and still runs WITH writes', async () => {
    const cte = 'WITH x AS (SELECT id FROM w2_rows WHERE id <= 3)';
    const select = await executor.execute({ sessionId: 's1', sql: `-- c\n${cte} SELECT * FROM x` });
    expect(select.results[0].rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect((await adapter.query(`/* c */ ${cte} SELECT * FROM x`)).rows.length).toBe(3);
    const exported = await run(`${cte} SELECT * FROM x`);
    expect(exported).toMatchObject({ success: true, rowCount: 3 });

    await adapter.query('CREATE TABLE w2_copy (id INTEGER)');
    const insert = await executor.execute({
      sessionId: 's1',
      sql: `${cte} INSERT INTO w2_copy SELECT id FROM x`,
      defaultRowLimit: 1, // must not be appended to a write
    });
    expect(insert.results[0].affectedRows).toBe(3);
    expect((await adapter.query(`${cte} UPDATE w2_copy SET id = id + 10 WHERE id IN (SELECT id FROM x)`)).affectedRows).toBe(3);
    expect((await adapter.query(`${cte} DELETE FROM w2_copy WHERE id - 10 IN (SELECT id FROM x)`)).affectedRows).toBe(3);
    await adapter.query('DROP TABLE w2_copy');
  });

  it('treats data-modifying CTEs as writes', async () => {
    const writes = [
      'WITH x AS (SELECT 1) DELETE FROM t',
      'WITH x AS (SELECT 1) UPDATE t SET a = 1',
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    ];
    for (const sql of writes) {
      expect(isWriteOrDdlStatement(sql)).toBe(true);
      expect(applySafeSelectLimit(sql, 'mysql', 10).applied).toBe(false);
      expect((await run(sql)).error).toContain('read-only');
    }
    expect(isWriteOrDdlStatement("WITH x AS (SELECT 'delete' AS a) SELECT replace(a, 'd', 'D') FROM x")).toBe(false);
  });

  it('refuses a CSV whose documents gain a field after the header', async () => {
    const fake = {
      dialect: 'mongodb',
      streamQuery: async (_sql: string, onBatch: any) => {
        await onBatch([{ a: 1 }], []);
        await onBatch([{ a: 2, b: 3 }], []);
      },
    } as any;
    const mongo = executorFor(fake, { id: 'm', name: 'm', dialect: 'mongodb' } as ConnectionProfile);
    const result = await mongo.exportQueryResult({
      sessionId: 's1', sql: '{"find":"c"}', format: 'csv', filePath: path.join(dir, 'm.csv'),
    });
    expect(result.error).toContain('Field "b"');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

function profileFromUrl(url: string, dialect: 'mysql' | 'postgres'): ConnectionProfile {
  const u = new URL(url);
  return {
    id: dialect,
    name: dialect,
    dialect,
    host: u.hostname,
    port: Number(u.port),
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
  } as ConnectionProfile;
}

const servers = [
  {
    dialect: 'mysql' as const,
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    create: () => new MySQLAdapter(),
    sleep: 'SELECT SLEEP(20)',
    shortSleep: 'SELECT SLEEP(0.02)',
    fill: (table: string) => {
      const digits = 'SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9';
      const joins = [0, 1, 2, 3, 4].map((i) => `(${digits}) t${i}`).join(' CROSS JOIN ');
      return `INSERT INTO ${table} SELECT n, CONCAT('row ', n) FROM (SELECT t0.d + 10*t1.d + 100*t2.d + 1000*t3.d + 10000*t4.d + 1 AS n FROM ${joins}) s`;
    },
  },
  {
    dialect: 'postgres' as const,
    url: process.env.UNWALLDB_TEST_PG_URL,
    create: () => new PostgresAdapter(),
    sleep: 'SELECT pg_sleep(20)',
    shortSleep: 'SELECT pg_sleep(0.02)',
    fill: (table: string) => `INSERT INTO ${table} SELECT n, 'row ' || n FROM generate_series(1, ${ROWS}) n`,
  },
];

for (const server of servers) {
  describe.skipIf(!server.url)(`Streaming export (${server.dialect} server)`, () => {
    const table = `w2_export_${process.pid}`;
    let profile: ConnectionProfile;
    let adapter: IDatabaseAdapter;
    let executor: QueryExecutor;

    beforeEach(async () => {
      profile = profileFromUrl(server.url!, server.dialect);
      adapter = server.create();
      await adapter.connect(profile);
      await adapter.query(`DROP TABLE IF EXISTS ${table}`);
      await adapter.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, name VARCHAR(32))`);
      await adapter.query(server.fill(table));
      executor = executorFor(adapter, profile);
    }, 60_000);
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS ${table}`);
      await adapter.disconnect();
    });

    const run = (sql: string) =>
      executor.exportQueryResult({
        sessionId: 's1', database: profile.database, sql, format: 'csv', filePath: path.join(dir, 'out.csv'),
      });

    it('streams every row in order and keeps duplicate column names', async () => {
      const result = await run(`SELECT id, name FROM ${table} ORDER BY id`);
      expect(result).toMatchObject({ success: true, rowCount: ROWS });
      expectSequence(result.filePath!, ROWS);

      const dup = await run(`SELECT a.id, b.id FROM ${table} a JOIN ${table} b ON b.id = a.id ORDER BY a.id LIMIT 2`);
      expect(csvLines(dup.filePath!)).toEqual(['id,id_1', '1,1', '2,2']);

      const cte = await run(`WITH x AS (SELECT id FROM ${table} WHERE id < 0) SELECT * FROM x`);
      expect(csvLines(cte.filePath!)).toEqual(['id']);
    }, 60_000);

    it('cancels mid-stream and keeps the session usable', async () => {
      await exportAndCancel(executor, adapter, `SELECT id, name FROM ${table} ORDER BY id`);
      expect((await adapter.query(`SELECT COUNT(*) AS c FROM ${table}`)).rows.length).toBe(1);
    }, 60_000);

    it('a late server cancel never hits the next query', async () => {
      for (let i = 0; i < 30; i++) {
        await exportAndCancel(executor, adapter, `SELECT id, name FROM ${table} ORDER BY id`);
        await Promise.all([1, 2, 3].map(() => adapter.queryWithCancelToken!(server.shortSleep, undefined, `q${i}`)));
      }
    }, 90_000);

    it('cancels while the server has not produced a row yet', async () => {
      const started = Date.now();
      const pending = executor.exportQueryResult({
        queryId: 'slow', sessionId: 's1', sql: server.sleep, format: 'csv', filePath: path.join(dir, 'slow.csv'),
      });
      setTimeout(() => executor.cancel('slow'), 500);
      expect(await pending).toEqual({ success: false, cancelled: true });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(fs.readdirSync(dir)).toEqual([]);
    }, 30_000);

    it('reports a SQL error and leaves no file', async () => {
      const result = await run('SELECT * FROM w2_missing_table');
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  });
}
