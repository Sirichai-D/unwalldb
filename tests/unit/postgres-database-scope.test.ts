// @vitest-environment node
// A PostgreSQL connection only sees the database it was opened on. Work aimed at another database
// of the same server must happen in that database, never in the profile's default one.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';

const url = process.env.UNWALLDB_TEST_PG_URL;
const OTHER = 'unwalldb_scope_tmp';

describe.skipIf(!url)('PostgreSQL work aimed at another database of the server', () => {
  let manager: ConnectionManager;
  let tables: TableManager;
  let logger: HistoryLogger;
  let tempDir: string;
  let sessionId: string;
  let home: string;

  const inHome = (sql: string, p?: any[]) => manager.getSession(sessionId)!.adapter.query<any>(sql, p);
  const inOther = (sql: string, p?: any[]) => manager.getSessionFor(sessionId, OTHER)!.adapter.query<any>(sql, p);

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-pg-scope-'));
    manager = new ConnectionManager();
    const u = new URL(url!);
    home = u.pathname.slice(1) || 'postgres';
    await manager.saveProfile({
      id: 'pg-scope',
      name: 'pg-scope',
      dialect: 'postgres',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: home,
    } as any);
    sessionId = (await manager.connect('pg-scope')).sessionId;
    logger = new HistoryLogger({ logDirectory: tempDir });
    tables = new TableManager(manager, logger);

    await inHome(`DROP DATABASE IF EXISTS ${OTHER}`);
    await inHome(`CREATE DATABASE ${OTHER}`);
    await inHome('DROP TABLE IF EXISTS scope_t');
    await inHome("CREATE TABLE scope_t (id INT PRIMARY KEY, v TEXT); INSERT INTO scope_t VALUES (1, 'home')");
    await inOther("CREATE TABLE only_there (id INT PRIMARY KEY, v TEXT); INSERT INTO only_there VALUES (1, 'there')");
  });

  afterAll(async () => {
    await inHome('DROP TABLE IF EXISTS scope_t').catch(() => {});
    await manager.disconnectAll();
    // the database can only be dropped once its connections are closed
    const cleanup = new ConnectionManager();
    await cleanup.saveProfile({ ...(await manager.profileStore.getProfile('pg-scope'))!, id: 'pg-scope-cleanup', name: 'pg-scope-cleanup' }, decodeURIComponent(new URL(url!).password));
    const { sessionId: id } = await cleanup.connect('pg-scope-cleanup');
    await cleanup.getSession(id)!.adapter.query(`DROP DATABASE IF EXISTS ${OTHER} WITH (FORCE)`);
    await cleanup.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('the session for the other database is connected to it', async () => {
    expect((await inOther('SELECT current_database() AS db')).rows[0].db).toBe(OTHER);
    expect((await inHome('SELECT current_database() AS db')).rows[0].db).toBe(home);
  });

  it('lists the tables of that database', async () => {
    const names = (await tables.listObjects(sessionId, OTHER)).map((o: any) => o.name);
    expect(names).toContain('only_there');
    expect(names).not.toContain('scope_t');
  });

  it('gives the planner row estimate once a table is analyzed, and none before', async () => {
    await inOther('CREATE TABLE est_t (id INT); CREATE TABLE est_new (id INT); INSERT INTO est_t SELECT generate_series(1, 300)');
    await inOther('ANALYZE est_t');
    const objs = await tables.listObjects(sessionId, OTHER);
    expect(objs.find((o) => o.name === 'est_t')?.estimatedRows).toBe(300);
    expect(objs.find((o) => o.name === 'est_new')?.estimatedRows).toBeUndefined();
  });

  it('opens and edits a table of that database', async () => {
    const data = await tables.queryTableData({ sessionId, database: OTHER, table: 'only_there', page: 1, limit: 100 } as any);
    expect(data.rows).toEqual([{ id: 1, v: 'there' }]);
    const res = await tables.applyTableChanges({
      sessionId,
      database: OTHER,
      table: 'only_there',
      operations: [{ kind: 'update', primaryKeyValues: { id: 1 }, oldValues: data.rows[0], changes: { v: 'edited' } }],
    });
    expect(res.error).toBeUndefined();
    expect((await inOther('SELECT v FROM only_there')).rows[0].v).toBe('edited');
  });

  it('transfers into that database, dropping only the table there', async () => {
    const res = await new DataTransferService(manager, tables, logger).transferData({
      sourceSessionId: sessionId,
      sourceDatabase: home,
      tables: ['scope_t'],
      targetType: 'connection',
      targetSessionId: sessionId,
      targetDatabase: OTHER,
      dropTargetTable: true,
      createTables: true,
      copyRecords: true,
    });
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
    expect((await inOther('SELECT v FROM scope_t')).rows).toEqual([{ v: 'home' }]);
    expect((await inHome('SELECT v FROM scope_t')).rows).toEqual([{ v: 'home' }]);
  });

  it('reads the source from that database', async () => {
    await inOther('DROP TABLE IF EXISTS scope_t');
    await inHome('DROP TABLE IF EXISTS only_there');
    const res = await new DataTransferService(manager, tables, logger).transferData({
      sourceSessionId: sessionId,
      sourceDatabase: OTHER,
      tables: ['only_there'],
      targetType: 'connection',
      targetSessionId: sessionId,
      targetDatabase: home,
      createTables: true,
      copyRecords: true,
    });
    expect(res.error).toBeUndefined();
    expect((await inHome('SELECT v FROM only_there')).rows).toEqual([{ v: 'edited' }]);
    await inHome('DROP TABLE IF EXISTS only_there');
  });

  it('exports a table of that database, and leaves no file when the export fails', async () => {
    const exporter = new ExportWizardService(manager, logger);
    const outputDir = path.join(tempDir, 'export');
    const ok = await exporter.exportData({
      sessionId, database: OTHER, format: 'csv', outputDir,
      tables: [{ tableName: 'only_there' }],
    } as any);
    expect(ok.success, ok.error).toBe(true);
    expect(fs.readFileSync(path.join(outputDir, 'only_there.csv'), 'utf8')).toMatch(/^\ufeff?id,v\r?\n1,/);

    const bad = await exporter.exportData({
      sessionId, database: OTHER, format: 'csv', outputDir,
      tables: [{ tableName: 'scope_t' }], // lives in the home database only
    } as any);
    expect(bad.success).toBe(false);
    expect(fs.existsSync(path.join(outputDir, 'scope_t.csv'))).toBe(false);
  });

  it('closes its connection to a database before dropping it', async () => {
    const { DatabaseManager } = await import('../../src/main/services/database/database-manager');
    const dbm = new DatabaseManager(manager, logger);
    await inHome('DROP DATABASE IF EXISTS unwalldb_scope_drop');
    await inHome('CREATE DATABASE unwalldb_scope_drop');
    await manager.listDatabases(sessionId);
    await manager.getSessionFor(sessionId, 'unwalldb_scope_drop')!.adapter.query('SELECT 1');
    const res = await dbm.dropDatabase(sessionId, 'unwalldb_scope_drop');
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
  });

  it('cancels a query running in that database through the session', async () => {
    const child = manager.getSessionFor(sessionId, OTHER)!.adapter as any;
    const cancelled = expect(child.queryWithCancelToken('SELECT pg_sleep(30)', [], 'scope-cancel')).rejects.toThrow(/cancel/i);
    await new Promise((r) => setTimeout(r, 500));
    expect(await manager.getSession(sessionId)!.adapter.cancelQuery!('scope-cancel')).toBe(true);
    await cancelled;
  });
});
