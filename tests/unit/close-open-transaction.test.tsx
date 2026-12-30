/** Closing SQL tabs, or the app, says which open transactions would be rolled back */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { WorkspaceProvider, useWorkspace } from '@/contexts/WorkspaceContext';
import type { WorkspaceTab } from '@shared/types/workspace';

let workspace: ReturnType<typeof useWorkspace>;
const Probe = () => {
  workspace = useWorkspace();
  return null;
};
const tab = (id: string, more: Partial<WorkspaceTab> = {}): WorkspaceTab =>
  ({ id, title: id, type: 'query', environment: 'dev', isDirty: false, connectionId: 's1', data: { sql: 'SELECT 1' }, ...more }) as WorkspaceTab;

let openTransactions: ReturnType<typeof vi.fn>;
const inTransaction = (...editorIds: string[]) => openTransactions.mockResolvedValue({ editorIds, shared: false });
const start = (...tabs: WorkspaceTab[]) =>
  render(
    <WorkspaceProvider initialTabs={tabs}>
      <Probe />
    </WorkspaceProvider>
  );
const ids = () => workspace.tabs.map((t) => t.id);
const dialog = () => screen.queryByTestId('unsaved-changes-dialog');
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const originalConfirm = window.confirm;

beforeEach(() => {
  window.confirm = () => true; // a vi mock would skip the dialog
  openTransactions = vi.fn(async () => ({ editorIds: [], shared: false }));
  (window.unwalldbApi.connection as any).openTransactions = openTransactions;
});
afterEach(() => {
  window.confirm = originalConfirm;
  vi.restoreAllMocks();
});

describe('Closing tabs with an open transaction', () => {
  const ways: [string, () => Promise<boolean>, string[]][] = [
    ['Close', () => workspace.requestCloseTab('a'), ['b', 'keep']],
    ['Close Others', () => workspace.requestCloseOtherTabs('keep'), ['keep']],
    ['Close All', () => workspace.requestCloseAllTabs(), []],
  ];

  it.each(ways)('%s asks about a transaction alone; Cancel keeps, Close anyway closes', async (_name, close, left) => {
    start(tab('a'), tab('b'), tab('keep'));
    inTransaction('a');
    let result: Promise<boolean>;
    await act(async () => void (result = close()));
    expect(dialog()).toHaveTextContent('Open Transaction');
    expect(dialog()).toHaveTextContent('"a" has an open transaction.');
    expect(dialog()).toHaveTextContent('will roll it back.');
    expect(dialog()).not.toHaveTextContent('unsaved');
    expect(screen.queryByTestId('unsaved-save-btn')).toBeNull();
    await click('unsaved-cancel-btn');
    expect(await result!).toBe(false);
    expect(ids()).toEqual(['a', 'b', 'keep']);

    await act(async () => void (result = close()));
    expect(screen.getByTestId('unsaved-discard-btn')).toHaveTextContent('Close anyway');
    await click('unsaved-discard-btn');
    expect(await result!).toBe(true);
    expect(ids()).toEqual(left);
  });

  it.each(ways)('%s puts unsaved SQL and the transaction in one dialog', async (_name, close, left) => {
    start(tab('a', { isDirty: true }), tab('b'), tab('keep'));
    inTransaction('a');
    await act(async () => void close());
    expect(dialog()).toHaveTextContent('Unsaved Changes');
    expect(dialog()).toHaveTextContent('"a" has unsaved changes.');
    expect(dialog()).toHaveTextContent('"a" has an open transaction.');
    expect(dialog()).toHaveTextContent('Saving does not commit.');
    await click('unsaved-save-btn');
    expect(window.unwalldbApi.query.saveSqlFile).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(ids()).toEqual(left);
  });

  it('asks each session once and names every tab', async () => {
    start(tab('a'), tab('b'), tab('c', { connectionId: 's2' }), tab('t', { type: 'table' }));
    openTransactions.mockImplementation(async (s: string) => ({ editorIds: s === 's1' ? ['b'] : ['c'], shared: false }));
    await act(async () => void workspace.requestCloseAllTabs());
    expect(openTransactions.mock.calls).toEqual([['s1'], ['s2']]);
    expect(dialog()).toHaveTextContent('"b" and "c" have open transactions.');
  });

  it('does not ask about a tab that stays open, or about the connection SQLite tabs share', async () => {
    start(tab('a'), tab('b'), tab('keep'));
    inTransaction('keep');
    await act(async () => void workspace.requestCloseOtherTabs('keep'));
    expect(dialog()).toBeNull();
    expect(ids()).toEqual(['keep']);

    openTransactions.mockResolvedValue({ editorIds: [], shared: true });
    await act(async () => void workspace.requestCloseTab('keep'));
    expect(dialog()).toBeNull();
    expect(ids()).toEqual([]);
  });

  it('closes when the question fails', async () => {
    start(tab('a'));
    openTransactions.mockRejectedValue(new Error('gone'));
    await act(async () => void workspace.requestCloseTab('a'));
    expect(openTransactions).toHaveBeenCalledWith('s1');
    expect(ids()).toEqual([]);
  });

  it('asks to save text typed while the server was asked, and answers every request once', async () => {
    start(tab('a'));
    let answer!: (v: unknown) => void;
    openTransactions.mockReturnValue(new Promise((r) => (answer = r)));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = workspace.requestCloseTab('a');
      second = workspace.requestCloseTab('a');
    });
    act(() => workspace.setTabDirty('a', true));
    await act(async () => answer({ editorIds: [], shared: false }));
    expect(ids()).toEqual(['a']);
    expect(dialog()).toHaveTextContent('"a" has unsaved changes.');
    expect(await second).toBe(false);
    await click('unsaved-discard-btn');
    expect(await first).toBe(true);
    expect(ids()).toEqual([]);
  });
});

describe('Closing the app with an open transaction', () => {
  const requestClose = (open?: unknown) =>
    act(async () => (vi.mocked(window.unwalldbApi.window.onCloseRequest).mock.lastCall![0] as any)(open));
  const confirmClose = () => window.unwalldbApi.window.confirmClose;

  it('asks although no tab is dirty; Cancel keeps the window', async () => {
    start(tab('a'));
    await requestClose({ editorIds: ['a'], shared: false });
    expect(dialog()).toHaveTextContent('"a" has an open transaction. Closing the app will roll it back.');
    await click('unsaved-cancel-btn');
    expect(confirmClose()).not.toHaveBeenCalled();
    await requestClose({ editorIds: ['a'], shared: false });
    await click('unsaved-discard-btn');
    expect(confirmClose()).toHaveBeenCalledTimes(1);
  });

  it('knows a SQLite transaction whose tab is closed', async () => {
    start();
    await requestClose({ editorIds: [], shared: true });
    expect(dialog()).toHaveTextContent('A SQLite connection has an open transaction. Closing the app will roll it back.');
    expect(confirmClose()).not.toHaveBeenCalled();
  });

  it('puts unsaved work and both kinds of transaction in one dialog', async () => {
    start(tab('a', { isDirty: true }));
    await requestClose({ editorIds: ['a'], shared: true });
    expect(dialog()).toHaveTextContent('"a" has unsaved changes.');
    expect(dialog()).toHaveTextContent('"a" and a SQLite connection have open transactions. Closing the app will roll them back.');
  });

  it('tells the main process when nobody is left to answer', () => {
    const { unmount } = start(tab('a'));
    const told = vi.mocked(window.unwalldbApi.window.setUnsaved);
    expect(told.mock.lastCall).toEqual([false]);
    unmount();
    expect(told.mock.lastCall).toEqual([null]);
  });
});
