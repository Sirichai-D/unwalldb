// @vitest-environment node
/** D10: the sidebar's DDL on a real PostgreSQL. Creates and drops only `unwalldb_r4_*`. */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { quoteObjectName } from '../../src/shared/sql/object-name';

vi.setConfig({ testTimeout: 30_000 });
const url = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!url)('D10 rename and delete outside public (PostgreSQL)', () => {
  it('renames and drops, on a production profile with the confirmation', async () => {
    const u = new URL(url!);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d10-'));
    const manager = new ConnectionManager();
    const executor = new QueryExecutor(manager, new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' }));
    await manager.saveProfile({
      id: 'r4-d10-side',
      name: 'r4-d10-side',
      dialect: 'postgres',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: u.pathname.slice(1),
      environment: 'production',
    } as any);
    const { sessionId } = await manager.connect('r4-d10-side');
    const raw = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    const run = (sql: string) => executor.execute({ sessionId, sql, confirmedDangerous: true });
    const names = async () =>
      (await raw("SELECT schemaname || '/' || tablename AS n FROM pg_tables WHERE tablename LIKE 'unwalldb_r4_%' ORDER BY 1"))
        .rows.map((r: any) => r.n);
    try {
      await raw('DROP SCHEMA IF EXISTS unwalldb_r4_s CASCADE');
      await raw('CREATE SCHEMA unwalldb_r4_s');
      await raw('CREATE TABLE unwalldb_r4_s.unwalldb_r4_t (id int)');
      await raw('CREATE TABLE public."unwalldb_r4_a.b" (id int)');

      const from = quoteObjectName('postgres', 'unwalldb_r4_s.unwalldb_r4_t', 'unwalldb_r4_s');
      const to = quoteObjectName('postgres', 'unwalldb_r4_t2');
      expect((await run(`ALTER TABLE ${from} RENAME TO ${to};`)).success).toBe(true);
      expect(await names()).toEqual(['public/unwalldb_r4_a.b', 'unwalldb_r4_s/unwalldb_r4_t2']);

      const renamed = quoteObjectName('postgres', 'unwalldb_r4_s.unwalldb_r4_t2', 'unwalldb_r4_s');
      expect((await run(`DROP TABLE ${renamed};`)).success).toBe(true);
      expect((await run(`DROP TABLE ${quoteObjectName('postgres', 'unwalldb_r4_a.b', 'public')};`)).success).toBe(true);
      expect(await names()).toEqual([]);
    } finally {
      await raw('DROP SCHEMA IF EXISTS unwalldb_r4_s CASCADE');
      await raw('DROP TABLE IF EXISTS public."unwalldb_r4_a.b"');
      await manager.disconnectAll();
      await manager.deleteProfile('r4-d10-side');
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
