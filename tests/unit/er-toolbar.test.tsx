import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import { thaiCtrl } from '../helpers/thai-key';

const nodes = ['t0', 't1'].map((tableName) => ({
  tableName,
  x: 0,
  y: 0,
  width: 210,
  height: 80,
  columns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false }],
}));

let writeText: ReturnType<typeof vi.fn>;
let onClose: ReturnType<typeof vi.fn<() => void>>;
let confirm: ReturnType<typeof vi.fn<(message?: string) => boolean>>;
const realConfirm = window.confirm;

afterEach(() => {
  window.confirm = realConfirm;
});

beforeEach(() => {
  onClose = vi.fn<() => void>();
  confirm = vi.fn<(message?: string) => boolean>(() => true);
  window.confirm = confirm;
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: vi.fn(async () => nodes.map((n) => ({ name: n.tableName, kind: 'table' }))) },
    phase6: {
      ...api.phase6,
      buildERDiagram: vi.fn(async () => ({
        success: true,
        database: 'main',
        dialect: 'postgres',
        nodes,
        edges: [],
        ddlScript: '',
        executionTimeMs: 1,
      })),
    },
  };
});

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const names = () => [...document.querySelectorAll('.p6-er-node-header')].map((el) => el.textContent?.trim());
const first = () => document.querySelector<HTMLElement>('.p6-er-node')!;
const position = () => [first().style.left, first().style.top];
const key = (k: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ctrlKey: true, ...extra });

async function open(mode: 'model' | 'all' = 'model') {
  render(
    <SyncAndModelingModal
      isOpen={true}
      sessionId="sess-1"
      database="main"
      dialect="postgres"
      initialTab="er"
      mode={mode}
      onClose={onClose}
    />
  );
  await waitFor(() => expect(names()).toEqual(['t0', 't1']));
}

function addTable(name: string) {
  click('btn-er-create-table');
  fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: name } });
  click('btn-er-confirm-add-table');
}

function drag(dx: number, dy: number) {
  const canvas = screen.getByTestId('er-diagram-canvas');
  fireEvent.mouseDown(first(), { clientX: 0, clientY: 0 });
  fireEvent.mouseMove(canvas, { clientX: dx / 2, clientY: dy / 2 });
  fireEvent.mouseMove(canvas, { clientX: dx, clientY: dy });
  fireEvent.mouseUp(canvas);
}

async function openFile(tables: typeof nodes) {
  const text = JSON.stringify({ nodes: tables, edges: [] });
  const file = { name: 'm.craftmodel', text: async () => text };
  await act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), { target: { files: [file] } });
  });
}

async function openDatabase() {
  click('btn-er-open-menu');
  await act(async () => click('btn-load-er-diagram'));
}

function generateSql() {
  click('btn-er-export-menu');
  click('btn-er-generate-ddl');
}

const preview = () => screen.queryByTestId('er-ddl-preview-box');

const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

describe('ER toolbar', () => {
  it('Undo then Redo restores the edit', async () => {
    await open();
    expect(disabled('btn-er-redo')).toBe(true);
    addTable('a');
    addTable('b');
    click('btn-er-undo');
    click('btn-er-undo');
    expect(names()).toEqual(['t0', 't1']);
    click('btn-er-redo');
    expect(names()).toEqual(['t0', 't1', 'a']);
    click('btn-er-redo');
    expect(names()).toEqual(['t0', 't1', 'a', 'b']);
    expect(disabled('btn-er-redo')).toBe(true);
    // redone edits can be undone again
    click('btn-er-undo');
    expect(names()).toEqual(['t0', 't1', 'a']);
  });

  it('a new edit after Undo disables Redo', async () => {
    await open();
    addTable('a');
    click('btn-er-undo');
    expect(disabled('btn-er-redo')).toBe(false);
    addTable('b');
    expect(disabled('btn-er-redo')).toBe(true);
  });

  it('Ctrl+Y and Ctrl+Shift+Z redo, but not while typing in a field', async () => {
    await open();
    addTable('a');
    key('z');
    click('btn-er-create-table');
    fireEvent.keyDown(screen.getByTestId('input-er-new-table-name'), { key: 'y', ctrlKey: true });
    expect(names()).toEqual(['t0', 't1']);
    key('y');
    expect(names()).toEqual(['t0', 't1', 'a']);
    key('z');
    key('Z', { shiftKey: true });
    expect(names()).toEqual(['t0', 't1', 'a']);
  });

  it('undoes and redoes with the Thai layout, where Shift+Z types "("', async () => {
    await open();
    addTable('a');
    key('', thaiCtrl('z'));
    expect(names()).toEqual(['t0', 't1']);
    key('', thaiCtrl('y'));
    expect(names()).toEqual(['t0', 't1', 'a']);
    key('', thaiCtrl('z'));
    key('', { ...thaiCtrl('z'), key: '(', shiftKey: true });
    expect(names()).toEqual(['t0', 't1', 'a']);
  });

  it('redoes a drag to where the table was dropped', async () => {
    await open();
    const before = position();
    drag(100, 60);
    const after = position();
    expect(after).not.toEqual(before);
    key('z');
    expect(position()).toEqual(before);
    key('y');
    expect(position()).toEqual(after);
  });

  it('clicking a table without moving it is not an edit', async () => {
    await open();
    addTable('a');
    click('btn-er-undo');
    fireEvent.mouseDown(first(), { clientX: 0, clientY: 0 });
    fireEvent.mouseUp(screen.getByTestId('er-diagram-canvas'));
    expect(disabled('btn-er-redo')).toBe(false);
    expect(disabled('btn-er-undo')).toBe(true);
  });

  it('New, From Database and From File clear both stacks', async () => {
    await open();
    const history = () => {
      addTable('a');
      addTable('b');
      click('btn-er-undo');
      expect([disabled('btn-er-undo'), disabled('btn-er-redo')]).toEqual([false, false]);
    };
    const cleared = () => expect([disabled('btn-er-undo'), disabled('btn-er-redo')]).toEqual([true, true]);

    history();
    await openDatabase();
    await act(async () => click('btn-er-confirm-load-tables'));
    cleared();

    history();
    await openFile([nodes[0]]);
    expect(names()).toEqual(['t0']);
    cleared();

    history();
    click('btn-new-er-diagram');
    click('btn-er-new-dont-save');
    expect(names()).toEqual([]);
    cleared();
  });

  it('asks before a file or database replaces a diagram with tables; Cancel keeps everything', async () => {
    await open();
    addTable('a');
    addTable('b');
    click('btn-er-undo');
    generateSql();
    const sql = preview()!.textContent;
    confirm.mockReturnValue(false);

    await openFile([nodes[0]]);
    expect(confirm).toHaveBeenLastCalledWith('Replace the current diagram with m.craftmodel? Unsaved changes will be lost.');
    await openDatabase();
    expect(confirm).toHaveBeenLastCalledWith('Replace the current diagram with main? Unsaved changes will be lost.');
    expect(screen.queryByTestId('er-load-tables-dialog')).not.toBeInTheDocument();

    expect(names()).toEqual(['t0', 't1', 'a']);
    expect(preview()!.textContent).toBe(sql);
    expect([disabled('btn-er-undo'), disabled('btn-er-redo')]).toEqual([false, false]);
    click('btn-er-redo');
    expect(names()).toEqual(['t0', 't1', 'a', 'b']);
  });

  it('does not ask when the diagram is empty', async () => {
    await open();
    await openDatabase();
    expect(confirm).toHaveBeenCalledTimes(1);
    click('btn-er-picker-clear');
    click('btn-new-er-diagram');
    click('btn-er-new-dont-save');
    confirm.mockClear();
    await openFile([]);
    await openDatabase();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('drops the DDL preview when the diagram is replaced, not while editing it', async () => {
    await open();
    generateSql();
    addTable('a');
    expect(preview()).toBeInTheDocument();

    await openDatabase();
    await act(async () => click('btn-er-confirm-load-tables'));
    expect(preview()).not.toBeInTheDocument();

    generateSql();
    await openFile([nodes[0]]);
    expect(preview()).not.toBeInTheDocument();

    generateSql();
    click('btn-new-er-diagram');
    click('btn-er-new-dont-save');
    expect(preview()).not.toBeInTheDocument();
  });

  it('keeps the diagram, history and DDL preview when a database load fails', async () => {
    await open();
    addTable('a');
    addTable('b');
    click('btn-er-undo');
    generateSql();
    const sql = preview()!.textContent;
    const phase6 = (window as any).unwalldbApi.phase6;
    phase6.buildERDiagram.mockResolvedValueOnce({ success: false, error: 'connection lost', nodes: [], edges: [] });

    await openDatabase();
    await act(async () => click('btn-er-confirm-load-tables'));

    expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('connection lost');
    expect(names()).toEqual(['t0', 't1', 'a']);
    expect(preview()!.textContent).toBe(sql);
    click('btn-er-redo');
    expect(names()).toEqual(['t0', 't1', 'a', 'b']);
  });

  it("lets the canvas fill the dialog height on the ER tab in 'all' mode", async () => {
    await open('all');
    const dialog = screen.getByTestId('sync-modeling-modal');
    expect(dialog).toHaveClass('p6-er-shell');
    const tab = screen.getByTestId('er-diagram-canvas').parentElement!.parentElement!; // past the row it shares with the relationships panel
    expect(tab).toHaveClass('p6-er-tab');
    expect(tab.parentElement).toHaveClass('dialog-shell-body');
    fireEvent.click(screen.getByTestId('tab-data-sync'));
    expect(dialog).not.toHaveClass('p6-er-shell');

    // jsdom has no layout, so check the rules themselves
    const css = readFileSync(resolve(__dirname, '../../src/renderer/components/phase6/phase6.css'), 'utf8');
    expect(css).toMatch(/\.dialog-shell\.p6-er-shell \{\s*height: calc\(100vh - 32px\);/);
    expect(css).toMatch(/\.p6-er-shell > \.dialog-shell-body > \.p6-er-tab > \.p6-er-main,[^{]*\{\s*flex: 1 1 0;/);
  });

  it('shows the zoom level and resets it to 80%, where it starts', async () => {
    await open();
    const label = screen.getByTestId('btn-er-zoom-reset');
    expect(label).toHaveTextContent('80%');
    click('btn-er-zoom-in');
    click('btn-er-zoom-in');
    expect(label).toHaveTextContent('100%');
    fireEvent.click(label);
    expect(label).toHaveTextContent('80%');
  });

  it('Export > SQL Script shows the preview with Save to File and Copy', async () => {
    await open();
    expect(screen.queryByTestId('btn-er-save-ddl')).not.toBeInTheDocument();
    click('btn-er-export-menu');
    click('btn-er-generate-ddl');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    const sql = screen.getByTestId('er-ddl-preview-box').textContent!;
    expect(sql).toContain('CREATE TABLE "t0"');
    expect(screen.getByTestId('btn-er-save-ddl')).toHaveTextContent('Save to File');
    await act(async () => click('btn-er-copy-ddl'));
    expect(writeText).toHaveBeenCalledWith(sql);
  });

  it('Export > Data Dictionary reveals the format and Export button', async () => {
    await open();
    const exportDataDictionary = vi.spyOn((window as any).unwalldbApi.phase6, 'exportDataDictionary');
    expect(screen.queryByTestId('select-dict-format')).not.toBeInTheDocument();
    click('btn-er-export-menu');
    click('btn-er-export-dictionary-menu');
    fireEvent.change(screen.getByTestId('select-dict-format'), { target: { value: 'markdown' } });
    await act(async () => click('btn-export-dictionary'));
    expect(exportDataDictionary).toHaveBeenCalledWith(expect.objectContaining({ format: 'markdown' }));
  });

  it('Open > From Database opens the table picker', async () => {
    await open();
    expect(screen.queryByTestId('er-load-tables-dialog')).not.toBeInTheDocument();
    click('btn-er-open-menu');
    await act(async () => click('btn-load-er-diagram'));
    expect(screen.getByTestId('er-load-tables-dialog')).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it.each(['load', 'add'])('the rows of the table picker have no tooltip (%s)', async (mode) => {
    await open();
    (window as any).unwalldbApi.table.listObjects = async () => ['t0', 't1', 'late'].map((name) => ({ name, kind: 'table' }));
    if (mode === 'load') await openDatabase();
    else await act(async () => click('btn-er-add-table'));
    const row = within(screen.getByTestId('er-load-tables-dialog')).getByText('late').closest('label')!;
    expect(row).not.toHaveAttribute('title');
    expect(row.querySelector('[title]')).toBeNull();
  });

  it('closes menus on Escape and outside click without closing the dialog', async () => {
    await open('all');
    for (const trigger of ['btn-er-open-menu', 'btn-er-export-menu']) {
      click(trigger);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      click(trigger);
      fireEvent.mouseDown(screen.getByTestId('er-diagram-canvas'));
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    }
    expect(onClose).not.toHaveBeenCalled();
  });
});
