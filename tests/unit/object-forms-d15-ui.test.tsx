/** D15: the New forms take a PostgreSQL schema, and a view "Or replace" asks on production. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

let api: any;
function mock(environment: string) {
  api = window.unwalldbApi.objects;
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Shop', dialect: 'postgres', database: 'shop', environment },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
    sessionId: 's1',
    serverInfo: { dialect: 'postgres', currentDatabase: 'shop' },
  } as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['shop']);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
    { name: 'sales.orders', kind: 'table', schema: 'sales' },
  ] as any);
  const real = window.unwalldbApi.query.execute;
  vi.spyOn(window.unwalldbApi.query, 'execute').mockImplementation(async (req: any) =>
    String(req.sql).includes('pg_namespace')
      ? ({ success: true, results: [{ rows: [{ name: 'empty' }, { name: 'public' }, { name: 'sales' }, { name: 'a.b' }] }] } as any)
      : real(req)
  );
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const click = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const dbl = (id: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(id)));
const change = (id: string, value: string) =>
  act(async () => void fireEvent.change(screen.getByTestId(id), { target: { value } }));
const picker = () => screen.getByTestId<HTMLSelectElement>('obj-schema-select');

async function openForms(environment: string, before: () => Promise<void> = async () => {}) {
  mock(environment);
  await act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
  await dbl('sidebar-conn-p1');
  await dbl('sidebar-db-p1-shop');
  await before();
  await click('toolbar-objects-btn');
  await act(() => vi.dynamicImportSettled());
}

describe('D15 schema picker', () => {
  it('lists every schema, starts on public and applies to names without one', async () => {
    await openForms('development');
    expect(Array.from(picker().options, (o) => o.value)).toEqual(['empty', 'public', 'sales']);
    expect(picker().value).toBe('public');
    await change('obj-schema-select', 'empty');
    const view = vi.spyOn(api, 'applyView');
    const drop = vi.spyOn(api, 'dropObject');
    await change('obj-view-name-input', 'v');
    await change('obj-view-sql-input', 'SELECT 1');
    await click('obj-view-apply-btn');
    expect(view).toHaveBeenLastCalledWith('s1', expect.objectContaining({ name: 'empty.v' }));
    await click('obj-view-drop-btn');
    await click('confirm-dialog-ok');
    expect(drop).toHaveBeenLastCalledWith('s1', 'view', 'empty.v', 'shop');

    // a typed schema wins over the picker
    await change('obj-view-name-input', 'sales.v');
    await click('obj-view-apply-btn');
    expect(view).toHaveBeenLastCalledWith('s1', expect.objectContaining({ name: 'sales.v' }));

    const routine = vi.spyOn(api, 'applyRoutine');
    const run = vi.spyOn(api, 'executeRoutine');
    await click('obj-tab-routines');
    await change('obj-routine-name-input', 'f');
    await click('obj-routine-apply-btn');
    expect(routine).toHaveBeenLastCalledWith('s1', expect.objectContaining({ name: 'empty.f' }));
    await click('obj-routine-execute-btn');
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'empty.f' }));

    const trigger = vi.spyOn(api, 'applyTrigger');
    await click('obj-tab-triggers');
    await change('obj-trigger-name-input', 'tr');
    await change('obj-trigger-table-input', 't');
    await click('obj-trigger-apply-btn');
    expect(trigger).toHaveBeenLastCalledWith('s1', expect.objectContaining({ name: 'tr', tableName: 'empty.t' }));
  });

  it('suggests a public table in full, so the picked schema cannot take it over', async () => {
    mock('development');
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
      { name: 'orders', kind: 'table', schema: 'public' },
    ] as any);
    await act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
    await dbl('sidebar-conn-p1');
    await dbl('sidebar-db-p1-shop');
    await click('toolbar-objects-btn');
    await act(() => vi.dynamicImportSettled());

    const suggested = Array.from(document.querySelectorAll('#obj-tables-datalist option'), (o) => o.getAttribute('value'));
    expect(suggested).toEqual(['public.orders']);
  });

  it('starts on the schema of the sidebar node in use', async () => {
    await openForms('development', async () => {
      await click('sidebar-schema-shop-tables-sales');
    });
    expect(picker().value).toBe('sales');
  });
});

describe('D15 view "Or replace" on production', () => {
  it('asks first, and not when the box is off', async () => {
    await openForms('production');
    const view = vi.spyOn(api, 'applyView');
    await change('obj-view-name-input', 'v');
    await change('obj-view-sql-input', 'SELECT 1');
    await click('obj-view-apply-btn');
    expect(view).not.toHaveBeenCalled();
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('public.v');
    await click('confirm-dialog-ok');
    expect(view).toHaveBeenCalledTimes(1);

    await click('obj-view-replace-checkbox');
    await click('obj-view-apply-btn');
    expect(view).toHaveBeenCalledTimes(2);
  });
});
