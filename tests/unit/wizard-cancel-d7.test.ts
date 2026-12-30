// @vitest-environment node
/**
 * D7: a running import or export can be cancelled. SQLite always runs; the MySQL, PostgreSQL and
 * MongoDB cases need throwaway servers in UNWALLDB_TEST_*_URL and create and drop only `unwalldb_r4_d7`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DB = 'unwalldb_r4_d7';
const SHARED = 'unwalldb_stress_tmp';

let dir: string;
let manager: ConnectionManager;
let importer: ImportWizardService;
let exporter: ExportWizardService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d7-'));
  manager = new ConnectionManager();
  const logger = new HistoryLogger(path.join(dir, 'logs'));
  importer = new ImportWizardService(manager, logger);
  exporter = new ExportWizardService(manager, logger);
});

afterEach(async () => {
  await manager.disconnectAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

const open = async (id: string, dialect: string, url: string | undefined, database: string) => {
  const u = url ? new URL(url) : undefined;
  await manager.saveProfile({
    id, name: id, dialect, database,
    ...(u && { host: u.hostname, port: Number(u.port), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }),
  } as any);
  return (await manager.connect(id)).sessionId;
};
const run = async (id: string, sql: string) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;
const count = async (id: string, table: string) => Number((await run(id, `SELECT COUNT(*) AS n FROM ${table}`))[0].n);

const json = (rows: number, from = 1) =>
  JSON.stringify(Array.from({ length: rows }, (_, i) => ({ id: from + i, name: 'x' })));
const mappings = [
  { sourceField: 'id', targetField: 'id', isPrimaryKey: true },
  { sourceField: 'name', targetField: 'name' },
];
const load = (sessionId: string, extra: Record<string, unknown> = {}) =>
  importer.importData({
    sessionId, database: DB, targetTable: 't', mode: 'append', format: 'json', rawContent: json(100_000), mappings,
    useExtendedInsert: false, ...extra,
  } as any);
const csv = (sessionId: string, tables: string[], extra: Record<string, unknown> = {}) =>
  exporter.exportData({
    sessionId, database: DB, format: 'csv', outputDir: dir, tables: tables.map((tableName) => ({ tableName })), ...extra,
  } as any);
const files = () => fs.readdirSync(dir).filter((f) => f !== 'logs' && f !== 'export.log' && !f.startsWith('data.db')).sort();

/** Cancels from a timer, as the IPC message would arrive, and says how long the job took to return */
const cancelAfter = async <T>(ms: number, jobId: 'import' | 'export', job: Promise<T>) => {
  let at = 0;
  const service = jobId === 'import' ? importer : exporter;
  const timer = setTimeout(() => {
    at = Date.now();
    expect(service.controlJob(jobId, 'cancel').applied).toBe(true);
  }, ms);
  const result: any = await job;
  clearTimeout(timer);
  expect(at, 'the job ended before the cancel').toBeGreaterThan(0);
  expect(Date.now() - at).toBeLessThan(3000);
  return result;
};

const BIG = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)';

describe('D7 cancel: SQLite', () => {
  let db: string;

  beforeEach(async () => {
    db = await open('d7-sqlite', 'sqlite', undefined, path.join(dir, 'data.db'));
    await run(db, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
  });

  it('applies only to its own running job', () => {
    expect(importer.controlJob('import', 'cancel').applied).toBe(false);
    expect(exporter.controlJob('export', 'cancel').applied).toBe(false);
  });

  it('stops an append and reports the rows that stayed', async () => {
    const result = await cancelAfter(200, 'import', load(db, { database: undefined }));
    expect(result).toMatchObject({ success: false, cancelled: true, errors: 0 });
    expect(result.added).toBe(await count(db, 't'));
    expect(result.processed).toBe(result.added);
    expect(result.added).toBeLessThan(100_000);
  });

  it('puts the old rows back when Replace all is cancelled, also with Continue on error', async () => {
    await run(db, `INSERT INTO t VALUES (-1, 'old')`);
    const result = await cancelAfter(200, 'import', load(db, { database: undefined, mode: 'copy', continueOnError: true, useExtendedInsert: true, batchSize: 1 }));
    expect(result).toMatchObject({ cancelled: true, errors: 0, added: 0 });
    expect(result.errorMessages.join(' ')).toMatch(/rolled back/);
    expect(await run(db, 'SELECT * FROM t')).toEqual([{ id: -1, name: 'old' }]);
  });

  for (const format of ['csv', 'xlsx']) {
    it(`leaves the old ${format} file and no partial one when it cannot be replaced`, async () => {
      await run(db, `INSERT INTO t VALUES (1, 'x')`);
      const file = path.join(dir, `t.${format}`);
      fs.writeFileSync(file, 'kept');
      const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('EPERM'));
      const result = await csv(db, ['t'], { database: undefined, format });
      rename.mockRestore();
      expect(result).toMatchObject({ success: false });
      expect(result.error).toMatch(/EPERM/);
      expect(files()).toEqual([`t.${format}`]);
      expect(fs.readFileSync(file, 'utf8')).toBe('kept');
    });
  }

  it('cuts an append export back to what the file held', async () => {
    await run(db, `${BIG} INSERT INTO t SELECT i, 'x' FROM n`);
    const file = path.join(dir, 't.csv');
    fs.writeFileSync(file, 'kept\r\n');
    const result = await cancelAfter(100, 'export', csv(db, ['t'], { database: undefined, appendMode: true, chunkSize: 5 }));
    expect(result).toMatchObject({ success: false, cancelled: true, tablesExported: 0 });
    expect(fs.readFileSync(file, 'utf8')).toBe('kept\r\n');
  });
});

for (const [dialect, url] of [['mysql', process.env.UNWALLDB_TEST_MYSQL_URL], ['postgres', process.env.UNWALLDB_TEST_PG_URL]] as const) {
  describe.skipIf(!url)(`D7 cancel: ${dialect}`, () => {
    let admin: string;
    let db: string;
    let unlock: () => Promise<void>;

    const drop = () => run(admin, `DROP DATABASE IF EXISTS ${DB}${dialect === 'postgres' ? ' WITH (FORCE)' : ''}`);
    /** Holds a lock on the table from another connection, so that a statement on it blocks */
    const lock = async (table: string) => {
      const job = await manager.openJobSession(db, DB);
      const q = (sql: string) => job.session.adapter.query(sql);
      if (dialect === 'mysql') await q(`LOCK TABLES ${table} WRITE`);
      else {
        await q('BEGIN');
        await q(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      }
      unlock = async () => {
        unlock = async () => {};
        await q(dialect === 'mysql' ? 'UNLOCK TABLES' : 'ROLLBACK');
        await job.close();
      };
    };

    beforeEach(async () => {
      unlock = async () => {};
      admin = await open(`d7-${dialect}-admin`, dialect, url, SHARED);
      await drop();
      await run(admin, `CREATE DATABASE ${DB}`);
      db = await open(`d7-${dialect}`, dialect, url, DB);
      await run(db, 'CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(20))');
      await run(db, 'CREATE TABLE u (id INT PRIMARY KEY, name VARCHAR(20))');
      await run(db, `INSERT INTO t VALUES (-1, 'old')`);
    });

    afterEach(async () => {
      await unlock().catch(() => {});
      await drop().catch(() => {});
    });

    for (const mode of ['append', 'copy'] as const) {
      it(`stops a statement that is waiting (${mode}), with Continue on error`, async () => {
        await lock('t');
        const result = await cancelAfter(500, 'import', load(db, { mode, continueOnError: true, useExtendedInsert: true, rawContent: json(500) }));
        await unlock();
        expect(result).toMatchObject({ success: false, cancelled: true, errors: 0, added: 0, processed: 0 });
        expect(await count(db, 't')).toBe(1);
      });
    }

    it('keeps the rows an append already wrote, and counts them', async () => {
      const result = await cancelAfter(700, 'import', load(db));
      expect(result).toMatchObject({ cancelled: true, errors: 0 });
      expect(result.added).toBeGreaterThan(0);
      expect(await count(db, 't')).toBe(result.added + 1);
    });

    it('rolls a running Replace all back', async () => {
      const result = await cancelAfter(700, 'import', load(db, { mode: 'copy' }));
      expect(result).toMatchObject({ cancelled: true, added: 0 });
      expect(result.processed).toBeGreaterThan(0);
      expect(await run(db, 'SELECT id, name FROM t')).toEqual([{ id: -1, name: 'old' }]);
    });

    it('keeps the finished file of an export, leaves no partial one and starts no other table', async () => {
      fs.writeFileSync(path.join(dir, 't.csv'), 'earlier export');
      await lock('t');
      const result = await cancelAfter(500, 'export', csv(db, ['u', 't', 'u'], { continueOnError: true }));
      expect(result).toMatchObject({ success: false, cancelled: true, tablesExported: 1, errors: [] });
      expect(files()).toEqual(['t.csv', 'u.csv']);
      expect(fs.readFileSync(path.join(dir, 't.csv'), 'utf8')).toBe('earlier export');
    });

    it('stops an export read whole, as Excel is', async () => {
      await lock('t');
      const result = await cancelAfter(500, 'export', csv(db, ['t'], { format: 'xlsx' }));
      expect(result).toMatchObject({ cancelled: true, filesCreated: [] });
      expect(files()).toEqual([]);
    });
  });
}

const mongoUrl = process.env.UNWALLDB_TEST_MONGO_URL;

describe.skipIf(!mongoUrl)('D7 cancel: mongodb', () => {
  let db: string;
  const command = async (value: object) =>
    (await manager.getSession(db)!.adapter.query<any>(JSON.stringify(value))).rows[0] as any;

  beforeEach(async () => {
    const u = new URL(mongoUrl!);
    await manager.saveProfile({
      id: 'd7-mongo', name: 'd7-mongo', dialect: 'mongodb', database: DB, host: u.hostname, port: Number(u.port),
      username: u.username, password: u.password, authSource: 'admin',
    } as any);
    db = (await manager.connect('d7-mongo')).sessionId;
    await command({ dropDatabase: 1 });
  });

  afterEach(async () => {
    await command({ dropDatabase: 1 }).catch(() => {});
  });

  it('says the old documents are gone only when Replace all had removed them', async () => {
    await command({ insert: 't', documents: [{ id: -1 }] });
    const early = load(db, { mode: 'copy' });
    importer.controlJob('import', 'cancel');
    const before = await early;
    expect(before).toMatchObject({ cancelled: true, deleted: 0, errorMessages: [] });
    expect((await command({ count: 't' })).n).toBe(1);

    const later = await cancelAfter(500, 'import', load(db, { mode: 'copy' }));
    expect(later).toMatchObject({ cancelled: true, deleted: 1 });
    expect(later.errorMessages.join(' ')).toMatch(/already removed/);
  });

  it('counts the documents written before the cancel', async () => {
    const result = await cancelAfter(500, 'import', load(db));
    expect(result).toMatchObject({ cancelled: true, errors: 0 });
    expect(result.added).toBeGreaterThan(0);
    expect((await command({ count: 't' })).n).toBe(result.added);
  });
});
