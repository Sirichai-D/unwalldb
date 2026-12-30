/** Data Sync compares and applies between two connections, and never applies a result to another target */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({
  useConnection: () => ({
    profiles: [
      { id: 'p-dev', name: 'Dev', dialect: 'mysql', environment: 'dev' },
      { id: 'p-stage', name: 'Stage', dialect: 'postgres', environment: 'staging' },
      { id: 'p-mongo', name: 'Docs', dialect: 'mongodb' },
    ],
    activeSessions: new Map([
      ['s-dev', { sessionId: 's-dev', profileId: 'p-dev' }],
      ['s-stage', { sessionId: 's-stage', profileId: 'p-stage' }],
      ['s-mongo', { sessionId: 's-mongo', profileId: 'p-mongo' }],
    ]),
  }),
}));

import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

const databases: Record<string, string[]> = { 's-dev': ['shop', 'shop_copy'], 's-stage': ['stage_a', 'stage_b'], 's-mongo': ['docs'] };
const tables: Record<string, string[]> = {
  's-dev/shop': ['users', 'orders'],
  's-dev/shop_copy': ['copies'],
  's-stage/stage_a': ['accounts'],
  's-mongo/docs': ['notes'],
};
const diff = {
  success: true, tableName: 'users', primaryKeys: ['id'], insertCount: 1, updateCount: 0, deleteCount: 0,
  identicalCount: 0, rowDiffs: [], syncSqlStatements: ['INSERT INTO users VALUES (1)'], executionTimeMs: 1,
};
let compareData: ReturnType<typeof vi.fn>;
let executeDataSync: ReturnType<typeof vi.fn>;
const originalApi = (window as any).unwalldbApi;

beforeEach(() => {
  compareData = vi.fn(async () => diff);
  executeDataSync = vi.fn(async () => ({ success: true, appliedStatements: 1, affectedRows: 1, errors: [], executionTimeMs: 1 }));
  const api = window.unwalldbApi as any;
  (window as any).unwalldbApi = {
    ...api,
    connection: { ...api.connection, listDatabases: async (sid: string) => databases[sid] },
    table: { ...api.table, listObjects: async (sid: string, db: string) => (tables[`${sid}/${db}`] ?? []).map((name) => ({ name, kind: 'table' })) },
    phase6: { compareData, executeDataSync },
  };
});
afterEach(() => {
  (window as any).unwalldbApi = originalApi;
});

const open = async () => {
  render(<SyncAndModelingModal isOpen sessionId="s-dev" database="shop" dialect="mysql" initialTab="data" mode="sync" onClose={vi.fn()} />);
  await act(async () => {});
};
const connection = (side: 'Source' | 'Target') => screen.getByLabelText(`${side} Connection`) as HTMLSelectElement;
const select = (id: string) => screen.getByTestId(id) as HTMLSelectElement;
const SOURCE_DB = 'select-data-source-db';
const TARGET_DB = 'select-data-target-db';
const TABLE = 'select-data-table';
const offered = (id: string) => [...select(id).options].map((o) => o.value).filter(Boolean);
const pick = (el: HTMLElement, value: string) => act(async () => void fireEvent.change(el, { target: { value } }));
const click = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const compare = () => screen.getByTestId('btn-compare-data');
const apply = () => screen.getByTestId('btn-exec-data-sync');

describe('Data Sync between two connections', () => {
  it('starts with the current connection on both sides', async () => {
    await open();
    expect([connection('Source').value, connection('Target').value]).toEqual(['s-dev', 's-dev']);
    await click('btn-compare-data');
    expect(compareData).toHaveBeenCalledWith({
      sourceSessionId: 's-dev', sourceDatabase: 'shop', targetSessionId: 's-dev', targetDatabase: 'shop', tableName: 'users',
    });
  });

  it('compares the two picked connections and applies to the target one', async () => {
    await open();
    await pick(connection('Target'), 's-stage');
    await pick(select(TARGET_DB), 'stage_b');
    await click('btn-compare-data');
    expect(compareData).toHaveBeenCalledWith({
      sourceSessionId: 's-dev', sourceDatabase: 'shop', targetSessionId: 's-stage', targetDatabase: 'stage_b', tableName: 'users',
    });
    await click('btn-exec-data-sync');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('stage_b.users of Stage (staging)');
    await click('confirm-dialog-ok');
    expect(executeDataSync).toHaveBeenCalledWith(expect.objectContaining({ targetSessionId: 's-stage', targetDatabase: 'stage_b' }));
  });

  it('loads databases and tables of the picked connection, and compares only once a database is chosen', async () => {
    await open();
    expect(offered(TABLE)).toEqual(['users', 'orders']);
    await pick(connection('Source'), 's-stage');
    expect(offered(SOURCE_DB)).toEqual(['stage_a', 'stage_b']);
    expect([select(SOURCE_DB).value, select(TABLE).value]).toEqual(['', '']);
    expect(compare()).toBeDisabled();
    // the other side keeps its own
    expect(offered(TARGET_DB)).toEqual(['shop', 'shop_copy']);
    expect(select(TARGET_DB).value).toBe('shop');

    await pick(select(SOURCE_DB), 'stage_a');
    expect([offered(TABLE), select(TABLE).value]).toEqual([['accounts'], 'accounts']);
    expect(compare()).toBeEnabled();
  });

  it('loads the tables of the picked source database', async () => {
    await open();
    await pick(select(SOURCE_DB), 'shop_copy');
    expect([offered(TABLE), select(TABLE).value]).toEqual([['copies'], 'copies']);
  });

  it.each([
    ['target connection', () => connection('Target'), 's-stage'],
    ['source connection', () => connection('Source'), 's-stage'],
    ['source database', () => select(SOURCE_DB), 'shop_copy'],
  ])('drops the compared result when the %s changes', async (_what, control, value) => {
    await open();
    await click('btn-compare-data');
    expect(apply()).toBeEnabled();
    await pick(control(), value);
    expect(apply()).toBeDisabled();
  });

  it('locks the choices while comparing', async () => {
    let finish!: (value: unknown) => void;
    compareData.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await open();
    const controls = () => [connection('Source'), connection('Target'), select(SOURCE_DB), select(TARGET_DB), select(TABLE)];
    await click('btn-compare-data');
    for (const control of controls()) expect(control).toBeDisabled();
    await act(async () => finish(diff));
    for (const control of controls()) expect(control).toBeEnabled();
  });

  it.each(['Source', 'Target'] as const)('does not compare with a MongoDB %s', async (side) => {
    await open();
    expect(screen.queryByTestId('data-sync-mongo-warning')).toBeNull();
    await pick(connection(side), 's-mongo');
    // its only database is chosen, so MongoDB is what blocks it
    expect(select(side === 'Source' ? SOURCE_DB : TARGET_DB).value).toBe('docs');
    expect(screen.getByTestId('data-sync-mongo-warning')).toHaveTextContent('MongoDB');
    expect(compare()).toBeDisabled();
    expect(apply()).toBeDisabled();
  });
});
