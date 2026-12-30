/**
 * D10 (sidebar): rename / delete quote schema and table separately; Delete on production is confirmed once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

let execute: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p', name: 'Live PG', dialect: 'postgres', host: 'h', database: 'shop', environment: 'production' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
    sessionId: 's1',
    serverInfo: { dialect: 'postgres' },
  } as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['shop']);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
    { name: 'a.b', kind: 'table', schema: 'public' },
    { name: 'sales.orders', kind: 'table', schema: 'sales' },
  ] as any);
  execute = vi
    .spyOn(window.unwalldbApi.query, 'execute')
    .mockResolvedValue({ queryId: 'q', success: true, totalExecutionTimeMs: 1, results: [] } as any);
});
afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));

async function menuOn(name: string, item: string) {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p')));
  if (!screen.queryByTestId(`sidebar-table-shop-${name}`)) {
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-db-p-shop')));
  }
  if (!screen.queryByTestId(`sidebar-table-shop-${name}`)) await click('sidebar-schema-shop-tables-sales');
  await act(async () => void fireEvent.contextMenu(screen.getByTestId(`sidebar-table-shop-${name}`)));
  await click(item);
}
const sent = () => execute.mock.calls.map((c: any) => c[0]).filter((o: any) => /^(ALTER|DROP)/.test(o.sql));

describe('D10 sidebar rename and delete', () => {
  it('renames a table of another schema by its bare name', async () => {
    await menuOn('sales.orders', 'ctx-tbl-rename');
    const input = screen.getByTestId<HTMLInputElement>('input-rename-object');
    expect(input.value).toBe('orders');
    fireEvent.change(input, { target: { value: 'orders2' } });
    await click('btn-confirm-rename-object');

    expect(sent().map((o: any) => o.sql)).toEqual(['ALTER TABLE "sales"."orders" RENAME TO "orders2";']);
  });

  it('drops a table of another schema once, with the confirmation the server asks for', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    await menuOn('sales.orders', 'ctx-tbl-delete');
    expect(screen.getByTestId('delete-object-dialog')).toHaveTextContent(/Live PG.*production/i);
    await click('btn-confirm-delete-object');

    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ sql: 'DROP TABLE "sales"."orders";', confirmedDangerous: true });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('keeps a dot that is part of a public table name', async () => {
    await menuOn('a.b', 'ctx-tbl-delete');
    await click('btn-confirm-delete-object');

    expect(sent()[0].sql).toBe('DROP TABLE "public"."a.b";');
  });
});
