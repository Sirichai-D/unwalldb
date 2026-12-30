// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { DataTransferService } from '../../src/main/services/transfer/data-transfer-service';

const TARGETS = {
  mysql: { url: process.env.UNWALLDB_TEST_MYSQL_URL, read: 'SELECT @@session.foreign_key_checks AS fk' },
  postgres: {
    url: process.env.UNWALLDB_TEST_PG_URL,
    read: "SELECT current_setting('session_replication_role') AS fk",
  },
  sqlite: { url: 'file', read: 'PRAGMA foreign_keys' },
} as const;
const TABLE = 'w1_transfer_state';

for (const dialect of ['mysql', 'postgres', 'sqlite'] as const) {
  const { url, read } = TARGETS[dialect];

  describe.skipIf(!url)(`a data transfer leaves the target session as it was (${dialect})`, () => {
    let manager: ConnectionManager;
    let tempDir: string;
    let sourceId: string;
    let targetId: string;

    const connect = async (id: string, profile: Record<string, any>) => {
      await manager.saveProfile({ id, name: id, ...profile } as any);
      return (await manager.connect(id)).sessionId;
    };
    const sqlite = (name: string) => {
      const file = path.join(tempDir, name);
      return { dialect: 'sqlite', database: file, filePath: file };
    };
    const run = (id: string, sql: string) => manager.getSession(id)!.adapter.query(sql);
    // every pooled connection, not just the next one handed out
    const settings = async () => {
      const rows = await Promise.all(Array.from({ length: 8 }, async () => (await run(targetId, read)).rows[0]));
      return [...new Set(rows.map((r) => JSON.stringify(r)))];
    };

    beforeEach(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-transfer-state-'));
      manager = new ConnectionManager();
      sourceId = await connect(`w1-src-${dialect}`, sqlite('source.sqlite'));
      const u = dialect === 'sqlite' ? undefined : new URL(url!);
      targetId = await connect(
        `w1-dst-${dialect}`,
        u
          ? {
              dialect,
              host: u.hostname,
              port: Number(u.port),
              username: decodeURIComponent(u.username),
              password: decodeURIComponent(u.password),
              database: 'unwalldb_stress_tmp',
            }
          : sqlite('target.sqlite')
      );
      await run(sourceId, `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, v TEXT)`);
      await run(sourceId, `INSERT INTO ${TABLE} VALUES (1, 'a'), (2, 'b')`);
      await run(targetId, `DROP TABLE IF EXISTS ${TABLE}`);
      await run(targetId, `CREATE TABLE ${TABLE} (id INT PRIMARY KEY, v VARCHAR(10))`);
    });

    afterEach(async () => {
      await run(targetId, `DROP TABLE IF EXISTS ${TABLE}`);
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    const transfer = () => {
      const logger = new HistoryLogger({ logDirectory: tempDir });
      return new DataTransferService(manager, new TableManager(manager, logger), logger).transferData({
        sourceSessionId: sourceId,
        targetSessionId: targetId,
        targetDatabase: dialect === 'mysql' ? 'unwalldb_stress_tmp' : undefined,
        targetType: 'connection',
        tables: [TABLE],
        createTables: false,
        dropTargetTable: false,
        useTransaction: true,
      });
    };

    it('when it fails', async () => {
      await run(targetId, `INSERT INTO ${TABLE} VALUES (2, 'taken')`);
      const before = await settings();
      const res = await transfer();
      expect(res.success).toBe(false);
      expect(await settings()).toEqual(before);
    });

    it('when it succeeds, and the rows are committed', async () => {
      const before = await settings();
      const res = await transfer();
      expect(res.errors).toEqual([]);
      expect(await settings()).toEqual(before);
      expect((await run(targetId, `SELECT id FROM ${TABLE} ORDER BY id`)).rows).toHaveLength(2);
    });

    it.skipIf(dialect !== 'sqlite')('keeps foreign key checks off when they were off', async () => {
      await run(targetId, 'PRAGMA foreign_keys = OFF');
      const before = await settings();
      expect((await transfer()).errors).toEqual([]);
      expect(await settings()).toEqual(before);
    });
  });
}
