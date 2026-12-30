// @vitest-environment node
/**
 * B2: a read-only profile cannot write through any IPC handler, and still works as a source.
 *
 * Writing handlers of src/main/index.ts covered here:
 *   DATABASE_CREATE, DATABASE_DROP, DATABASE_ATTACH,
 *   TABLE_UPDATE_ROW, TABLE_INSERT_ROW, TABLE_DELETE_ROWS, TABLE_APPLY_CHANGES, DESIGNER_APPLY_DIFF,
 *   QUICK_OPS_DUPLICATE_TABLE, QUICK_OPS_TRUNCATE_TABLE, QUICK_OPS_MAINTAIN_TABLE,
 *   QUERY_EXECUTE, QUERY_EXPLAIN, RESULT_EXPORT_QUERY,
 *   OBJECTS_APPLY_VIEW, OBJECTS_DROP_OBJECT, OBJECTS_APPLY_ROUTINE, OBJECTS_EXECUTE_ROUTINE,
 *   OBJECTS_APPLY_TRIGGER, OBJECTS_APPLY_EVENT, OBJECTS_RUN_AGGREGATION,
 *   WIZARD_IMPORT_DATA, DUMP_EXECUTE_FILE, DATA_TRANSFER,
 *   PHASE6_EXEC_STRUCTURE_SYNC, PHASE6_EXEC_DATA_SYNC, PHASE6_KILL_PROCESS,
 *   PHASE6_RESTORE_BACKUP, PHASE6_MANAGE_PRIVILEGE
 * (CONNECTION_* and the log handlers write the app's own files, not a database.)
 * OBJECTS_RUN_AGGREGATION cannot write: its builder accepts only reading stages.
 *
 * Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and drops only
 * objects prefixed `unwalldb_r2_`. There is no MongoDB test server: a recording adapter stands in.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { DatabaseManager } from '../../src/main/services/database/database-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { ResultExporter } from '../../src/main/services/export/result-exporter';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { ServerObjectsService } from '../../src/main/services/objects/server-objects-service';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { ErDictionaryProfilingService } from '../../src/main/services/modeling/er-dictionary-profiling-service';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** Where the servers are reached; this file works in a database of its own */
const SHARED = 'unwalldb_stress_tmp';
const DB = 'unwalldb_r2_ro_db';
const T = 'unwalldb_r2_ro';
const VIEW = 'unwalldb_r2_ro_view';
const FN = 'unwalldb_r2_ro_fn';
const PROC = 'unwalldb_r2_ro_proc';
const USER = 'unwalldb_r2_ro_user';
const NEWDB = 'unwalldb_r2_ro_newdb';
/** The only database DATABASE_DROP is aimed at: this file's own, never the shared one */
const DOOMED = 'unwalldb_r2_ro_doomed';
const BLOCKED = /Blocked by Read-Only mode/;

/** The call must be refused: a thrown error or a result that is not a success, naming Read-Only */
async function refused(call: () => Promise<any>): Promise<void> {
  let result: any;
  try {
    result = await call();
  } catch (err: any) {
    expect(err.message).toMatch(BLOCKED);
    return;
  }
  expect(result?.success).not.toBe(true);
  expect(JSON.stringify(result)).toMatch(BLOCKED);
}

function services(manager: ConnectionManager, dir: string) {
  const logger = new HistoryLogger(path.join(dir, 'logs'));
  const tables = new TableManager(manager, logger);
  const exporter = new ResultExporter();
  return {
    databases: new DatabaseManager(manager, logger),
    tables,
    queries: new QueryExecutor(manager, logger),
    dump: new SqlDumpService(manager, tables, logger),
    batch: new SqlBatchExecutor(manager, logger),
    transfer: new DataTransferService(manager, tables, logger),
    objects: new ServerObjectsService(manager, logger),
    exports: new ExportWizardService(manager, logger),
    imports: new ImportWizardService(manager, logger),
    sync: new StructureDataSyncService(manager, tables, logger),
    models: new ErDictionaryProfilingService(manager, tables, exporter),
    admin: new AdminDiagnosticsService(manager, tables, logger),
  };
}

const serverProfile = (url: string, database: string) => {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port),
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
  };
};

const TARGETS = [
  { dialect: 'mysql' as const, url: process.env.UNWALLDB_TEST_MYSQL_URL },
  { dialect: 'postgres' as const, url: process.env.UNWALLDB_TEST_PG_URL },
  { dialect: 'sqlite' as const, url: 'file' },
];

for (const { dialect, url } of TARGETS) {
  describe.skipIf(!url)(`Read-Only profile (${dialect})`, () => {
    let manager: ConnectionManager;
    let s: ReturnType<typeof services>;
    let dir: string;
    /** read-only */
    let ro: string;
    /** writable, same database */
    let rw: string;
    const db = dialect === 'sqlite' ? 'main' : DB;
    const q = (name: string) => (dialect === 'mysql' ? `\`${name}\`` : `"${name}"`);
    const write = (sql: string) => manager.getSession(rw)!.adapter.query<any>(sql);
    /** Writable, in the other PostgreSQL database */
    const other = (sql: string) => manager.getSessionFor(rw, DOOMED)!.adapter.query<any>(sql);
    const file = (name: string, text: string) => {
      const target = path.join(dir, name);
      fs.writeFileSync(target, text);
      return target;
    };

    const open = async (id: string, extra: Record<string, unknown>) => {
      const connection =
        dialect === 'sqlite' ? { filePath: path.join(dir, 'data.db') } : serverProfile(url!, DB);
      await manager.saveProfile({ id, name: id, dialect, ...connection, ...extra } as any);
      return (await manager.connect(id)).sessionId;
    };

    /** Creates or drops the file's own database, from a connection to the shared one */
    const ownDatabase = async (sql: string) => {
      if (dialect === 'sqlite') return;
      const id = await open(`r2-ro-admin-${dialect}`, serverProfile(url!, SHARED));
      await manager.getSession(id)!.adapter.query(sql);
      await manager.disconnect(id);
    };

    const drop = async () => {
      // PostgreSQL will not drop a database that still has a connection open to it
      for (const id of [ro, rw]) await (id && (manager.getSession(id)?.adapter as any)?.releaseDatabase?.(DOOMED));
      const cascade = dialect === 'postgres' ? ' CASCADE' : '';
      // the _new view, _proc2 and the event only exist when a case got past the guard
      for (const name of [VIEW, `${T}_new`]) await write(`DROP VIEW IF EXISTS ${q(name)}`).catch(() => {});
      for (const name of [T, `${T}_copy`, `${T}_new`]) await write(`DROP TABLE IF EXISTS ${q(name)}${cascade}`);
      if (dialect === 'sqlite') return;
      await write(`DROP FUNCTION IF EXISTS ${FN}`).catch(() => {});
      for (const name of [PROC, `${PROC}2`]) await write(`DROP PROCEDURE IF EXISTS ${name}`).catch(() => {});
      if (dialect === 'mysql') await write(`DROP EVENT IF EXISTS ${T}_ev`);
      await write(dialect === 'mysql' ? `DROP USER IF EXISTS ${USER}` : `DROP ROLE IF EXISTS ${USER}`);
      await write(`DROP DATABASE IF EXISTS ${NEWDB}`);
      await write(`DROP DATABASE IF EXISTS ${DOOMED}`);
    };

    /** Everything a test case could have changed */
    const state = async () => {
      const rows = async (sql: string) => (await write(sql)).rows;
      const data = await rows(`SELECT * FROM ${q(T)} ORDER BY id`);
      if (dialect === 'sqlite') {
        return { data, schema: await rows('SELECT type, name, sql FROM sqlite_master ORDER BY name'),
          files: fs.existsSync(path.join(dir, 'new.db')) };
      }
      const schema = dialect === 'mysql' ? `table_schema = '${DB}'` : "table_schema = 'public'";
      return {
        data,
        otherData: dialect === 'postgres' ? (await other(`SELECT * FROM ${T} ORDER BY id`)).rows : [],
        columns: await rows(`SELECT table_name, column_name FROM information_schema.columns
          WHERE ${schema} AND table_name LIKE 'unwalldb_r2_ro%' ORDER BY 1, 2`),
        routines: await rows(`SELECT routine_name FROM information_schema.routines
          WHERE routine_name LIKE 'unwalldb_r2_ro%' ORDER BY 1`),
        triggers: await rows(`SELECT trigger_name FROM information_schema.triggers
          WHERE trigger_name LIKE 'unwalldb_r2_ro%' ORDER BY 1`),
        users: await rows(dialect === 'mysql'
          ? `SELECT user FROM mysql.user WHERE user = '${USER}'`
          : `SELECT rolname FROM pg_roles WHERE rolname = '${USER}'`),
        databases: await rows(dialect === 'mysql'
          ? `SELECT schema_name FROM information_schema.schemata WHERE schema_name = '${NEWDB}'`
          : `SELECT datname FROM pg_database WHERE datname = '${NEWDB}'`),
        doomed: await rows(dialect === 'mysql'
          ? `SELECT schema_name FROM information_schema.schemata WHERE schema_name = '${DOOMED}'`
          : `SELECT datname FROM pg_database WHERE datname = '${DOOMED}'`),
      };
    };

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-ro-'));
      manager = new ConnectionManager();
      s = services(manager, dir);
      await ownDatabase(`DROP DATABASE IF EXISTS ${DB}`);
      await ownDatabase(`CREATE DATABASE ${DB}`);
      rw = await open(`r2-ro-rw-${dialect}`, {});
      await drop();
      await write(`CREATE TABLE ${q(T)} (id INT PRIMARY KEY, v VARCHAR(20))`);
      await write(`INSERT INTO ${q(T)} VALUES (1, 'a'), (2, 'b')`);
      await write(`CREATE VIEW ${q(VIEW)} AS SELECT * FROM ${q(T)}`);
      if (dialect === 'mysql') {
        await write(`CREATE PROCEDURE ${PROC}() DELETE FROM ${T}`);
        await write(`CREATE FUNCTION ${FN}() RETURNS INT DETERMINISTIC MODIFIES SQL DATA
          BEGIN DELETE FROM ${T}; RETURN 1; END`);
      } else if (dialect === 'postgres') {
        await write(`CREATE PROCEDURE ${PROC}() LANGUAGE sql AS 'DELETE FROM ${T}'`);
        await write(`CREATE FUNCTION ${FN}() RETURNS int LANGUAGE sql AS 'DELETE FROM ${T}; SELECT 1'`);
      }
      if (dialect !== 'sqlite') await write(`CREATE DATABASE ${DOOMED}`);
      if (dialect === 'postgres') {
        await other(`CREATE TABLE ${T} (id INT PRIMARY KEY, v VARCHAR(20))`);
        await other(`INSERT INTO ${T} VALUES (1, 'a')`);
        await other(`CREATE FUNCTION ${FN}() RETURNS int LANGUAGE sql AS 'DELETE FROM ${T}; SELECT 1'`);
      }
      // connected last, so its database list is complete
      ro = await open(`r2-ro-${dialect}`, { readOnly: true });
    });

    afterAll(async () => {
      if (rw) await drop().catch(() => {});
      await manager.disconnectAll();
      await ownDatabase(`DROP DATABASE IF EXISTS ${DB}`);
      await manager.disconnectAll();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const table = { database: db, table: T };
    const insert = `INSERT INTO ${q(T)} VALUES (9, 'z')`;

    const cases: [string, () => Promise<any>][] = [
      ['DATABASE_CREATE', () =>
        s.databases.createDatabase(ro, { name: NEWDB, filePath: path.join(dir, 'new.db') })],
      ['DATABASE_DROP', () => s.databases.dropDatabase(ro, dialect === 'sqlite' ? 'main' : DOOMED)],
      ['TABLE_UPDATE_ROW', () =>
        s.tables.updateTableRow({ sessionId: ro, ...table, primaryKeyValues: { id: 1 }, changes: { v: 'x' } })],
      ['TABLE_INSERT_ROW', () => s.tables.insertTableRow(ro, db, T, { id: 9, v: 'z' })],
      ['TABLE_DELETE_ROWS', () => s.tables.deleteTableRows(ro, db, T, [{ id: 1 }])],
      ['TABLE_APPLY_CHANGES', () =>
        s.tables.applyTableChanges({ sessionId: ro, ...table, operations: [{ type: 'insert', row: { id: 9 } } as any] })],
      ['DESIGNER_APPLY_DIFF', () => s.tables.applySchemaDiff(ro, [`ALTER TABLE ${q(T)} ADD x INT`], db)],
      ['QUICK_OPS_DUPLICATE_TABLE', () =>
        s.tables.duplicateTable({ sessionId: ro, ...table, targetTable: `${T}_copy`, mode: 'structure_only' })],
      ['QUICK_OPS_TRUNCATE_TABLE', () => s.tables.truncateTable({ sessionId: ro, ...table })],
      ['QUICK_OPS_MAINTAIN_TABLE', () => s.tables.maintainTable({ sessionId: ro, ...table, operation: 'ANALYZE' })],
      ['QUERY_EXECUTE write', () => s.queries.execute({ sessionId: ro, database: db, sql: insert })],
      ['QUERY_EXECUTE write on a tab', () =>
        s.queries.execute({ sessionId: ro, database: db, editorId: 'tab1', sql: insert })],
      ['QUERY_EXECUTE EXPLAIN ANALYZE DELETE', () =>
        s.queries.execute({ sessionId: ro, database: db, sql: `EXPLAIN ANALYZE DELETE FROM ${q(T)}` })],
      ['QUERY_EXECUTE SELECT INTO', () =>
        s.queries.execute({ sessionId: ro, database: db, sql: `SELECT * INTO ${T}_new FROM ${q(T)}` })],
      ['QUERY_EXPLAIN', () =>
        s.queries.explain({ sessionId: ro, database: db, sql: `EXPLAIN ANALYZE DELETE FROM ${q(T)}` })],
      // export turns plain writes away by itself; this one only the guard sees
      ['RESULT_EXPORT_QUERY', () =>
        s.queries.exportQueryResult({
          sessionId: ro, database: db, sql: `EXPLAIN ANALYZE DELETE FROM ${q(T)}`, format: 'csv',
          filePath: path.join(dir, 'blocked.csv'),
        })],
      ['OBJECTS_APPLY_VIEW', () =>
        s.objects.applyView(ro, { name: `${T}_new`, database: db, selectSql: `SELECT * FROM ${q(T)}` })],
      ['OBJECTS_DROP_OBJECT', () => s.objects.dropObject(ro, 'view', VIEW, db)],
      ['DUMP_EXECUTE_FILE', () => s.batch.executeSqlFile({ sessionId: ro, database: db, sqlContent: `${insert};` })],
      ['DUMP_EXECUTE_FILE continue on error', () =>
        s.batch.executeSqlFile({ sessionId: ro, database: db, sqlContent: `${insert};`, continueOnError: true })],
      ['WIZARD_IMPORT_DATA', () =>
        s.imports.importData({
          sessionId: ro, database: db, targetTable: T, mode: 'append', format: 'csv',
          filePath: file('in.csv', 'id,v\n9,z\n'),
          mappings: [{ sourceField: 'id', targetField: 'id' }, { sourceField: 'v', targetField: 'v' }],
        })],
      ['WIZARD_IMPORT_DATA new table', () =>
        s.imports.importData({
          sessionId: ro, database: db, targetTable: `${T}_new`, createTargetTable: true, mode: 'copy', format: 'csv',
          filePath: file('new.csv', 'id\n9\n'), mappings: [{ sourceField: 'id', targetField: 'id' }],
        })],
      ['DATA_TRANSFER target', () =>
        s.transfer.transferData({
          sourceSessionId: rw, sourceDatabase: db, tables: [T], targetType: 'connection',
          targetSessionId: ro, targetDatabase: db, dropTargetTable: true, createTables: true, copyRecords: true,
        })],
      ['PHASE6_EXEC_STRUCTURE_SYNC', () =>
        s.sync.executeStructureSync({ targetSessionId: ro, targetDatabase: db, ddlStatements: [`DROP VIEW ${q(VIEW)}`] })],
      ['PHASE6_EXEC_STRUCTURE_SYNC continue on error', () =>
        s.sync.executeStructureSync({
          targetSessionId: ro, targetDatabase: db, ddlStatements: [`DROP VIEW ${q(VIEW)}`], continueOnError: true,
        })],
      ['PHASE6_EXEC_DATA_SYNC', () =>
        s.sync.executeDataSync({ targetSessionId: ro, targetDatabase: db, tableName: T, sqlStatements: [`${insert};`] })],
      ['PHASE6_EXEC_DATA_SYNC without UTC', () =>
        s.sync.executeDataSync({
          targetSessionId: ro, targetDatabase: db, tableName: T, sqlStatements: [`${insert};`], utcSession: false,
        })],
      ['PHASE6_RESTORE_BACKUP', async () => {
        const backup = await s.admin.createBackup({
          sessionId: rw, database: db, tables: [T], filePath: path.join(dir, 'snap.dbbak'),
        });
        expect(backup.error).toBeUndefined();
        return s.admin.restoreBackup({ sessionId: ro, database: db, filePath: backup.filePath, dropExisting: true });
      }],
    ];

    if (dialect === 'sqlite') {
      cases.push(['DATABASE_ATTACH', () => s.databases.attachDatabase(ro, path.join(dir, 'new.db'), 'extra')]);
    } else {
      cases.push(
        ['OBJECTS_APPLY_ROUTINE', () =>
          s.objects.applyRoutine(ro, {
            kind: 'procedure', name: `${PROC}2`, database: db, parameters: [],
            bodySql: `DELETE FROM ${T};`,
          })],
        ['OBJECTS_EXECUTE_ROUTINE', () =>
          s.objects.executeRoutine({ sessionId: ro, database: db, kind: 'procedure', name: PROC, args: [] })],
        ['OBJECTS_APPLY_TRIGGER', () =>
          s.objects.applyTrigger(ro, {
            name: `${T}_trg`, tableName: T, database: db, timing: 'BEFORE', event: 'INSERT',
            bodySql: dialect === 'mysql' ? 'SET NEW.v = NEW.v;' : 'RETURN NEW;',
          })],
        ['PHASE6_KILL_PROCESS', () => s.admin.killProcess(ro, 999999999)],
        ['PHASE6_MANAGE_PRIVILEGE', () =>
          s.admin.managePrivilege({
            sessionId: ro, action: 'create_user', username: USER, password: 'unwalldb_test',
            privileges: ['SELECT'], applyImmediately: true,
          })]
      );
    }
    if (dialect === 'postgres') {
      cases.push(['QUERY_EXECUTE in another database', () =>
        s.queries.execute({ sessionId: ro, database: DOOMED, sql: `EXPLAIN ANALYZE DELETE FROM ${T}` })]);
    }
    if (dialect === 'mysql') {
      cases.push(['OBJECTS_APPLY_EVENT', () =>
        s.objects.applyEvent(ro, {
          name: `${T}_ev`, database: db, scheduleType: 'EVERY', scheduleValue: '1 DAY', bodySql: `DELETE FROM ${T};`,
        })]);
    }

    // one `it` per case, built lazily because `cases` is filled above
    it.each(cases)('%s is refused and changes nothing', async (_name, call) => {
      const before = await state();
      await refused(call);
      expect(await state()).toEqual(before);
    });

    // A function call inside a SELECT is invisible to the allowlist: only the server can stop it
    if (dialect !== 'sqlite') {
      it('a writing function is stopped by the server', async () => {
        const before = await state();
        const res = await s.queries.execute({ sessionId: ro, database: db, sql: `SELECT ${FN}()` });
        expect(res.error).toMatch(/read.only transaction/i);
        const routine = await s.objects.executeRoutine({
          sessionId: ro, database: db, kind: 'function', name: FN, args: [],
        });
        expect(routine.success).toBe(false);
        if (dialect === 'postgres') {
          const elsewhere = await s.queries.execute({ sessionId: ro, database: DOOMED, sql: `SELECT ${FN}()` });
          expect(elsewhere.error).toMatch(/read.only transaction/i);
        }
        expect(await state()).toEqual(before);
      });
    }

    if (dialect !== 'sqlite') {
      it('every connection of the profile is read-only on the server', async () => {
        const sql = dialect === 'mysql'
          ? 'SELECT @@session.transaction_read_only AS ro'
          : "SELECT current_setting('transaction_read_only') AS ro";
        const on = (value: unknown) => (value === 'on' || Number(value) === 1 ? 1 : 0);
        const flag = async (id: string) => {
          const adapter = manager.getSession(id)!.adapter as any;
          const read = async (handle: any) => on((await handle.query(sql)).rows[0].ro);
          const editor = (await manager.getEditorSession(id, 'flags')).adapter;
          const utc = await adapter.openUtcSession();
          const own = await adapter.openDedicatedSession();
          const streamed: number[] = [];
          await adapter.streamQuery(sql, (rows: any[]) => void streamed.push(...rows.map((r: any) => on(r.ro))));
          const flags = [await read(adapter), await read(editor), await read(utc), await read(own), ...streamed];
          await utc.close();
          await own.close();
          await manager.releaseEditorSession(id, 'flags');
          return flags;
        };
        expect(await flag(rw)).toEqual([0, 0, 0, 0, 0]);
        expect(await flag(ro)).toEqual([1, 1, 1, 1, 1]);
        if (dialect !== 'mysql') return;
        // the shared connection that replaces a lost one
        const thread = async () =>
          (await manager.getSession(ro)!.adapter.query<any>('SELECT CONNECTION_ID() AS id')).rows[0].id;
        const before = await thread();
        await write(`KILL ${Number(before)}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(await thread()).not.toBe(before);
        expect((await flag(ro))[0]).toBe(1);
      });
    }

    describe('as a source', () => {
      const source = () => ({ sessionId: ro, database: db });

      it('opens tables, the designer, the ER model and a column profile', async () => {
        const data = await s.tables.queryTableData({ ...source(), table: T } as any);
        expect(data.rows).toHaveLength(2);
        const schema = await s.tables.getTableSchema(ro, db, T);
        expect(schema.columns.map((c: any) => c.name)).toEqual(['id', 'v']);
        const er = await s.models.buildERDiagram(ro, db);
        expect(JSON.stringify(er)).toContain(T);
        const profile = await s.models.profileColumn({ ...source(), tableName: T, columnName: 'id' } as any);
        expect(JSON.stringify(profile)).not.toMatch(BLOCKED);
        expect(await s.tables.listObjects(ro, db)).not.toHaveLength(0);
        const monitor = await s.admin.getServerMonitor(ro, db);
        expect(monitor.error).toBeUndefined();
      });

      it('runs reads in the editor, with and without a tab, and explains one', async () => {
        for (const extra of [{}, { editorId: 'tab-read' }]) {
          const res = await s.queries.execute({ ...source(), sql: `SELECT * FROM ${q(T)}`, ...extra });
          expect(res.error).toBeUndefined();
          expect(res.results[0].rows).toHaveLength(2);
        }
        const plan = await s.queries.explain({ ...source(), sql: `SELECT * FROM ${q(T)}` });
        expect(plan.error).toBeUndefined();
      });

      it('finds text, exports, dumps and backs up', async () => {
        const found = await s.admin.findInDatabase({ ...source(), query: 'b', tables: [T] } as any);
        expect(found.error).toBeUndefined();
        expect(JSON.stringify(found)).not.toMatch(BLOCKED);
        const exported = await s.exports.exportData({
          ...source(), format: 'csv', tables: [{ tableName: T }], filePath: path.join(dir, 'out.csv'),
        } as any);
        expect(exported.success, JSON.stringify(exported)).toBe(true);
        const dumped = await s.dump.dumpSql({
          ...source(), tables: [T], mode: 'structure_and_data', filePath: path.join(dir, 'out.sql'),
        });
        expect(dumped.success, JSON.stringify(dumped)).toBe(true);
        expect(fs.readFileSync(path.join(dir, 'out.sql'), 'utf8')).toMatch(/INSERT INTO/i);
        const backup = await s.admin.createBackup({ ...source(), tables: [T], filePath: path.join(dir, 'ro.dbbak') });
        expect(backup.error).toBeUndefined();
      });

      it('is a Transfer source to a writable connection', async () => {
        const target =
          dialect === 'sqlite' ? await open('r2-ro-target', { filePath: path.join(dir, 'target.db') }) : rw;
        const moved = await s.transfer.transferData({
          sourceSessionId: ro, sourceDatabase: db, tables: [T], targetType: 'connection',
          targetSessionId: target, targetDatabase: dialect === 'sqlite' ? 'main' : DOOMED,
          dropTargetTable: true, createTables: true, copyRecords: true,
        });
        expect(moved.success, JSON.stringify(moved)).toBe(true);
      });

      it('is a Transfer source and a Sync source', async () => {
        const moved = await s.transfer.transferData({
          sourceSessionId: ro, sourceDatabase: db, tables: [T], targetType: 'file',
          targetFilePath: path.join(dir, 'transfer.sql'), createTables: true, copyRecords: true,
        });
        expect(moved.success, JSON.stringify(moved)).toBe(true);
        const pair = {
          sourceSessionId: ro, sourceDatabase: db, targetSessionId: rw, targetDatabase: db,
        };
        const structure = await s.sync.compareStructure({ ...pair, tables: [T] });
        expect(structure.error).toBeUndefined();
        const data = await s.sync.compareData({ ...pair, tableName: T });
        expect(data.error).toBeUndefined();
      });
    });
  });
}

describe('Read-Only profile (mongodb, recording adapter)', () => {
  const sent: string[] = [];
  const handle = () => ({
    command: async (c: unknown) => void sent.push(JSON.stringify(c)),
    createCollection: async () => void sent.push('createCollection'),
    dropDatabase: async () => void sent.push('dropDatabase'),
    listCollections: () => ({ toArray: async () => [{ name: 't', options: {} }] }),
    collection: () => ({
      aggregate: (pipeline: unknown) => ({ toArray: async () => (sent.push(JSON.stringify(pipeline)), []) }),
      indexes: async () => [],
      find: () => ({ toArray: async () => [] }),
      deleteMany: async () => (sent.push('deleteMany'), { deletedCount: 1 }),
      insertMany: async () => void sent.push('insertMany'),
    }),
  });

  class FakeMongo extends EventEmitter {
    readonly dialect = 'mongodb' as const;
    client = { db: handle };
    db = handle();
    async connect() {}
    async disconnect() {}
    async ping() {
      return true;
    }
    async getServerInfo() {
      return { version: '7' };
    }
    async listDatabases() {
      return ['shop'];
    }
    async query(command: string) {
      sent.push(command);
      return { rows: [], executionTimeMs: 0 };
    }
  }

  let manager: ConnectionManager;
  let s: ReturnType<typeof services>;
  let dir: string;
  let ro: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-ro-mongo-'));
    manager = new ConnectionManager({ adapterFactory: () => new FakeMongo() as any });
    s = services(manager, dir);
    await manager.saveProfile({
      id: 'r2-ro-mongo', name: 'r2-ro-mongo', dialect: 'mongodb', host: '127.0.0.1', database: 'shop',
      readOnly: true,
    } as any);
    ro = (await manager.connect('r2-ro-mongo')).sessionId;
  });

  afterAll(async () => {
    await manager.disconnectAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const at = () => ({ sessionId: ro, database: 'shop', table: 't' });

  it.each([
    ['DATABASE_CREATE', () => s.databases.createDatabase(ro, { name: 'other' })],
    ['DATABASE_DROP', () => s.databases.dropDatabase(ro, 'shop')],
    ['QUICK_OPS_DUPLICATE_TABLE', () => s.tables.duplicateTable({ ...at(), targetTable: 'u', mode: 'structure_only' })],
    ['QUICK_OPS_TRUNCATE_TABLE', () => s.tables.truncateTable(at())],
    ['QUICK_OPS_MAINTAIN_TABLE', () => s.tables.maintainTable({ ...at(), operation: 'ANALYZE' })],
    ['WIZARD_IMPORT_DATA', () =>
      s.imports.importData({
        sessionId: ro, database: 'shop', targetTable: 't', mode: 'append', format: 'json',
        rawContent: '[{"a":1}]', mappings: [{ sourceField: 'a', targetField: 'a' }],
      })],
    ['QUERY_EXECUTE', () =>
      s.queries.execute({ sessionId: ro, database: 'shop', sql: '{"delete":"t","deletes":[{"q":{},"limit":0}]}' })],
  ] as [string, () => Promise<any>][])('%s is refused and sends no write', async (_name, call) => {
    sent.length = 0;
    await refused(call);
    expect(sent.filter((c) => !/listCollections/.test(c))).toEqual([]);
  });

  it('still runs a pipeline that only reads', async () => {
    const res = await s.objects.runAggregation({
      sessionId: ro, database: 'shop', collection: 't',
      stages: [{ id: '1', operator: '$match', expressionJson: '{"a":1}' }],
    });
    expect(res.error).toBeUndefined();
  });
});
