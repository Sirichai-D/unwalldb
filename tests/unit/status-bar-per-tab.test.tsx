import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { type as typeSql } from '../helpers/sql-editor';

const renderApp = () => render(<ThemeProvider><App /></ThemeProvider>);

let now = 1_000_000;
const newQueryTab = () => {
  vi.spyOn(Date, 'now').mockReturnValue(++now); // tab ids come from Date.now()
  fireEvent.click(screen.getByTestId('tab-add-button'));
  return `query-${now}`;
};
// Falls back to the whole screen so these tests also run against a build that mounts one pane.
const pane = (id: string) => within(screen.queryByTestId(`query-tab-${id}`) ?? document.body);
const run = (id: string, sql: string) => {
  typeSql(sql, pane(id).getByTestId('sql-code-editor'));
  fireEvent.click(pane(id).getByTestId('sql-run-btn'));
};
const activate = (id: string) => fireEvent.click(screen.getByTestId(`tab-item-${id}`));
const statusBar = () => screen.getByTestId('status-bar');

describe('Status Bar and query results per tab', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('shows the active tab error only, and restores it when switching back', async () => {
    vi.mocked(window.unwalldbApi.query.execute).mockRejectedValueOnce(new Error('boom in A'));
    renderApp();
    const a = newQueryTab();
    run(a, 'SELECT broken');
    await waitFor(() => expect(statusBar().textContent).toContain('boom in A'));

    const b = newQueryTab();
    expect(statusBar().textContent).not.toContain('boom in A');
    expect(statusBar().textContent).toContain('Ready');

    activate(a);
    expect(statusBar().textContent).toContain('boom in A');
    activate(b);
    expect(statusBar().textContent).not.toContain('boom in A');
  });

  it('keeps a query that finishes in a background tab out of the visible Status Bar', async () => {
    let fail!: (err: Error) => void;
    vi.mocked(window.unwalldbApi.query.execute).mockReturnValueOnce(
      new Promise((_, reject) => { fail = reject; })
    );
    renderApp();
    const a = newQueryTab();
    run(a, 'SELECT slow');
    newQueryTab();
    await act(async () => fail(new Error('late failure')));

    expect(statusBar().textContent).not.toContain('late failure');
    activate(a);
    expect(statusBar().textContent).toContain('late failure');
  });

  it('keeps the connection of a background query that succeeds out of the visible Status Bar', async () => {
    let finish!: (res: any) => void;
    vi.mocked(window.unwalldbApi.query.execute).mockReturnValueOnce(
      new Promise((resolve) => { finish = resolve; })
    );
    renderApp();
    const a = newQueryTab();
    run(a, 'SELECT slow');
    newQueryTab();
    await screen.findByTestId('status-version-btn'); // the version arrives after the first render
    const before = statusBar().textContent;
    await act(async () => finish({ queryId: 'q', success: true, totalExecutionTimeMs: 5, results: [] }));

    expect(statusBar().textContent).toBe(before);
  });

  it('keeps query results across a tab switch, with the hidden pane inert', async () => {
    vi.mocked(window.unwalldbApi.query.execute).mockResolvedValueOnce({
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 5,
      results: [
        {
          statementIndex: 0,
          sql: 'SELECT 1',
          rows: [{ note: 'kept-row-value' }],
          columns: [{ name: 'note' }],
          executionTimeMs: 5,
        },
      ],
    } as any);
    renderApp();
    const a = newQueryTab();
    run(a, 'SELECT 1');
    await waitFor(() => expect(statusBar().textContent).toContain('Executed'));
    const results = () => pane(a).getByTestId('query-result-container').textContent;
    const before = results();

    const b = newQueryTab();
    activate(a);
    expect(results()).toBe(before);
    expect(window.unwalldbApi.query.execute).toHaveBeenCalledTimes(1);

    activate(b);
    expect(screen.getByTestId(`query-tab-${a}`).hasAttribute('inert')).toBe(true);
    activate(a);
    expect(screen.getByTestId(`query-tab-${a}`).hasAttribute('inert')).toBe(false);
  });

  it('keeps snippets and history saved by one tab when another tab writes', async () => {
    renderApp();
    const save = (id: string, name: string) => {
      fireEvent.change(pane(id).getByTestId('input-snippet-name'), { target: { value: name } });
      fireEvent.click(pane(id).getByTestId('btn-save-snippet'));
    };
    const openSnippets = (id: string) => {
      typeSql('SELECT 1', pane(id).getByTestId('sql-code-editor'));
      fireEvent.click(pane(id).getByTestId('btn-toggle-history-drawer'));
      fireEvent.click(pane(id).getByTestId('tab-saved-snippets'));
    };
    const stored = (key: string) => window.localStorage.getItem(key) ?? '';

    const a = newQueryTab();
    openSnippets(a);
    const b = newQueryTab();
    openSnippets(b);
    save(b, 'from-b');
    run(b, 'SELECT from_b');
    await waitFor(() => expect(statusBar().textContent).toContain('Executed'));

    activate(a);
    expect(pane(a).getByTestId('query-history-drawer').textContent).toContain('from-b');
    save(a, 'from-a');
    run(a, 'SELECT from_a');
    await waitFor(() => expect(stored('unwalldb:query-history')).toContain('from_a'));

    expect(stored('unwalldb:saved-queries')).toContain('from-a');
    expect(stored('unwalldb:saved-queries')).toContain('from-b');
    expect(stored('unwalldb:query-history')).toContain('from_b');
  });

  it('removes a closed query tab', () => {
    renderApp();
    const a = newQueryTab();
    fireEvent.click(screen.getByTestId(`tab-close-${a}`));
    expect(screen.queryByTestId(`query-tab-${a}`)).toBeNull();
  });
});
