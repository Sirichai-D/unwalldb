// @vitest-environment node
/**
 * A7: "Replace all rows" is one transaction on a connection of its own. SQLite uses a real temp
 * database; MySQL / PostgreSQL need throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL
 * and only create and drop tables prefixed `unwalldb_r2_` in unwalldb_stress_tmp.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const T = 'unwalldb_r2_replace';
const CHILD = 'unwalldb_r2_child';
const URLS = {
  mysql: process.env.UNWALLDB_TEST_MYSQL_URL,
  postgres: process.env.UNWALLDB_TEST_PG_URL,
  sqlite: 'file',
} as const;
const FK_SETTING = {
  mysql: { read: 'SELECT @@foreign_key_checks AS fk', off: 'SET FOREIGN_KEY_CHECKS = 0', expected: 0 },
  postgres: {
    read: "SELECT current_setting('session_replication_role') AS fk",
    off: "SET session_replication_role = 'replica'",
    expected: 'replica',
  },
  sqlite: { read: 'PRAGMA foreign_keys', off: 'PRAGMA foreign_keys = OFF', expected: 0 },
} as const;

const ORIGINAL = [
  { id: 1, name: 'one' },
  { id: 2, name: 'two' },
  { id: 3, name: 'three' },
];
// row 4 repeats a primary key
const BAD_ROW_4 = 'id,name\n11,a\n12,b\n13,c\n11,dup\n14,e\n';
const ALL_BAD = 'id,name\nx,a\ny,b\nz,c\n';

for (const dialect of ['mysql', 'postgres', 'sqlite'] as const) {
  const url = URLS[dialect];

  describe.skipIf(!url)(`import Replace all rows (${dialect})`, () => {
    let manager: ConnectionManager;
    let logger: HistoryLogger;
    let tempDir: string;
    let sessionId: string;
    const shared = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    const rows = async () => (await shared(`SELECT id, name FROM ${T} ORDER BY id`)).rows.map((r) => ({ ...r }));

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-replace-'));
      manager = new ConnectionManager();
      logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
      const file = path.join(tempDir, 'replace.sqlite');
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      await manager.saveProfile({
        id: `r2-replace-${dialect}`,
        name: `r2-replace-${dialect}`,
        dialect,
        ...(u
          ? {
              host: u.hostname,
              port: Number(u.port),
              username: decodeURIComponent(u.username),
              password: decodeURIComponent(u.password),
              database: 'unwalldb_stress_tmp',
            }
          : { database: file, filePath: file }),
      } as any);
      sessionId = (await manager.connect(`r2-replace-${dialect}`)).sessionId;
      await shared(`DROP TABLE IF EXISTS ${CHILD}`);
      await shared(`DROP TABLE IF EXISTS ${T}`);
      await shared(`CREATE TABLE ${T} (id INT NOT NULL PRIMARY KEY, name VARCHAR(20))`);
      if (dialect === 'sqlite') {
        // without STRICT, 'x' would be stored in an INT column
        await shared(`DROP TABLE ${T}`);
        await shared(`CREATE TABLE ${T} (id INT NOT NULL PRIMARY KEY, name TEXT) STRICT`);
      }
      await shared(`INSERT INTO ${T} VALUES (1, 'one'), (2, 'two'), (3, 'three')`);
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await shared(`DROP TABLE IF EXISTS ${CHILD}`).catch(() => undefined);
      await shared(`DROP TABLE IF EXISTS ${T}`).catch(() => undefined);
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const importCsv = (csv: string, extra: Record<string, any> = {}, fromFile = false) => {
      const file = path.join(tempDir, 'in.csv');
      fs.writeFileSync(file, csv);
      return new ImportWizardService(manager, logger).importData({
        sessionId,
        database: dialect === 'sqlite' ? 'main' : 'unwalldb_stress_tmp',
        format: 'csv',
        ...(fromFile ? { filePath: file } : { rawContent: csv }),
        targetTable: T,
        mode: 'copy',
        batchSize: 2,
        mappings: ['id', 'name'].map((c) => ({ sourceField: c, targetField: c, isPrimaryKey: c === 'id' })),
        customLogPath: path.join(tempDir, 'LogImport.txt'),
        ...extra,
      });
    };

    for (const fromFile of [false, true]) {
      for (const useExtendedInsert of [false, true]) {
        const how = `${fromFile ? 'file' : 'pasted'}, ${useExtendedInsert ? 'extended' : 'single'} inserts`;

        it(`a bad row keeps the original rows (${how})`, async () => {
          const res = await importCsv(BAD_ROW_4, { useExtendedInsert }, fromFile);
          expect(res.success).toBe(false);
          expect(res).toMatchObject({ added: 0, deleted: 0, errors: 1 });
          expect(await rows()).toEqual(ORIGINAL);
        });

        it(`continueOnError keeps the good rows and counts the bad one (${how})`, async () => {
          const res = await importCsv(BAD_ROW_4, { useExtendedInsert, continueOnError: true }, fromFile);
          expect(res).toMatchObject({ success: true, processed: 5, added: 4, errors: 1 });
          expect((await rows()).map((r) => r.id)).toEqual([11, 12, 13, 14]);
        });

        it(`every row failing is no success and keeps the original rows (${how})`, async () => {
          const res = await importCsv(ALL_BAD, { useExtendedInsert, continueOnError: true }, fromFile);
          expect(res).toMatchObject({ success: false, processed: 3, added: 0, deleted: 0, errors: 3 });
          expect(await rows()).toEqual(ORIGINAL);
        });
      }
    }

    it('replaces the rows when all of them are good', async () => {
      const res = await importCsv('id,name\n7,g\n8,h\n', {}, true);
      expect(res).toMatchObject({ success: true, added: 2, errors: 0 });
      expect(await rows()).toEqual([
        { id: 7, name: 'g' },
        { id: 8, name: 'h' },
      ]);
    });

    if (dialect === 'mysql') {
      it('logs what DELETE does differently from TRUNCATE', async () => {
        await importCsv('id,name\n7,g\n');
        const log = fs.readFileSync(path.join(tempDir, 'LogImport.txt'), 'utf8');
        expect(log).toMatch(/AUTO_INCREMENT is not reset and DELETE triggers fire/);
      });
    }

    if (dialect === 'mysql') {
      it('stops when the transaction is lost during the row-by-row fallback', async () => {
        const adapter = manager.getSession(sessionId)!.adapter as any;
        const open = adapter.openDedicated.bind(adapter);
        vi.spyOn(adapter, 'openDedicated').mockImplementation(async (...args: any[]) => {
          const handle = await open(...args);
          const query = handle.query;
          handle.query = async (sql: string, params?: any[]) => {
            // as a deadlock does: the server drops the whole transaction, then the statement fails
            if (/^INSERT/.test(sql) && sql.includes("'c'") && !sql.includes("'dup'")) {
              await query('ROLLBACK');
              throw new Error('Deadlock found');
            }
            return query(sql, params);
          };
          handle.queryWithCancelToken = handle.query;
          return handle;
        });
        const res = await importCsv(BAD_ROW_4, { useExtendedInsert: true, continueOnError: true, batchSize: 10 });
        expect(res).toMatchObject({ success: false, added: 0 });
        expect(await rows()).toEqual(ORIGINAL);
      });
    }

    if (dialect === 'sqlite') {
      it('imports into a table of an attached database', async () => {
        const other = path.join(tempDir, 'other.sqlite').replace(/'/g, "''");
        await shared(`ATTACH DATABASE '${other}' AS "other db"`);
        await shared('CREATE TABLE "other db".unwalldb_r2_attached (id INT PRIMARY KEY, name TEXT)');
        await shared(`INSERT INTO "other db".unwalldb_r2_attached VALUES (9, 'old')`);
        const res = await importCsv('id,name\n7,g\n', { targetTable: 'unwalldb_r2_attached' });
        expect(res.errorMessages).toEqual([]);
        expect((await shared('SELECT id FROM "other db".unwalldb_r2_attached')).rows.map((r) => r.id)).toEqual([7]);
      });
    }

    it('every row failing in Append mode is no success', async () => {
      const res = await importCsv(ALL_BAD, { mode: 'append', continueOnError: true });
      expect(res).toMatchObject({ success: false, added: 0, errors: 3 });
    });

    it('reports the rows a failed Append left behind', async () => {
      const res = await importCsv(BAD_ROW_4, { mode: 'append' });
      expect(res).toMatchObject({ success: false, added: 3, errors: 1 });
    });

    it('leaves the foreign key setting of the shared connection alone', async () => {
      const { read, off, expected } = FK_SETTING[dialect];
      // one connection is enough to tell: the shared one for MySQL / SQLite, a warm pool client for PostgreSQL
      await shared(off);
      await importCsv(BAD_ROW_4, { disableForeignKeyChecks: true });
      const row = (await shared(read)).rows[0];
      expect(String(row.fk ?? row.foreign_keys)).toBe(String(expected));
      expect(await rows()).toEqual(ORIGINAL);
    });

    if (dialect !== 'sqlite') {
      it('surfaces a failure to switch the foreign key checks back on', async () => {
        const adapter = manager.getSession(sessionId)!.adapter as any;
        const open = adapter.openDedicated.bind(adapter);
        vi.spyOn(adapter, 'openDedicated').mockImplementation(async (...args: any[]) => {
          const handle = await open(...args);
          const query = handle.query;
          handle.query = (sql: string, params?: any[]) =>
            /FOREIGN_KEY_CHECKS = 1|'origin'/.test(sql) ? Promise.reject(new Error('cannot restore')) : query(sql, params);
          return handle;
        });
        const res = await importCsv('id,name\n7,g\n', { disableForeignKeyChecks: true });
        expect(res.success).toBe(false);
        expect(res).toMatchObject({ added: 1 });
        expect(res.errorMessages.join('\n')).toMatch(/cannot restore/);
      });
    }

    if (dialect === 'mysql') {
      it('refuses to replace rows that child tables would lose by cascade', async () => {
        await shared(
          `CREATE TABLE ${CHILD} (id INT PRIMARY KEY, parent INT, FOREIGN KEY (parent) REFERENCES ${T}(id) ON DELETE CASCADE)`
        );
        await shared(`INSERT INTO ${CHILD} VALUES (1, 1)`);
        const res = await importCsv('id,name\n1,again\n');
        expect(res.success).toBe(false);
        expect(res.error).toContain(CHILD);
        expect(res.error).toMatch(/CASCADE.*Turn off foreign key checks/);
        expect((await shared(`SELECT * FROM ${CHILD}`)).rows).toHaveLength(1);
        expect(await rows()).toEqual(ORIGINAL);
      });

      it('replaces the rows and leaves child tables alone when foreign key checks are off', async () => {
        await shared(
          `CREATE TABLE ${CHILD} (id INT PRIMARY KEY, parent INT, FOREIGN KEY (parent) REFERENCES ${T}(id) ON DELETE CASCADE)`
        );
        await shared(`INSERT INTO ${CHILD} VALUES (1, 1)`);
        const res = await importCsv('id,name\n1,again\n', { disableForeignKeyChecks: true });
        expect(res).toMatchObject({ success: true, added: 1 });
        expect((await shared(`SELECT * FROM ${CHILD}`)).rows).toHaveLength(1);
      });

      it('warns that a MyISAM table cannot be rolled back, and counts what stayed', async () => {
        await shared(`ALTER TABLE ${T} ENGINE = MyISAM`);
        const res = await importCsv(BAD_ROW_4);
        expect(res.success).toBe(false);
        expect(res.errorMessages.join('\n')).toMatch(/MyISAM.*cannot be rolled back/);
        expect(res).toMatchObject({ added: 3, deleted: 3 });
        expect((await rows()).map((r) => r.id)).toEqual([11, 12, 13]);
      });
    }
  });
}
