/** Find in Database is a workspace tab: its results stay while tables are opened from it, and it follows a reconnect */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let find: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  window.localStorage.clear();
  let sessions = 0;
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockImplementation(
    async () => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: 'sqlite' } }) as any
  );
  vi.spyOn(window.unwalldbApi.connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main', 'other']);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'alpha', kind: 'table' }] as any);
  find = vi.spyOn(window.unwalldbApi.phase6, 'findInDatabase').mockResolvedValue({
    success: true,
    query: 'ann',
    totalMatches: 1,
    executionTimeMs: 1,
    tableMatches: [{ tableName: 'alpha', matchedColumns: ['name'], matchCount: 1, sampleRows: [{ id: 1, name: 'ann' }] }],
  });
});
afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const tabItems = (type: string) => screen.queryAllByTestId(new RegExp(`^tab-item-${type}_`));
const findTab = () => screen.getByTestId('find-tab-find_p1_main');
const input = () => within(findTab()).getByTestId<HTMLInputElement>('input-find-in-db');
const button = (id: string) => within(findTab()).getByTestId(id);

async function start() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
}
/** Opens a tool from the sidebar menu of a database */
async function fromSidebar(item: string, database = 'main') {
  if (!screen.queryByTestId(`sidebar-db-p1-${database}`)) {
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
  }
  await act(async () => void fireEvent.contextMenu(await screen.findByTestId(`sidebar-db-p1-${database}`)));
  await click(item);
}
async function openFind() {
  await fromSidebar('ctx-db-find');
  // the view is loaded on first use
  await screen.findByTestId('find-tab-find_p1_main');
  await within(findTab()).findByTestId('input-find-in-db');
}
async function search() {
  fireEvent.change(input(), { target: { value: 'ann' } });
  fireEvent.click(button('checkbox-find-case'));
  await act(async () => void fireEvent.click(button('btn-find-in-db')));
  expect(button('find-results-container')).toHaveTextContent('alpha');
}
const menu = async (item: string) => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
  await act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText(item)));
};

describe('Find in Database tab', () => {
  const expectOneFindTabInFront = () => {
    expect(tabItems('find')).toHaveLength(1);
    expect(tabItems('find')[0]).toHaveTextContent('Find: main');
    expect(tabItems('find')[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('admin-diagnostics-modal')).toBeNull();
    expect(screen.queryByTestId('workspace-container')).toBeNull();
  };

  it('opens once per database and comes back to the front when asked for again', async () => {
    await start();
    await openFind();
    expectOneFindTabInFront();
    await click('tab-item-browser_s1_main');
    expect(tabItems('find')[0]).toHaveAttribute('aria-selected', 'false');
    await openFind();
    expectOneFindTabInFront();

    await fromSidebar('ctx-db-find', 'other');
    expect(tabItems('find').map((t) => t.textContent)).toEqual(['Find: main', 'Find: other']);
  });

  it('is the same tab from the Administration menu', async () => {
    await start();
    await openFind();
    await click('tab-item-browser_s1_main');
    await click('toolbar-admin-btn');
    await click('toolbar-admin-find');
    expectOneFindTabInFront();
  });

  it('keeps its search, options and results while another tab is in front', async () => {
    await start();
    await openFind();
    await search();
    await click('tab-item-browser_s1_main');
    expect(findTab()).toHaveAttribute('inert');
    await click('tab-item-find_p1_main');
    expect(findTab()).not.toHaveAttribute('inert');
    expect(input().value).toBe('ann');
    expect(button('checkbox-find-case')).toBeChecked();
    expect(button('find-results-container')).toHaveTextContent('alpha');
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('opens a table from a result and keeps the results', async () => {
    await start();
    await openFind();
    await search();
    await act(async () => void fireEvent.click(button('btn-open-found-alpha')));
    expect(screen.getByTestId('tab-item-table_s1_main_alpha')).toHaveAttribute('aria-selected', 'true');
    expect(tabItems('find')).toHaveLength(1);
    expect(button('find-results-container')).toHaveTextContent('alpha');
  });

  it('says when it is not connected, and works on the new session after a reconnect', async () => {
    await start();
    await openFind();
    await search();
    expect(within(findTab()).queryByTestId('find-not-connected')).toBeNull();
    await menu('Disconnect');

    expect(button('find-not-connected')).toHaveTextContent('Not connected');
    expect(button('find-results-container')).toHaveTextContent('alpha');
    expect(button('btn-find-in-db')).toBeDisabled();
    expect(button('btn-open-found-alpha')).toBeDisabled();
    await act(async () => void fireEvent.keyDown(input(), { key: 'Enter' }));
    expect(find).toHaveBeenCalledTimes(1);

    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    expect(within(findTab()).queryByTestId('find-not-connected')).toBeNull();
    expect(button('find-results-container')).toHaveTextContent('alpha');
    await act(async () => void fireEvent.keyDown(input(), { key: 'Enter' }));
    expect(find).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 's2', database: 'main', query: 'ann' }));
    await openFind();
    expect(tabItems('find')).toHaveLength(1);
    await act(async () => void fireEvent.click(button('btn-open-found-alpha')));
    expect(screen.getByTestId('tab-item-table_s2_main_alpha')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('the other administration tools', () => {
  it('still open as a modal', async () => {
    await start();
    await click('toolbar-admin-btn');
    await click('toolbar-admin-privileges');
    const modal = within(await screen.findByTestId('admin-diagnostics-modal'));
    expect(modal.getByTestId('panel-privileges')).toBeInTheDocument();
    for (const [tab, panel] of [
      ['tab-server-monitor', 'panel-server-monitor'],
      ['tab-find-in-db', 'panel-find-in-db'],
      ['tab-privileges', 'panel-privileges'],
      ['tab-history-log', 'panel-history-log'],
    ]) {
      fireEvent.click(modal.getByTestId(tab));
      expect(modal.getByTestId(panel)).toBeInTheDocument();
    }
    await click('btn-close-admin-diagnostics');

    await fromSidebar('ctx-db-backup');
    expect(within(await screen.findByTestId('admin-diagnostics-modal')).getByTestId('panel-backup-restore')).toBeInTheDocument();
    expect(tabItems('find')).toHaveLength(0);
  });
});
