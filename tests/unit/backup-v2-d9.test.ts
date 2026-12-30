// @vitest-environment node
/**
 * D9: backups are written and restored row by row. SQLite always runs; the MySQL and PostgreSQL cases
 * need throwaway servers in UNWALLDB_TEST_*_URL and create and drop only `unwalldb_r4_d9b`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';
import { backupLines, readBackup } from '../fixtures/read-backup';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: class {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DB = 'unwalldb_r4_d9b';
const SHARED = 'unwalldb_stress_tmp';
const servers = [
  ['sqlite', 'sqlite:'],
  ['mysql', process.env.UNWALLDB_TEST_MYSQL_URL],
  ['postgres', process.env.UNWALLDB_TEST_PG_URL],
] as const;

for (const [dialect, url] of servers) {
  describe.skipIf(!url)(`D9 backup: ${dialect}`, () => {
    let dir: string;
    let file: string;
    let manager: ConnectionManager;
    let admin: AdminDiagnosticsService;
    let adminSession: string;
    let db: string;

    const open = async (id: string, database: string) => {
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      await manager.saveProfile({
        id, name: id, dialect, database,
        ...(u && { host: u.hostname, port: Number(u.port), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }),
      } as any);
      return (await manager.connect(id)).sessionId;
    };
    const run = async (id: string, sql: string, params?: any[]) =>
      (await manager.getSession(id)!.adapter.query<any>(sql, params)).rows;
    const drop = () => run(adminSession, `DROP DATABASE IF EXISTS ${DB}${dialect === 'postgres' ? ' WITH (FORCE)' : ''}`);
    const database = () => (dialect === 'sqlite' ? '' : DB);
    const backup = () => admin.createBackup({ sessionId: db, database: database(), filePath: file });
    const restore = () =>
      admin.restoreBackup({ sessionId: db, database: database(), filePath: file, dropExisting: true, useTransaction: true });
    const data = async () => [
      await run(db, 'SELECT * FROM big ORDER BY id'),
      await run(db, 'SELECT * FROM empty_one'),
    ];
    const rewrite = (lines: unknown[]) =>
      fs.writeFileSync(file, zlib.gzipSync(lines.map((l) => `${JSON.stringify(l)}\n`).join('')));

    beforeEach(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d9b-'));
      file = path.join(dir, 'b.dbbak');
      manager = new ConnectionManager();
      const logger = new HistoryLogger(path.join(dir, 'logs'));
      admin = new AdminDiagnosticsService(manager, new TableManager(manager, logger), logger);
      if (dialect === 'sqlite') {
        db = await open('d9b', path.join(dir, 'data.db'));
      } else {
        adminSession = await open('d9b-admin', SHARED);
        await drop();
        await run(adminSession, `CREATE DATABASE ${DB}`);
        db = await open('d9b', DB);
      }
      const bytes = dialect === 'postgres' ? 'BYTEA' : 'BLOB';
      await run(db, `CREATE TABLE big (id INT PRIMARY KEY, t TEXT, b ${bytes})`);
      await run(db, 'CREATE TABLE empty_one (id INT)');
      // more than a batch, with the characters a line-based reader could trip over
      const tuples = Array.from({ length: 1200 }, (_, i) => `(${i + 1}, 'row', NULL)`).join(', ');
      await run(db, `INSERT INTO big VALUES ${tuples}`);
      const odd = `a\u2028b\u2029c\r\nd "e" \\\\ ก`;
      await run(db, `UPDATE big SET t = ${dialect === 'postgres' ? '$1' : '?'}, b = ${dialect === 'postgres' ? '$2' : '?'} WHERE id = 7`, [odd, Buffer.from([0, 255, 10])]);
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      if (dialect !== 'sqlite') await drop().catch(() => {});
      await manager.disconnectAll();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('writes one line per row and restores it', async () => {
      const before = await data();
      const query = vi.spyOn(manager.getSession(db)!.adapter, 'query');
      expect(await backup()).toMatchObject({ success: true, tableCount: 2, totalRows: 1200 });
      expect(query.mock.calls.filter(([sql]) => /^SELECT .* FROM .*big/.test(sql))).toEqual([]);
      const lines = backupLines(file);
      expect(lines[0]).toMatchObject({ unwalldbBackup: 2, tables: ['big', 'empty_one'] });
      expect(lines).toHaveLength(1 + 2 * 2 + 1200 + 1);
      expect(lines.at(-1)).toEqual({ done: true, tables: 2, rows: 1200 });

      await run(db, 'DELETE FROM big');
      const result = await restore();
      expect(result.error).toBeUndefined();
      expect(result).toMatchObject({ success: true, restoredTables: 2, restoredRows: 1200 });
      expect(await data()).toEqual(before);
    });

    it('refuses a damaged file before it drops anything', async () => {
      await backup();
      const whole = fs.readFileSync(file);
      const lines = backupLines(file);
      const before = await data();
      const damage = [
        () => fs.writeFileSync(file, whole.subarray(0, whole.length - 20)), // cut short
        () => rewrite(lines.slice(0, -1)), // no end line
        () => rewrite([...lines.slice(0, 5), ...lines.slice(6)]), // a row missing
      ];
      for (const spoil of damage) {
        spoil();
        const result = await restore();
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/damaged or incomplete/);
        expect(await data()).toEqual(before);
      }
    });

    it('owns up to a restore that fails part way through the rows', async () => {
      await backup();
      const lines = backupLines(file);
      // the same key a second time, past the first batches
      lines.find((l) => String(l.r?.id) === '1150').r.id = dialect === 'postgres' ? '1' : 1;
      rewrite(lines);
      const result = await restore();
      expect(result.success).toBe(false);
      if (dialect === 'mysql') expect(result.error).toMatch(/These changes remain/);
      else expect(await run(db, 'SELECT COUNT(*) AS n FROM big')).toEqual([{ n: dialect === 'postgres' ? '1200' : 1200 }]);
    });

    it('leaves an older backup as it was when a new one fails', async () => {
      fs.writeFileSync(file, 'older');
      const result = await admin.createBackup({ sessionId: db, database: database(), filePath: file, tables: ['big', 'missing'] });
      expect(result.success).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe('older');
      expect(fs.existsSync(`${file}.part`)).toBe(false);
    });

    it('still restores a format 1 file', async () => {
      await backup();
      const before = await data();
      fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(readBackup(file))));
      await run(db, 'DELETE FROM big');
      expect((await restore()).error).toBeUndefined();
      expect(await data()).toEqual(before);
    });
  });
}
