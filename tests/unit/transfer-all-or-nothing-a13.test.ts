// @vitest-environment node
/**
 * A13: an all-or-nothing Transfer to PostgreSQL that fails or is cancelled leaves the target as it
 * was. Needs a throwaway server in UNWALLDB_TEST_PG_URL; creates and drops only `unwalldb_r4_a13*`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SHARED = 'unwalldb_stress_tmp';
const SRC = 'unwalldb_r4_a13';
const COPY = 'unwalldb_r4_a13_copy';
const pgUrl = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!pgUrl)('All-or-nothing Transfer to PostgreSQL', () => {
  let dir: string;
  let manager: ConnectionManager;
  let transfer: DataTransferService;
  let admin: string;
  let source: string;
  let copy: string;

  const open = async (id: string, database: string) => {
    const u = new URL(pgUrl!);
    await manager.saveProfile({
      id, name: id, dialect: 'postgres', database, host: u.hostname, port: Number(u.port),
      username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    } as any);
    return (await manager.connect(id)).sessionId;
  };
  const run = async (id: string, sql: string) => (await manager.getSession(id)!.adapter.query<any>(sql)).rows;
  const apply = async (id: string, statements: string[]) => {
    for (const sql of statements) await run(id, sql);
  };
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await run(admin, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  };

  /** Rows and columns of everything in the target */
  const state = async () => ({
    columns: await run(copy, `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`),
    a: await run(copy, 'SELECT * FROM a ORDER BY 1'),
    b: await run(copy, 'SELECT * FROM b ORDER BY 1'),
  });
  const move = (extra: Record<string, unknown> = {}) =>
    transfer.transferData({
      sourceSessionId: source, sourceDatabase: SRC, targetType: 'connection', targetSessionId: copy,
      targetDatabase: COPY, tables: ['a', 'b'], createTables: true, dropTargetTable: true, copyRecords: true,
      batchSize: 100, commitEveryRows: 100, ...extra,
    });
  const expectUntouched = async (result: Awaited<ReturnType<typeof move>>, before: unknown) => {
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Nothing was changed/);
    expect(result).toMatchObject({ tablesTransferred: 0, rowsTransferred: 0 });
    expect(await state()).toEqual(before);
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-a13-'));
    manager = new ConnectionManager();
    const logger = new HistoryLogger(path.join(dir, 'logs'));
    transfer = new DataTransferService(manager, new TableManager(manager, logger), logger);
    admin = await open('a13-admin', SHARED);
    await dropAll();
    for (const db of [SRC, COPY]) await run(admin, `CREATE DATABASE ${db}`);
    source = await open('a13-src', SRC);
    copy = await open('a13-copy', COPY);
    await apply(source, [
      'CREATE TABLE a (id SERIAL PRIMARY KEY, name TEXT, shout TEXT GENERATED ALWAYS AS (upper(name)) STORED)',
      'CREATE TABLE b (id INT PRIMARY KEY, a_id INT REFERENCES a (id))',
      `INSERT INTO a (name) SELECT 'n' || g FROM generate_series(1, 300) g`,
      'INSERT INTO b SELECT g, g FROM generate_series(1, 300) g',
    ]);
    await apply(copy, [
      'CREATE TABLE a (old_id INT)',
      'CREATE TABLE b (old_id INT)',
      'INSERT INTO a VALUES (1), (2)',
      'INSERT INTO b VALUES (3)',
    ]);
  });

  afterEach(async () => {
    await dropAll().catch(() => {});
    await manager.disconnectAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('replaces the tables when everything works', async () => {
    const result = await move();
    expect(result.errors).toEqual([]);
    expect(result.rowsTransferred).toBe(600);
    expect(await run(copy, 'SELECT * FROM a ORDER BY id')).toEqual(await run(source, 'SELECT * FROM a ORDER BY id'));
    expect(await run(copy, 'SELECT * FROM b ORDER BY id')).toEqual(await run(source, 'SELECT * FROM b ORDER BY id'));
    expect((await run(copy, `INSERT INTO a (name) VALUES ('next') RETURNING id, shout`))[0]).toEqual({ id: 301, shout: 'NEXT' });
  });

  it('changes nothing when cancelled between batches', async () => {
    const before = await state();
    const result = await move({
      jobId: 'mid',
      onProgress: (p: any) => {
        if (p.phase === 'copying_rows' && p.currentTable === 'b') transfer.controlJob('mid', 'cancel');
      },
    });
    expect(result.cancelled).toBe(true);
    await expectUntouched(result, before);
  });

  it('changes nothing when a row is refused part way', async () => {
    // b's rows past 150 no longer fit the column the target table has
    await apply(copy, ['DROP TABLE b', 'CREATE TABLE b (id INT, a_id INT CHECK (a_id <= 150))']);
    const before = await state();
    const result = await move({ dropTargetTable: false, createTables: false, tables: ['b'], allOrNothing: true });
    await expectUntouched(result, before);
    expect(result.error).toMatch(/check constraint/);
  });

  it('changes nothing when a foreign key cannot be added', async () => {
    await apply(source, ['ALTER TABLE b DROP CONSTRAINT b_a_id_fkey']);
    await apply(source, [
      'INSERT INTO b VALUES (999, 999)',
      'ALTER TABLE b ADD FOREIGN KEY (a_id) REFERENCES a (id) NOT VALID',
    ]);
    const before = await state();
    await expectUntouched(await move(), before);
  });

  it('can be cancelled while DROP waits for another session', async () => {
    const before = await state();
    const holder = await manager.openJobSession(copy, COPY);
    await holder.session.adapter.query('BEGIN');
    await holder.session.adapter.query('SELECT * FROM a');
    const running = move({ jobId: 'locked' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const asked = Date.now();
    transfer.controlJob('locked', 'cancel');
    const result = await running;
    expect(Date.now() - asked).toBeLessThan(3000);
    await holder.close();
    expect(result.cancelled).toBe(true);
    await expectUntouched(result, before);
  });

  it('keeps what was copied when turned off', async () => {
    const result = await move({
      jobId: 'off',
      allOrNothing: false,
      onProgress: (p: any) => {
        if (p.phase === 'copying_rows' && p.currentTable === 'b') transfer.controlJob('off', 'cancel');
      },
    });
    expect(result.cancelled).toBe(true);
    expect(result.error).not.toMatch(/Nothing was changed/);
    expect((await run(copy, 'SELECT COUNT(*) AS n FROM a'))[0].n).toBe('300');
  });
});
