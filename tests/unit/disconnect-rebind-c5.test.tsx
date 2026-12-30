/**
 * C5: Disconnect warns about unsaved work; connecting again rebinds the open tabs to the new session.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';
import { type as typeSql } from '../helpers/sql-editor';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let profile: any;
let sessions = 0;
let apply: ReturnType<typeof vi.spyOn>;
let disconnect: ReturnType<typeof vi.spyOn>;
let execute: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  sessions = 0;
  profile = { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: 'a.db', database: 'main' };
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockImplementation(async () => [{ ...profile }]);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockImplementation(
    async () => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: 'sqlite' } }) as any
  );
  disconnect = vi.spyOn(window.unwalldbApi.connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'alpha', kind: 'table' }] as any);
  vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
    rows: [{ id: 1, name: 'alpha-row' }],
    columns: [
      { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
      { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
    ],
    primaryKeys: ['id'],
    totalRowCount: 1,
    page: 1,
    limit: 100,
    executionTimeMs: 1,
  } as any);
  apply = vi
    .spyOn(window.unwalldbApi.table, 'applyTableChanges')
    .mockResolvedValue({ success: true, appliedCount: 1, statements: [] } as any);
  execute = vi.spyOn(window.unwalldbApi.query, 'execute');
  vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockImplementation(
    async () =>
      ({
        tableName: 'alpha',
        database: 'main',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
          { name: 'title', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      }) as any
  );
});
afterEach(() => vi.restoreAllMocks());

const TAB = 'table_s1_main_alpha';
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const grid = () => within(screen.getByTestId(`table-tab-${TAB}`));
const tableTabs = () => screen.queryAllByTestId(/^tab-item-table_/);

async function openTable() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
  await act(async () => void fireEvent.doubleClick(within(screen.getByTestId('object-browser')).getByTestId('ob-row-alpha')));
}
const stageDelete = async () => {
  await act(async () => void fireEvent.click(grid().getByTestId('data-cell-0-name')));
  await act(async () => void fireEvent.click(grid().getByTestId('grid-delete-row-btn')));
};
const sidebarMenu = async (item: string) => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
  await act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText(item)));
};
const confirmDialog = () => within(screen.getByTestId('confirm-dialog'));
const press = (name: string) =>
  act(async () => void fireEvent.click(confirmDialog().getByRole('button', { name })));
const reconnect = () => act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));

describe('C5 disconnect and reconnect', () => {
  it('warns, keeps the staged edit, and saves it on the new session', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Disconnect');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(/1 tab with unsaved changes/);
    await press('Disconnect');
    expect(disconnect).toHaveBeenCalledWith('s1');

    await reconnect();
    await act(async () => void fireEvent.keyDown(window, { key: 's', ctrlKey: true }));

    expect(apply.mock.calls[0][0]).toMatchObject({ sessionId: 's2', table: 'alpha' });
  });

  it('Cancel keeps the session, from the toolbar too', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Disconnect');
    await press('Cancel');
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-disconnect');
    await press('Cancel');

    expect(disconnect).not.toHaveBeenCalled();
  });

  it('does not ask when nothing is unsaved, and does not duplicate the tab when it is reopened', async () => {
    await openTable();
    await sidebarMenu('Disconnect');
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    await reconnect();

    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-db-p1-main')));
    await act(async () => void fireEvent.doubleClick(within(screen.getByTestId('object-browser')).getByTestId('ob-row-alpha')));
    expect(tableTabs()).toHaveLength(1);
  });

  it('runs a tab made with "+" on the new session', async () => {
    await openTable();
    await click('tab-add-button');
    typeSql('SELECT 42', screen.getByTestId('sql-code-editor'));
    await sidebarMenu('Disconnect');
    await press('Disconnect');
    await reconnect();
    execute.mockClear();
    await click('sql-run-btn');

    expect(execute.mock.calls[0][0]).toMatchObject({ sessionId: 's2', sql: 'SELECT 42' });
  });

  it('does not move unsaved edits to a profile that now points elsewhere', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Disconnect');
    await press('Disconnect');
    profile.filePath = 'b.db';
    await act(async () => void fireEvent.click(screen.getByTestId('sidebar-refresh-btn')));
    await reconnect();
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/now points elsewhere/);
    await act(async () => void fireEvent.keyDown(window, { key: 's', ctrlKey: true }));

    expect(apply.mock.calls.every((c: any) => c[0].sessionId === 's1')).toBe(true);
  });

  it.each([
    ['query', 'sql-run-btn', 'execute'],
    ['Explain', 'sql-explain-btn', 'explain'],
  ] as const)('warns while a %s is running', async (_what, button, method) => {
    vi.spyOn(window.unwalldbApi.query, method).mockImplementation(() => new Promise(() => {}) as any);
    await openTable();
    await click('tab-add-button');
    typeSql('SELECT 1', screen.getByTestId('sql-code-editor'));
    await click(button);
    await sidebarMenu('Disconnect');

    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(/1 tab with a running query/);
  });

  it('keeps a designer draft, and applies it on the new session', async () => {
    const applyDiff = vi
      .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
      .mockResolvedValue({ success: true, executedCount: 1 } as any);
    await openTable();
    await click('tab-item-browser_s1_main');
    await click('ob-row-alpha');
    await click('ob-design-btn');
    await act(() => vi.dynamicImportSettled());
    const column = () => screen.getByTestId<HTMLInputElement>('col-name-1');
    await screen.findByTestId('col-name-1');
    await act(async () => void fireEvent.change(column(), { target: { value: 'headline' } }));
    await sidebarMenu('Disconnect');
    await press('Disconnect');
    await reconnect();

    await click('tab-item-designer_s1_main_alpha');
    expect(column().value).toBe('headline');
    await click('designer-save-btn');
    expect(applyDiff.mock.calls[0][0]).toBe('s2');
  });

  it('gives a tab that had no connection the one it picks, and keeps it after reconnect', async () => {
    await act(async () => {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>
      );
    });
    await click('tab-add-button');
    typeSql('SELECT 7', screen.getByTestId('sql-code-editor'));
    await reconnect();
    await sidebarMenu('Disconnect');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(/1 tab with unsaved changes/);
    await press('Disconnect');
    await reconnect();
    execute.mockClear();
    await click('sql-run-btn');

    expect(execute.mock.calls[0][0]).toMatchObject({ sessionId: 's2', sql: 'SELECT 7' });
  });

  it('takes the new name and environment of the profile along', async () => {
    await openTable();
    await sidebarMenu('Disconnect');
    Object.assign(profile, { name: 'Renamed', environment: 'production' });
    await click('sidebar-refresh-btn');
    await reconnect();

    expect(screen.getByTestId(`tab-item-${TAB}`).getAttribute('title')).toBe('alpha (prod)');
  });

  it('says why a tab stayed behind when the toolbar connected', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Disconnect');
    await press('Disconnect');
    profile.filePath = 'b.db';
    await click('sidebar-refresh-btn');
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-connect');

    expect(screen.getByTestId('status-bar')).toHaveTextContent(/now points elsewhere/);
    expect(screen.getByTestId('status-connection-state')).toHaveTextContent('Disconnected');
  });

  it('warns when a disconnected connection with unsaved tabs is deleted', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Disconnect');
    await press('Disconnect');
    await sidebarMenu('Delete Connection');

    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(/1 tab with unsaved changes/);
  });

  it('says the same when the connection is deleted', async () => {
    await openTable();
    await stageDelete();
    await sidebarMenu('Delete Connection');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(/1 tab with unsaved changes/);
  });
});
