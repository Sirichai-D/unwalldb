// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';

vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { createStreamingSqlSplitter } from '../../src/main/services/dump/sql-batch-executor';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

describe('Unit: Phase 2 Streaming Transfer, Keyset Pagination & SQL Splitter', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let tableManager: TableManager;
  let historyLogger: HistoryLogger;
  let transferService: DataTransferService;
  let dumpService: SqlDumpService;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-p2-transfer-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    tableManager = new TableManager(connectionManager, historyLogger);
    transferService = new DataTransferService(connectionManager, tableManager, historyLogger);
    dumpService = new SqlDumpService(connectionManager, tableManager, historyLogger);
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it('streams each table once, whatever its key, in DataTransferService', async () => {
    await connectionManager.profileStore.saveProfile({
      id: 'p2-src-sqlite',
      name: 'Source',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    await connectionManager.profileStore.saveProfile({
      id: 'p2-dst-sqlite',
      name: 'Target',
      dialect: 'sqlite',
      filePath: ':memory:',
    });

    const srcId = (await connectionManager.connect('p2-src-sqlite')).sessionId;
    const dstId = (await connectionManager.connect('p2-dst-sqlite')).sessionId;

    const srcSess = connectionManager.getSession(srcId)!;
    const dstSess = connectionManager.getSession(dstId)!;

    await srcSess.adapter.query('CREATE TABLE single_pk (id INTEGER PRIMARY KEY, val TEXT);');
    await srcSess.adapter.query("INSERT INTO single_pk VALUES (1,'a'),(2,'b'),(3,'c'),(4,'d'),(5,'e');");
    await srcSess.adapter.query('CREATE TABLE comp_pk (a INTEGER, b INTEGER, val TEXT, PRIMARY KEY (a, b));');
    await srcSess.adapter.query("INSERT INTO comp_pk VALUES (1,1,'x'),(1,2,'y'),(2,1,'z');");

    const srcSpy = vi.spyOn(srcSess.adapter, 'query');
    const dstSpy = vi.spyOn(dstSess.adapter, 'query');
    const streamSpy = vi.spyOn(srcSess.adapter as any, 'streamQuery');

    const res = await transferService.transferData({
      sourceSessionId: srcId,
      targetType: 'connection',
      targetSessionId: dstId,
      tables: ['single_pk', 'comp_pk'],
      batchSize: 2,
      commitEveryRows: 2,
      useTransaction: true,
    });

    expect(res.success).toBe(true);
    expect(res.tablesTransferred).toBe(2);
    expect(res.rowsTransferred).toBe(8);

    const srcSqls = srcSpy.mock.calls.map((c) => String(c[0]));
    // one cursor per table: no paging
    expect(streamSpy.mock.calls.map((call) => call[0])).toEqual(['SELECT * FROM "single_pk"', 'SELECT * FROM "comp_pk"']);
    expect(srcSqls.some((s) => /OFFSET/.test(s))).toBe(false);

    // SQLite FK toggle & chunked COMMITs
    const dstSqls = dstSpy.mock.calls.map((c) => String(c[0]));
    // FK checks are switched off for the copy, back on after it, then the session's own setting is restored
    const fkToggles = dstSqls.filter((s) => /^PRAGMA foreign_keys\s*=/.test(s));
    expect(fkToggles[0]).toBe('PRAGMA foreign_keys = OFF;');
    expect(fkToggles).toContain('PRAGMA foreign_keys = ON;');
    const fkBefore = Number(dstSpy.mock.results[0] && (await dstSpy.mock.results[0].value)?.rows?.[0]?.foreign_keys);
    expect(dstSqls[0]).toBe('PRAGMA foreign_keys');
    expect(fkToggles[fkToggles.length - 1]).toBe(`PRAGMA foreign_keys = ${fkBefore ? 'ON' : 'OFF'};`);
    const commitCount = dstSqls.filter((s) => s === 'COMMIT;').length;
    expect(commitCount).toBeGreaterThanOrEqual(4); // 5 rows @ commitEveryRows=2 (3 commits) + comp_pk (2 commits)

    const verifySingle = await dstSess.adapter.query('SELECT COUNT(*) AS cnt FROM single_pk;');
    expect(verifySingle.rows[0].cnt).toBe(5);
  });

  it('applies best-effort Postgres session_replication_role without failing on permission errors', async () => {
    const pgQueries: string[] = [];
    const mockPgAdapter: any = Object.assign(new EventEmitter(), {
      dialect: 'postgres',
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      ping: vi.fn(async () => true),
      getServerInfo: vi.fn(async () => ({ version: '16.0', dialect: 'postgres' })),
      listDatabases: vi.fn(async () => ['app_db']),
      getStatus: vi.fn(() => 'CONNECTED'),
      startKeepalive: vi.fn(),
      stopKeepalive: vi.fn(),
      query: vi.fn(async (sql: string) => {
        pgQueries.push(sql);
        if (sql.includes('session_replication_role')) {
          throw new Error('permission denied to set parameter "session_replication_role"');
        }
        return { rows: [], affectedRows: 1 };
      }),
    });

    (connectionManager as any).sessions.set('pg-tgt', {
      id: 'pg-tgt',
      sessionId: 'pg-tgt',
      profileId: 'pg-tgt-prof',
      profile: { id: 'pg-tgt-prof', name: 'PG', dialect: 'postgres', database: 'app_db' },
      adapter: mockPgAdapter,
      status: 'CONNECTED',
      databases: ['app_db'],
    });

    await connectionManager.profileStore.saveProfile({
      id: 'p2-src-pg',
      name: 'Src',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    const srcId = (await connectionManager.connect('p2-src-pg')).sessionId;
    const srcSess = connectionManager.getSession(srcId)!;
    await srcSess.adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);');
    await srcSess.adapter.query("INSERT INTO items VALUES (1, 'A');");

    const res = await transferService.transferData({
      sourceSessionId: srcId,
      targetType: 'connection',
      targetSessionId: 'pg-tgt',
      targetDatabase: 'app_db',
      tables: ['items'],
      // the role is set back only outside a transaction, and the stub cannot open a second connection
      allOrNothing: false,
    });

    expect(res.success).toBe(true);
    expect(pgQueries.some((q) => q.includes("session_replication_role = 'replica'"))).toBe(true);
    expect(pgQueries.some((q) => q.includes("session_replication_role = 'origin'"))).toBe(true);
  });

  it('streams a table once in SqlDumpService', async () => {
    await connectionManager.profileStore.saveProfile({
      id: 'p2-dump-sqlite',
      name: 'DumpSrc',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    const sessId = (await connectionManager.connect('p2-dump-sqlite')).sessionId;
    const sess = connectionManager.getSession(sessId)!;
    await sess.adapter.query('CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT);');
    await sess.adapter.query("INSERT INTO logs VALUES (1,'m1'),(2,'m2'),(3,'m3');");

    const spy = vi.spyOn(sess.adapter as any, 'streamQuery');
    const dumpPath = path.join(tempDir, 'dump.sql');

    const res = await dumpService.dumpSql({
      sessionId: sessId,
      database: '',
      tables: ['logs'],
      mode: 'structure_and_data',
      filePath: dumpPath,
      batchSize: 2,
    });

    expect(res.success).toBe(true);
    expect(res.rowCount).toBe(3);
    const sqls = spy.mock.calls.map((c) => String(c[0]));
    expect(sqls).toEqual(['SELECT * FROM "logs"']);
  });

  const splitInTinyChunks = async (lines: string[], dialect: 'mysql' | 'postgres') => {
    const script = lines.join('\n');
    const emitted: string[] = [];
    const splitter = createStreamingSqlSplitter((stmt) => {
      emitted.push(stmt);
    }, dialect);

    // Feed in tiny 3-character chunks to stress chunk-boundary splitting
    for (let i = 0; i < script.length; i += 3) {
      await splitter.feed(script.slice(i, i + 3));
    }
    await splitter.flush();
    return emitted;
  };

  it('createStreamingSqlSplitter handles MySQL DELIMITER // across chunk boundaries', async () => {
    const emitted = await splitInTinyChunks(
      [
        'SELECT 1;',
        'DELIMITER //',
        'CREATE PROCEDURE p_test()',
        'BEGIN',
        '  SELECT 1; SELECT 2;',
        'END //',
        'DELIMITER ;',
        'SELECT 99;',
      ],
      'mysql'
    );

    expect(emitted.length).toBe(3);
    expect(emitted[0]).toBe('SELECT 1');
    expect(emitted[1]).toContain('CREATE PROCEDURE p_test()');
    expect(emitted[1]).toContain('SELECT 1; SELECT 2;');
    expect(emitted[2]).toBe('SELECT 99');
  });

  it('createStreamingSqlSplitter handles PostgreSQL $$ / $body$ dollar-quotes across chunk boundaries', async () => {
    const emitted = await splitInTinyChunks(
      [
        'SELECT 1;',
        'CREATE FUNCTION fn_test(x int) RETURNS int AS $body$',
        'BEGIN',
        '  RETURN $1 + 1;',
        'END;',
        '$body$ LANGUAGE plpgsql;',
        'CREATE FUNCTION fn_two() RETURNS text AS $$ SELECT \'a;b\'; $$ LANGUAGE sql;',
        'SELECT 99;',
      ],
      'postgres'
    );

    expect(emitted.length).toBe(4);
    expect(emitted[0]).toBe('SELECT 1');
    expect(emitted[1]).toContain('$body$');
    expect(emitted[1]).toContain('RETURN $1 + 1;');
    expect(emitted[2]).toContain("$$ SELECT 'a;b'; $$");
    expect(emitted[3]).toBe('SELECT 99');
  });
});
