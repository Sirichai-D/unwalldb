/** Column Profiling: connection, database, table and column are lists to pick from, and a change below them follows */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({
  useConnection: () => ({
    profiles: [
      { id: 'p-dev', name: 'Dev', dialect: 'mysql' },
      { id: 'p-stage', name: 'Stage', dialect: 'postgres' },
    ],
    activeSessions: new Map([
      ['s-dev', { sessionId: 's-dev', profileId: 'p-dev' }],
      ['s-stage', { sessionId: 's-stage', profileId: 'p-stage' }],
    ]),
  }),
}));

import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

const databases: Record<string, string[]> = { 's-dev': ['shop', 'hr'], 's-stage': ['stage_a'] };
const tables: Record<string, string[]> = { 's-dev/shop': ['users', 'orders'], 's-dev/hr': ['staff'], 's-stage/stage_a': ['accounts'] };
const columns: Record<string, string[]> = {
  'shop.users': ['id', 'email'],
  'shop.orders': ['id', 'status'],
  'hr.staff': ['emp_no', 'name'],
  'stage_a.accounts': ['acc_id'],
};
let profileColumn: ReturnType<typeof vi.fn>;
const originalApi = (window as any).unwalldbApi;

beforeEach(() => {
  profileColumn = vi.fn(async () => ({ success: false, error: 'stop here' }));
  const api = window.unwalldbApi as any;
  (window as any).unwalldbApi = {
    ...api,
    connection: { ...api.connection, listDatabases: async (sid: string) => databases[sid] },
    table: { ...api.table, listObjects: async (sid: string, db: string) => (tables[`${sid}/${db}`] ?? []).map((name) => ({ name, kind: 'table' })) },
    designer: { ...api.designer, getTableSchema: async (_sid: string, db: string, t: string) => ({ columns: (columns[`${db}.${t}`] ?? []).map((name) => ({ name })) }) },
    phase6: { ...api.phase6, profileColumn },
  };
});
afterEach(() => {
  (window as any).unwalldbApi = originalApi;
});

const settle = () => act(async () => {});
const select = (id: string) => screen.getByTestId(id) as HTMLSelectElement;
const options = (id: string) => [...select(id).options].map((o) => o.value).filter(Boolean);
const pick = async (id: string, value: string) => {
  fireEvent.change(select(id), { target: { value } });
  await settle();
};
const profile = async () => {
  await act(async () => fireEvent.click(screen.getByTestId('btn-profile-column')));
  return profileColumn.mock.calls.at(-1)![0];
};

describe('Column Profiling pickers', () => {
  it('starts on the connection and database it was opened for, with tables and columns as lists', async () => {
    render(<SyncAndModelingModal isOpen sessionId="s-dev" database="shop" dialect="mysql" initialTab="profile" mode="profile" onClose={vi.fn()} />);
    await settle();
    await settle();
    expect((screen.getByLabelText('Connection') as HTMLSelectElement).value).toBe('s-dev');
    // no fixed "Database: shop (mysql)" header, which would be wrong after picking another
    expect(screen.queryByText(/Database: shop/)).toBeNull();
    expect(select('select-profile-db').value).toBe('shop');
    expect(options('select-profile-db')).toEqual(['shop', 'hr']);
    expect(select('input-profile-table').tagName).toBe('SELECT');
    expect(options('input-profile-table')).toEqual(['users', 'orders']);
    expect(options('input-profile-column')).toEqual(['id', 'email']);

    await pick('input-profile-table', 'orders');
    await settle();
    expect(options('input-profile-column')).toEqual(['id', 'status']);
    await pick('input-profile-column', 'status');
    expect(await profile()).toEqual(expect.objectContaining({ sessionId: 's-dev', database: 'shop', table: 'orders', column: 'status' }));
  });

  it('another database, then another connection, bring their own tables and columns', async () => {
    render(<SyncAndModelingModal isOpen sessionId="s-dev" database="shop" dialect="mysql" initialTab="profile" mode="profile" onClose={vi.fn()} />);
    await settle();
    await pick('select-profile-db', 'hr');
    await settle();
    expect(options('input-profile-table')).toEqual(['staff']);
    expect(select('input-profile-column').value).toBe('emp_no');
    expect(await profile()).toEqual(expect.objectContaining({ sessionId: 's-dev', database: 'hr', table: 'staff', column: 'emp_no' }));

    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 's-stage' } });
    await settle();
    await settle();
    expect(select('select-profile-db').value).toBe('stage_a');
    await settle();
    expect(options('input-profile-table')).toEqual(['accounts']);
    expect(select('input-profile-column').value).toBe('acc_id');
    expect(await profile()).toEqual(expect.objectContaining({ sessionId: 's-stage', database: 'stage_a', table: 'accounts', column: 'acc_id' }));
  });
});
