// @vitest-environment node
/**
 * F3: a MySQL CALL that SELECTs more than once returns every result set, not just the first.
 * Needs a throwaway server in UNWALLDB_TEST_MYSQL_URL; creates and drops the procedure
 * `unwalldb_r5_two_sets` in unwalldb_stress_tmp.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { QueryExecutor } from '../../src/main/services/query/query-executor';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const URL_ = process.env.UNWALLDB_TEST_MYSQL_URL;
const DB = 'unwalldb_stress_tmp';
const P = 'unwalldb_r5_two_sets';

describe.skipIf(!URL_)('MySQL CALL with several result sets', () => {
  let manager: ConnectionManager;
  let logger: HistoryLogger;
  let tempDir: string;
  let sessionId: string;
  const run = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-f3-'));
    manager = new ConnectionManager();
    logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    const u = new URL(URL_!);
    await manager.saveProfile({
      id: 'r5-f3',
      name: 'r5-f3',
      dialect: 'mysql',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: DB,
    });
    sessionId = (await manager.connect('r5-f3')).sessionId;
    await run(`DROP PROCEDURE IF EXISTS ${DB}.${P}`);
    await run(`CREATE PROCEDURE ${DB}.${P}() BEGIN SELECT 'one' AS a; SELECT 'x' AS b, 'y' AS c UNION ALL SELECT 'z', 'w'; END`);
  });

  afterAll(async () => {
    await run(`DROP PROCEDURE IF EXISTS ${DB}.${P}`).catch(() => undefined);
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns one result per result set, all under the same statement', async () => {
    const res = await new QueryExecutor(manager, logger).execute({
      sessionId,
      database: DB,
      sql: `CALL ${P}(); SELECT 'three' AS d;`,
    });
    expect(res.error).toBeUndefined();
    expect(res.results.map((r) => [r.statementIndex, r.columns.map((c) => c.name), r.rows])).toEqual([
      [0, ['a'], [{ a: 'one' }]],
      [0, ['b', 'c'], [{ b: 'x', c: 'y' }, { b: 'z', c: 'w' }]],
      [1, ['d'], [{ d: 'three' }]],
    ]);
  });
});
