// @vitest-environment node
/**
 * D9: heavy work on big tables. SQLite always runs; the MySQL and PostgreSQL cases need throwaway
 * servers in UNWALLDB_TEST_*_URL and create and drop only `unwalldb_r4_d9*`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DB = 'unwalldb_r4_d9';
const SHARED = 'unwalldb_stress_tmp';
const servers = [
  ['sqlite', 'sqlite:'],
  ['mysql', process.env.UNWALLDB_TEST_MYSQL_URL],
  ['postgres', process.env.UNWALLDB_TEST_PG_URL],
] as const;

/** One column per kind of value the drivers convert */
const TYPES: Record<string, { columns: string[]; values: string[] }> = {
  sqlite: {
    columns: ['big INTEGER', 'r REAL', 't TEXT', 'b BLOB', 'n NUMERIC', 'd DATETIME'],
    values: ['9007199254740993', '1.5', `'ก''x'`, `X'00FF'`, '12.50', `'2024-02-29 23:59:59'`],
  },
  mysql: {
    columns: [
      'big BIGINT', 'ubig BIGINT UNSIGNED', 'dec_ DECIMAL(30,10)', 'f FLOAT', 'dbl DOUBLE', 'bit_ BIT(9)', 'd DATE',
      'dt DATETIME(6)', 'ts TIMESTAMP(3) NULL', 'tm TIME(2)', 'y YEAR', 'j JSON', 'b VARBINARY(8)', 'bl BLOB',
      "s SET('a','b')", "e ENUM('x','y')", 'g POINT', 't TEXT',
    ],
    values: [
      '9007199254740993', '18446744073709551615', '12345678901234567890.0000000001', '1.1', '0.1', "b'101010101'",
      "'2024-02-29'", "'2024-02-29 23:59:59.123456'", "'2024-02-29 23:59:59.123'", "'-838:59:59.00'", '2024',
      `'{"a": [1, "ก"]}'`, "X'00FF'", "X'DEADBEEF'", "'a,b'", "'y'", 'POINT(1, 2)', "'ก''x'",
    ],
  },
  postgres: {
    columns: [
      'big BIGINT', 'dec_ NUMERIC(30,10)', 'f REAL', 'dbl DOUBLE PRECISION', 'bo BOOLEAN', 'd DATE', 'ts TIMESTAMP',
      'tz TIMESTAMPTZ', 'tm TIMETZ', 'iv INTERVAL', 'j JSONB', 'b BYTEA', 'arr INT[]', 'dates DATE[]', 'u UUID',
      'p POINT', 'm MONEY', 't TEXT',
    ],
    values: [
      '9007199254740993', '12345678901234567890.0000000001', '1.1', `'NaN'`, 'true', `'2024-02-29'`,
      `'2024-02-29 23:59:59.123456'`, `'2024-02-29 23:59:59.123456+07'`, `'23:59:59+07'`, `'1 year 2 days 03:04:05'`,
      `'{"a": [1, "ก"]}'`, `'\\x00ff'`, `'{1,2,NULL}'`, `'{2024-02-29}'`, `'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'`,
      `'(1,2)'`, `'12.50'`, `'ก''x'`,
    ],
  },
};

for (const [dialect, url] of servers) {
  describe.skipIf(!url)(`D9: ${dialect}`, () => {
    let dir: string;
    let manager: ConnectionManager;
    let admin: string;
    let db: string;

    const open = async (id: string, database: string, extra = {}) => {
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      await manager.saveProfile({
        id, name: id, dialect, database, ...extra,
        ...(u && { host: u.hostname, port: Number(u.port), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }),
      } as any);
      return (await manager.connect(id)).sessionId;
    };
    const run = async (id: string, sql: string) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;
    const drop = () => run(admin, `DROP DATABASE IF EXISTS ${DB}${dialect === 'postgres' ? ' WITH (FORCE)' : ''}`);

    beforeEach(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d9-'));
      manager = new ConnectionManager();
      if (dialect === 'sqlite') {
        db = await open('d9', path.join(dir, 'data.db'));
      } else {
        admin = await open('d9-admin', SHARED);
        await drop();
        await run(admin, `CREATE DATABASE ${DB}`);
        db = await open('d9', DB);
      }
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      if (dialect !== 'sqlite') await drop().catch(() => {});
      await manager.disconnectAll();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('streams values exactly as query() returns them', async () => {
      const { columns, values } = TYPES[dialect];
      await run(db, `CREATE TABLE v (${columns.join(', ')})`);
      await run(db, `INSERT INTO v VALUES (${values.join(', ')})`);
      await run(db, `INSERT INTO v (t) VALUES (NULL)`);
      const job = await manager.openJobSession(db, dialect === 'sqlite' ? undefined : DB);
      const { adapter } = job.session;
      const expected = (await adapter.query<any>('SELECT * FROM v')).rows;
      const streamed: any[] = [];
      await adapter.streamQuery!('SELECT * FROM v', (rows) => void streamed.push(...rows), { batchSize: 1 });
      await job.close();
      expect(streamed).toStrictEqual(expected.map((row: any) => ({ ...row })));
    });

    /**
     * Every statement the job connections send from here on; `before` runs ahead of each. SQLite
     * jobs use adapters of their own class, the servers connections from openJobSession.
     */
    const record = (before?: (sql: string) => Promise<unknown>) => {
      const sent: string[] = [];
      const note = async (sql: string) => {
        sent.push(sql);
        await before?.(sql);
      };
      if (dialect === 'sqlite') {
        const { query, streamQuery } = SQLiteAdapter.prototype;
        vi.spyOn(SQLiteAdapter.prototype, 'query').mockImplementation(async function (this: SQLiteAdapter, sql: string, params?: any[]) {
          await note(sql);
          return query.call(this, sql, params) as any;
        });
        vi.spyOn(SQLiteAdapter.prototype, 'streamQuery').mockImplementation(async function (this: SQLiteAdapter, sql, onBatch, options) {
          await note(sql);
          return streamQuery.call(this, sql, onBatch, options);
        });
      } else {
        const openJob = manager.openJobSession.bind(manager);
        vi.spyOn(manager, 'openJobSession').mockImplementation(async (id, database) => {
          const job = await openJob(id, database);
          const inner = job.session.adapter as any;
          const logged = (name: string) => async (sql: string, ...rest: any[]) => {
            await note(sql);
            return inner[name](sql, ...rest);
          };
          const adapter: any = {
            query: logged('query'),
            queryWithCancelToken: logged('queryWithCancelToken'),
            streamQuery: logged('streamQuery'),
            cancelQuery: (queryId: string) => inner.cancelQuery(queryId),
          };
          return { ...job, session: { ...job.session, adapter } };
        });
      }
      return sent;
    };

    const services = () => {
      const logger = new HistoryLogger(path.join(dir, 'logs'));
      const tables = new TableManager(manager, logger);
      return {
        tables,
        dump: new SqlDumpService(manager, tables, logger),
        batch: new SqlBatchExecutor(manager, logger),
        transfer: new DataTransferService(manager, tables, logger),
        exporter: new ExportWizardService(manager, logger),
        admin: new AdminDiagnosticsService(manager, tables, logger),
        sync: new StructureDataSyncService(manager, tables, logger),
      };
    };

    const name = dialect === 'mysql' ? 'VARCHAR(20)' : 'TEXT';
    /** A composite key, and no key at all */
    const seed = async (id: string, rows = true) => {
      await run(id, `CREATE TABLE pairs (a INT, b ${name}, note ${name}, PRIMARY KEY (a, b))`);
      await run(id, `CREATE TABLE loose (a INT, note ${name})`);
      if (!rows) return;
      await run(id, `INSERT INTO pairs VALUES (2,'b','1'), (1,'b','2'), (2,'a','3'), (1,'a','4'), (3,'a','5')`);
      await run(id, `INSERT INTO loose VALUES (1,'x'), (1,'x'), (2,NULL), (3,'y'), (4,'z')`);
    };
    const data = async (id: string) => [
      await run(id, 'SELECT * FROM pairs ORDER BY a, b'),
      await run(id, 'SELECT * FROM loose ORDER BY a, note'),
    ];
    const second = async () => {
      if (dialect === 'sqlite') return open('d9-copy', path.join(dir, 'copy.db'));
      await run(admin, `DROP DATABASE IF EXISTS ${DB}_copy`);
      await run(admin, `CREATE DATABASE ${DB}_copy`);
      return open('d9-copy', `${DB}_copy`);
    };
    const copyName = () => (dialect === 'sqlite' ? path.join(dir, 'copy.db') : `${DB}_copy`);
    const dropCopy = () =>
      dialect === 'sqlite' ? Promise.resolve([]) : run(admin, `DROP DATABASE IF EXISTS ${DB}_copy${dialect === 'postgres' ? ' WITH (FORCE)' : ''}`);
    const paged = (sent: string[]) => sent.filter((sql) => /\bOFFSET\b/i.test(sql));

    it('dumps and transfers composite-key and keyless tables without paging', async () => {
      await seed(db);
      const copy = await second();
      const { dump, batch, transfer } = services();
      const sent = record();
      const file = path.join(dir, 'dump.sql');
      const database = dialect === 'sqlite' ? '' : DB;

      const dumped = await dump.dumpSql({ sessionId: db, database, mode: 'structure_and_data', filePath: file, batchSize: 2 } as any);
      expect(dumped).toMatchObject({ success: true, rowCount: 10 });
      expect((await batch.executeSqlFile({ sessionId: copy, database: copyName(), filePath: file })).success).toBe(true);
      expect(await data(copy)).toEqual(await data(db));

      await run(copy, 'DELETE FROM pairs');
      const moved = await transfer.transferData({
        sourceSessionId: db, sourceDatabase: database, targetSessionId: copy, targetDatabase: copyName(),
        targetType: 'connection', tables: ['pairs', 'loose'], createTables: true, dropTargetTable: true,
        copyRecords: true, batchSize: 2,
      });
      expect(moved).toMatchObject({ success: true, rowsTransferred: 10 });
      expect(await data(copy)).toEqual(await data(db));
      expect(paged(sent)).toEqual([]);
      await dropCopy();
    });

    it('dumps every table as it was when the dump began', async () => {
      await seed(db);
      if (dialect === 'sqlite') await run(db, 'PRAGMA journal_mode = WAL');
      const writer = await open('d9-writer', dialect === 'sqlite' ? path.join(dir, 'data.db') : DB);
      const { dump } = services();
      let written = false;
      record(async (sql) => {
        if (written || !/FROM .*pairs/i.test(sql) || !/^SELECT \*/.test(sql)) return;
        written = true;
        await run(writer, `INSERT INTO pairs VALUES (9, 'late', 'late')`);
      });
      const file = path.join(dir, 'dump.sql');
      // loose is read first
      const result = await dump.dumpSql({
        sessionId: db, database: dialect === 'sqlite' ? '' : DB, mode: 'structure_and_data', filePath: file, tables: ['loose', 'pairs'],
      } as any);
      expect(result.success, result.error).toBe(true);
      expect(written).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).not.toContain('late');
      expect(result.rowCount).toBe(10);
    });

    it('dumps and compares from a read-only profile', async () => {
      await seed(db);
      const copy = await second();
      await seed(copy, false);
      const readOnly = await open('d9-ro', dialect === 'sqlite' ? path.join(dir, 'data.db') : DB, { readOnly: true });
      const { dump, sync } = services();
      const database = dialect === 'sqlite' ? '' : DB;
      const dumped = await dump.dumpSql({ sessionId: readOnly, database, mode: 'structure_and_data', filePath: path.join(dir, 'ro.sql') } as any);
      expect(dumped, dumped.error).toMatchObject({ success: true, rowCount: 10 });
      const result = await sync.compareData({
        sourceSessionId: readOnly, sourceDatabase: database,
        targetSessionId: copy, targetDatabase: dialect === 'sqlite' ? '' : `${DB}_copy`,
        tableName: 'pairs', chunkSize: 2,
      });
      expect(result, result.error).toMatchObject({ success: true, insertCount: 5 });
      await dropCopy();
    });

    it('streams a filtered, ordered export with its parameters', async () => {
      await seed(db);
      const { exporter } = services();
      const sent = record();
      const result = await exporter.exportData({
        sessionId: db, database: dialect === 'sqlite' ? undefined : DB, format: 'csv', outputDir: dir, chunkSize: 2,
        tables: [{
          tableName: 'pairs',
          filters: [{ column: 'a', operator: '>=', value: 2 }, { column: 'b', operator: '!=', value: 'b' }],
          orderBy: [{ column: 'a', direction: 'DESC' }],
        }],
      } as any);
      expect(result).toMatchObject({ success: true, totalRowsExported: 2 });
      expect(fs.readFileSync(result.filesCreated[0], 'utf8')).toBe('\ufeffa,b,note\r\n3,a,5\r\n2,a,3\r\n');
      expect(paged(sent)).toEqual([]);
    });

    it('finds rows without reading a table whole', async () => {
      await seed(db);
      const { admin: diagnostics } = services();
      const adapter = manager.getSessionFor(db, dialect === 'sqlite' ? undefined : DB)!.adapter;
      const query = vi.spyOn(adapter, 'query');
      const result = await diagnostics.findInDatabase({
        sessionId: db, database: dialect === 'sqlite' ? '' : DB, query: 'x', tables: ['loose'],
      } as any);
      expect(result).toMatchObject({ success: true, totalMatches: 2 });
      expect(query.mock.calls.filter(([sql]) => /^SELECT \*/.test(sql))).toEqual([]);
    });

    it('compares composite keys across chunks without paging', async () => {
      await seed(db);
      const copy = await second();
      await seed(copy, false);
      await run(copy, `INSERT INTO pairs VALUES (1,'a','4'), (1,'b','changed'), (2,'b','1'), (3,'a','5'), (4,'z','extra')`);
      const { sync } = services();
      const sent = record();
      const adapterQuery = vi.spyOn(manager.getSessionFor(db, dialect === 'sqlite' ? undefined : DB)!.adapter, 'query');
      const result = await sync.compareData({
        sourceSessionId: db, sourceDatabase: dialect === 'sqlite' ? '' : DB,
        targetSessionId: copy, targetDatabase: dialect === 'sqlite' ? '' : `${DB}_copy`,
        tableName: 'pairs', chunkSize: 2,
      });
      expect(result, result.error).toMatchObject({ success: true, insertCount: 1, updateCount: 1, deleteCount: 1, identicalCount: 3 });
      expect(paged([...sent, ...adapterQuery.mock.calls.map(([sql]) => sql)])).toEqual([]);
      await dropCopy();
    });

    it('counts distinct values only in tables small enough', async () => {
      await run(db, `CREATE TABLE s (id INT, t ${name})`);
      await run(db, `INSERT INTO s VALUES (1,'a'), (2,'a'), (3,NULL)`);
      const { tables } = services();
      const database = dialect === 'sqlite' ? '' : DB;
      const small = await tables.getTableStats(db, database, 's');
      expect(small.columnStats.t).toMatchObject({ nullCount: 1, uniqueCount: 1, min: 'a' });
      expect(small.columnStats.id).toMatchObject({ uniqueCount: 3, sum: 6, avg: 2 });

      const numbers = dialect === 'mysql'
        ? `INSERT INTO s (id) SELECT /*+ SET_VAR(cte_max_recursion_depth = 200000) */ i FROM (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000) SELECT i FROM n) x`
        : `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000) INSERT INTO s (id) SELECT i FROM n`;
      await run(db, numbers);
      const query = vi.spyOn(manager.getSessionFor(db, database || undefined)!.adapter, 'query');
      const big = await tables.getTableStats(db, database, 's');
      expect(big.totalRows).toBe(100_003);
      expect(big.columnStats.id.uniqueCount).toBeUndefined();
      expect(big.columnStats.id.sum).toBeGreaterThan(6);
      expect(query.mock.calls.filter(([sql]) => /DISTINCT/.test(sql) && /FROM .?s\b|`s`|"s"/.test(sql) && /unique_count/.test(sql))).toEqual([]);
    });
  });
}

describe.skipIf(!process.env.UNWALLDB_TEST_PG_URL)('D9: column stats of types without MIN or DISTINCT', () => {
  let manager: ConnectionManager;
  let sessionId: string;
  const run = (sql: string) => manager.getSession(sessionId)!.adapter.query(sql);
  const stats = () => new TableManager(manager).getTableStats(sessionId, SHARED, 'unwalldb_r4_d9_types');

  beforeEach(async () => {
    manager = new ConnectionManager();
    const u = new URL(process.env.UNWALLDB_TEST_PG_URL!);
    await manager.saveProfile({
      id: 'd9-types', name: 'd9-types', dialect: 'postgres', database: SHARED, host: u.hostname, port: Number(u.port),
      username: u.username, password: u.password,
    } as any);
    sessionId = (await manager.connect('d9-types')).sessionId;
    await run('DROP TABLE IF EXISTS unwalldb_r4_d9_types');
    await run(`CREATE TABLE unwalldb_r4_d9_types (id INT, b BOOLEAN, u UUID, j JSON, p POINT, iv INTERVAL)`);
    await run(`INSERT INTO unwalldb_r4_d9_types VALUES (1, true, 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '{}', '(1,2)', '1 day'), (2, NULL, NULL, NULL, NULL, NULL)`);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await run('DROP TABLE IF EXISTS unwalldb_r4_d9_types');
    await manager.disconnectAll();
  });

  it('reads them all in one statement', async () => {
    const query = vi.spyOn(manager.getSession(sessionId)!.adapter, 'query');
    const { columnStats } = await stats();
    expect(query.mock.calls.filter(([sql]) => /null_count/.test(sql))).toHaveLength(1);
    expect(Object.values(columnStats).map((c) => c.nullCount)).toEqual([0, 1, 1, 1, 1, 1]);
    expect(columnStats.b.uniqueCount).toBe(1);
    expect(columnStats.j.uniqueCount).toBeUndefined();
  });

  it('leaves a column that fails out instead of showing zeros', async () => {
    const adapter = manager.getSession(sessionId)!.adapter;
    const query = adapter.query.bind(adapter);
    vi.spyOn(adapter, 'query').mockImplementation(async (sql: string, params?: any[]) => {
      if (/null_count/.test(sql) && sql.includes('"u"')) throw new Error('boom');
      return query(sql, params) as any;
    });
    const { columnStats } = await stats();
    expect(Object.keys(columnStats)).toEqual(['id', 'b', 'j', 'p', 'iv']);
  });
});
