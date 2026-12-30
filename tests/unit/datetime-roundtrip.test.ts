// @vitest-environment node
/**
 * DATE / DATETIME / TIMESTAMP values are read as the server's own text and must survive export,
 * import, dump, restore, transfer, sync and grid edits unchanged on a machine that is not on UTC. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL /
 * UNWALLDB_TEST_PG_URL; only tables prefixed `w1_` are created and dropped.
 */
process.env.TZ = 'Asia/Bangkok';

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

// Every test here makes many round-trips to real servers; under a parallel full run 5s is not enough
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { ResultExporter } from '../../src/main/services/export/result-exporter';
import type { DatabaseDialect } from '../../src/shared/types/connection';

const URLS = {
  mysql: process.env.UNWALLDB_TEST_MYSQL_URL,
  postgres: process.env.UNWALLDB_TEST_PG_URL,
};
const DB = 'unwalldb_stress_tmp';
const TABLE = 'w1_datetime';
const COLUMNS = ['id', 'dt', 'ts', 'd'];

const DDL = {
  mysql: `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, dt DATETIME(6) NULL, ts TIMESTAMP(6) NULL, d DATE NULL)`,
  postgres: `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, dt TIMESTAMP(6), ts TIMESTAMPTZ(6), d DATE)`,
};
// What the server itself holds, so no driver date parsing is involved in the comparison
const CANONICAL = {
  mysql: `SELECT id, CAST(dt AS CHAR) AS dt, CAST(ts AS CHAR) AS ts, CAST(d AS CHAR) AS d FROM ${TABLE} ORDER BY id`,
  postgres: `SELECT id, dt::text AS dt, ts::text AS ts, d::text AS d FROM ${TABLE} ORDER BY id`,
};
// Values around midnight move to another day when shifted
const ROWS = `(1, '2024-01-05 03:04:05.123456', '2024-01-05 03:04:05.654321', '2024-01-05'),
  (2, '2024-12-31 23:30:00', '2024-12-31 23:30:00', '2024-12-31'),
  (3, NULL, NULL, NULL)`;

describe.each(['mysql', 'postgres'] as const)('date/time round trip: %s', (dialect) => {
  describe.skipIf(!URLS[dialect])('against a server', () => {
    let tempDir: string;
    let manager: ConnectionManager;
    let logger: HistoryLogger;
    let tables: TableManager;
    let sessionId: string;
    let expected: Record<string, any>[];

    const connect = async (d: keyof typeof URLS) => {
      const u = new URL(URLS[d]!);
      await manager.saveProfile({
        id: `w1-dt-${d}`,
        name: `w1-dt-${d}`,
        dialect: d as DatabaseDialect,
        host: u.hostname,
        port: Number(u.port),
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: DB,
      });
      return (await manager.connect(`w1-dt-${d}`)).sessionId;
    };
    const run = (sql: string, id = sessionId) => manager.getSession(id)!.adapter.query(sql);
    const canonical = async () => (await run(CANONICAL[dialect])).rows;
    const database = () => (dialect === 'mysql' ? DB : undefined);

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-datetime-'));
      manager = new ConnectionManager();
      logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
      tables = new TableManager(manager, logger);
      sessionId = await connect(dialect);
      await run(`DROP TABLE IF EXISTS ${TABLE}`);
      await run(DDL[dialect]);
      await run(`INSERT INTO ${TABLE} VALUES ${ROWS}`);
      expected = await canonical();
    });

    afterEach(async () => {
      await run(`DROP TABLE IF EXISTS ${TABLE}`);
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const restore = async (filePath: string) => {
      const res = await new SqlBatchExecutor(manager, logger).executeSqlFile({
        sessionId,
        database: database(),
        filePath,
      });
      expect(res.success, JSON.stringify((res as any).errors) + fs.readFileSync(filePath, 'utf8')).toBe(true);
    };

    it('SQL dump -> restore, including keyset pagination on a date/time primary key', async () => {
      await run(`DROP TABLE ${TABLE}`);
      await run(DDL[dialect].replace('id INT PRIMARY KEY', 'id INT').replace('dt DATETIME(6) NULL', 'dt DATETIME(6)').replace('d DATE NULL', 'd DATE NULL, PRIMARY KEY (dt)').replace('d DATE)', 'd DATE, PRIMARY KEY (dt))'));
      // the NULL row cannot be part of this table: a primary key column is NOT NULL
      await run(`INSERT INTO ${TABLE} VALUES ${ROWS.slice(0, ROWS.indexOf(`,\n  (3`))},
        (4, '2024-01-05 05:00:00', NULL, NULL), (5, '2024-01-05 09:00:00', NULL, NULL), (6, '2024-01-06 00:00:00', NULL, NULL)`);
      expected = await canonical();

      const filePath = path.join(tempDir, 'dump.sql');
      const dump = await new SqlDumpService(manager, tables, logger).dumpSql({
        sessionId,
        database: database(),
        tables: [TABLE],
        mode: 'structure_and_data',
        includeDropTable: true,
        batchSize: 2,
        filePath,
      });
      expect(dump.error).toBeUndefined();
      expect(dump.rowCount).toBe(expected.length);
      await restore(filePath);
      expect(await canonical()).toEqual(expected);
    });

    it('dumps every row once when a date/time primary key differs only in microseconds', async () => {
      const type = dialect === 'mysql' ? 'DATETIME(6)' : 'TIMESTAMP(6)';
      await run(`DROP TABLE ${TABLE}`);
      await run(`CREATE TABLE ${TABLE} (at ${type} PRIMARY KEY)`);
      const rows = [1, 2, 3, 4, 5].map((n) => `('2024-01-05 03:04:05.12300${n}')`);
      await run(`INSERT INTO ${TABLE} VALUES ${rows.join(', ')}`);

      const dump = await new SqlDumpService(manager, tables, logger).dumpSql({
        sessionId,
        database: database(),
        tables: [TABLE],
        mode: 'structure_and_data',
        batchSize: 2,
        filePath: path.join(tempDir, 'micro.sql'),
      });
      expect(dump.error).toBeUndefined();
      expect(dump.rowCount).toBe(rows.length);
      const before = (await run(`SELECT * FROM ${TABLE} ORDER BY at`)).rows;
      expect(before[0]).toEqual({ at: '2024-01-05 03:04:05.123001' });
      await restore(path.join(tempDir, 'micro.sql'));
      expect((await run(`SELECT * FROM ${TABLE} ORDER BY at`)).rows).toEqual(before);
    });

    it('returns the stored text, streamed or not', async () => {
      const [row] = (await run(`SELECT * FROM ${TABLE} WHERE id = 1`)).rows;
      expect(row.dt).toBe('2024-01-05 03:04:05.123456');
      expect(row.d).toBe('2024-01-05');
      // the docker servers run in UTC: shown in the server's zone, not this machine's
      expect(row.ts).toBe(dialect === 'mysql' ? '2024-01-05 03:04:05.654321' : '2024-01-05 03:04:05.654321+00');
      const streamed: any[] = [];
      await manager.getSession(sessionId)!.adapter.streamQuery!(`SELECT * FROM ${TABLE} WHERE id = 1`, async (rows) => {
        streamed.push(...rows);
      });
      expect(streamed).toEqual([row]);
    });

    const zone = async (id = sessionId) =>
      (await run(dialect === 'mysql' ? 'SELECT @@session.time_zone AS tz' : 'SHOW TimeZone', id)).rows[0];

    it('leaves the session time zone at the server default, also after dump and sync', async () => {
      const serverDefault =
        dialect === 'mysql'
          ? (await run('SELECT @@global.time_zone AS tz')).rows[0]
          : (await run("SELECT reset_val AS \"TimeZone\" FROM pg_settings WHERE name = 'TimeZone'")).rows[0];
      expect(await zone()).toEqual(serverDefault);

      await new SqlDumpService(manager, tables, logger).dumpSql({
        sessionId,
        database: database(),
        tables: [TABLE],
        mode: 'structure_and_data',
        filePath: path.join(tempDir, 'zone.sql'),
      });
      const sync = new StructureDataSyncService(manager, tables, logger);
      const db = DB;
      const diff = await sync.compareData({
        sourceSessionId: sessionId,
        targetSessionId: sessionId,
        sourceDatabase: db,
        targetDatabase: db,
        tableName: TABLE,
      });
      expect(diff.utcSession).toBe(true);
      await sync.executeDataSync({ targetSessionId: sessionId, targetDatabase: db, tableName: TABLE, sqlStatements: [] });
      // other connections of the pool too, not only the pinned one
      const adapter = manager.getSession(sessionId)!.adapter;
      if (dialect === 'mysql') {
        const streamed: any[] = [];
        await adapter.streamQuery!('SELECT @@session.time_zone AS tz', async (rows) => {
          streamed.push(...rows);
        });
        expect(streamed).toEqual([serverDefault]);
      } else {
        const all = await Promise.all(Array.from({ length: 8 }, () => zone()));
        expect(all).toEqual(Array(8).fill(serverDefault));
      }
    });

    it.skipIf(dialect !== 'mysql')('a dump restores the same instants in a session with another time zone', async () => {
      const instants = `SELECT id, CAST(UNIX_TIMESTAMP(ts) AS CHAR) AS t FROM ${TABLE} ORDER BY id`;
      await run("SET time_zone = '+07:00'");
      const before = (await run(instants)).rows;
      const filePath = path.join(tempDir, 'tz.sql');
      await new SqlDumpService(manager, tables, logger).dumpSql({
        sessionId,
        database: database(),
        tables: [TABLE],
        mode: 'structure_and_data',
        includeDropTable: true,
        filePath,
      });
      expect(fs.readFileSync(filePath, 'utf8')).toContain("SET TIME_ZONE='+00:00';");
      await run("SET time_zone = '-05:00'");
      await restore(filePath);
      // the dump put the session back as it found it
      expect(await zone()).toEqual({ tz: '-05:00' });
      await run("SET time_zone = '+07:00'");
      expect((await run(instants)).rows).toEqual(before);
    });

    it.skipIf(dialect !== 'mysql')('a dump keeps the instant of a constant TIMESTAMP default across time zones', async () => {
      await run(`DROP TABLE ${TABLE}`);
      await run("SET time_zone = '+07:00'");
      await run(`CREATE TABLE ${TABLE} (id INT PRIMARY KEY, ts TIMESTAMP NOT NULL DEFAULT '2024-01-05 12:00:00')`);
      const instant = `SELECT CAST(UNIX_TIMESTAMP(DEFAULT(ts)) AS CHAR) AS t FROM ${TABLE} LIMIT 1`;
      await run(`INSERT INTO ${TABLE} (id) VALUES (1)`);
      const before = (await run(instant)).rows;
      const filePath = path.join(tempDir, 'tzdefault.sql');
      await new SqlDumpService(manager, tables, logger).dumpSql({
        sessionId,
        database: database(),
        tables: [TABLE],
        mode: 'structure_only',
        includeDropTable: true,
        filePath,
      });
      await run("SET time_zone = '-05:00'");
      await restore(filePath);
      await run(`INSERT INTO ${TABLE} (id) VALUES (1)`);
      expect((await run(instant)).rows).toEqual(before);
    });

    it('exports DATE as YYYY-MM-DD', async () => {
      const filePath = path.join(tempDir, 'date.csv');
      await new ExportWizardService(manager, logger).exportData({
        sessionId,
        database: database(),
        format: 'csv',
        tables: [{ tableName: TABLE, selectedColumns: ['d'] }],
        filePath,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });
      expect(fs.readFileSync(filePath, 'utf8')).toMatch(/\r\n2024-01-05\r\n2024-12-31\r\n/);
    });

    it('grid: rows are edited through a microsecond date/time key and values written back exactly', async () => {
      await run(`DROP TABLE ${TABLE}`);
      await run(DDL[dialect].replace('id INT PRIMARY KEY', 'id INT').replace('dt DATETIME(6) NULL', 'dt DATETIME(6)').replace('d DATE NULL', 'd DATE NULL, PRIMARY KEY (dt)').replace('d DATE)', 'd DATE, PRIMARY KEY (dt))'));
      await run(`INSERT INTO ${TABLE} VALUES (1, '2024-01-05 03:04:05.000001', '2024-01-05 03:04:05.000001', NULL),
        (2, '2024-01-05 03:04:05.000002', NULL, NULL)`);
      expected = await canonical();
      const page = await tables.queryTableData({ sessionId, database: database() ?? '', table: TABLE });
      const row = page.rows.find((r: any) => r.id === 1)!;
      const res = await tables.updateTableRow({
        sessionId,
        database: database() ?? '',
        table: TABLE,
        primaryKeyValues: { dt: row.dt },
        changes: { ts: row.ts, id: 3 },
      });
      expect(res.error).toBeUndefined();
      expect(res.affectedRows).toBe(1);
      expect(await canonical()).toEqual([expected[1], { ...expected[0], id: 3 }]);
    });

    it('backup -> restore', async () => {
      const admin = new AdminDiagnosticsService(manager, tables, logger);
      const filePath = path.join(tempDir, 'backup.json');
      const backup = await admin.createBackup({ sessionId, database: DB, tables: [TABLE], filePath });
      expect(backup.error).toBeUndefined();
      await run(`DELETE FROM ${TABLE}`);
      const restored = await admin.restoreBackup({ sessionId, database: DB, filePath });
      expect(restored.error).toBeUndefined();
      expect(await canonical()).toEqual(expected);
    });

    it.skipIf(dialect !== 'mysql')('backup -> restore keeps TIMESTAMP instants and defaults when the session zone differs', async () => {
      await run(`DROP TABLE ${TABLE}`);
      await run("SET time_zone = '+07:00'");
      await run(`CREATE TABLE ${TABLE} (id INT PRIMARY KEY, ts TIMESTAMP NOT NULL DEFAULT '2024-01-05 12:00:00', dt DATETIME NULL)`);
      await run(`INSERT INTO ${TABLE} VALUES (1, '2024-01-05 03:04:05', '2024-01-05 03:04:05')`);
      const read = `SELECT id, CAST(UNIX_TIMESTAMP(ts) AS CHAR) AS t, CAST(dt AS CHAR) AS dt FROM ${TABLE} ORDER BY id`;
      const admin = new AdminDiagnosticsService(manager, tables, logger);
      const filePath = path.join(tempDir, 'backup-tz.dbbak');
      expect((await admin.createBackup({ sessionId, database: DB, tables: [TABLE], filePath })).error).toBeUndefined();
      await run(`INSERT INTO ${TABLE} (id) VALUES (2)`);
      const before = (await run(read)).rows;
      await run(`DROP TABLE ${TABLE}`);
      await run("SET time_zone = '-05:00'");
      const restored = await admin.restoreBackup({ sessionId, database: DB, filePath, dropExisting: true });
      expect(restored.error).toBeUndefined();
      expect(await zone()).toEqual({ tz: '-05:00' });
      await run(`INSERT INTO ${TABLE} (id) VALUES (2)`);
      expect((await run(read)).rows).toEqual(before);
    });

    it('imports values with Z or an offset as the wall clock of the server zone', async () => {
      await run(`DELETE FROM ${TABLE}`);
      const serverOffset = Number(
        (await run(dialect === 'mysql' ? 'SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS o' : 'SELECT (EXTRACT(TIMEZONE FROM now()) / 60)::int AS o')).rows[0].o
      );
      expect(serverOffset).toBe(0); // the expected values below assume a UTC test server
      const imported = await new ImportWizardService(manager, logger).importData({
        sessionId,
        database: database(),
        format: 'csv',
        rawContent: 'id,dt,ts,d\n1,2024-01-05 10:00:00.5+07,2024-01-05T10:00:00+07:00,2024-01-05T01:00:00+07:00\n2,2024-01-05T03:00:00Z,2024-01-05 03:00:00Z,2024-01-05\n',
        targetTable: TABLE,
        mode: 'append',
        mappings: COLUMNS.map((c) => ({ sourceField: c, targetField: c })),
        emptyStringAsNull: true,
        customLogPath: path.join(tempDir, 'LogImport.txt'),
      });
      expect(imported.errorMessages).toEqual([]);
      const rows = await canonical();
      const trim = (v: string) => v.replace(/\+00$/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      expect(rows.map((r: any) => [r.id, trim(r.dt), trim(r.ts), r.d])).toEqual([
        [1, '2024-01-05 03:00:00.5', '2024-01-05 03:00:00', '2024-01-04'],
        [2, '2024-01-05 03:00:00', '2024-01-05 03:00:00', '2024-01-05'],
      ]);
    });

    it('restores a backup from before zones were recorded (dates saved as JSON instants)', async () => {
      // Old files: the driver read the server's text as this machine's local time (Asia/Bangkok here)
      const iso = (local: string) => new Date(local).toISOString();
      const payload = {
        version: 1,
        dialect,
        database: DB,
        createdAt: new Date().toISOString(),
        tables: [
          {
            name: TABLE,
            ddl: '',
            rows: [
              { id: 1, dt: iso('2024-01-05T03:04:05.123'), ts: iso('2024-01-05T03:04:05'), d: iso('2024-01-05T00:00:00') },
            ],
          },
        ],
      };
      const filePath = path.join(tempDir, 'old.dbbak');
      fs.writeFileSync(filePath, (await import('node:zlib')).gzipSync(Buffer.from(JSON.stringify(payload))));
      await run(`DELETE FROM ${TABLE}`);
      const restored = await new AdminDiagnosticsService(manager, tables, logger).restoreBackup({ sessionId, database: DB, filePath });
      expect(restored.error).toBeUndefined();
      const row = (await canonical())[0];
      expect(row.dt).toMatch(/^2024-01-05 03:04:05\.123(000)?$/);
      expect(row.d).toBe('2024-01-05');
      if (dialect === 'mysql') expect(row.ts).toBe('2024-01-05 03:04:05.000000');
      else expect(new Date(row.ts).toISOString()).toBe(iso('2024-01-05T03:04:05'));
    });

    it.each(['csv', 'txt', 'json', 'xml', 'xlsx', 'xls'] as const)('export wizard %s -> import wizard', async (format) => {
      const filePath = path.join(tempDir, `out.${format}`);
      const exported = await new ExportWizardService(manager, logger).exportData({
        sessionId,
        database: database(),
        format,
        tables: [{ tableName: TABLE, selectedColumns: COLUMNS }],
        filePath,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });
      expect(exported.errors).toEqual([]);
      await run(`DELETE FROM ${TABLE}`);
      const imported = await new ImportWizardService(manager, logger).importData({
        sessionId,
        database: database(),
        format,
        filePath,
        targetTable: TABLE,
        mode: 'append',
        mappings: COLUMNS.map((c) => ({ sourceField: c, targetField: c })),
        emptyStringAsNull: true,
        delimiter: format === 'txt' ? '\t' : undefined,
        customLogPath: path.join(tempDir, 'LogImport.txt'),
      });
      expect(imported.errorMessages).toEqual([]);
      expect(await canonical()).toEqual(expected);
    });

    it('export wizard sql -> restore', async () => {
      const filePath = path.join(tempDir, 'out.sql');
      await new ExportWizardService(manager, logger).exportData({
        sessionId,
        database: database(),
        format: 'sql',
        tables: [{ tableName: TABLE }],
        filePath,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });
      await run(`DELETE FROM ${TABLE}`);
      await restore(filePath);
      expect(await canonical()).toEqual(expected);
    });

    it('result grid export (CSV, JSON, SQL) writes values that import back unchanged', async () => {
      const rows = (await run(`SELECT * FROM ${TABLE} ORDER BY id`)).rows;
      const exporter = new ResultExporter();
      const payload = { rows, columns: COLUMNS, tableName: TABLE, dialect: dialect as DatabaseDialect };
      for (const format of ['csv', 'json'] as const) {
        const rawContent = format === 'csv' ? exporter.generateCsv({ ...payload, format }) : exporter.generateJson({ ...payload, format });
        await run(`DELETE FROM ${TABLE}`);
        const imported = await new ImportWizardService(manager, logger).importData({
          sessionId,
          database: database(),
          format,
          rawContent,
          targetTable: TABLE,
          mode: 'append',
          mappings: COLUMNS.map((c) => ({ sourceField: c, targetField: c })),
          emptyStringAsNull: true,
          customLogPath: path.join(tempDir, 'LogImport.txt'),
        });
        expect(imported.errorMessages).toEqual([]);
        expect(await canonical(), format).toEqual(expected);
      }
      const sql = exporter.generateSql({ ...payload, format: 'sql' });
      await run(`DELETE FROM ${TABLE}`);
      await run(sql.trim());
      expect(await canonical(), 'sql').toEqual(expected);
    });
  });
});

describe.skipIf(!URLS.mysql || !URLS.postgres)('date/time transfer MySQL <-> PostgreSQL', () => {
  // Session-independent: the instant each server stored
  const INSTANT = {
    mysql: `SELECT id, CAST(UNIX_TIMESTAMP(ts) AS CHAR) AS t FROM ${TABLE} ORDER BY id`,
    postgres: `SELECT id, extract(epoch FROM ts)::numeric(20,6)::text AS t FROM ${TABLE} ORDER BY id`,
  };

  it('keeps wall-clock, DATE and TIMESTAMP instants with microseconds in both directions', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-datetime-'));
    const manager = new ConnectionManager();
    const logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    const tables = new TableManager(manager, logger);
    const ids = {} as Record<'mysql' | 'postgres', string>;
    const run = (d: 'mysql' | 'postgres', sql: string) => manager.getSession(ids[d])!.adapter.query(sql);
    // MySQL prints ".000000" and PostgreSQL a zone suffix: compare the value only
    const values = async (d: 'mysql' | 'postgres') => ({
      wall: (await run(d, CANONICAL[d])).rows.map((r: any) =>
        [r.dt, r.ts, r.d].map((v) => v?.replace(/\+\d\d(:\d\d)?$/, '').replace(/\.?0+$/, (z: string) => (z.startsWith('.') ? '' : z)))
      ),
      instant: (await run(d, INSTANT[d])).rows.map((r: any) => r.t),
    });
    const transfer = async (from: 'mysql' | 'postgres', to: 'mysql' | 'postgres', createTables: boolean, batchSize?: number) => {
      const res = await new DataTransferService(manager, tables, logger).transferData({
        sourceSessionId: ids[from],
        sourceDatabase: from === 'mysql' ? DB : undefined,
        targetSessionId: ids[to],
        targetDatabase: to === 'mysql' ? DB : undefined,
        targetType: 'connection',
        tables: [TABLE],
        createTables,
        dropTargetTable: createTables,
        copyRecords: true,
        batchSize,
        logFilePath: path.join(tempDir, 'LogTransfer.txt'),
      });
      expect(res.errors).toEqual([]);
    };
    const compare = (from: 'mysql' | 'postgres', to: 'mysql' | 'postgres') =>
      new StructureDataSyncService(manager, tables, logger).compareData({
        sourceSessionId: ids[from],
        targetSessionId: ids[to],
        sourceDatabase: DB,
        targetDatabase: DB,
        tableName: TABLE,
      });
    try {
      for (const d of ['mysql', 'postgres'] as const) {
        const u = new URL(URLS[d]!);
        await manager.saveProfile({
          id: `w1-tr-${d}`,
          name: `w1-tr-${d}`,
          dialect: d,
          host: u.hostname,
          port: Number(u.port),
          username: decodeURIComponent(u.username),
          password: decodeURIComponent(u.password),
          database: DB,
        });
        ids[d] = (await manager.connect(`w1-tr-${d}`)).sessionId;
      }
      const pgZone = (await run('postgres', 'SHOW TimeZone')).rows[0];
      for (const [from, to] of [
        ['mysql', 'postgres'],
        ['postgres', 'mysql'],
      ] as const) {
        for (const d of [from, to]) {
          await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
          await run(d, DDL[d]);
        }
        await run(from, `INSERT INTO ${TABLE} VALUES ${ROWS}`);
        if (from === 'mysql') await run('mysql', "SET time_zone = '+07:00'");
        const mysqlZone = from === 'mysql' ? '+07:00' : (await run('mysql', 'SELECT @@session.time_zone AS tz')).rows[0].tz;
        await transfer(from, to, false);
        // neither side's own session was touched
        expect((await run('mysql', 'SELECT @@session.time_zone AS tz')).rows).toEqual([
          { tz: from === 'mysql' ? '+07:00' : mysqlZone },
        ]);
        expect((await run('postgres', 'SHOW TimeZone')).rows).toEqual([pgZone]);
        if (from === 'mysql') await run('mysql', "SET time_zone = '+00:00'");
        expect(await values(to), `${from} -> ${to}`).toEqual(await values(from));

        // equal data in both dialects' text forms must not show up as differences
        const same = await compare(from, to);
        expect([same.error, same.insertCount, same.updateCount, same.deleteCount]).toEqual([undefined, 0, 0, 0]);

        await run(to, `UPDATE ${TABLE} SET ts = NULL, dt = NULL WHERE id = 1`);
        await run(to, `DELETE FROM ${TABLE} WHERE id = 2`);
        const diff = await compare(from, to);
        const applied = await new StructureDataSyncService(manager, tables, logger).executeDataSync({
          targetSessionId: ids[to],
          targetDatabase: DB,
          tableName: TABLE,
          sqlStatements: diff.syncSqlStatements,
          utcSession: diff.utcSession,
        });
        expect(applied.error).toBeUndefined();
        expect(await values(to), `sync ${from} -> ${to}`).toEqual(await values(from));

        // TIME values print differently ("03:04:05.000000" / "03:04:05") but are equal
        for (const d of [from, to]) {
          await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
          await run(d, `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, t TIME(6))`);
        }
        await run(from, `INSERT INTO ${TABLE} VALUES (1, '03:04:05'), (2, '10:00:00.5')`);
        await transfer(from, to, false);
        const times = await compare(from, to);
        expect([times.error, times.insertCount, times.updateCount, times.deleteCount], `TIME ${from} -> ${to}`).toEqual([
          undefined, 0, 0, 0,
        ]);

        // keyset paging on a primary key that differs only in microseconds
        for (const d of [from, to]) {
          await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
          await run(d, `CREATE TABLE ${TABLE} (at ${d === 'mysql' ? 'DATETIME(6)' : 'TIMESTAMP(6)'} PRIMARY KEY)`);
        }
        const keys = [1, 2, 3, 4, 5].map((n) => `('2024-01-05 03:04:05.12300${n}')`);
        await run(from, `INSERT INTO ${TABLE} VALUES ${keys.join(', ')}`);
        await transfer(from, to, false, 2);
        const copied = (await run(to, `SELECT * FROM ${TABLE} ORDER BY at`)).rows;
        expect(copied, `keys ${from} -> ${to}`).toEqual((await run(from, `SELECT * FROM ${TABLE} ORDER BY at`)).rows);

        for (const d of [from, to]) {
          await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
          await run(d, DDL[d]);
        }
        await run(from, `INSERT INTO ${TABLE} VALUES ${ROWS}`);

        // the target table created by the transfer keeps the fraction and the date
        await run(to, `DROP TABLE ${TABLE}`);
        await transfer(from, to, true);
        const created = await values(to);
        expect(created.wall, `create ${from} -> ${to}`).toEqual((await values(from)).wall);
      }

      // MySQL zero dates do not exist in PostgreSQL: they arrive as NULL and then compare equal
      for (const d of ['mysql', 'postgres'] as const) {
        await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
        await run(d, DDL[d]);
      }
      await run('mysql', "SET SESSION sql_mode = ''");
      await run('mysql', `INSERT INTO ${TABLE} VALUES (1, '0000-00-00 00:00:00', NULL, '2024-00-00')`);
      await transfer('mysql', 'postgres', false);
      expect((await run('postgres', `SELECT dt, d FROM ${TABLE}`)).rows).toEqual([{ dt: null, d: null }]);
      const zero = await compare('mysql', 'postgres');
      expect([zero.error, zero.insertCount, zero.updateCount, zero.deleteCount]).toEqual([undefined, 0, 0, 0]);
    } finally {
      for (const d of ['mysql', 'postgres'] as const) {
        if (ids[d]) await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
      }
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

// Changes the servers' default zone (SET GLOBAL / ALTER DATABASE), which every other test file connected to the
// same servers would see. Opt-in and run on its own:
//   UNWALLDB_TEST_MUTATE_SERVER_TZ=1 npx vitest run tests/unit/datetime-roundtrip.test.ts
describe.skipIf(!URLS.mysql || !URLS.postgres || !process.env.UNWALLDB_TEST_MUTATE_SERVER_TZ)('instants and wall-clock columns when the target server is not on UTC', () => {
  const manager = new ConnectionManager();
  let tempDir: string;
  let logger: HistoryLogger;
  let tables: TableManager;
  const ids = {} as Record<'mysql' | 'postgres', string>;
  const run = (d: 'mysql' | 'postgres', sql: string) => manager.getSession(ids[d])!.adapter.query(sql);
  let mysqlGlobal: string;

  const connect = async (d: 'mysql' | 'postgres', id: string) => {
    const u = new URL(URLS[d]!);
    await manager.saveProfile({
      id,
      name: id,
      dialect: d,
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: DB,
    });
    return (await manager.connect(id)).sessionId;
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-datetime-'));
    logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    tables = new TableManager(manager, logger);
    ids.mysql = await connect('mysql', 'w1-zone-setup-mysql');
    ids.postgres = await connect('postgres', 'w1-zone-setup-pg');
    mysqlGlobal = (await run('mysql', 'SELECT @@global.time_zone AS tz')).rows[0].tz;
    await run('mysql', "SET GLOBAL time_zone = '+07:00'");
    await run('postgres', `ALTER DATABASE ${DB} SET timezone = 'Asia/Bangkok'`);
    // server defaults only apply to connections opened from now on
    ids.mysql = await connect('mysql', 'w1-zone-mysql');
    ids.postgres = await connect('postgres', 'w1-zone-pg');
  });

  afterAll(async () => {
    try {
      if (mysqlGlobal) await run('mysql', `SET GLOBAL time_zone = '${mysqlGlobal}'`);
      await run('postgres', `ALTER DATABASE ${DB} RESET timezone`);
      for (const d of ['mysql', 'postgres'] as const) await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
    } finally {
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // id 1: an instant (03:04:05.5 UTC) in column i, a wall clock in column w
  const source = async (d: 'mysql' | 'postgres') => {
    await run(d, `DROP TABLE IF EXISTS ${TABLE}`);
    if (d === 'mysql') {
      await run(d, `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, i TIMESTAMP(6) NULL, w DATETIME(6))`);
      await run(d, "SET time_zone = '+00:00'");
      await run(d, `INSERT INTO ${TABLE} VALUES (1, '2024-01-05 03:04:05.5', '2024-01-05 03:04:05.5')`);
      await run(d, "SET time_zone = '+07:00'");
    } else {
      await run(d, `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, i TIMESTAMPTZ(6), w TIMESTAMP(6))`);
      await run(d, `INSERT INTO ${TABLE} VALUES (1, '2024-01-05 03:04:05.5+00', '2024-01-05 03:04:05.5')`);
    }
  };
  // what a user of the server sees, trailing zeros removed
  const seen = async (d: 'mysql' | 'postgres') =>
    (await run(d, `SELECT i, w FROM ${TABLE} ORDER BY id`)).rows.map((r: any) =>
      [r.i, r.w].map((v: string) => v.replace(/(\.\d*?)0+(?=$|\+)/, '$1'))
    );

  it.each([
    // target columns have the other kind than the source ones
    ['postgres', 'mysql', 'i DATETIME(6), w TIMESTAMP(6) NULL', ['2024-01-05 10:04:05.5', '2024-01-05 03:04:05.5']],
    ['mysql', 'postgres', 'i TIMESTAMP(6), w TIMESTAMPTZ(6)', ['2024-01-05 10:04:05.5', '2024-01-05 03:04:05.5+07']],
  ] as const)('%s -> %s: transfer and sync keep what the target users see', async (from, to, columns, expected) => {
    await source(from);
    await run(to, `DROP TABLE IF EXISTS ${TABLE}`);
    await run(to, `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, ${columns})`);

    const res = await new DataTransferService(manager, tables, logger).transferData({
      sourceSessionId: ids[from],
      sourceDatabase: from === 'mysql' ? DB : undefined,
      targetSessionId: ids[to],
      targetDatabase: to === 'mysql' ? DB : undefined,
      targetType: 'connection',
      tables: [TABLE],
      createTables: false,
      dropTargetTable: false,
      logFilePath: path.join(tempDir, 'LogTransfer.txt'),
    });
    expect(res.errors).toEqual([]);
    expect(await seen(to)).toEqual([expected]);

    const sync = new StructureDataSyncService(manager, tables, logger);
    const compare = () =>
      sync.compareData({
        sourceSessionId: ids[from],
        targetSessionId: ids[to],
        sourceDatabase: DB,
        targetDatabase: DB,
        tableName: TABLE,
      });
    const same = await compare();
    expect([same.error, same.insertCount, same.updateCount, same.deleteCount]).toEqual([undefined, 0, 0, 0]);

    await run(to, `DELETE FROM ${TABLE}`);
    const diff = await compare();
    const applied = await sync.executeDataSync({
      targetSessionId: ids[to],
      targetDatabase: DB,
      tableName: TABLE,
      sqlStatements: diff.syncSqlStatements,
      utcSession: diff.utcSession,
    });
    expect(applied.error).toBeUndefined();
    expect(await seen(to)).toEqual([expected]);
  });

  it.each([
    ['postgres', 'mysql', ['2024-01-05 10:04:05.5', '2024-01-05 03:04:05.5']],
    ['mysql', 'postgres', ['2024-01-05 10:04:05.5+07', '2024-01-05 03:04:05.5']],
  ] as const)('%s -> %s: tables created by the transfer', async (from, to, expected) => {
    await source(from);
    const res = await new DataTransferService(manager, tables, logger).transferData({
      sourceSessionId: ids[from],
      sourceDatabase: from === 'mysql' ? DB : undefined,
      targetSessionId: ids[to],
      targetDatabase: to === 'mysql' ? DB : undefined,
      targetType: 'connection',
      tables: [TABLE],
      logFilePath: path.join(tempDir, 'LogTransfer.txt'),
    });
    expect(res.errors).toEqual([]);
    expect(await seen(to)).toEqual([expected]);
  });
});
