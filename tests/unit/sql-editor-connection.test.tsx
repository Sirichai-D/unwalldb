/** Each SQL editor tab has its own server connection in the main process, named by the tab id */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { type as typeSql } from '../helpers/sql-editor';

const api = () => window.unwalldbApi;
const released = () => vi.mocked((api().query as any).releaseEditor);

let now = 1_000_000;

/** The app with two connected servers; returns their session ids */
async function renderConnected(): Promise<string[]> {
  for (const id of ['prof-a', 'prof-b']) {
    await api().connection.saveProfile({
      id,
      name: id,
      dialect: 'mysql',
      host: 'localhost',
      port: 3306,
      environment: 'development',
    } as any);
  }
  const connect = vi.spyOn(api().connection, 'connect');
  render(
    <ThemeProvider>
      <App />
    </ThemeProvider>
  );
  for (const id of ['prof-b', 'prof-a']) {
    const node = await screen.findAllByText(id);
    await act(async () => void fireEvent.doubleClick(node[0]));
  }
  return Promise.all(connect.mock.results.map(async (r) => (await r.value).sessionId));
}

const newQueryTab = () => {
  vi.spyOn(Date, 'now').mockReturnValue(++now); // tab ids come from Date.now()
  fireEvent.click(screen.getByTestId('tab-add-button'));
  return `query-${now}`;
};
const pane = (id: string) => within(screen.getByTestId(`query-tab-${id}`));
const connectionOf = (id: string) => (pane(id).getByTestId('sql-session-select') as HTMLSelectElement).value;
const type = (id: string, sql: string) =>
  typeSql(sql, pane(id).getByTestId('sql-code-editor'));
const run = async (id: string, sql: string) => {
  type(id, sql);
  await act(async () => void fireEvent.click(pane(id).getByTestId('sql-run-btn')));
};
const close = async (id: string) =>
  act(async () => void fireEvent.click(screen.getByTestId(`tab-close-${id}`)));

afterEach(() => vi.restoreAllMocks());

describe('SQL editor tab connections', () => {
  it('names the tab on execute, explain and the all-rows export', async () => {
    await renderConnected();
    const a = newQueryTab();
    const explain = vi.fn().mockResolvedValue({ success: false, executionTimeMs: 0, nodes: [], warnings: [], rawRows: [] });
    const exportAll = vi.fn().mockResolvedValue({ success: true, cancelled: true });
    (api().query as any).explain = explain;
    (api().export as any).exportQueryResult = exportAll;
    vi.mocked(api().query.execute).mockResolvedValue({
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [
        { statementIndex: 0, sql: 'SELECT 1', rows: [{ n: 1 }], columns: [{ name: 'n' }], executionTimeMs: 1, truncated: true },
      ],
    } as any);

    await run(a, 'SELECT 1');
    await act(async () => void fireEvent.click(pane(a).getByTestId('export-btn')));
    await act(async () => void fireEvent.click(pane(a).getByTestId('sql-explain-btn')));

    for (const call of [vi.mocked(api().query.execute).mock.lastCall, explain.mock.lastCall, exportAll.mock.lastCall]) {
      expect(call?.[0]).toMatchObject({ editorId: a });
    }
  });

  it('exports all rows from where the shown result came from, not from the current dropdowns', async () => {
    vi.spyOn(api().connection, 'listDatabases').mockResolvedValue(['first_db', 'other_db']);
    const sessions = await renderConnected();
    const a = newQueryTab();
    const exportAll = vi.fn().mockResolvedValue({ success: true, cancelled: true });
    (api().export as any).exportQueryResult = exportAll;
    vi.mocked(api().query.execute).mockResolvedValue({
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [
        { statementIndex: 0, sql: 'SELECT n FROM t', rows: [{ n: 1 }], columns: [{ name: 'n' }], executionTimeMs: 1, truncated: true },
      ],
    } as any);
    const select = async (testId: string, value: string) =>
      act(async () => void fireEvent.change(pane(a).getByTestId(testId), { target: { value } }));
    const before = connectionOf(a);
    await waitFor(() => expect(pane(a).getByRole('option', { name: 'first_db' })).toBeTruthy());
    await select('sql-database-select', 'first_db');

    await run(a, 'SELECT n FROM t');
    await select('sql-session-select', sessions.find((s) => s !== before)!);
    await select('sql-database-select', 'other_db');
    expect(connectionOf(a)).not.toBe(before);
    expect((pane(a).getByTestId('sql-database-select') as HTMLSelectElement).value).toBe('other_db');
    await act(async () => void fireEvent.click(pane(a).getByTestId('export-btn')));

    expect(exportAll.mock.lastCall?.[0]).toMatchObject({ sessionId: before, database: 'first_db', editorId: a });
  });

  it('names the export file after the database, not the tab title "Query @ ..."', async () => {
    vi.spyOn(api().connection, 'listDatabases').mockResolvedValue(['accesslevel']);
    await renderConnected();
    const a = newQueryTab();
    const exportAll = vi.fn().mockResolvedValue({ success: true, cancelled: true });
    (api().export as any).exportQueryResult = exportAll;
    vi.mocked(api().query.execute).mockResolvedValue({
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [
        { statementIndex: 0, sql: 'SELECT n FROM t', rows: [{ n: 1 }], columns: [{ name: 'n' }], executionTimeMs: 1, truncated: true },
      ],
    } as any);
    await waitFor(() => expect(pane(a).getByRole('option', { name: 'accesslevel' })).toBeTruthy());
    await act(async () => void fireEvent.change(pane(a).getByTestId('sql-database-select'), { target: { value: 'accesslevel' } }));

    await run(a, 'SELECT n FROM t');
    await act(async () => void fireEvent.click(pane(a).getByTestId('export-btn')));

    expect(exportAll.mock.lastCall?.[0]).toMatchObject({ tableName: 'accesslevel' });
  });

  it('releases the connection once when the tab is closed, not when tabs are switched', async () => {
    await renderConnected();
    const a = newQueryTab();
    const session = connectionOf(a);
    expect(session).not.toBe('');
    // Re-renders with the same connection must not release it
    type(a, 'SELECT 1');
    await run(a, 'SELECT 2');
    const b = newQueryTab();
    fireEvent.click(screen.getByTestId(`tab-item-${a}`));
    fireEvent.click(screen.getByTestId(`tab-item-${b}`));
    expect(released()).not.toHaveBeenCalled();

    await close(b);
    expect(released().mock.calls).toEqual([[session, b]]);
    released().mockClear();
    window.confirm = () => true; // tab a holds unsaved SQL
    await close(a);
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-discard-btn')));
    expect(released().mock.calls).toEqual([[session, a]]);
  });

  it('releases only after the unsaved-changes dialog is answered with Discard', async () => {
    await renderConnected();
    const a = newQueryTab();
    const session = connectionOf(a);
    type(a, 'SELECT 1');
    // A mocked confirm would skip the dialog
    window.confirm = (() => true) as typeof window.confirm;

    await close(a);
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-cancel-btn')));
    expect(released()).not.toHaveBeenCalled();

    await close(a);
    expect(released()).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-discard-btn')));
    expect(released().mock.calls).toEqual([[session, a]]);
  });

  it('releases after the unsaved-changes dialog has saved the tab', async () => {
    await renderConnected();
    const a = newQueryTab();
    const session = connectionOf(a);
    type(a, 'SELECT 1');
    window.confirm = (() => true) as typeof window.confirm;

    await close(a);
    expect(released()).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-save-btn')));
    expect(api().query.saveSqlFile).toHaveBeenCalledTimes(1);
    expect(released().mock.calls).toEqual([[session, a]]);
  });

  it('releases every tab closed by Close Others and keeps the remaining one', async () => {
    const tab = (id: string) =>
      ({ id, title: id, type: 'query', environment: 'dev', isDirty: false, connectionId: `sess-${id}` }) as const;
    // Close Others has no button yet; this renders the tabs the way App does
    const Tabs = () => {
      const { tabs, closeOtherTabs } = useWorkspace();
      return (
        <>
          <button onClick={() => closeOtherTabs('two')}>close others</button>
          {tabs.map((t) => (
            <SQLEditorPane key={t.id} tab={t} />
          ))}
        </>
      );
    };
    render(
      <WorkspaceProvider initialTabs={[tab('one'), tab('two'), tab('three')]}>
        <Tabs />
      </WorkspaceProvider>
    );

    await act(async () => void fireEvent.click(screen.getByText('close others')));
    expect(released().mock.calls).toEqual([
      ['sess-one', 'one'],
      ['sess-three', 'three'],
    ]);
  });

  it('releases the old connection when the tab picks another one', async () => {
    const sessions = await renderConnected();
    const a = newQueryTab();
    const before = connectionOf(a);
    const other = sessions.find((s) => s !== before)!;

    await act(async () => void fireEvent.change(pane(a).getByTestId('sql-session-select'), { target: { value: other } }));
    expect(released().mock.calls).toEqual([[before, a]]);
  });

  it('shows a connection notice until the next run', async () => {
    await renderConnected();
    const a = newQueryTab();
    const ok = { queryId: 'q', success: true, totalExecutionTimeMs: 1, results: [] };
    const notice = 'The connection was re-opened; temporary tables were lost.';
    vi.mocked(api().query.execute).mockResolvedValueOnce({ ...ok, connectionNotice: notice } as any);

    await run(a, 'SELECT 1');
    await waitFor(() => expect(pane(a).getByTestId('connection-notice').textContent).toContain(notice));

    vi.mocked(api().query.execute).mockResolvedValueOnce(ok as any);
    await run(a, 'SELECT 2');
    expect(pane(a).queryByTestId('connection-notice')).toBeNull();
  });
});
