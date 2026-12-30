// @vitest-environment node
/**
 * MySQL shares one connection per profile; its current database can be another one than the database
 * the user works in. Every write must reach the chosen database and leave a same-named table in the
 * connection's current database untouched. Needs a throwaway server in UNWALLDB_TEST_MYSQL_URL; creates
 * and drops the database `unwalldb_decoy` and the table `w1_od` (and objects named `w1_od_*`) in unwalldb_stress_tmp.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { ServerObjectsService } from '../../src/main/services/objects/server-objects-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const URL_ = process.env.UNWALLDB_TEST_MYSQL_URL;
const DB = 'unwalldb_stress_tmp';
const DECOY = 'unwalldb_decoy';
const T = 'w1_od';

describe.skipIf(!URL_)('MySQL writes reach the chosen database, not the current one', () => {
  let manager: ConnectionManager;
  let logger: HistoryLogger;
  let tables: TableManager;
  let tempDir: string;
  let sessionId: string;
  let decoyBefore: string;
  const run = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
  const snapshot = async (db: string) => {
    const ddl = (await run(`SHOW CREATE TABLE ${db}.${T}`)).rows[0]['Create Table'];
    const rows = (await run(`SELECT * FROM ${db}.${T} ORDER BY id`)).rows;
    const objects = (await run(
      `SELECT CONCAT(table_name, ':', table_type) AS o FROM information_schema.tables WHERE table_schema = '${db}' ORDER BY 1`
    )).rows.map((r: any) => r.o);
    const triggers = (await run(`SELECT trigger_name AS t FROM information_schema.triggers WHERE trigger_schema = '${db}'`)).rows.map((r: any) => r.t);
    return JSON.stringify({ ddl, rows, objects, triggers });
  };
  const target = async () => (await run(`SELECT id, name FROM ${DB}.${T} ORDER BY id`)).rows;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-otherdb-'));
    manager = new ConnectionManager();
    logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    tables = new TableManager(manager, logger);
    const u = new URL(URL_!);
    await manager.saveProfile({
      id: 'w1-otherdb',
      name: 'w1-otherdb',
      dialect: 'mysql',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: DB,
    });
    sessionId = (await manager.connect('w1-otherdb')).sessionId;
    await run(`CREATE DATABASE IF NOT EXISTS ${DECOY}`);
    for (const db of [DB, DECOY]) {
      await run(`DROP VIEW IF EXISTS ${db}.w1_od_v`);
      await run(`DROP TABLE IF EXISTS ${db}.${T}, ${db}.w1_od_copy, ${db}.w1_od_new`);
      await run(`CREATE TABLE ${db}.${T} (id INT PRIMARY KEY, name VARCHAR(20))`);
      await run(`INSERT INTO ${db}.${T} VALUES (1, '${db === DB ? 'real' : 'decoy'}')`);
    }
    // the shared connection now sits in the decoy database, as after a USE in another tab
    await run(`USE ${DECOY}`);
    decoyBefore = await snapshot(DECOY);
  });

  afterEach(async () => {
    expect(await snapshot(DECOY)).toBe(decoyBefore);
    await run(`DROP DATABASE IF EXISTS ${DECOY}`).catch(() => undefined);
    await run(`DROP VIEW IF EXISTS ${DB}.w1_od_v`).catch(() => undefined);
    await run(`DROP TABLE IF EXISTS ${DB}.${T}, ${DB}.w1_od_copy, ${DB}.w1_od_new`).catch(() => undefined);
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const importCsv = (rawContent: string, mode: any) =>
    new ImportWizardService(manager, logger).importData({
      sessionId,
      database: DB,
      format: 'csv',
      rawContent,
      targetTable: T,
      mode,
      mappings: ['id', 'name'].map((c) => ({ sourceField: c, targetField: c, isPrimaryKey: c === 'id' })),
      emptyStringAsNull: true,
      customLogPath: path.join(tempDir, 'LogImport.txt'),
    });

  it('Import: every mode', async () => {
    for (const [mode, csv] of [
      ['append', 'id,name\n2,two\n'],
      ['update', 'id,name\n1,one\n'],
      ['append_update', 'id,name\n1,uno\n3,three\n'],
      ['append_no_update', 'id,name\n1,x\n4,four\n'],
      ['delete', 'id,name\n4,\n'],
      ['copy', 'id,name\n7,seven\n8,eight\n'],
    ] as const) {
      const r = await importCsv(csv, mode);
      expect(r.errorMessages, mode).toEqual([]);
    }
    expect(await target()).toEqual([{ id: 7, name: 'seven' }, { id: 8, name: 'eight' }]);
  });

  it('Grid: apply changes and the single-row calls', async () => {
    const r = await tables.applyTableChanges({
      sessionId,
      database: DB,
      table: T,
      operations: [
        { kind: 'insert', values: { id: 2, name: 'two' } },
        { kind: 'update', primaryKeyValues: { id: 1 }, oldValues: { id: 1, name: 'real' }, changes: { name: 'one' } },
      ],
    });
    expect(r.error).toBeUndefined();
    await tables.insertTableRow(sessionId, DB, T, { id: 3, name: 'three' });
    await tables.updateTableRow({ sessionId, database: DB, table: T, primaryKeyValues: { id: 3 }, changes: { name: 'drei' } });
    await tables.deleteTableRows(sessionId, DB, T, [{ id: 2 }]);
    expect(await target()).toEqual([{ id: 1, name: 'one' }, { id: 3, name: 'drei' }]);
  });

  it('Table Designer: DDL from the designer', async () => {
    const schema = await tables.getTableSchema(sessionId, DB, T);
    expect(schema.columns.map((c: any) => c.name)).toEqual(['id', 'name']);
    const next = JSON.parse(JSON.stringify(schema));
    next.columns.push({ ...next.columns[1], name: 'extra', previousName: undefined, isPrimaryKey: false });
    const diff = generateTableDDLDiff('mysql', schema, next);
    const r = await tables.applySchemaDiff(sessionId, diff.statements, DB);
    expect(r.error).toBeUndefined();
    const cols = (await run(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = '${DB}' AND table_name = '${T}' ORDER BY ordinal_position`)).rows;
    expect(cols.map((c: any) => c.c)).toEqual(['id', 'name', 'extra']);
  });

  it('Table Designer: a new table', async () => {
    const schema = await tables.getTableSchema(sessionId, DB, T);
    const created = { ...JSON.parse(JSON.stringify(schema)), tableName: 'w1_od_new' };
    const diff = generateTableDDLDiff('mysql', null, created);
    const r = await tables.applySchemaDiff(sessionId, diff.statements, DB);
    expect(r.error).toBeUndefined();
    expect(Number((await run(`SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = '${DB}' AND table_name = 'w1_od_new'`)).rows[0].n)).toBe(1);
  });

  it('Truncate and Duplicate', async () => {
    const d = await tables.duplicateTable({ sessionId, database: DB, table: T, targetTable: 'w1_od_copy', mode: 'structure_and_data' });
    expect(d.error).toBeUndefined();
    expect((await run(`SELECT name FROM ${DB}.w1_od_copy`)).rows).toEqual([{ name: 'real' }]);
    const t = await tables.truncateTable({ sessionId, database: DB, table: T });
    expect(t.error).toBeUndefined();
    expect(await target()).toEqual([]);
  });

  it('Backup and restore', async () => {
    const admin = new AdminDiagnosticsService(manager, tables, logger);
    const file = path.join(tempDir, 'b.dbbak');
    const b = await admin.createBackup({ sessionId, database: DB, tables: [T], filePath: file });
    expect(b.error).toBeUndefined();
    await run(`UPDATE ${DB}.${T} SET name = 'changed'`);
    await run(`USE ${DECOY}`);
    const r = await admin.restoreBackup({ sessionId, database: DB, filePath: file, dropExisting: true });
    expect(r.error).toBeUndefined();
    expect(await target()).toEqual([{ id: 1, name: 'real' }]);
  });

  it('View and trigger with unqualified names in their body', async () => {
    const objects = new ServerObjectsService(manager, logger);
    const v = await objects.applyView(sessionId, { name: 'w1_od_v', database: DB, selectSql: `SELECT id, name FROM ${T}` });
    expect(v.error).toBeUndefined();
    expect((await run(`SELECT name FROM ${DB}.w1_od_v`)).rows).toEqual([{ name: 'real' }]);
    const tr = await objects.applyTrigger(sessionId, {
      name: 'w1_od_t', tableName: T, database: DB, timing: 'BEFORE', event: 'INSERT', bodySql: `SET NEW.name = UPPER(NEW.name);`,
    });
    expect(tr.error).toBeUndefined();
    await run(`INSERT INTO ${DB}.${T} VALUES (2, 'two')`);
    expect(await target()).toEqual([{ id: 1, name: 'real' }, { id: 2, name: 'TWO' }]);
  });

  it('Execute SQL File keeps the shared connection in its database', async () => {
    const r = await new SqlBatchExecutor(manager, logger).executeSqlFile({ sessionId, database: DB, sqlContent: `INSERT INTO ${T} VALUES (2, 'two');` });
    expect(r.error).toBeUndefined();
    expect(await target()).toEqual([{ id: 1, name: 'real' }, { id: 2, name: 'two' }]);
    expect((await run('SELECT DATABASE() AS d')).rows[0].d).toBe(DECOY);
  });

  it('SQL Editor: runs in the chosen database, and a USE in the script holds for what follows', async () => {
    const res = await new QueryExecutor(manager, logger).execute({
      sessionId,
      database: DB,
      sql: `SELECT name FROM ${T}; USE ${DECOY}; SELECT name FROM ${T};`,
    });
    expect(res.error).toBeUndefined();
    const names = res.results.filter((r) => r.rows.length).map((r) => r.rows[0].name);
    expect(names).toEqual(['real', 'decoy']);
  });
});
