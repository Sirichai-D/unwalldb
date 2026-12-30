/** Another connection, or on PostgreSQL another database, rolls back what is open in the SQL tab */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { ConnectionProvider, useConnection } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { type as typeSql, getValue } from '../helpers/sql-editor';

let workspace: ReturnType<typeof useWorkspace>;
let connection: ReturnType<typeof useConnection>;
const Pane = () => {
  workspace = useWorkspace();
  connection = useConnection();
  const [tab] = workspace.tabs;
  return tab ? <SQLEditorPane tab={tab} /> : null;
};

let openTransactions: ReturnType<typeof vi.fn>;
const released = () => vi.mocked((window.unwalldbApi.query as any).releaseEditor);
const value = (testId: string) => (screen.getByTestId(testId) as HTMLSelectElement).value;
const select = (testId: string, next: string) =>
  act(async () => void fireEvent.change(screen.getByTestId(testId), { target: { value: next } }));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const dialog = () => screen.queryByTestId('confirm-dialog');

async function start(dialect: string) {
  const { connection: api, table } = window.unwalldbApi;
  vi.spyOn(api, 'listProfiles').mockResolvedValue(
    ['one', 'two'].map((id) => ({ id, name: id, dialect, host: 'h', port: 1, database: 'main' })) as any
  );
  vi.spyOn(api, 'connect').mockImplementation(async (id: string) => ({ sessionId: `s-${id}`, serverInfo: { dialect } }) as any);
  vi.spyOn(api, 'listDatabases').mockResolvedValue(['main', 'other']);
  vi.spyOn(table, 'listObjects').mockResolvedValue([] as any);
  openTransactions = vi.fn(async () => ({ editorIds: ['q'], shared: false }));
  (api as any).openTransactions = openTransactions;
  render(
    <ConnectionProvider>
      <WorkspaceProvider
        initialTabs={[{ id: 'q', title: 'Q', type: 'query', environment: 'dev', isDirty: false, connectionId: 's-one', database: 'main', data: {} } as any]}
      >
        <Pane />
      </WorkspaceProvider>
    </ConnectionProvider>
  );
  await waitFor(() => expect(connection.profiles).toHaveLength(2));
  await act(async () => void (await connection.connect('two')));
  await act(async () => void (await connection.connect('one')));
  await waitFor(() => expect(screen.getByRole('option', { name: 'other' })).toBeTruthy());
  released().mockClear();
}
beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Choosing another connection', () => {
  it.each(['mysql', 'postgres'])('asks first on %s; Cancel keeps the connection', async (dialect) => {
    await start(dialect);
    await select('sql-session-select', 's-two');
    expect(openTransactions).toHaveBeenCalledWith('s-one');
    expect(dialog()).toHaveTextContent('"Q" has an open transaction. Switching the connection will roll it back.');
    expect(value('sql-session-select')).toBe('s-one');
    await click('confirm-dialog-cancel');
    expect(dialog()).toBeNull();
    expect(value('sql-session-select')).toBe('s-one');
    expect(released()).not.toHaveBeenCalled();

    await select('sql-session-select', 's-two');
    await click('confirm-dialog-ok');
    expect(value('sql-session-select')).toBe('s-two');
    expect(workspace.tabs[0].connectionId).toBe('s-two');
    expect(released().mock.calls).toEqual([['s-one', 'q']]);
  });

  it('keeps the text typed while the server was asked', async () => {
    await start('mysql');
    let answer!: (v: unknown) => void;
    openTransactions.mockReturnValue(new Promise((r) => (answer = r)));
    await select('sql-session-select', 's-two');
    expect(value('sql-session-select')).toBe('s-one'); // waits for the answer
    await act(async () => typeSql('SELECT 42'));
    await act(async () => answer({ editorIds: [], shared: false }));
    expect(value('sql-session-select')).toBe('s-two');
    expect(getValue()).toBe('SELECT 42');
    expect(workspace.tabs[0].data?.sql).toBe('SELECT 42');
  });

  it('switches SQLite at once: its tabs share one connection', async () => {
    await start('sqlite');
    openTransactions.mockResolvedValue({ editorIds: [], shared: true });
    await select('sql-session-select', 's-two');
    expect(openTransactions).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(value('sql-session-select')).toBe('s-two');
  });
});

describe('Choosing another database', () => {
  it('on PostgreSQL asks first, and confirming ends the old connection', async () => {
    await start('postgres');
    await select('sql-database-select', 'other');
    expect(dialog()).toHaveTextContent('"Q" has an open transaction. Switching the database will roll it back.');
    await click('confirm-dialog-cancel');
    expect(value('sql-database-select')).toBe('main');
    expect(released()).not.toHaveBeenCalled();

    await select('sql-database-select', 'other');
    await click('confirm-dialog-ok');
    expect(value('sql-database-select')).toBe('other');
    expect(workspace.tabs[0].database).toBe('other');
    expect(released().mock.calls).toEqual([['s-one', 'q']]);
  });

  it('does not ask for a blank choice, which keeps the connection', async () => {
    await start('postgres');
    await select('sql-database-select', '');
    expect(dialog()).toBeNull();
    expect(value('sql-database-select')).toBe('');
  });

  it.each([
    ['blank, on the default database', '', 'main'],
    ['another one, then blank', 'other', 'other'],
  ])('does not ask for the database the connection is on: %s', async (_name, ranOn, chosen) => {
    await start('postgres');
    openTransactions.mockResolvedValue({ editorIds: [], shared: false });
    await select('sql-database-select', ranOn);
    await act(async () => typeSql('BEGIN'));
    await click('sql-run-btn');
    openTransactions.mockResolvedValue({ editorIds: ['q'], shared: false });
    await select('sql-database-select', '');
    await select('sql-database-select', chosen);
    expect(dialog()).toBeNull();
    expect(value('sql-database-select')).toBe(chosen);
    expect(released()).not.toHaveBeenCalled();
  });

  it('asks for the default database when the connection behind a blank choice is on another', async () => {
    await start('postgres');
    openTransactions.mockResolvedValue({ editorIds: [], shared: false });
    await select('sql-database-select', 'other');
    await act(async () => typeSql('BEGIN'));
    await click('sql-run-btn');
    openTransactions.mockResolvedValue({ editorIds: ['q'], shared: false });
    await select('sql-database-select', '');
    await select('sql-database-select', 'main');
    expect(dialog()).toHaveTextContent('Switching the database will roll it back.');
  });

  it('does not ask on MySQL, where USE keeps the connection', async () => {
    await start('mysql');
    await select('sql-database-select', 'other');
    expect(dialog()).toBeNull();
    expect(value('sql-database-select')).toBe('other');
    expect(released()).not.toHaveBeenCalled();
  });
});
