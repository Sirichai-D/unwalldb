// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

const CASES = {
  mysql: {
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    // what a dump header changes, then a statement that fails
    changes: ["SET TIME_ZONE='+05:00'", 'SET FOREIGN_KEY_CHECKS = 0'],
    read: 'SELECT @@session.time_zone AS tz, @@session.foreign_key_checks AS fk',
  },
  postgres: {
    url: process.env.UNWALLDB_TEST_PG_URL,
    changes: ["SET TIME ZONE 'Asia/Tokyo'", "SET session_replication_role = 'replica'"],
    read: "SELECT current_setting('TimeZone') AS tz, current_setting('session_replication_role') AS fk",
  },
  sqlite: { url: 'file', changes: ['PRAGMA foreign_keys = OFF', 'BEGIN'], read: 'PRAGMA foreign_keys' },
} as const;

for (const dialect of ['mysql', 'postgres', 'sqlite'] as const) {
  const { url, changes, read } = CASES[dialect];

  describe.skipIf(!url)(`SQL file that does not finish leaves the session as it was (${dialect})`, () => {
    let manager: ConnectionManager;
    let executor: SqlBatchExecutor;
    let tempDir: string;
    let sessionId: string;

    // every pooled connection, not just the next one handed out
    const settings = async () => {
      const adapter = manager.getSession(sessionId)!.adapter;
      const rows = await Promise.all(Array.from({ length: 8 }, async () => (await adapter.query(read)).rows[0]));
      return [...new Set(rows.map((r) => JSON.stringify(r)))];
    };

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-session-state-'));
      manager = new ConnectionManager();
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      await manager.saveProfile({
        id: `w1-state-${dialect}`,
        name: `w1-state-${dialect}`,
        dialect,
        ...(u
          ? {
              host: u.hostname,
              port: Number(u.port),
              username: decodeURIComponent(u.username),
              password: decodeURIComponent(u.password),
              database: 'unwalldb_stress_tmp',
            }
          : { database: path.join(tempDir, 'w1.sqlite'), filePath: path.join(tempDir, 'w1.sqlite') }),
      } as any);
      sessionId = (await manager.connect(`w1-state-${dialect}`)).sessionId;
      executor = new SqlBatchExecutor(manager, new HistoryLogger({ logDirectory: tempDir }));
    });

    afterEach(async () => {
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it.each([false, true])('after a failing statement (useTransaction: %s)', async (useTransaction) => {
      const before = await settings();
      const res = await executor.executeSqlFile({
        sessionId,
        useTransaction: useTransaction && dialect !== 'sqlite',
        sqlContent: `${changes.join(';\n')};\nSELECT * FROM w1_no_such_table;`,
      });
      expect(res.success).toBe(false);
      expect(res.failedStatements).toBe(1);
      expect(await settings()).toEqual(before);
    });

    it('after a cancel that arrives once the settings are changed', async () => {
      const before = await settings();
      const adapter = manager.getSession(sessionId)!.adapter as any;
      // cancel as soon as the last setting has run, whichever connection the file runs on
      const cancelAfter = (query: (sql: string) => Promise<any>) => async (sql: string) => {
        const result = await query(sql);
        if (sql.startsWith(changes[1])) executor.controlJob('w1-cancel', 'cancel');
        return result;
      };
      if (dialect === 'sqlite') {
        adapter.query = cancelAfter(adapter.query.bind(adapter));
      } else {
        const open = adapter.openDedicated.bind(adapter);
        adapter.openDedicated = async (...args: any[]) => {
          const dedicated = await open(...args);
          return { ...dedicated, query: cancelAfter(dedicated.query) };
        };
      }
      const res = await executor.executeSqlFile({
        jobId: 'w1-cancel',
        sessionId,
        sqlContent: `${changes.join(';\n')};\nSELECT 1;\nSELECT 2;`,
      });
      expect(res.cancelled).toBe(true);
      expect(await settings()).toEqual(before);
    });
  });
}
