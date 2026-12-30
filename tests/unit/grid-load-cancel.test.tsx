/** 2.3: Cancel on the "Loading rows…" overlay of the table grid. */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { StatusBar } from '../../src/renderer/components/shell/StatusBar';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight', 'clientWidth', 'offsetWidth']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

const result = (name: string) => ({
  rows: [{ id: 1, name }],
  columns: [
    { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
    { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
  ],
  primaryKeys: ['id'], totalRowCount: 1, page: 1, limit: 100, executionTimeMs: 1,
});
type Load = { options: any; answer: (r: any) => void; fail: (e: Error) => void };
let loads: Load[];
let cancel: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  loads = [];
  vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(
    (options: any) => new Promise((answer, fail) => void loads.push({ options, answer, fail })) as any
  );
  cancel = vi.spyOn(window.unwalldbApi.query, 'cancel').mockResolvedValue({ queryId: '', cancelled: true });
});
afterEach(() => vi.restoreAllMocks());

const open = (dialect = 'mysql') => {
  const tab: any = { id: 't', title: 'users', type: 'table', sessionId: 's', connectionId: 's', database: 'd', environment: 'dev', isDirty: false, data: { tableName: 'users', dialect } };
  return act(async () => void render(
    <WorkspaceProvider initialTabs={[tab]}>
      <VirtualDataGrid tab={tab} isActive />
      <StatusBar />
    </WorkspaceProvider>
  ));
};
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const answer = (i: number, name: string) => act(async () => loads[i].answer(result(name)));
const status = () => screen.getByTestId('status-message').textContent;

describe('Cancel a grid load', () => {
  it('stops the running load, keeps the rows, ignores the late answer, and Refresh loads again', async () => {
    await open();
    await answer(0, 'first');
    await click('grid-refresh-btn');
    await click('grid-load-cancel-btn');

    expect(cancel.mock.calls).toEqual([[loads[1].options.queryId]]);
    expect(loads[1].options.queryId).toEqual(expect.any(String));
    expect(loads[1].options.queryId).not.toBe(loads[0].options.queryId);
    expect(screen.queryByTestId('grid-loading-overlay')).toBeNull();
    expect(status()).toBe('Load cancelled. Showing the previous rows; Refresh to load again.');

    await answer(1, 'late');
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.queryByText('late')).toBeNull();

    await click('grid-refresh-btn');
    await answer(2, 'again');
    expect(screen.getByText('again')).toBeInTheDocument();
  });

  it('with no rows yet says so, and the error of the stopped query is not shown', async () => {
    await open();
    await click('grid-load-cancel-btn');
    await act(async () => loads[0].fail(new Error('Cancelled by user')));
    expect(status()).toBe('Load cancelled. Refresh to load again.');
    expect(screen.getByTestId('grid-refresh-btn')).toBeEnabled();
  });

  it('stops every load of the grid that is still running', async () => {
    await open();
    await act(async () => void fireEvent.change(screen.getByTestId('pagination-limit-select'), { target: { value: '500' } }));
    expect(loads).toHaveLength(2);
    await click('grid-load-cancel-btn');
    expect(cancel.mock.calls.flat().sort()).toEqual(loads.map((l) => l.options.queryId).sort());
  });

  it('after Apply says the changes were saved', async () => {
    vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({ success: true, appliedCount: 1, statements: [] } as any);
    await open();
    await answer(0, 'first');
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('data-cell-0-name')));
    const editor = screen.getByTestId('cell-editor-input');
    fireEvent.change(editor, { target: { value: 'edited' } });
    await act(async () => void fireEvent.keyDown(editor, { key: 'Enter' }));
    await act(async () => void fireEvent.keyDown(screen.getByTestId('virtual-grid-container'), { key: 's', ctrlKey: true }));
    await click('grid-load-cancel-btn');
    expect(status()).toBe('Saved 1 change(s) to users. Load cancelled: the rows shown are from before the save; Refresh to load again.');
  });

  it('is not offered on SQLite, which cannot be stopped', async () => {
    await open('sqlite');
    expect(screen.getByTestId('grid-loading-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-load-cancel-btn')).toBeNull();
  });
});
