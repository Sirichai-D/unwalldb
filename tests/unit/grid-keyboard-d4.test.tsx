/** D4: the data grid works from the keyboard, and Ctrl+S / Ctrl+W keep the text being typed. */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';
import { thaiCtrl } from '../helpers/thai-key';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

const TAB = 'table_s1_main_alpha';
let apply: ReturnType<typeof vi.spyOn>;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: ':memory:', database: 'main' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'alpha', kind: 'table' }] as any);
  vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
    rows: [
      { id: 1, name: 'ann', qty: 5 },
      { id: 2, name: 'bob', qty: 7 },
    ],
    columns: [
      { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
      { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
      { name: 'qty', type: 'INTEGER', nullable: false, isPrimaryKey: false },
    ],
    primaryKeys: ['id'],
    totalRowCount: 2,
    page: 1,
    limit: 100,
    executionTimeMs: 1,
  } as any);
  apply = vi
    .spyOn(window.unwalldbApi.table, 'applyTableChanges')
    .mockResolvedValue({ success: true, appliedCount: 1, statements: [] } as any);
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => vi.restoreAllMocks());

const view = () => within(screen.getByTestId(`table-tab-${TAB}`));
const grid = () => view().getByTestId('virtual-grid-container');
const cell = (row: number, col: string) => view().getByTestId(`data-cell-${row}-${col}`);
const editor = () => view().queryByTestId<HTMLInputElement>('cell-editor-input');
const key = (target: HTMLElement | Element, k: string, extra: object = {}) =>
  act(async () => void fireEvent.keyDown(target, { key: k, ...extra }));
const select = (row: number, col: string) => act(async () => void fireEvent.click(cell(row, col)));
const type = (value: string) => act(async () => void fireEvent.change(editor()!, { target: { value } }));
const editedCell = () => editor()?.closest('[data-testid^="data-cell-"]')?.getAttribute('data-testid');
const applied = () => JSON.stringify(apply.mock.calls.map((c: any) => c[0]));

async function openTable() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
  await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-alpha')));
}

describe('D4 grid keyboard', () => {
  it('moves with the arrows, edits with Enter, and copies with Ctrl+C', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'ArrowDown');
    expect(cell(1, 'name').className).toContain('is-selected');
    await key(grid(), 'ArrowRight');
    await key(grid(), 'c', { ctrlKey: true });
    expect(writeText).toHaveBeenLastCalledWith('7');
    await key(grid(), 'ArrowLeft');
    await key(grid(), 'ArrowUp');
    await key(grid(), 'Enter');
    expect(editedCell()).toBe('data-cell-0-name');
    expect(editor()!.value).toBe('ann');
  });

  it('commits with Tab and opens the next cell, and back with Shift+Tab', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('amy');
    await key(editor()!, 'Tab');
    expect(cell(0, 'name')).toHaveTextContent('amy');
    expect(editedCell()).toBe('data-cell-0-qty');
    await key(editor()!, 'Tab', { shiftKey: true });
    expect(editedCell()).toBe('data-cell-0-name');
  });

  it('Escape drops the typed text, also when the editor then loses focus', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('zzz');
    const input = editor()!;
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      fireEvent.blur(input);
    });
    expect(cell(0, 'name')).toHaveTextContent('ann');
    expect(view().queryByTestId('sql-preview-badge')).toBeNull();
  });

  it('Delete sets NULL only where the column allows it', async () => {
    await openTable();
    await select(0, 'qty');
    await key(grid(), 'Delete');
    expect(cell(0, 'qty')).toHaveTextContent('5');
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/cannot be NULL/);
    await select(0, 'name');
    await key(grid(), 'Delete');
    expect(cell(0, 'name')).toHaveTextContent('(NULL)');
  });

  it('Ctrl+S saves the text still in the editor', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('typed');
    await key(editor()!, 's', { ctrlKey: true });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(applied()).toContain('typed');
  });

  it('Ctrl+W counts the text still in the editor as unsaved', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('typed');
    await key(editor()!, 'w', { ctrlKey: true });
    expect(screen.getByTestId('unsaved-changes-dialog')).toBeInTheDocument();
  });

  it('works with the Thai layout: Ctrl+C, F and I in the grid, Ctrl+S in the cell editor', async () => {
    await openTable();
    await select(1, 'qty');
    await key(grid(), '', thaiCtrl('c'));
    expect(writeText).toHaveBeenLastCalledWith('7');
    await key(grid(), '', thaiCtrl('f'));
    expect(view().getByTestId('grid-find-bar')).toBeInTheDocument();
    await key(grid(), '', thaiCtrl('i'));
    expect(view().getByTestId('inspector-drawer')).toBeInTheDocument();

    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('typed');
    await key(editor()!, '', thaiCtrl('s'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(applied()).toContain('typed');
  });

  it('Ctrl+W with the Thai layout counts the text still in the editor as unsaved', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('typed');
    await key(editor()!, '', thaiCtrl('w'));
    expect(screen.getByTestId('unsaved-changes-dialog')).toBeInTheDocument();
  });

  it('a middle-click on the tab counts the text still in the editor as unsaved', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Enter');
    await type('typed');
    await waitFor(() => expect(editor()).toHaveFocus());
    const tab = screen.getByTestId(`tab-item-${TAB}`);
    await act(async () => void fireEvent.mouseDown(tab, { button: 1 }));
    await act(async () => void fireEvent(tab, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })));
    expect(screen.getByTestId('unsaved-changes-dialog')).toBeInTheDocument();
  });

  it('neither saves nor closes while the typed text is not a value', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Delete');
    await select(0, 'qty');
    await key(grid(), 'Enter');
    await type('-');
    await key(editor()!, 's', { ctrlKey: true });
    await key(editor()!, 'w', { ctrlKey: true });

    expect(apply).not.toHaveBeenCalled();
    expect(screen.queryByTestId('unsaved-changes-dialog')).toBeNull();
    expect(editor()!.value).toBe('-');
  });

  it('the Save button saves nothing while an editor holds text that is not a value', async () => {
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Delete');
    await select(0, 'qty');
    await key(grid(), 'Enter');
    await type('-');
    await act(async () => void fireEvent.blur(editor()!));
    await act(async () => void fireEvent.click(view().getByTestId('sql-preview-apply-btn')));

    expect(apply).not.toHaveBeenCalled();
    expect(editor()!.value).toBe('-');
  });

  it('neither Tab nor Enter edits a row staged for deletion', async () => {
    await openTable();
    await select(1, 'name');
    await act(async () => void fireEvent.click(view().getByTestId('grid-delete-row-btn')));
    await key(grid(), 'Enter');
    expect(editor()).toBeNull();

    await select(0, 'qty');
    await key(grid(), 'Enter');
    await key(editor()!, 'Tab');
    expect(editor()).toBeNull();
  });

  it('the warning bar does not go on when the save fails', async () => {
    apply.mockResolvedValue({ success: false, appliedCount: 0, error: 'locked', statements: [] } as any);
    const query = vi.mocked(window.unwalldbApi.table.queryTableData);
    await openTable();
    await select(0, 'name');
    await key(grid(), 'Delete');
    await act(async () => void fireEvent.click(view().getByTestId('grid-header-name')));
    query.mockClear();
    await act(async () => void fireEvent.click(view().getByTestId('grid-draft-guard-save')));

    expect(query).not.toHaveBeenCalled();
    expect(cell(0, 'name')).toHaveTextContent('(NULL)');
  });
});
