/** Disconnect, and deleting the connection, say which SQL tabs have a transaction that would be rolled back */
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

let disconnect: ReturnType<typeof vi.spyOn>;
let openTransactions: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.localStorage.clear();
  const { connection, table } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'mysql', host: 'h', port: 3306, database: 'main' },
  ] as any);
  vi.spyOn(connection, 'connect').mockResolvedValue({ sessionId: 's1', serverInfo: { dialect: 'mysql' } } as any);
  disconnect = vi.spyOn(connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(table, 'listObjects').mockResolvedValue([] as any);
  openTransactions = vi.fn(async () => ({ editorIds: [] as string[], shared: false }));
  (connection as any).openTransactions = openTransactions;
});
afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const queryTabs = () => screen.queryAllByTestId(/^tab-item-query/).map((el) => el.getAttribute('data-testid')!.slice('tab-item-'.length));
const sidebarMenu = async (item: string) => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
  await act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText(item)));
};
const dialog = () => screen.getByTestId('confirm-dialog');
const press = (name: string) => act(async () => void fireEvent.click(within(dialog()).getByRole('button', { name })));

async function start(tabs = 1) {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
  for (let i = 0; i < tabs; i++) {
    await new Promise((r) => setTimeout(r, 2)); // ids carry the time
    await click('toolbar-new-query-btn');
  }
}

describe('Disconnect with an open transaction', () => {
  it('names the tab; Cancel keeps the connection, Disconnect anyway ends it', async () => {
    await start();
    openTransactions.mockResolvedValue({ editorIds: queryTabs(), shared: false });
    await sidebarMenu('Disconnect');
    expect(openTransactions).toHaveBeenCalledWith('s1');
    expect(dialog()).toHaveTextContent('"Query @ main" has an open transaction. Disconnecting will roll it back.');
    expect(dialog()).not.toHaveTextContent('unsaved');
    await press('Cancel');
    expect(disconnect).not.toHaveBeenCalled();
    await sidebarMenu('Disconnect');
    await press('Disconnect anyway');
    expect(disconnect).toHaveBeenCalledWith('s1');
  });

  it('names several tabs, and says it with the unsaved work', async () => {
    await start(2);
    const ids = queryTabs();
    expect(ids).toHaveLength(2);
    await act(async () => typeSql('SELECT 1', screen.getByTestId(`query-tab-${ids[1]}`)));
    openTransactions.mockResolvedValue({ editorIds: ids, shared: false });
    await sidebarMenu('Disconnect');
    expect(dialog()).toHaveTextContent('"Query @ main" and "Query @ main" have open transactions. Disconnecting will roll them back.');
    expect(dialog()).toHaveTextContent('1 tab with unsaved changes');
  });

  it('speaks of the connection when tabs share one', async () => {
    await start();
    openTransactions.mockResolvedValue({ editorIds: [], shared: true });
    await sidebarMenu('Disconnect');
    expect(dialog()).toHaveTextContent('This connection has an open transaction. Disconnecting will roll it back.');
  });

  it('disconnects at once when there is none', async () => {
    await start();
    await sidebarMenu('Disconnect');
    expect(openTransactions).toHaveBeenCalledWith('s1');
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('a failed question does not stand in the way', async () => {
    await start();
    openTransactions.mockRejectedValue(new Error('gone'));
    await sidebarMenu('Disconnect');
    expect(openTransactions).toHaveBeenCalledWith('s1');
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('Delete Connection with an open transaction', () => {
  it('says so in its question', async () => {
    await start();
    openTransactions.mockResolvedValue({ editorIds: queryTabs(), shared: false });
    await sidebarMenu('Delete Connection');
    expect(dialog()).toHaveTextContent('"Query @ main" has an open transaction. Deleting the connection will roll it back.');
  });

  it('says nothing when there is none', async () => {
    await start();
    await sidebarMenu('Delete Connection');
    expect(openTransactions).toHaveBeenCalledWith('s1');
    expect(dialog()).not.toHaveTextContent('transaction');
  });
});
