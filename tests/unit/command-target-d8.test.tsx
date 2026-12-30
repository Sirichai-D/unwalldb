/** D8: a command takes session and database from one place, the one touched last. */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let listObjects: ReturnType<typeof vi.spyOn>;
let disconnect: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Alpha', dialect: 'sqlite', filePath: 'a.db', database: 'adb' },
    { id: 'p2', name: 'Beta', dialect: 'sqlite', filePath: 'b.db', database: 'bdb' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockImplementation(
    async (id: string) => ({ sessionId: `s-${id}`, serverInfo: { dialect: 'sqlite' } }) as any
  );
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockImplementation(async (s: string) => [
    s === 's-p1' ? 'adb' : 'bdb',
  ]);
  disconnect = vi.spyOn(window.unwalldbApi.connection, 'disconnect').mockResolvedValue(undefined as any);
  listObjects = vi
    .spyOn(window.unwalldbApi.table, 'listObjects')
    .mockResolvedValue([{ name: 't1', kind: 'table' }] as any);
});
afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const dbl = (testId: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(testId)));
const TAB_B = 'table_s-p2_bdb_t1';
const lastQuery = () => {
  const panes = screen.getAllByTestId(/^query-tab-query-/);
  const pane = within(panes[panes.length - 1]);
  return [
    pane.getByTestId<HTMLSelectElement>('sql-session-select').value,
    pane.getByTestId<HTMLSelectElement>('sql-database-select').value,
  ];
};

/** Both connected, a table of Beta open, and Alpha's database clicked in the sidebar last */
async function setUp() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await dbl('sidebar-conn-p1');
  await dbl('sidebar-conn-p2');
  await dbl('sidebar-db-p1-adb');
  await dbl('sidebar-db-p2-bdb');
  await act(async () =>
    void fireEvent.doubleClick(within(screen.getByTestId('object-browser')).getByTestId('ob-row-t1'))
  );
}

describe('D8 one source for the command target', () => {
  it('New Query goes where the user clicked last: the sidebar, then the tab', async () => {
    await setUp();
    await click('sidebar-db-p1-adb');
    await click('toolbar-new-query-btn');
    expect(lastQuery()).toEqual(['s-p1', 'adb']);

    await click(`tab-item-${TAB_B}`);
    await click('toolbar-new-query-btn');
    expect(lastQuery()).toEqual(['s-p2', 'bdb']);
  });

  it.each([
    ['Import', ['toolbar-import-btn']],
    ['Dump', ['toolbar-sql-file-menu-btn', 'toolbar-menu-dump-sql']],
  ])('%s takes connection and database from the tab in use', async (_name, clicks) => {
    await setUp();
    await click('sidebar-db-p1-adb');
    await click(`tab-item-${TAB_B}`);
    listObjects.mockClear();
    for (const id of clicks) await click(id);
    await act(() => vi.dynamicImportSettled());

    expect(listObjects.mock.calls.map((c: any) => c.slice(0, 2))).toContainEqual(['s-p2', 'bdb']);
    expect(listObjects.mock.calls.map((c: any) => c.slice(0, 2))).not.toContainEqual(['s-p1', 'bdb']);
  });

  it('"+" opens on what was clicked in the sidebar', async () => {
    await setUp();
    await click('sidebar-db-p1-adb');
    await click('tab-add-button');

    expect(lastQuery()).toEqual(['s-p1', 'adb']);
  });

  it('Import starts on the table of the tab in use', async () => {
    await setUp();
    await click('toolbar-import-btn');
    await act(() => vi.dynamicImportSettled());

    expect(screen.getByRole('dialog')).toHaveTextContent(/t1/);
  });

  it('New Query never gives one connection the database of a disconnected one', async () => {
    await setUp();
    await click('sidebar-db-p1-adb');
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-disconnect');
    await click('sidebar-conn-p1');
    await click('toolbar-new-query-btn');

    expect(lastQuery()).toEqual(['s-p2', 'bdb']);
  });

  it('Open Table and Disconnect still act on what is selected in the sidebar', async () => {
    await setUp();
    await click('sidebar-table-adb-t1');
    await click(`tab-item-${TAB_B}`);
    await click('toolbar-table-menu-btn');
    await click('toolbar-menu-open-table');
    expect(screen.getByTestId('tab-item-table_s-p1_adb_t1')).toBeInTheDocument();

    await click(`tab-item-${TAB_B}`);
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-disconnect');
    expect(disconnect).toHaveBeenCalledWith('s-p1');
  });
});

describe('a profile selected before it was connected', () => {
  const start = () => act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
  const connectSelected = async () => {
    await click('sidebar-conn-p1');
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-connect');
  };

  it('can be disconnected, not connected again, from the toolbar; one whose connection failed can', async () => {
    let status: (event: any) => void = () => {};
    vi.spyOn(window.unwalldbApi.connection, 'onStatusChange').mockImplementation((cb: any) => {
      status = cb;
      return () => {};
    });
    await start();
    await connectSelected();
    await click('toolbar-connection-menu-btn');
    expect(screen.getByTestId('toolbar-menu-connect')).toBeDisabled();

    await act(async () => status({ sessionId: 's-p1', profileId: 'p1', status: 'ERROR', timestamp: 0 }));
    expect(screen.getByTestId('toolbar-menu-connect')).toBeEnabled();
    await act(async () => status({ sessionId: 's-p1', profileId: 'p1', status: 'CONNECTED', timestamp: 0 }));

    await click('toolbar-menu-disconnect');
    expect(disconnect).toHaveBeenCalledWith('s-p1');
  });

  it('takes the commands over from the tab of another connection, until that tab is used', async () => {
    await start();
    await dbl('sidebar-conn-p2');
    await dbl('sidebar-db-p2-bdb');
    await connectSelected();
    await click('toolbar-new-query-btn');
    expect(lastQuery()).toEqual(['s-p1', 'adb']);

    await click('tab-item-browser_s-p2_bdb');
    await click('toolbar-new-query-btn');
    expect(lastQuery()).toEqual(['s-p2', 'bdb']);
  });

  it('enables the commands that need a connection when no tab is open', async () => {
    await start();
    await connectSelected();
    expect(screen.getByTestId('toolbar-import-btn')).toBeEnabled();
  });
});
