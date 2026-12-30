/** Server Monitor and History Log are workspace tabs: they load when shown, never behind another tab, and Terminate never acts on an old session's list */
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

const snapshot = (id: number) => ({
  success: true,
  dialect: 'mysql' as const,
  processes: [{ id, user: 'root', command: 'Query', timeSec: 1, query: 'SELECT 1' }],
  variables: [{ name: 'port', value: '3306' }, { name: 'version', value: '8' }],
  statusMetrics: [],
  executionTimeMs: 1,
});

let monitor: ReturnType<typeof vi.spyOn>;
let kill: ReturnType<typeof vi.spyOn>;
let history: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  window.localStorage.clear();
  let sessions = 0;
  const { connection, table, phase6 } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockResolvedValue(
    ['p1', 'p2'].map((id) => ({ id, name: `Conn ${id}`, dialect: 'mysql', host: 'h', port: 3306, database: 'main' })) as any
  );
  vi.spyOn(connection, 'connect').mockImplementation(
    async () => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: 'mysql' } }) as any
  );
  vi.spyOn(connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['main', 'other']);
  vi.spyOn(table, 'listObjects').mockResolvedValue([{ name: 'alpha', kind: 'table' }] as any);
  monitor = vi.spyOn(phase6, 'getServerMonitor').mockImplementation(async () => snapshot(11));
  kill = vi.spyOn(phase6, 'killProcess').mockResolvedValue({ success: true, processId: 11 } as any);
  history = vi
    .spyOn(phase6, 'getHistoryLogs')
    .mockResolvedValue({ success: true, logFilePath: 'x', entries: ['SELECT one', 'SELECT two'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const tabItems = (type: string) => screen.queryAllByTestId(new RegExp(`^tab-item-${type}(_|$)`));
const BROWSER = 'tab-item-browser_s1_main';
const monitorTab = (profile = 'p1') => screen.getByTestId(`monitor-tab-monitor_${profile}`);
const inMonitor = (id: string) => within(monitorTab()).getByTestId(id);
const inHistory = (id: string) => within(screen.getByTestId('history-tab-history')).getByTestId(id);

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
async function fromMenu(tool: 'monitor' | 'history' | 'privileges') {
  await click('toolbar-admin-btn');
  await click(`toolbar-admin-${tool}`);
}
async function fromPalette(label: string) {
  await act(async () => void fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true }));
  const palette = within(screen.getByTestId('command-palette-modal'));
  await act(async () => void fireEvent.click(palette.getByText(label)));
}
async function openMonitor() {
  await fromMenu('monitor');
  // the view is loaded on first use
  await within(await screen.findByTestId('monitor-tab-monitor_p1')).findByTestId('monitor-processes-table');
}
async function openHistory() {
  await fromMenu('history');
  await within(await screen.findByTestId('history-tab-history')).findByText(/SELECT one/);
}
const disconnect = async () => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
  await act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText('Disconnect')));
};
const connect = (profile = 'p1') =>
  act(async () => void fireEvent.doubleClick(screen.getByTestId(`sidebar-conn-${profile}`)));

describe('Server Monitor tab', () => {
  it('is one tab per connection, whatever the database, from the menu and the palette', async () => {
    await start();
    await openMonitor();
    expect(tabItems('monitor').map((t) => t.textContent)).toEqual(['Monitor: Conn p1']);
    expect(screen.queryByTestId('admin-diagnostics-modal')).toBeNull();
    expect(screen.queryByTestId('workspace-container')).toBeNull();

    await connect(); // expands it
    await act(async () => void fireEvent.click(await screen.findByTestId('sidebar-db-p1-other')));
    await fromMenu('monitor');
    await click(BROWSER);
    await fromPalette('Server Monitor');
    expect(tabItems('monitor')).toHaveLength(1);
    expect(tabItems('monitor')[0]).toHaveAttribute('aria-selected', 'true');

    await connect('p2');
    await act(async () => void fireEvent.click(screen.getByTestId('sidebar-conn-p2')));
    await fromMenu('monitor');
    expect(tabItems('monitor').map((t) => t.textContent)).toEqual(['Monitor: Conn p1', 'Monitor: Conn p2']);
  });

  it('loads when it opens and when it comes back, never while hidden or closed', async () => {
    await start();
    await openMonitor();
    expect(monitor).toHaveBeenCalledTimes(1);
    fireEvent.change(inMonitor('input-filter-variables'), { target: { value: 'port' } });

    vi.useFakeTimers();
    await click(BROWSER);
    await act(async () => void vi.advanceTimersByTime(600_000));
    expect(monitor).toHaveBeenCalledTimes(1);
    // still there behind the other tab
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('11');

    monitor.mockResolvedValueOnce(snapshot(22));
    await click('tab-item-monitor_p1');
    expect(monitor).toHaveBeenCalledTimes(2);
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('22');
    expect(inMonitor('input-filter-variables')).toHaveValue('port');
    expect(inMonitor('monitor-variables-table')).not.toHaveTextContent('version');
    await act(async () => void vi.advanceTimersByTime(600_000));
    expect(monitor).toHaveBeenCalledTimes(2);

    await click('tab-close-monitor_p1');
    await act(async () => void vi.advanceTimersByTime(600_000));
    expect(monitor).toHaveBeenCalledTimes(2);
  });

  it('does not start a second load while one is still running', async () => {
    await start();
    await openMonitor();
    let finish!: (s: ReturnType<typeof snapshot>) => void;
    monitor.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await click(BROWSER);
    await click('tab-item-monitor_p1');
    await click(BROWSER);
    await click('tab-item-monitor_p1');
    expect(monitor).toHaveBeenCalledTimes(2);
    await act(async () => finish(snapshot(33)));
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('33');
    expect(inMonitor('btn-refresh-monitor')).toBeEnabled();
  });

  it('asks again to terminate after the tab was left', async () => {
    await start();
    await openMonitor();
    await click('btn-request-kill-11');
    expect(inMonitor('kill-confirm-banner')).toBeInTheDocument();
    await click(BROWSER);
    await click('tab-item-monitor_p1');
    expect(within(monitorTab()).queryByTestId('kill-confirm-banner')).toBeNull();
    await click('btn-request-kill-11');
    await click('btn-kill-process-11');
    expect(kill).toHaveBeenCalledWith('s1', 11);
  });

  it('keeps the last list when disconnected, and drops it for the new session', async () => {
    await start();
    await openMonitor();
    await click('btn-request-kill-11');
    await disconnect();
    expect(inMonitor('monitor-not-connected')).toHaveTextContent('Not connected');
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('11');
    for (const id of ['btn-refresh-monitor', 'btn-request-kill-11', 'btn-kill-process-11']) {
      expect(inMonitor(id)).toBeDisabled();
    }
    expect(monitor).toHaveBeenCalledTimes(1);

    let finish!: (s: ReturnType<typeof snapshot>) => void;
    monitor.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await connect();
    expect(within(monitorTab()).queryByTestId('monitor-not-connected')).toBeNull();
    // nothing of the old session is left to act on while the new list loads
    expect(within(monitorTab()).queryByTestId('monitor-processes-table')).toBeNull();
    expect(within(monitorTab()).queryByTestId('kill-confirm-banner')).toBeNull();
    expect(monitor).toHaveBeenCalledTimes(2);
    expect(monitor.mock.lastCall![0]).toBe('s2');
    await act(async () => finish(snapshot(44)));
    await click('btn-request-kill-44');
    await click('btn-kill-process-44');
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith('s2', 44);
  });

  it('ignores a reply that arrives from the old session', async () => {
    await start();
    await openMonitor();
    let finishOld!: (s: ReturnType<typeof snapshot>) => void;
    monitor.mockImplementationOnce(() => new Promise((done) => (finishOld = done)));
    await click('btn-refresh-monitor');
    await disconnect();
    monitor.mockResolvedValueOnce(snapshot(55));
    await connect();
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('55');
    await act(async () => finishOld(snapshot(66)));
    expect(inMonitor('monitor-processes-table')).toHaveTextContent('55');
    expect(inMonitor('monitor-processes-table')).not.toHaveTextContent('66');
    expect(inMonitor('btn-refresh-monitor')).toBeEnabled();
  });
});

describe('History Log tab', () => {
  it('is one tab for the app, and loads when it is shown', async () => {
    await start();
    await openHistory();
    expect(tabItems('history').map((t) => t.textContent)).toEqual(['History Log']);
    expect(screen.queryByTestId('admin-diagnostics-modal')).toBeNull();
    expect(history).toHaveBeenCalledTimes(1);
    fireEvent.change(inHistory('input-filter-history-log'), { target: { value: 'two' } });
    await click(BROWSER);
    expect(history).toHaveBeenCalledTimes(1);

    await connect('p2');
    await fromPalette('History Log');
    expect(tabItems('history')).toHaveLength(1);
    expect(history).toHaveBeenCalledTimes(2);
    expect(inHistory('history-log-entries').textContent).toBe('SELECT two');
  });

  it('works without a connection', async () => {
    await start();
    await openHistory();
    await disconnect();
    expect(inHistory('btn-refresh-history-log')).toBeEnabled();
    await act(async () => void fireEvent.click(inHistory('btn-refresh-history-log')));
    expect(history).toHaveBeenCalledTimes(2);
    await click('tab-close-history');
    await fromPalette('History Log');
    expect(inHistory('history-log-entries')).toHaveTextContent('SELECT one');
    expect(monitor).not.toHaveBeenCalled();
  });
});

describe('the administration modal', () => {
  it('still opens for Backup & Restore and User & Privileges; its own Monitor and History load on a click', async () => {
    await start();
    await fromPalette('Backup & Restore');
    expect(await screen.findByTestId('panel-backup-restore')).toBeInTheDocument();
    await click('btn-close-admin-diagnostics');
    await fromPalette('User & Privileges');
    const modal = within(screen.getByTestId('admin-diagnostics-modal'));
    expect(modal.getByTestId('panel-privileges')).toBeInTheDocument();
    await click('tab-server-monitor');
    expect(monitor).not.toHaveBeenCalled();
    await click('btn-refresh-monitor');
    expect(modal.getByTestId('monitor-processes-table')).toHaveTextContent('11');
    await click('tab-history-log');
    expect(history).not.toHaveBeenCalled();
    await click('btn-refresh-history-log');
    expect(modal.getByTestId('history-log-entries')).toHaveTextContent('SELECT one');
    expect([...tabItems('monitor'), ...tabItems('history')]).toHaveLength(0);
  });

  it('Find in Database opens its tab from the palette', async () => {
    await start();
    await fromPalette('Find in Database');
    expect(tabItems('find')).toHaveLength(1);
  });
});
