// @vitest-environment node
/**
 * C6: a lost shared MySQL connection must not be replaced behind an open transaction, and a backup
 * restore runs on a connection of its own. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL /
 * UNWALLDB_TEST_PG_URL; creates and drops the MySQL database `unwalldb_r3_shared` and the PostgreSQL
 * tables `unwalldb_r3_*`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import mysql from 'mysql2/promise';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const URLS = { mysql: process.env.UNWALLDB_TEST_MYSQL_URL, postgres: process.env.UNWALLDB_TEST_PG_URL };
const DB = 'unwalldb_r3_shared';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LOST = /connection to the server was lost/i;

async function open(dialect: 'mysql' | 'postgres') {
  const manager = new ConnectionManager();
  const u = new URL(URLS[dialect]!);
  await manager.saveProfile({
    id: `r3-${dialect}`,
    name: `r3-${dialect}`,
    dialect,
    host: u.hostname,
    port: Number(u.port),
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
  });
  const { sessionId } = await manager.connect(`r3-${dialect}`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-r3-'));
  const logger = new HistoryLogger({ logDirectory: tempDir });
  const admin = new AdminDiagnosticsService(manager, new TableManager(manager, logger), logger);
  const adapter = manager.getSession(sessionId)!.adapter as any;
  const run = (sql: string) => adapter.query(sql) as Promise<{ rows: any[] }>;
  const close = async () => {
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  };
  return { manager, sessionId, admin, adapter, run, tempDir, close };
}

describe.skipIf(!URLS.mysql)('lost shared MySQL connection', () => {
  let ctx: Awaited<ReturnType<typeof open>>;
  let other: mysql.Connection;
  const run = (sql: string) => ctx.run(sql);
  const ids = async () => (await other.query<any[]>(`SELECT id FROM ${DB}.t ORDER BY id`))[0].map((r) => r.id);
  /** Kills the shared connection from outside; `noticed` waits until the client has seen it */
  const drop = async (noticed = true) => {
    const id = (await run('SELECT CONNECTION_ID() AS id')).rows[0].id;
    await other.query(`KILL ${Number(id)}`);
    if (noticed) await sleep(200);
  };

  beforeEach(async () => {
    other = await mysql.createConnection({ uri: URLS.mysql!, allowPublicKeyRetrieval: true });
    await other.query(`DROP DATABASE IF EXISTS ${DB}`);
    await other.query(`CREATE DATABASE ${DB}`);
    await other.query(`CREATE TABLE ${DB}.t (id INT PRIMARY KEY)`);
    ctx = await open('mysql');
    await run(`USE ${DB}`);
  });

  afterEach(async () => {
    await ctx.close();
    await other.query(`DROP DATABASE IF EXISTS ${DB}`);
    await other.end();
  });

  it.each([true, false])('COMMIT after a loss rejects (noticed before sending: %s)', async (noticed) => {
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    await drop(noticed);
    await expect(run('COMMIT')).rejects.toThrow(LOST);
    expect(await ids()).toEqual([]);
    // the next statement reconnects
    await run('INSERT INTO t VALUES (2)');
    expect(await ids()).toEqual([2]);
  });

  it("another user's read does not use up the owner's error", async () => {
    await run('/* owner */ START TRANSACTION');
    await run('INSERT INTO t VALUES (1)');
    await drop();
    expect((await ctx.adapter.queryInDatabase(DB, 'SELECT COUNT(*) AS n FROM t')).rows).toHaveLength(1);
    await expect(run('COMMIT')).rejects.toThrow(LOST);
    expect(await ids()).toEqual([]);
  });

  it('writes are refused until the ROLLBACK has been told', async () => {
    await run('BEGIN');
    await drop();
    await expect(run('INSERT INTO t VALUES (1)')).rejects.toThrow(LOST);
    await expect(run('INSERT INTO t VALUES (2)')).rejects.toThrow(LOST);
    await expect(run('ROLLBACK')).rejects.toThrow(LOST);
    await run('INSERT INTO t VALUES (3)');
    expect(await ids()).toEqual([3]);
  });

  // The database-bound path sends USE first, which is what meets an unnoticed loss
  const inDb = (sql: string) => ctx.adapter.queryInDatabase(DB, sql);

  /** A KILL is usually seen at once, so the loss only the next statement discovers is played */
  const dropUnseen = () => {
    ctx.adapter.sessionConnection.query = async () => {
      throw Object.assign(new Error('This socket has been ended by the other party'), { code: 'EPIPE' });
    };
  };

  it('through queryInDatabase: the COMMIT is told, once', async () => {
    await inDb('BEGIN');
    await inDb('INSERT INTO t VALUES (1)');
    dropUnseen();
    await expect(inDb('COMMIT')).rejects.toThrow(LOST);
    await inDb('INSERT INTO t VALUES (2)');
    expect(await ids()).toEqual([2]);
  });

  it('through queryInDatabase: a new BEGIN starts over', async () => {
    await inDb('BEGIN');
    dropUnseen();
    await inDb('BEGIN');
    await inDb('INSERT INTO t VALUES (1)');
    await inDb('COMMIT');
    expect(await ids()).toEqual([1]);
  });

  it('SET autocommit=1 does not end a transaction while autocommit is already on', async () => {
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    await run('SET autocommit = 1');
    await drop();
    await expect(run('COMMIT')).rejects.toThrow(LOST);
    expect(await ids()).toEqual([]);
  });

  it('a new BEGIN starts over', async () => {
    await run('BEGIN');
    await drop();
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    await run('COMMIT');
    expect(await ids()).toEqual([1]);
  });

  it('autocommit=0 outlasts a COMMIT', async () => {
    await run('SET @@session.autocommit = 0');
    await run('INSERT INTO t VALUES (1)');
    await run('COMMIT');
    await run('INSERT INTO t VALUES (2)');
    await drop();
    await expect(run('COMMIT')).rejects.toThrow(LOST);
    expect(await ids()).toEqual([1]);
  });

  it('ROLLBACK TO SAVEPOINT leaves the transaction open', async () => {
    await run('BEGIN');
    await run('SAVEPOINT s');
    await run('ROLLBACK TO SAVEPOINT s');
    await drop();
    await expect(run('COMMIT')).rejects.toThrow(LOST);
  });

  it('a read that loses the connection inside a transaction is not replayed', async () => {
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    const id = (await run('SELECT CONNECTION_ID() AS id')).rows[0].id;
    const read = expect(run('SELECT SLEEP(3)')).rejects.toThrow(LOST);
    await sleep(300);
    await other.query(`KILL ${Number(id)}`);
    await read;
    await expect(run('COMMIT')).rejects.toThrow(LOST);
  });

  it('a COMMIT lost in flight does not claim either outcome', async () => {
    await run('BEGIN');
    ctx.adapter.sessionConnection.query = async () => {
      throw Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
    };
    await expect(run('COMMIT')).rejects.toThrow(/may or may not/);
  });

  it('an idle drop with nothing open reconnects, also after a finished transaction', async () => {
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    await run('COMMIT');
    await drop();
    expect((await run('SELECT id FROM t')).rows).toHaveLength(1);
    await drop(false);
    expect((await ctx.adapter.queryInDatabase(DB, 'SELECT id FROM t')).rows).toHaveLength(1);
  });

  it('the server closing an idle connection reconnects for the next read', async () => {
    await run('SET SESSION wait_timeout = 1');
    await sleep(2500);
    expect((await run('SELECT id FROM t')).rows).toEqual([]);
  });
});

for (const dialect of ['mysql', 'postgres'] as const) {
  describe.skipIf(!URLS[dialect])(`backup restore on its own connection (${dialect})`, () => {
    let ctx: Awaited<ReturnType<typeof open>>;
    const schema = dialect === 'mysql' ? `${DB}.` : '';
    const table = `${schema}unwalldb_r3_restore`;
    const database = dialect === 'mysql' ? DB : 'unwalldb_stress_tmp';
    const create = `CREATE TABLE ${table} (id INT PRIMARY KEY, at TIMESTAMP${dialect === 'postgres' ? 'TZ' : ' NULL'})`;

    const writeSnapshot = (extra: Record<string, unknown>, tables: unknown[]) => {
      const file = path.join(ctx.tempDir, 's.dbbak');
      const payload = { version: 1, dialect, database, createdAt: new Date().toISOString(), tables, ...extra };
      fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(payload))));
      return file;
    };
    const restore = (filePath: string) =>
      ctx.admin.restoreBackup({ sessionId: ctx.sessionId, database, filePath, dropExisting: true });

    beforeEach(async () => {
      ctx = await open(dialect);
      if (dialect === 'mysql') await ctx.run(`CREATE DATABASE IF NOT EXISTS ${DB}`);
      await ctx.run(`DROP TABLE IF EXISTS ${table}`);
    });

    afterEach(async () => {
      await ctx.run(`DROP TABLE IF EXISTS ${table}`);
      if (dialect === 'mysql') await ctx.run(`DROP DATABASE IF EXISTS ${DB}`);
      await ctx.close();
    });

    it('sends nothing but reads over the shared connection', async () => {
      const file = writeSnapshot({ timeZone: '+05:00' }, [
        { name: 'unwalldb_r3_restore', ddl: create.replace(schema, ''), rows: [{ id: 1, at: '2024-01-05 03:00:00' }] },
      ]);
      const shared: string[] = [];
      // PostgreSQL's query() does not go through queryWithCancelToken(), so both are watched
      for (const method of ['query', 'queryWithCancelToken']) {
        const original = ctx.adapter[method].bind(ctx.adapter);
        ctx.adapter[method] = (sql: string, ...rest: unknown[]) => {
          shared.push(sql);
          return original(sql, ...rest);
        };
      }
      // MySQL's forDatabase wrapper and query() both end here
      const inDatabase = ctx.adapter.queryInDatabase?.bind(ctx.adapter);
      if (inDatabase) {
        ctx.adapter.queryInDatabase = (db: string, sql: string, ...rest: unknown[]) => {
          shared.push(sql);
          return inDatabase(db, sql, ...rest);
        };
      }

      const result = await restore(file);
      expect(result.error).toBeUndefined();
      expect(shared.filter((sql) => !/^\s*(SELECT|SHOW)\b/i.test(sql))).toEqual([]);
      expect((await ctx.run(`SELECT id FROM ${table}`)).rows).toHaveLength(1);
    });

    it('rolls everything back when a row fails', async () => {
      await ctx.run(create);
      await ctx.run(`INSERT INTO ${table} (id) VALUES (7)`);
      // 100 rows per INSERT: the first batch succeeds, the second one hits a duplicate key
      const rows = [...Array.from({ length: 100 }, (_, i) => ({ id: 100 + i })), { id: 100 }];
      const file = writeSnapshot({}, [{ name: 'unwalldb_r3_restore', ddl: '', rows }]);
      const result = await ctx.admin.restoreBackup({ sessionId: ctx.sessionId, database, filePath: file });
      expect(result.success).toBe(false);
      expect((await ctx.run(`SELECT id FROM ${table}`)).rows.map((r) => r.id)).toEqual([7]);
    });

    it('reads a file without a time zone into a table the restore itself creates', async () => {
      const instant = '2024-01-05T03:00:00.000Z';
      const file = writeSnapshot({}, [
        { name: 'unwalldb_r3_restore', ddl: create.replace(schema, ''), rows: [{ id: 1, at: instant }] },
      ]);
      expect((await restore(file)).error).toBeUndefined();
      const at = (await ctx.run(`SELECT at FROM ${table}`)).rows[0].at;
      if (dialect === 'postgres') expect(new Date(at).toISOString()).toBe(instant);
    });
  });
}
