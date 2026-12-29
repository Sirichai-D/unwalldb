// @vitest-environment node
/** 2.3: cancelling a grid load stops at the statement it is on, and starts no other. */
import { describe, it, expect } from 'vitest';
import { TableManager } from '../../src/main/services/table/table-manager';

type Answer = { rows: any[] };

/** A PostgreSQL adapter whose statements wait until the test answers them */
function setup() {
  const started: { sql: string; queryId?: string; answer: (a: Answer) => void; fail: (e: Error) => void }[] = [];
  const cancelled: string[] = [];
  const start = (sql: string, queryId?: string) =>
    new Promise<Answer>((answer, fail) => void started.push({ sql, queryId, answer, fail }));
  const adapter = {
    query: (sql: string) => start(sql),
    queryWithCancelToken: (sql: string, _params: any[], queryId: string) => start(sql, queryId),
    cancelQuery: async (queryId: string) => {
      cancelled.push(queryId);
      started.find((s) => s.queryId === queryId)?.fail(new Error('canceling statement due to user request'));
      return true;
    },
  };
  const session = { adapter, profile: { dialect: 'postgres' } };
  const manager = new TableManager({ getSessionFor: () => session, getSession: () => session } as any, { append: () => {} } as any);
  manager.getTableColumns = async () => ({ columns: [], primaryKeys: [] }) as any;
  const running = async (pattern: RegExp) => {
    for (let i = 0; i < 50; i++) {
      const last = started.at(-1);
      if (last && pattern.test(last.sql)) return last;
      await new Promise((r) => setImmediate(r));
    }
    throw new Error(`${pattern} did not start; got ${started.map((s) => s.sql).join(' | ')}`);
  };
  return { manager, started, cancelled, running };
}
const page = { sessionId: 's', database: 'd', table: 't' };

describe('TableManager.cancelLoad', () => {
  it('during the count: the count is stopped and the rows are never asked for', async () => {
    const { manager, started, cancelled, running } = setup();
    const load = manager.queryTableData({ ...page, exactCount: true, queryId: 'q' });
    const count = await running(/COUNT/);
    expect(manager.cancelLoad('q')).toBe(true);

    await expect(load).rejects.toThrow('Cancelled by user');
    expect(cancelled).toEqual([count.queryId]);
    expect(started).toHaveLength(1);
  });

  it('during the estimate: no full count starts instead', async () => {
    const { manager, started, running } = setup();
    const load = manager.queryTableData({ ...page, queryId: 'q' });
    await running(/reltuples/);
    manager.cancelLoad('q');

    await expect(load).rejects.toThrow('Cancelled by user');
    expect(started).toHaveLength(1);
  });

  it('while the rows are read, and when the server answers a cancelled statement normally', async () => {
    const { manager, running } = setup();
    const load = manager.queryTableData({ ...page, queryId: 'q' });
    (await running(/reltuples/)).answer({ rows: [{ total: 5 }] });
    const rows = await running(/SELECT \*/);
    rows.answer({ rows: [{ id: 1 }] });
    manager.cancelLoad('q');

    await expect(load).rejects.toThrow('Cancelled by user');
  });

  it('knows only loads that are running', async () => {
    const { manager, running } = setup();
    const load = manager.queryTableData({ ...page, queryId: 'q' });
    (await running(/reltuples/)).answer({ rows: [{ total: 5 }] });
    (await running(/SELECT \*/)).answer({ rows: [{ id: 1 }] });
    expect((await load).rows).toEqual([{ id: 1 }]);

    expect(manager.cancelLoad('q')).toBe(false);
    expect(manager.cancelLoad('other')).toBe(false);
  });

  it('a load without a queryId runs as before', async () => {
    const { manager, started, running } = setup();
    const load = manager.queryTableData(page);
    (await running(/reltuples/)).answer({ rows: [{ total: 5 }] });
    (await running(/SELECT \*/)).answer({ rows: [] });
    await load;
    expect(started.map((s) => s.queryId)).toEqual([undefined, undefined]);
  });
});
