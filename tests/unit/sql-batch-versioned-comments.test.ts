// @vitest-environment node
/**
 * mysqldump wraps SET lines and triggers in version comments, which MySQL executes; and errors skipped
 * inside a PostgreSQL transaction must not undo the statements around them. The server cases need
 * UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { SqlBatchExecutor, createStreamingSqlSplitter } from '../../src/main/services/dump/sql-batch-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

const DUMP = `-- MySQL dump 10.13
--
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!50503 SET NAMES utf8mb4 */;
/*!99999 SET @never = 1 */;
/* plain comment */;
DROP TABLE IF EXISTS w2_vc;
CREATE TABLE w2_vc (id int, note varchar(20));
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=\`root\`@\`localhost\`*/ /*!50003 TRIGGER \`w2_vc_bi\` BEFORE INSERT ON \`w2_vc\` FOR EACH ROW BEGIN
  SET NEW.note = 'by;trigger';
END */;;
DELIMITER ;
INSERT INTO w2_vc (id) VALUES (1);
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
`;

async function withServer(
  dialect: 'mysql' | 'postgres',
  url: string,
  run: (manager: ConnectionManager, sessionId: string, executor: SqlBatchExecutor) => Promise<void>
) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-vc-'));
  const manager = new ConnectionManager();
  const u = new URL(url);
  try {
    await manager.saveProfile({
      id: `w2-vc-${dialect}`,
      name: `w2-vc-${dialect}`,
      dialect,
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: 'unwalldb_stress_tmp',
    } as any);
    const { sessionId } = await manager.connect(`w2-vc-${dialect}`);
    await run(manager, sessionId!, new SqlBatchExecutor(manager, new HistoryLogger({ logDirectory: tempDir })));
  } finally {
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

it('sends MySQL version comments to the server and drops plain ones', async () => {
  const sent: string[] = [];
  const manager = {
    getSessionFor: () => ({
      profile: { dialect: 'mysql' },
      adapter: { query: async (sql: string) => void sent.push(sql) },
    }),
  } as unknown as ConnectionManager;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-vc-'));
  try {
    const executor = new SqlBatchExecutor(manager, new HistoryLogger({ logDirectory: tempDir }));
    const res = await executor.executeSqlFile({ sessionId: 's', sqlContent: DUMP });
    expect(res.success).toBe(true);
    expect(sent).toContain('/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */');
    expect(sent.some((s) => s.startsWith('/*!50003 CREATE*/') && s.endsWith('END */'))).toBe(true);
    expect(sent.some((s) => s.includes('plain comment'))).toBe(false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

it.each([
  ['a column called delimiter', 'SELECT a,\n  delimiter FROM t;\nSELECT 2;', ['SELECT a,\n  delimiter FROM t', 'SELECT 2']],
  ['a column definition', 'CREATE TABLE t (\n  delimiter char(1));\nSELECT 2;', ['CREATE TABLE t (\n  delimiter char(1))', 'SELECT 2']],
  ['a comment before the directive', '-- note\nDELIMITER ;;\nSELECT 1; SELECT 2;;\n', ['SELECT 1; SELECT 2']],
])('reads DELIMITER only as a directive (%s)', async (_name, sql, expected) => {
  const statements: string[] = [];
  const splitter = createStreamingSqlSplitter((s) => void statements.push(s.replace(/^-- note\n/, '')));
  await splitter.feed(sql);
  await splitter.flush();
  expect(statements).toEqual(expected);
});

describe.skipIf(!process.env.UNWALLDB_TEST_MYSQL_URL)('mysqldump file on a real MySQL', () => {
  it('creates the trigger and runs the versioned SET lines', async () => {
    await withServer('mysql', process.env.UNWALLDB_TEST_MYSQL_URL!, async (manager, sessionId, executor) => {
      const res = await executor.executeSqlFile({ sessionId, sqlContent: DUMP });
      expect(res.errors).toEqual([]);
      const adapter = manager.getSession(sessionId)!.adapter;
      expect((await adapter.query('SELECT note FROM unwalldb_stress_tmp.w2_vc')).rows).toEqual([{ note: 'by;trigger' }]);
      await adapter.query('DROP TABLE unwalldb_stress_tmp.w2_vc');
    });
  });
});

describe.skipIf(!process.env.UNWALLDB_TEST_PG_URL)('errors skipped inside a PostgreSQL transaction', () => {
  it.each([
    ['the Use transaction option', true, (body: string) => body],
    ["the file's own BEGIN/COMMIT", false, (body: string) => `BEGIN;\n${body}\nCOMMIT;`],
    ['a file COMMIT under the option', true, (body: string) => `${body}\nCOMMIT;\nSELECT 1;`],
  ])('keeps the other statements committed (%s)', async (_name, useTransaction, wrap) => {
    await withServer('postgres', process.env.UNWALLDB_TEST_PG_URL!, async (manager, sessionId, executor) => {
      const adapter = manager.getSession(sessionId)!.adapter;
      await adapter.query('DROP TABLE IF EXISTS w2_sp');
      await adapter.query('CREATE TABLE w2_sp (id int)');
      const res = await executor.executeSqlFile({
        sessionId,
        useTransaction,
        continueOnError: true,
        // the script's own savepoint must survive ours
        sqlContent: wrap(`SELECT 1;
SAVEPOINT mine;
INSERT INTO w2_sp VALUES (1);
SELECT * FROM w2_no_such_table;
INSERT INTO w2_sp VALUES (2);
INSERT INTO w2_sp VALUES (99);
ROLLBACK TO SAVEPOINT mine;
INSERT INTO w2_sp VALUES (3);
SELECT * FROM w2_no_such_table;
INSERT INTO w2_sp VALUES (4);`),
      });
      expect(res.failedStatements).toBe(2);
      expect((await adapter.query('SELECT id FROM w2_sp ORDER BY id')).rows.map((r: any) => r.id)).toEqual([3, 4]);
      await adapter.query('DROP TABLE w2_sp');
    });
  });
});
