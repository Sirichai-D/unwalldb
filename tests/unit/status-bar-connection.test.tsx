/** The left part of the Status Bar describes the connection of the active tab, whatever was used last. */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let status: (event: any) => void;

beforeEach(() => {
  window.localStorage.clear();
  const { connection, table } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockResolvedValue([
    { id: 'my', name: 'TEST MySQL', dialect: 'mysql', host: 'h', database: 'shop' },
    { id: 'pg', name: 'TEST PG', dialect: 'postgres', host: 'h', database: 'shop', environment: 'production' },
  ] as any);
  vi.spyOn(connection, 'connect').mockImplementation(
    async (id: string) => ({ sessionId: `s-${id}`, serverInfo: { dialect: id === 'pg' ? 'postgres' : 'mysql' } }) as any
  );
  vi.spyOn(connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['shop']);
  vi.spyOn(connection, 'onStatusChange').mockImplementation((cb: any) => {
    status = cb;
    return () => {};
  });
  vi.spyOn(table, 'listObjects').mockResolvedValue([{ name: 't1', kind: 'table' }] as any);
});
afterEach(() => vi.restoreAllMocks());

const start = () => act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const dbl = (testId: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(testId)));
const emit = (id: string, state: string, message?: string) =>
  act(async () => status({ sessionId: `s-${id}`, profileId: id, status: state, message, timestamp: 0 }));
/** Dialect, connection name and, when it is not simply connected, its status */
const shown = () =>
  ['status-dialect-badge', 'status-connection-name', 'status-connection-state']
    .map((id) => screen.queryByTestId(id)?.textContent)
    .filter(Boolean);
const message = () => screen.getByTestId('status-message').textContent;

const MYSQL_TAB = 'browser_s-my_shop';
const openMysqlTab = async () => {
  await dbl('sidebar-conn-my');
  await dbl('sidebar-db-my-shop');
};
const connectPgFromToolbar = async () => {
  await click('sidebar-conn-pg');
  await click('toolbar-connection-menu-btn');
  await click('toolbar-menu-connect');
};

describe('Status Bar connection of the active tab', () => {
  it('follows a New Query on a connection made from the toolbar, and each tab switch', async () => {
    await start();
    await openMysqlTab();
    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);

    await connectPgFromToolbar();
    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);
    await click('toolbar-new-query-btn');
    expect(shown()).toEqual(['PostgreSQL', 'TEST PG']);
    expect(screen.getByTestId('status-env-badge')).toHaveStyle({ backgroundColor: '#d13438' });

    await click(`tab-item-${MYSQL_TAB}`);
    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);
  });

  it('shows the connection of a table opened from the Welcome page', async () => {
    window.localStorage.setItem(
      'unwalldb:recent-objects',
      JSON.stringify([{ profileId: 'my', database: 'shop', table: 't1', time: Date.now() }])
    );
    await start();
    await click('welcome-opened-my/shop/t1');

    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);
    expect(message()).toContain('Loaded');
  });

  it('says when the connection of the tab fails, ends and comes back; another connection does not matter', async () => {
    await start();
    await openMysqlTab();
    await connectPgFromToolbar();
    await emit('pg', 'DISCONNECTED');
    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);

    await emit('my', 'ERROR', 'server has gone away');
    expect(shown()).toEqual(['MySQL', 'TEST MySQL', 'Connection error']);
    expect(screen.getByTestId('status-connection-state')).toHaveAttribute('title', 'server has gone away');

    await emit('my', 'DISCONNECTED');
    expect(shown()).toEqual(['MySQL', 'TEST MySQL', 'Disconnected']);

    await dbl('sidebar-conn-my');
    expect(shown()).toEqual(['MySQL', 'TEST MySQL']);
  });

  it('says "No connection" on the Welcome page and for a query without one, which gets the first session made', async () => {
    await start();
    expect(shown()).toEqual(['No connection']);
    await click('tab-add-button');
    expect(shown()).toEqual(['No connection']);

    await connectPgFromToolbar();
    expect(shown()).toEqual(['PostgreSQL', 'TEST PG']);

    await click(screen.getByTestId(/^tab-close-/).dataset.testid!);
    expect(shown()).toEqual(['No connection']);
  });

  it('keeps the message of the tab when another connection is made in the sidebar', async () => {
    await start();
    await openMysqlTab();
    const before = message();
    await dbl('sidebar-conn-pg');

    expect(message()).toBe(before);
    expect(message()).not.toContain('Connected to');
  });
});
