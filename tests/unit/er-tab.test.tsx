/** ER Diagram is a workspace tab: it stays as it was behind other tabs, asks before unsaved work is lost, and follows a reconnect */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';
import { QueryExecutor } from '../../src/main/services/query/query-executor';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

const nodes = ['t0', 't1'].map((tableName) => ({
  tableName, x: 0, y: 0, width: 210, height: 80,
  columns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false }],
}));

let build: ReturnType<typeof vi.spyOn>;
let pick: ReturnType<typeof vi.spyOn>;
let write: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  window.localStorage.clear();
  let sessions = 0;
  const { connection, table, phase6, dialog, query } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
  ] as any);
  vi.spyOn(connection, 'connect').mockImplementation(
    async () => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: 'sqlite' } }) as any
  );
  vi.spyOn(connection, 'disconnect').mockResolvedValue(undefined as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['main', 'other']);
  vi.spyOn(table, 'listObjects').mockResolvedValue(nodes.map((n) => ({ name: n.tableName, kind: 'table' })) as any);
  build = vi.spyOn(phase6, 'buildERDiagram').mockImplementation(async () => ({
    success: true, database: 'main', dialect: 'sqlite', nodes, edges: [], ddlScript: '', executionTimeMs: 1,
  }));
  pick = vi.spyOn(dialog!, 'pickSaveFile').mockResolvedValue({ canceled: false, filePath: 'C:/x/main.craftmodel' });
  write = vi.spyOn(query, 'saveSqlFile').mockResolvedValue({ success: true, filePath: 'C:/x/main.craftmodel' });
});
afterEach(() => vi.restoreAllMocks());

const TAB = 'er_p1_main';
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const tabItems = (type: string) => screen.queryAllByTestId(new RegExp(`^tab-item-${type}_`));
const erTab = () => screen.getByTestId(`er-tab-${TAB}`);
const tables = () => [...erTab().querySelectorAll('.p6-er-node-header')].map((el) => el.textContent?.trim());
const zoom = () => within(erTab()).getByTestId('btn-er-zoom-reset').textContent;
const isDirty = () => within(screen.getByTestId(`tab-item-${TAB}`)).queryByTestId(`tab-dirty-${TAB}`) !== null;
const key = (k: string, code: string, extra: KeyboardEventInit = {}) =>
  act(async () => void fireEvent.keyDown(document.body, { key: k, code, ...extra }));
const undo = () => key('z', 'KeyZ', { ctrlKey: true });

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
async function fromSidebar(item: string, database = 'main') {
  if (!screen.queryByTestId(`sidebar-db-p1-${database}`)) {
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
  }
  await act(async () => void fireEvent.contextMenu(await screen.findByTestId(`sidebar-db-p1-${database}`)));
  await click(item);
}
async function openEr() {
  await fromSidebar('ctx-db-er');
  await screen.findByTestId(`er-tab-${TAB}`);
  await waitFor(() => expect(tables().length).toBeGreaterThan(0));
}
/** Adds a table; it follows the mouse until it is placed */
async function addTable(name: string, place = true) {
  await click('btn-er-create-table');
  fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: name } });
  await click('btn-er-confirm-add-table');
  if (place) await key('Escape', 'Escape');
}
const requestClose = () => act(async () => void fireEvent.click(screen.getByTestId(`tab-close-${TAB}`)));
const openFile = (text: string) =>
  act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
      target: { files: [{ name: 'm.craftmodel', text: async () => text }] },
    });
  });

describe('ER Diagram tab', () => {
  const expectOneErTabInFront = () => {
    expect(tabItems('er')).toHaveLength(1);
    expect(tabItems('er')[0]).toHaveTextContent('ER: main');
    expect(tabItems('er')[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('sync-modeling-modal')).toBeNull();
    expect(screen.queryByTestId('workspace-container')).toBeNull();
  };

  it('opens once per database from the sidebar, the toolbar and the command palette', async () => {
    await start();
    await openEr();
    expectOneErTabInFront();

    await click('tab-item-browser_s1_main');
    await click('toolbar-model-btn');
    await click('toolbar-model-er');
    expectOneErTabInFront();

    await click('tab-item-browser_s1_main');
    await key('k', 'KeyK', { ctrlKey: true });
    await act(async () => void fireEvent.click(screen.getByText('ER Diagram & Data Dictionary')));
    expectOneErTabInFront();

    await fromSidebar('ctx-db-er', 'other');
    expect(tabItems('er').map((t) => t.textContent)).toEqual(['ER: main', 'ER: other']);
  });

  it('keeps the diagram, zoom and undo history behind another tab', async () => {
    await start();
    await openEr();
    await addTable('extra');
    await click('btn-er-zoom-in');
    expect(zoom()).toBe('90%');
    await click('tab-item-browser_s1_main');
    expect(erTab()).toHaveAttribute('inert');
    await click(`tab-item-${TAB}`);
    expect(erTab()).not.toHaveAttribute('inert');
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(zoom()).toBe('90%');
    expect(build).toHaveBeenCalledTimes(1);
    await undo();
    expect(tables()).toEqual(['t0', 't1']);
  });

  it('leaves the keys of a SQL tab alone', async () => {
    await start();
    await openEr();
    const zone = { id: 'z1', shape: 'rect', color: '#3b82f6', x: 300, y: 300, width: 80, height: 80, label: 'Z' };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await openFile(JSON.stringify({ nodes, edges: [], zones: [zone] }));
    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId('er-zone-z1'), { button: 0 });
      fireEvent.mouseUp(window);
    });
    await addTable('extra', false);

    await click('toolbar-new-query-btn');
    expect(erTab()).toHaveAttribute('inert');
    await undo();
    await key('=', 'Equal', { ctrlKey: true });
    await key('Delete', 'Delete');
    // Esc must reach the tab in front, and not drop the tables being placed
    const escape = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
    window.addEventListener('keydown', escape);
    await key('Escape', 'Escape');
    window.removeEventListener('keydown', escape);
    expect(escape).toHaveReturnedWith(false);
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(zoom()).toBe('80%');
    expect(screen.getByTestId('er-zone-z1')).toBeInTheDocument();

    // still being placed, and the keys work again in front
    await click(`tab-item-${TAB}`);
    const before = (erTab().querySelectorAll('.p6-er-node')[2] as HTMLElement).style.left;
    fireEvent.mouseMove(screen.getByTestId('er-diagram-canvas'), { clientX: 700, clientY: 500 });
    expect((erTab().querySelectorAll('.p6-er-node')[2] as HTMLElement).style.left).not.toBe(before);
    await key('Escape', 'Escape');
    await key('=', 'Equal', { ctrlKey: true });
    expect(zoom()).toBe('90%');
    await key('Delete', 'Delete');
    expect(screen.queryByTestId('er-zone-z1')).toBeNull();
  });

  it('ignores its keys while a dialog is in front of it', async () => {
    await start();
    await openEr();
    await addTable('extra');
    await click('toolbar-backup-btn');
    await screen.findByTestId('admin-diagnostics-modal');
    await undo();
    await key('=', 'Equal', { ctrlKey: true });
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(zoom()).toBe('80%');
  });

  it('moves to the new session after a reconnect, with the diagram as it was', async () => {
    await start();
    await openEr();
    await addTable('extra');
    const menu = async (item: string) => {
      await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
      await act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText(item)));
    };
    await menu('Disconnect');
    await click('confirm-dialog-ok');
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(isDirty()).toBe(true);
    expect(build).toHaveBeenCalledTimes(1);

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await click(`tab-item-${TAB}`);
    await click('btn-er-open-menu');
    await click('btn-load-er-diagram');
    await click('btn-er-confirm-load-tables');
    expect(build).toHaveBeenLastCalledWith('s2', 'main');
    expect(isDirty()).toBe(false);
  });
});

describe('unsaved ER diagram', () => {
  it('is clean after a load, unsaved after an edit, and clean again after undoing it', async () => {
    await start();
    await openEr();
    expect(isDirty()).toBe(false);
    await addTable('extra');
    expect(isDirty()).toBe(true);
    // asking for the tab again does not clear the mark
    await openEr();
    expect(isDirty()).toBe(true);
    await undo();
    expect(isDirty()).toBe(false);
    await requestClose();
    expect(tabItems('er')).toHaveLength(0);
  });

  it('stays open when the save is cancelled or fails, and closes once saved', async () => {
    await start();
    await openEr();
    await addTable('extra');

    pick.mockResolvedValueOnce({ canceled: true });
    await requestClose();
    await click('unsaved-save-btn');
    expect(write).not.toHaveBeenCalled();
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(isDirty()).toBe(true);

    write.mockResolvedValueOnce({ success: false, error: 'disk full' });
    await requestClose();
    await click('unsaved-save-btn');
    expect(tables()).toEqual(['t0', 't1', 'extra']);
    expect(isDirty()).toBe(true);
    expect(erTab()).toHaveTextContent('disk full');

    await requestClose();
    await click('unsaved-save-btn');
    expect(tabItems('er')).toHaveLength(0);
  });

  it('Save & New keeps the diagram when the save is cancelled', async () => {
    await start();
    await openEr();
    pick.mockResolvedValueOnce({ canceled: true });
    await click('btn-new-er-diagram');
    await click('btn-er-new-save');
    expect(tables()).toEqual(['t0', 't1']);
    await click('btn-new-er-diagram');
    await click('btn-er-new-save');
    expect(tables()).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('writes a .craftmodel file that opens again as it was', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'unwalldb-er-tab-'));
    try {
      const filePath = join(dir, 'main.craftmodel');
      pick.mockResolvedValue({ canceled: false, filePath });
      write.mockImplementation((payload: any) => new QueryExecutor().saveSqlFile(payload));
      await start();
      await openEr();
      await addTable('ลูกค้า');
      await click('btn-er-export-menu');
      await click('btn-er-save-model');
      expect(pick).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultPath: 'main.craftmodel',
          filters: [expect.objectContaining({ extensions: ['craftmodel'] })],
        })
      );
      expect(isDirty()).toBe(false);

      const bytes = readFileSync(filePath);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      expect(JSON.parse(text).format).toBe('unwalldb-er-model');
      const boxes = () => [...erTab().querySelectorAll<HTMLElement>('.p6-er-node')].map((el) => [el.style.left, el.style.top]);
      const saved = boxes();
      await click('btn-auto-layout-er');
      await addTable('t3');
      expect(isDirty()).toBe(true);
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await openFile(text);
      expect(tables()).toEqual(['t0', 't1', 'ลูกค้า']);
      expect(boxes()).toEqual(saved);
      expect(isDirty()).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the other modeling tools', () => {
  it('still open as a modal', async () => {
    await start();
    await fromSidebar('ctx-db-sync');
    expect(within(await screen.findByTestId('sync-modeling-modal')).getByTestId('tab-data-sync')).toBeInTheDocument();
    await click('p6-sync-close-btn');
    await click('toolbar-model-btn');
    await click('toolbar-model-profiling');
    expect(await screen.findByTestId('sync-modeling-modal')).toHaveTextContent('Column Profiling');
    expect(tabItems('er')).toHaveLength(0);
  });
});
