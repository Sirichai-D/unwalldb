/**
 * F5: after a table is renamed, its data and Design tabs go by the new name. They are not remounted,
 * and the old name is free again for a tab of its own.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';

// jsdom has no layout; the virtualizer needs a height to render rows
beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let apply: ReturnType<typeof vi.spyOn>;

const BROWSER = 'browser_s1_main';
const TABLE = 'table_s1_main_alpha';
const DESIGN = 'designer_s1_main_alpha';
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const tabs = () => screen.queryAllByTestId(/^tab-item-(table|designer)_/);
const tabNames = () => tabs().map((t) => t.textContent);
const isFront = (testId: string) => !screen.getByTestId(testId).hasAttribute('inert');

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
  vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockImplementation(
    async (_s, _d, table) =>
      ({
        database: 'main',
        tableName: table,
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'title', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      }) as any
  );
  apply = vi
    .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
    .mockResolvedValue({ success: true, executedCount: 1 } as any);
});
afterEach(() => vi.restoreAllMocks());

async function openApp(profile: object) {
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([{ id: 'p1', name: 'Local', ...profile }] as any);
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
}

describe('Renamed from the designer', () => {
  beforeEach(async () => {
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
      { name: 'alpha', kind: 'table' },
      { name: 'gamma', kind: 'table' },
    ] as any);
    await openApp({ dialect: 'sqlite', filePath: ':memory:', database: 'main' });
    await openObjectsPage('p1', 'main');
  });

  const open = async (table: string) => {
    await click(`tab-item-${BROWSER}`);
    await act(async () => void fireEvent.doubleClick(screen.getByTestId(`ob-row-${table}`)));
  };
  const design = async () => {
    await click(`tab-item-${BROWSER}`);
    await click('ob-row-alpha');
    await click('ob-design-btn');
    await act(() => vi.dynamicImportSettled());
    await screen.findAllByTestId('col-name-1');
  };
  const inDesign = () => within(screen.getByTestId(`designer-tab-${DESIGN}`));
  const inStructure = () => within(screen.getByTestId('grid-structure-panel'));
  const renameIn = async (panel: ReturnType<typeof within>) => {
    await act(async () => void fireEvent.change(panel.getByTestId('designer-table-name'), { target: { value: 'gamma' } }));
    await act(async () => void fireEvent.click(panel.getByTestId('designer-save-btn')));
  };
  const structure = async () => {
    await open('alpha');
    await click('grid-subview-structure');
    await screen.findAllByTestId('col-name-1');
  };

  it('opens the new name in the same tab, and the old name in another', async () => {
    await structure();
    await renameIn(inStructure());
    await open('gamma');
    expect(tabNames()).toEqual(['gamma']);

    await open('alpha');
    expect(tabNames()).toEqual(['gamma', 'alpha']);
    expect(isFront(`table-tab-${TABLE}`)).toBe(false);
  });

  it.each([
    ['clean', false],
    ['with edits', true],
  ])('takes the Design tab along, %s', async (_label, edited) => {
    await design();
    if (edited) {
      await act(async () => void fireEvent.change(inDesign().getByTestId('col-name-1'), { target: { value: 'headline' } }));
    }
    await structure();
    await renameIn(inStructure());
    await click(`tab-item-${DESIGN}`);
    expect(screen.getByTestId(`tab-item-${DESIGN}`)).toHaveTextContent('Design: gamma');
    expect((inDesign().getByTestId('designer-table-name') as HTMLInputElement).value).toBe('gamma');
    expect((inDesign().getByTestId('col-name-1') as HTMLInputElement).value).toBe(edited ? 'headline' : 'title');

    // what it applies next goes to the new name
    await act(async () => void fireEvent.click(inDesign().getByTestId('add-column-btn')));
    await act(async () => void fireEvent.click(inDesign().getByTestId('designer-save-btn')));
    const sql = (apply.mock.calls.at(-1) as any)[1].join('\n');
    expect(sql).toContain('"gamma"');
    expect(sql).not.toContain('"alpha"');
  });

  it('renamed in the Design tab takes the data tab along', async () => {
    await open('alpha');
    await design();
    await renameIn(inDesign());
    expect(tabNames()).toEqual(['gamma', 'Design: gamma']);
    await open('gamma');
    expect(tabs()).toHaveLength(2);
  });
});

describe('Renamed from the sidebar', () => {
  const profile = { dialect: 'postgres', host: 'h', database: 'shop' };
  const menu = async (name: string, item: string) => {
    await act(async () => void fireEvent.contextMenu(screen.getByTestId(`sidebar-table-shop-${name}`)));
    await click(item);
  };

  it.each([
    ['a table of another schema', 'sales.orders', 'sales.renamed'],
    ['a public table with a dot in its name', 'a.b', 'renamed'],
  ])('takes the tabs along: %s', async (_label, name, to) => {
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
      sessionId: 's1',
      serverInfo: { dialect: 'postgres' },
    } as any);
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['shop']);
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
      { name: 'a.b', kind: 'table', schema: 'public' },
      { name: 'sales.orders', kind: 'table', schema: 'sales' },
    ] as any);
    vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({ success: true, results: [] } as any);
    await openApp(profile);
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    if (!screen.queryByTestId('sidebar-table-shop-a.b')) {
      await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-db-p1-shop')));
    }
    if (!screen.queryByTestId(`sidebar-table-shop-${name}`)) await click('sidebar-schema-shop-tables-sales');
    await act(async () => void fireEvent.doubleClick(screen.getByTestId(`sidebar-table-shop-${name}`)));
    await menu(name, 'ctx-tbl-design');

    await menu(name, 'ctx-tbl-rename');
    fireEvent.change(screen.getByTestId('input-rename-object'), { target: { value: 'renamed' } });
    await click('btn-confirm-rename-object');

    expect(tabNames()).toEqual([to, `Design: ${to}`]);
  });
});
