/** Welcome page: the tables and databases opened before, and the credit line */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { clearRecentObjects, removeRecentObject } from '../../src/renderer/components/shell/recent-objects';
import { WelcomeView } from '../../src/renderer/components/shell/WelcomeView';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

const KEY = 'unwalldb:recent-objects';
let connect: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  const { connection, table, app } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockResolvedValue([
    { id: 'a', name: 'Files', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
    { id: 'mem', name: 'Scratch', dialect: 'sqlite', filePath: ':memory:', database: 'main' },
    { id: 'pg', name: 'Shop PG', dialect: 'postgres', host: 'h', database: 'shop' },
  ] as any);
  let sessions = 0;
  connect = vi
    .spyOn(connection, 'connect')
    .mockImplementation(async (id: string) => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: id === 'pg' ? 'postgres' : 'sqlite' } }) as any);
  vi.spyOn(connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['main', 'shop']);
  vi.spyOn(table, 'listObjects').mockResolvedValue([
    { name: 't1', kind: 'table' },
    { name: 'sales.orders', kind: 'table', schema: 'sales' },
  ] as any);
  vi.spyOn(app, 'getVersion').mockResolvedValue('9.8.7');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const start = () => act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const dbl = (testId: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(testId)));
const seed = (...items: { profileId: string; database: string; table?: string }[]) =>
  window.localStorage.setItem(KEY, JSON.stringify(items.map((item) => ({ ...item, time: Date.now() }))));
const stored = () =>
  (JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as any[]).map((e) =>
    [e.profileId, e.database, e.table].filter(Boolean).join('/')
  );
/** "name | connection › database" of each row */
const opened = () =>
  [...document.querySelectorAll('.welcome-opened-item')].map((el) =>
    ['.welcome-opened-name', '.welcome-opened-where'].map((part) => el.querySelector(part)!.textContent).join(' | ')
  );
const closeTabs = async () => {
  for (const button of screen.queryAllByTestId(/^tab-close-/)) await act(async () => void fireEvent.click(button));
};

describe('Recently Opened', () => {
  it('remembers tables and databases, the last one opened first and each once; expanding is not opening', async () => {
    await start();
    await dbl('sidebar-conn-pg');
    await act(async () => void fireEvent.keyDown(screen.getByTestId('sidebar-db-pg-shop'), { key: 'Enter' }));
    expect(stored()).toEqual([]);

    await dbl('sidebar-db-pg-shop');
    await dbl('ob-row-sales.orders');
    expect(stored()).toEqual(['pg/shop/sales.orders', 'pg/shop']);
    await dbl('sidebar-db-pg-shop');
    expect(stored()).toEqual(['pg/shop', 'pg/shop/sales.orders']);

    await closeTabs();
    expect(opened()).toEqual(['shop | Shop PG', 'sales.orders | Shop PG › shop']);
    expect(screen.getByTestId('welcome-opened-pg/shop')).toHaveTextContent('just now');
  });

  it('opens the tab even when the item cannot be stored', async () => {
    await start();
    await dbl('sidebar-conn-pg');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    await dbl('sidebar-db-pg-shop');
    expect(setItem).toHaveBeenCalledWith(KEY, expect.any(String));
    expect(screen.getByTestId('tab-item-browser_s1_shop')).toBeInTheDocument();
  });

  it('keeps the fifty newest', async () => {
    seed(...Array.from({ length: 50 }, (_, i) => ({ profileId: 'a', database: 'main', table: `t${i}` })));
    await start();
    await dbl('sidebar-conn-pg');
    await dbl('sidebar-db-pg-shop');
    expect(stored()).toHaveLength(50);
    expect(stored()[0]).toBe('pg/shop');
  });

  it('lists eight, without those of deleted connections and of in-memory databases', async () => {
    seed(
      { profileId: 'gone', database: 'x' },
      { profileId: 'mem', database: 'main', table: 't1' },
      ...Array.from({ length: 9 }, (_, i) => ({ profileId: 'a', database: 'main', table: `t${i}` }))
    );
    await start();
    expect(opened()).toEqual(Array.from({ length: 8 }, (_, i) => `t${i} | Files › main`));
  });

  it('opens a table of a connection that is not connected on its new session', async () => {
    seed({ profileId: 'pg', database: 'shop', table: 'sales.orders' });
    await start();
    await click('welcome-opened-pg/shop/sales.orders');
    expect(connect.mock.calls.map(([id]: any[]) => id)).toEqual(['pg']);
    expect(screen.getByTestId('tab-item-table_s1_shop_sales.orders')).toHaveTextContent('sales.orders');
  });

  it('opens a database on the live session of its connection, without asking for a password', async () => {
    seed({ profileId: 'pg', database: 'shop' });
    await start();
    await dbl('sidebar-conn-pg');
    vi.spyOn(window.unwalldbApi.connection, 'missingSecrets').mockResolvedValue(['password'] as any);
    await click('welcome-opened-pg/shop');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('tab-item-browser_s1_shop')).toBeInTheDocument();
  });

  it('replaces a stored value that is not a list', async () => {
    await start();
    await dbl('sidebar-conn-pg');
    for (const bad of ['{oops', '{}', 'null', '[null]']) {
      window.localStorage.setItem(KEY, bad);
      await dbl('sidebar-db-pg-shop');
      expect(stored()).toEqual(['pg/shop']);
    }
  });

  it('connects once when a row is clicked again before the first connect is done', async () => {
    seed({ profileId: 'a', database: 'main' });
    let settle: { resolve: (r: any) => void; reject: (e: Error) => void };
    connect.mockImplementation(() => new Promise((resolve, reject) => void (settle = { resolve, reject })));
    await start();
    await click('welcome-opened-a/main');
    await click('welcome-opened-a/main');
    expect(connect).toHaveBeenCalledTimes(1);

    // a connect that failed can be tried again
    await act(async () => settle.reject(new Error('refused')));
    await click('welcome-opened-a/main');
    expect(connect).toHaveBeenCalledTimes(2);
    await act(async () => settle.resolve({ sessionId: 's1', serverInfo: { dialect: 'sqlite' } }));
    expect(screen.getByTestId('tab-item-browser_s1_main')).toBeInTheDocument();
  });
});

describe('the time of an item', () => {
  const view = () =>
    render(
      <WelcomeView
        profiles={[{ id: 'a', name: 'Files', dialect: 'sqlite', filePath: 'a.db' }]}
        version=""
        onAboutClick={vi.fn()}
        onOpenRecentObject={vi.fn()}
        onNewConnection={vi.fn()}
        onOpenSqliteFile={vi.fn()}
        onQuickSqliteDemo={vi.fn()}
        onNewQuery={vi.fn()}
        onOpenSqlFile={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenAiSettings={vi.fn()}
      />
    );
  const openedAt = (time: Date) =>
    window.localStorage.setItem(KEY, JSON.stringify([{ profileId: 'a', database: 'main', time: time.getTime() }]));
  const row = () => screen.getByTestId('welcome-opened-a/main');

  it('says how long ago it was opened', () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 15, 10, 0) });
    const cases: [Date, string][] = [
      [new Date(2026, 5, 15, 9, 59, 30), 'just now'],
      [new Date(2026, 5, 15, 9, 58), '2 min ago'],
      [new Date(2026, 5, 15, 9, 0), '1 hour ago'],
      [new Date(2026, 5, 15, 0, 0), '10 hours ago'],
      [new Date(2026, 5, 14, 23, 59), 'yesterday'],
      [new Date(2026, 5, 13, 23, 0), '2 days ago'],
      [new Date(2026, 5, 9, 1, 0), '6 days ago'],
      [new Date(2026, 5, 8, 23, 0), new Date(2026, 5, 8).toLocaleDateString()],
    ];
    for (const [time, label] of cases) {
      openedAt(time);
      const { unmount } = view();
      expect(row()).toHaveTextContent(label);
      unmount();
    }
    // minutes still count across midnight
    vi.setSystemTime(new Date(2026, 5, 15, 0, 5));
    openedAt(new Date(2026, 5, 14, 23, 55));
    view();
    expect(row()).toHaveTextContent('10 min ago');
  });

  it('stays current while the page is open and stops when it is closed', () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 15, 10, 0) });
    openedAt(new Date());
    const { unmount } = view();
    expect(row()).toHaveTextContent('just now');
    act(() => void vi.advanceTimersByTime(120_000));
    expect(row()).toHaveTextContent('2 min ago');
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('opens no second session from the toolbar', async () => {
  await start();
  await click('sidebar-conn-a');
  for (let i = 0; i < 2; i++) {
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-connect');
  }
  expect(connect).toHaveBeenCalledTimes(1);
});

it('leaves connections to the sidebar: the right side is only for what was opened, and says so when empty', async () => {
  await start();
  await dbl('sidebar-conn-pg');
  expect(screen.getByTestId('welcome-view')).not.toHaveTextContent(/Recent Connections|Connected Servers/);
  const empty = screen.getByTestId('welcome-opened-empty');
  expect(empty).toHaveTextContent('Tables and databases you open will appear here for quick access.');
  expect(empty).toHaveTextContent('Double-click a connection in the sidebar to start browsing.');
  expect(screen.queryByTestId('welcome-opened-clear')).not.toBeInTheDocument();
  await dbl('sidebar-db-pg-shop');
  await closeTabs();
  expect(screen.queryByTestId('welcome-opened-empty')).not.toBeInTheDocument();
  expect(opened()).toEqual(['shop | Shop PG']);
});

describe('Recently Opened, row by row', () => {
  it('shows the environment of each connection', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue(
      (['development', 'staging', 'production', undefined] as const).map((environment, i) => ({
        id: `p${i}`, name: `P${i}`, dialect: 'mysql', host: 'h', environment,
      })) as any
    );
    seed(...[0, 1, 2, 3].map((i) => ({ profileId: `p${i}`, database: 'd' })));
    await start();
    const envs = [0, 1, 2, 3].map((i) =>
      screen.getByTestId(`welcome-opened-p${i}/d`).querySelector('.env-dot')!.getAttribute('data-env')
    );
    expect(envs).toEqual(['dev', 'staging', 'prod', 'dev']);
    // the colour rules have to reach the dot where it now sits
    const css = readFileSync(resolve('src/renderer/components/shell/WelcomeView.css'), 'utf8');
    const dot = screen.getByTestId('welcome-opened-p2/d').querySelector('.env-dot')!;
    const selector = css.match(/^(.*\.env-dot\[data-env='prod'\]) \{/m)![1];
    expect(dot.matches(selector)).toBe(true);
  });

  it('removes one row without opening it, and tells a table from its database', async () => {
    seed(
      { profileId: 'pg', database: 'shop' },
      { profileId: 'pg', database: 'shop', table: 't1' },
      { profileId: 'a', database: 'shop' }
    );
    await start();
    const remove = screen.getByTestId('welcome-opened-remove-pg/shop');
    expect(remove).toHaveAttribute('aria-label', 'Remove from recently opened');
    expect(remove.parentElement!.closest('button')).toBeNull();
    await click('welcome-opened-remove-pg/shop');
    expect(stored()).toEqual(['pg/shop/t1', 'a/shop']);
    expect(opened()).toEqual(['t1 | Shop PG › shop', 'shop | Files']);

    seed({ profileId: 'pg', database: 'shop' }, { profileId: 'pg', database: 'shop', table: 't1' });
    await click('welcome-opened-remove-pg/shop/t1');
    expect(stored()).toEqual(['pg/shop']);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByTestId('welcome-view')).toBeInTheDocument();
  });

  it('leaves host and port out of a connection name, and keeps the full name in the tooltip', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'a', name: 'Shop (localhost:3307)', dialect: 'mysql', host: 'localhost' },
      { id: 'b', name: 'Shop (old)', dialect: 'mysql', host: 'localhost' },
    ] as any);
    seed({ profileId: 'a', database: 'd', table: 't1' }, { profileId: 'b', database: 'd' });
    await start();
    expect(opened()).toEqual(['t1 | Shop › d', 'd | Shop (old)']);
    expect(document.querySelector('.welcome-opened-where')).toHaveAttribute('title', 'Shop (localhost:3307) › d');
  });

  it('Clear empties the list', async () => {
    seed({ profileId: 'pg', database: 'shop' }, { profileId: 'a', database: 'main' });
    await start();
    await click('welcome-opened-clear');
    expect(stored()).toEqual([]);
    expect(screen.getByTestId('welcome-opened-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('welcome-opened-clear')).not.toBeInTheDocument();
  });

  it('Remove and Clear do not throw when storage refuses', async () => {
    seed({ profileId: 'pg', database: 'shop' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => removeRecentObject({ profileId: 'pg', database: 'shop' })).not.toThrow();
    expect(() => clearRecentObjects()).not.toThrow();
  });
});

it('names the version, authors and license, and opens About', async () => {
  await start();
  const credit = screen.getByTestId('welcome-credit');
  expect(credit).toHaveTextContent(/^UnwallDB v9\.8\.7 · Sirichai Duangngoen & Pharadee Pantewan · MIT$/);
  await click('welcome-credit');
  expect(screen.getByTestId('about-dialog')).toBeInTheDocument();
});

// jsdom does no layout: this checks the footer sits outside the content, pushed to the page's foot
it('keeps the shortcuts and the credit line at the foot of the page, outside the content', async () => {
  await start();
  const footer = screen.getByTestId('welcome-credit').closest('.welcome-footer')!;
  expect(footer.parentElement).toBe(screen.getByTestId('welcome-view'));
  expect(footer).toHaveTextContent(/Ctrl\+K.*Command Palette.*Ctrl\+T.*New Query.*Ctrl\+W.*Close Tab.*UnwallDB v/);
  const css = readFileSync(resolve('src/renderer/components/shell/WelcomeView.css'), 'utf8');
  expect(css).toMatch(/\.welcome-view \{[^}]*flex-direction: column/);
  expect(css).toMatch(/\.welcome-footer \{[^}]*margin-top: auto/);
});
