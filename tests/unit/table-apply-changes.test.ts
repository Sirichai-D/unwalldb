// @vitest-environment node
// Grid "Apply Changes" against real servers: all-or-nothing, one row per UPDATE/DELETE, no false success.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { TableChangeOperation } from '../../src/shared/types/table';

const DDL = {
  mysql: [
    'CREATE TABLE ac_pk (id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE, name VARCHAR(50), status VARCHAR(10) DEFAULT \'new\')',
    'CREATE TABLE ac_nopk (msg VARCHAR(20), score FLOAT, meta JSON, n INT)',
    'CREATE TABLE ac_ts (at DATETIME(6) PRIMARY KEY, label VARCHAR(20))',
  ],
  postgres: [
    "CREATE TABLE ac_pk (id SERIAL PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE, name VARCHAR(50), status VARCHAR(10) DEFAULT 'new')",
    'CREATE TABLE ac_nopk (msg VARCHAR(20), score REAL, meta JSON, n INT)',
    'CREATE TABLE ac_ts (at TIMESTAMPTZ(6) PRIMARY KEY, label VARCHAR(20))',
  ],
  sqlite: [
    "CREATE TABLE ac_pk (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT, status TEXT DEFAULT 'new')",
    'CREATE TABLE ac_nopk (msg TEXT, score REAL, meta TEXT, n INT)',
    'CREATE TABLE ac_ts (at TEXT PRIMARY KEY, label TEXT)',
  ],
} as const;

const URLS = { mysql: process.env.UNWALLDB_TEST_MYSQL_URL, postgres: process.env.UNWALLDB_TEST_PG_URL, sqlite: 'file' };

for (const dialect of ['mysql', 'postgres', 'sqlite'] as const) {
  const url = URLS[dialect];

  describe.skipIf(!url)(`Apply Changes in the data grid (${dialect})`, () => {
    let manager: ConnectionManager;
    let tables: TableManager;
    let tempDir: string;
    let sessionId: string;
    const database = dialect === 'sqlite' ? 'main' : 'unwalldb_stress_tmp';

    const sql = (s: string, p?: any[]) => manager.getSession(sessionId)!.adapter.query<any>(s, p);
    const rows = async (table: string, order: string) => (await sql(`SELECT * FROM ${table} ORDER BY ${order}`)).rows;
    const apply = (table: string, operations: TableChangeOperation[]) =>
      tables.applyTableChanges({ sessionId, database, table, operations });

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-apply-changes-'));
      manager = new ConnectionManager();
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      const file = path.join(tempDir, 'ac.sqlite');
      await manager.saveProfile({
        id: `ac-${dialect}`,
        name: `ac-${dialect}`,
        dialect,
        ...(u
          ? { host: u.hostname, port: Number(u.port), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database }
          : { database: file, filePath: file }),
      } as any);
      sessionId = (await manager.connect(`ac-${dialect}`)).sessionId;
      tables = new TableManager(manager, new HistoryLogger({ logDirectory: tempDir }));
      for (const t of ['ac_pk', 'ac_nopk', 'ac_ts']) await sql(`DROP TABLE IF EXISTS ${t}`);
      for (const ddl of DDL[dialect]) await sql(ddl);
      await sql("INSERT INTO ac_pk (code, name) VALUES ('A', 'Ann'), ('B', 'Ben'), ('C', 'Cat')");
      await sql(`INSERT INTO ac_nopk VALUES ('dup', 1.1, '{"a": 1}', 1), ('dup', 1.1, '{"a": 1}', 1), ('one', 2.5, NULL, 2)`);
      await sql(
        dialect === 'postgres'
          ? "INSERT INTO ac_ts VALUES ('2026-01-01 00:00:00.000001+00', 'first'), ('2026-01-01 00:00:00.000002+00', 'second')"
          : "INSERT INTO ac_ts VALUES ('2026-01-01 00:00:00.000001', 'first'), ('2026-01-01 00:00:00.000002', 'second')"
      );
    });

    afterEach(async () => {
      for (const t of ['ac_pk', 'ac_nopk', 'ac_ts']) await sql(`DROP TABLE IF EXISTS ${t}`).catch(() => {});
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('saves an update, an insert and a delete together', async () => {
      const [a, b] = await rows('ac_pk', 'id');
      const res = await apply('ac_pk', [
        { kind: 'update', primaryKeyValues: { id: a.id }, oldValues: a, changes: { name: 'Anna' } },
        { kind: 'insert', values: { code: 'D', name: 'Dan' } },
        { kind: 'delete', primaryKeyValues: { id: b.id }, oldValues: b },
      ]);
      expect(res).toMatchObject({ success: true, appliedCount: 3 });
      const after = await rows('ac_pk', 'code');
      expect(after.map((r: any) => [r.code, r.name])).toEqual([['A', 'Anna'], ['C', 'Cat'], ['D', 'Dan']]);
      // columns left out of the new row take their defaults
      expect(after[2].status).toBe('new');
      expect(after[2].id).not.toBeNull();
    });

    it('saves nothing when one change fails, and says which one', async () => {
      const [a, , c] = await rows('ac_pk', 'id');
      const res = await apply('ac_pk', [
        { kind: 'update', primaryKeyValues: { id: a.id }, oldValues: a, changes: { name: 'Anna' } },
        { kind: 'update', primaryKeyValues: { id: c.id }, oldValues: c, changes: { code: 'A' } },
      ]);
      expect(res.success).toBe(false);
      expect(res.appliedCount).toBe(0);
      expect(res.failedIndex).toBe(1);
      expect(res.error).toBeTruthy();
      expect((await rows('ac_pk', 'id')).map((r: any) => r.name)).toEqual(['Ann', 'Ben', 'Cat']);
    });

    it('reports a row that is gone instead of claiming success', async () => {
      const [a] = await rows('ac_pk', 'id');
      await sql('DELETE FROM ac_pk WHERE code = \'A\'');
      const res = await apply('ac_pk', [{ kind: 'update', primaryKeyValues: { id: a.id }, oldValues: a, changes: { name: 'x' } }]);
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/not found/i);
      const del = await apply('ac_pk', [{ kind: 'delete', primaryKeyValues: { id: a.id }, oldValues: a }]);
      expect(del.success).toBe(false);
    });

    it('accepts an update that writes the value already stored', async () => {
      const [a] = await rows('ac_pk', 'id');
      const res = await apply('ac_pk', [{ kind: 'update', primaryKeyValues: { id: a.id }, oldValues: a, changes: { name: 'Ann' } }]);
      expect(res.error).toBeUndefined();
      expect(res.success).toBe(true);
    });

    it('rejects a new row with no values', async () => {
      const res = await apply('ac_pk', [{ kind: 'insert', values: {} }]);
      expect(res).toMatchObject({ success: false, failedIndex: 0 });
      expect(await rows('ac_pk', 'id')).toHaveLength(3);
    });

    it('changes one of two identical rows in a table without a primary key', async () => {
      const [dup] = await rows('ac_nopk', 'n, msg');
      const res = await apply('ac_nopk', [{ kind: 'update', primaryKeyValues: {}, oldValues: dup, changes: { n: 9 } }]);
      expect(res.error).toBeUndefined();
      expect(res.success).toBe(true);
      expect((await rows('ac_nopk', 'n')).map((r: any) => r.n)).toEqual([1, 2, 9]);

      const [again] = await rows('ac_nopk', 'n');
      const del = await apply('ac_nopk', [{ kind: 'delete', primaryKeyValues: {}, oldValues: again }]);
      expect(del.success).toBe(true);
      expect((await rows('ac_nopk', 'n')).map((r: any) => r.n)).toEqual([2, 9]);
    });

    it('finds a row keyed by a microsecond date/time as the grid shows it', async () => {
      const [, second] = await rows('ac_ts', 'at');
      const res = await apply('ac_ts', [
        { kind: 'update', primaryKeyValues: { at: second.at }, oldValues: second, changes: { label: 'edited' } },
      ]);
      expect(res.error).toBeUndefined();
      expect((await rows('ac_ts', 'at')).map((r: any) => r.label)).toEqual(['first', 'edited']);
    });

    it('is blocked on a read-only connection', async () => {
      manager.getSession(sessionId)!.profile.readOnly = true;
      const [a] = await rows('ac_pk', 'id');
      const res = await apply('ac_pk', [{ kind: 'update', primaryKeyValues: { id: a.id }, oldValues: a, changes: { name: 'x' } }]);
      manager.getSession(sessionId)!.profile.readOnly = false;
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/read-only/i);
      expect((await rows('ac_pk', 'id'))[0].name).toBe('Ann');
    });
  });
}
