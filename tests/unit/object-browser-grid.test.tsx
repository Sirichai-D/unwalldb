/** Objects page: the tables of one database as an icon grid, opened from the sidebar's Tables folder */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectBrowser } from '../../src/renderer/components/shell/ObjectBrowser';
import { ConnectionSidebar } from '../../src/renderer/components/shell/ConnectionSidebar';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';

const onOpenObject = vi.fn();
const onDesignObject = vi.fn();
const items = () => screen.queryAllByTestId(/^ob-row-/).map((el) => el.textContent);
const item = (name: string) => screen.getByTestId(`ob-row-${name}`);
const search = (value: string) => fireEvent.change(screen.getByTestId('object-browser-search'), { target: { value } });
const objects = (list: object[]) => {
  (window.unwalldbApi.table as any).listObjects = vi.fn().mockResolvedValue(list);
};

async function page(dialect: 'mysql' | 'postgres' | 'mongodb', list: object[]) {
  objects(list);
  await act(async () => {
    render(
      <ObjectBrowser
        sessionId="s1"
        database="shop"
        dialect={dialect}
        onOpenObject={onOpenObject}
        onDesignObject={onDesignObject}
        onNewTable={vi.fn()}
        onImportObject={vi.fn()}
        onExportObject={vi.fn()}
      />
    );
  });
}
const table = (name: string, schema = 'shop') => ({ name, kind: 'table', schema });

describe('Objects page', () => {
  it('shows only tables, by name, each with an icon and no hover popup', async () => {
    await page('mysql', [
      table('orders'),
      table('accounts'),
      ...['view', 'routine', 'trigger', 'event'].map((kind) => ({ name: `a_${kind}`, kind, schema: 'shop' })),
    ]);
    expect(items()).toEqual(['accounts', 'orders']);
    expect(item('orders')).not.toHaveAttribute('title');
    expect(item('orders').firstElementChild?.tagName).toBe('svg');
    expect(document.querySelector('.object-browser table, .object-browser aside')).toBeNull();
  });

  // jsdom does no layout: this only checks that the rule is there
  it('nudges the icon of the table under the mouse', () => {
    const css = readFileSync(resolve('src/renderer/components/shell/ObjectBrowser.css'), 'utf8');
    expect(css).toMatch(/\.ob-item:hover svg \{[^}]*transform:/);
  });

  it('shows the collections of a MongoDB database', async () => {
    await page('mongodb', [{ name: 'logs', kind: 'collection' }, { name: 'recent', kind: 'view' }]);
    expect(items()).toEqual(['logs']);
    search('nothing');
    expect(screen.getByText('No collections found in "shop".')).toBeInTheDocument();
  });

  it('keeps tables of the same name in two PostgreSQL schemas apart', async () => {
    await page('postgres', [table('users', 'public'), table('hr.users', 'hr'), { name: 'util.fn', kind: 'routine', schema: 'util' }]);
    expect(items()).toEqual(['hr.users', 'users']);
    fireEvent.click(item('hr.users'));
    expect(item('hr.users')).toHaveAttribute('aria-pressed', 'true');
    expect(item('users')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByTestId('ob-open-btn'));
    expect(onOpenObject).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'hr.users' }));
    // a schema without tables is not offered
    const offered = [...screen.getByTestId<HTMLSelectElement>('object-browser-schema-filter').options].map((o) => o.value);
    expect(offered).toEqual(['ALL', 'public', 'hr']);
  });

  it('searches names, not the kind or the MySQL database name', async () => {
    await page('mysql', [table('orders'), table('shop_hours')]);
    search('SHOP');
    expect(items()).toEqual(['shop_hours']);
    search('table');
    expect(items()).toEqual([]);
  });

  it.each(['search', 'schema'])('a selected table hidden by the %s filter is not acted on', async (filter) => {
    await page('postgres', [table('users', 'public'), table('hr.users', 'hr')]);
    const disabled = () => ['open', 'design', 'export'].map((b) => screen.getByTestId<HTMLButtonElement>(`ob-${b}-btn`).disabled);
    const set = (on: boolean) =>
      filter === 'search'
        ? search(on ? 'hr' : '')
        : fireEvent.change(screen.getByTestId('object-browser-schema-filter'), { target: { value: on ? 'hr' : 'ALL' } });
    fireEvent.click(item('users'));
    expect(disabled()).toEqual([false, false, false]);
    set(true);
    expect(disabled()).toEqual([true, true, true]);
    set(false);
    expect(disabled()).toEqual([false, false, false]);
  });

  it('turns the mouse wheel into sideways scrolling, as the list only scrolls sideways', async () => {
    await page('mysql', [table('a'), table('b')]);
    const grid = screen.getByTestId('object-browser-grid');
    fireEvent.wheel(grid, { deltaY: 120 });
    expect(grid.scrollLeft).toBe(120);
  });

  // jsdom does no layout: this only checks that the rules are there
  it('fills each column top to bottom, then starts the next one on the right and scrolls sideways', () => {
    const css = readFileSync(resolve('src/renderer/components/shell/ObjectBrowser.css'), 'utf8');
    const rule = css.match(/\.ob-grid \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/display: grid/);
    expect(rule).toMatch(/grid-auto-flow: column/);
    expect(rule).toMatch(/grid-template-rows: repeat\(auto-fill, /);
    expect(rule).toMatch(/overflow-x: auto/);
  });
});

describe('Sidebar: the Tables folder', () => {
  const onOpenObjectBrowser = vi.fn();
  const folder = (key = 'tables') => screen.getByTestId(`sidebar-folder-shop-${key}`);
  const chevron = () => folder().querySelector('.cs-chevron-btn')!;
  const listed = () => Boolean(screen.queryByTestId('sidebar-table-shop-orders'));

  beforeEach(async () => {
    onOpenObjectBrowser.mockClear();
    const { connection } = window.unwalldbApi;
    vi.spyOn(connection, 'listProfiles').mockResolvedValue([
      { id: 'p1', name: 'Alpha', dialect: 'mysql', host: 'h', port: 1, username: 'u' },
    ] as any);
    vi.spyOn(connection, 'connect').mockResolvedValue({ sessionId: 's1', serverInfo: { dialect: 'mysql' } } as any);
    vi.spyOn(connection, 'listDatabases').mockResolvedValue(['shop']);
    objects([table('orders'), { name: 'v_orders', kind: 'view', schema: 'shop' }]);
    await act(async () => {
      render(
        <ConnectionProvider>
          <WorkspaceProvider>
            <ConnectionSidebar onOpenObjectBrowser={onOpenObjectBrowser} {...({} as any)} />
          </WorkspaceProvider>
        </ConnectionProvider>
      );
    });
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    if (!screen.queryByTestId('sidebar-folder-shop-tables')) {
      await act(async () => void fireEvent.click(screen.getByLabelText('Expand database')));
    }
    if (listed()) fireEvent.click(chevron());
    onOpenObjectBrowser.mockClear();
  });

  it('a click opens the page and the folder, and never closes the folder', () => {
    expect(listed()).toBe(false);
    fireEvent.click(folder());
    expect(onOpenObjectBrowser.mock.calls).toEqual([
      [expect.objectContaining({ profileId: 'p1', sessionId: 's1', database: 'shop', dialect: 'mysql' })],
    ]);
    expect(listed()).toBe(true);
    fireEvent.click(folder());
    expect(onOpenObjectBrowser).toHaveBeenCalledTimes(2);
    expect(listed()).toBe(true);
  });

  it('the arrow opens and closes the folder without the page', () => {
    fireEvent.click(chevron());
    expect(listed()).toBe(true);
    fireEvent.click(chevron());
    expect(listed()).toBe(false);
    expect(onOpenObjectBrowser).not.toHaveBeenCalled();
  });

  it('the keyboard and the other folders do not open the page', () => {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight']) fireEvent.keyDown(folder(), { key });
    expect(listed()).toBe(true);
    const view = () => screen.queryByTestId('sidebar-table-shop-v_orders');
    fireEvent.click(folder('views'));
    expect(view()).not.toBeNull();
    fireEvent.click(folder('views'));
    expect(view()).toBeNull();
    expect(onOpenObjectBrowser).not.toHaveBeenCalled();
  });
});
