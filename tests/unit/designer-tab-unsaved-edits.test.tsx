import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';

let load: ReturnType<typeof vi.spyOn>;
let apply: ReturnType<typeof vi.spyOn>;

const schema = (table: string) => ({
  database: 'main',
  tableName: table,
  columns: [
    { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
    { name: 'title', type: 'TEXT', notNull: false, primaryKey: false },
  ],
  indexes: [],
  foreignKeys: [],
});

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: ':memory:', database: 'main' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
    { name: 'alpha', kind: 'table' },
    { name: 'beta', kind: 'table' },
  ] as any);
  load = vi
    .spyOn(window.unwalldbApi.designer, 'getTableSchema')
    .mockImplementation(async (_s, _d, table) => schema(table) as any);
  apply = vi
    .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
    .mockResolvedValue({ success: true, executedCount: 1 } as any);
});
afterEach(() => vi.restoreAllMocks());

const BROWSER = 'browser_s1_main';
const TAB_A = 'designer_s1_main_alpha';
const TAB_B = 'designer_s1_main_beta';
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
// Falls back to the whole screen so these tests also run against a build that mounts one designer
const designer = (tabId: string) => within(screen.queryByTestId(`designer-tab-${tabId}`) ?? document.body);
const ctrlS = () => act(async () => void fireEvent.keyDown(window, { key: 's', ctrlKey: true }));
const nameOfColumn = (tabId: string, i = 1) => designer(tabId).getByTestId(`col-name-${i}`) as HTMLInputElement;
const rename = (tabId: string, value: string) =>
  act(async () => void fireEvent.change(nameOfColumn(tabId), { target: { value } }));
const isMarkedDirty = () => vi.mocked(window.unwalldbApi.window.setUnsaved).mock.lastCall?.[0];
const appliedSql = () => apply.mock.calls.map((c: any) => c[1].join(';'));

async function openApp() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
}

async function design(table: string) {
  await click(`tab-item-${BROWSER}`);
  await click(`ob-row-${table}`);
  await click('ob-design-btn');
  await act(() => vi.dynamicImportSettled());
  await screen.findAllByTestId('col-name-1');
}

async function openNewTable() {
  await click('toolbar-table-menu-btn');
  await click('toolbar-menu-new-table');
  await screen.findByTestId('table-schema-designer');
  return screen.getAllByTestId(/^tab-item-designer-new-/)[0].getAttribute('data-testid')!.slice('tab-item-'.length);
}

describe('Designer tabs keep their unsaved edits', () => {
  it('keeps an edit across a tab switch, and reopening focuses the same tab', async () => {
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'headline');
    await click(`tab-item-${BROWSER}`);
    await design('alpha');
    expect(screen.getAllByTestId(`tab-item-${TAB_A}`)).toHaveLength(1);
    expect(screen.getAllByTestId('table-schema-designer')).toHaveLength(1);
    expect(nameOfColumn(TAB_A).value).toBe('headline');
  });

  it('is dirty with a pending edit, and clean again once it is undone', async () => {
    await openApp();
    await design('alpha');
    expect(isMarkedDirty()).toBe(false);
    await rename(TAB_A, 'headline');
    expect(isMarkedDirty()).toBe(true);
    await rename(TAB_A, 'title');
    expect(isMarkedDirty()).toBe(false);
  });

  it('closes an untouched new table without asking, and asks once it was changed', async () => {
    await openApp();
    let id = await openNewTable();
    expect(isMarkedDirty()).toBe(false);
    await click(`tab-close-${id}`);
    expect(screen.queryByTestId('unsaved-changes-dialog')).toBeNull();
    expect(screen.queryByTestId(`tab-item-${id}`)).toBeNull();

    id = await openNewTable();
    await rename(id, 'label');
    expect(isMarkedDirty()).toBe(true);
    await click(`tab-close-${id}`);
    expect(screen.getByTestId('unsaved-changes-dialog')).toBeInTheDocument();
  });

  it('is not dirty while the schema is still loading, only once edited after', async () => {
    let arrive!: (s: unknown) => void;
    load.mockReturnValue(new Promise((resolve) => (arrive = resolve)) as any);
    await openApp();
    await click('ob-row-alpha');
    await click('ob-design-btn');
    await screen.findByTestId('table-schema-designer');
    expect(isMarkedDirty()).toBe(false);
    await act(async () => arrive(schema('alpha')));
    expect(isMarkedDirty()).toBe(false);
    await rename(TAB_A, 'headline');
    expect(isMarkedDirty()).toBe(true);
  });

  it('reloads a clean designer on return, but not one with edits', async () => {
    await openApp();
    await design('alpha');
    load.mockClear();
    await click(`tab-item-${BROWSER}`);
    await click(`tab-item-${TAB_A}`);
    expect(load).toHaveBeenCalledTimes(1);
    await rename(TAB_A, 'headline');
    load.mockClear();
    await click(`tab-item-${BROWSER}`);
    await click(`tab-item-${TAB_A}`);
    expect(load).not.toHaveBeenCalled();
    expect(nameOfColumn(TAB_A).value).toBe('headline');
  });

  it('keeps an edit that makes no SQL (a SQLite column comment) across a tab switch', async () => {
    await openApp();
    await design('alpha');
    await act(async () => void fireEvent.change(designer(TAB_A).getByTestId('col-comment-1'), { target: { value: 'shown to users' } }));
    await click(`tab-item-${BROWSER}`);
    await click(`tab-item-${TAB_A}`);
    expect((designer(TAB_A).getByTestId('col-comment-1') as HTMLInputElement).value).toBe('shown to users');
  });

  it('Ctrl+S applies only the designer in front', async () => {
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'a_col');
    await design('beta');
    await rename(TAB_B, 'b_col');
    await ctrlS();
    expect(appliedSql()).toHaveLength(1);
    expect(appliedSql()[0]).toContain('beta');
    // The hidden one still has its edit, unapplied
    expect(nameOfColumn(TAB_A).value).toBe('a_col');
  });
});

describe('Close prompt: Save on a designer tab', () => {
  it('applies the diff of a background designer, then closes it', async () => {
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'headline');
    await click(`tab-item-${BROWSER}`);
    await click(`tab-close-${TAB_A}`);
    await click('unsaved-save-btn');
    expect(appliedSql()).toHaveLength(1);
    expect(appliedSql()[0]).toContain('headline');
    expect(screen.queryByTestId(`tab-item-${TAB_A}`)).toBeNull();
    expect(isMarkedDirty()).toBe(false);
  });

  it('clears dirty after the Apply button', async () => {
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'headline');
    expect(isMarkedDirty()).toBe(true);
    await click('designer-save-btn');
    expect(isMarkedDirty()).toBe(false);
  });

  it('keeps the tab, in front with the error, when the apply fails', async () => {
    apply.mockResolvedValue({ success: false, executedCount: 0, error: 'table is locked' } as any);
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'headline');
    await click(`tab-item-${BROWSER}`);
    await click(`tab-close-${TAB_A}`);
    await click('unsaved-save-btn');
    expect(screen.queryByTestId('unsaved-changes-dialog')).toBeNull();
    expect(screen.getByTestId(`designer-tab-${TAB_A}`).hasAttribute('inert')).toBe(false);
    expect(designer(TAB_A).getByTestId('designer-status-msg')).toHaveTextContent('table is locked');
    expect(isMarkedDirty()).toBe(true);
  });

  it('Save All on app close applies the designer, then closes', async () => {
    await openApp();
    await design('alpha');
    await rename(TAB_A, 'headline');
    const calls = vi.mocked(window.unwalldbApi.window.onCloseRequest).mock.calls;
    await act(async () => calls[calls.length - 1][0]());
    await click('unsaved-save-btn');
    expect(appliedSql()).toHaveLength(1);
    expect(window.unwalldbApi.window.confirmClose).toHaveBeenCalledTimes(1);
  });
});

describe('Structure subview inside a table tab', () => {
  const TABLE = 'table_s1_main_alpha';
  let applyData: ReturnType<typeof vi.spyOn>;
  const order: string[] = [];

  beforeEach(() => {
    // jsdom has no layout; the virtualizer needs a height to render rows
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
    order.length = 0;
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
      rows: [{ id: 1, title: 'first' }],
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
        { name: 'title', type: 'TEXT', nullable: true, isPrimaryKey: false },
      ],
      primaryKeys: ['id'],
      totalRowCount: 1,
      page: 1,
      limit: 100,
      executionTimeMs: 1,
    } as any);
    applyData = vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockImplementation(async () => {
      order.push('data');
      return { success: true, appliedCount: 1, statements: [] };
    });
    apply.mockImplementation(async () => {
      order.push('schema');
      return { success: true, executedCount: 1 };
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as any).clientHeight;
    delete (HTMLElement.prototype as any).offsetHeight;
  });

  async function openTable() {
    await openApp();
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-alpha')));
  }
  const toStructure = async () => {
    await click('grid-subview-structure');
    await screen.findAllByTestId('col-name-1');
  };
  const editStructure = () =>
    act(async () => void fireEvent.change(screen.getByTestId('col-name-1'), { target: { value: 'headline' } }));
  const stageDelete = async () => {
    await click('data-cell-0-title');
    await click('grid-delete-row-btn');
  };
  const closeAndSave = async () => {
    await click(`tab-close-${TABLE}`);
    await click('unsaved-save-btn');
  };

  it('keeps a structure edit across subview and tab switches', async () => {
    await openTable();
    await toStructure();
    await editStructure();
    await click('grid-subview-data');
    await click('grid-subview-sql');
    await click(`tab-item-${BROWSER}`);
    await click(`tab-item-${TABLE}`);
    await click('grid-subview-structure');
    expect((screen.getByTestId('col-name-1') as HTMLInputElement).value).toBe('headline');
  });

  it('keeps a column comment across Data and back', async () => {
    await openTable();
    await toStructure();
    await act(async () => void fireEvent.change(screen.getByTestId('col-comment-1'), { target: { value: 'shown to users' } }));
    await click('grid-subview-data');
    await click('grid-subview-structure');
    expect((screen.getByTestId('col-comment-1') as HTMLInputElement).value).toBe('shown to users');
  });

  it('marks the tab dirty for a structure edit alone, and Save applies it', async () => {
    await openTable();
    await toStructure();
    await editStructure();
    await click('grid-subview-data');
    expect(isMarkedDirty()).toBe(true);
    await closeAndSave();
    expect(order).toEqual(['schema']);
    expect(screen.queryByTestId(`tab-item-${TABLE}`)).toBeNull();
  });

  it('still marks and saves data edits while Structure is mounted', async () => {
    await openTable();
    await toStructure();
    await click('grid-subview-data');
    await stageDelete();
    expect(isMarkedDirty()).toBe(true);
    await closeAndSave();
    expect(order).toEqual(['data']);
    expect(applyData).toHaveBeenCalledTimes(1);
  });

  it('Save writes data, then structure', async () => {
    await openTable();
    await stageDelete();
    await toStructure();
    await editStructure();
    await closeAndSave();
    expect(order).toEqual(['data', 'schema']);
  });

  it('stops at a failed data save, keeps both edits and shows the error', async () => {
    applyData.mockResolvedValue({ success: false, appliedCount: 0, error: 'row is locked', statements: [] });
    await openTable();
    await stageDelete();
    await toStructure();
    await editStructure();
    await closeAndSave();
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId('sql-preview-footer')).toHaveTextContent('row is locked');
    expect((screen.getByTestId('col-name-1') as HTMLInputElement).value).toBe('headline');
  });

  it('stays dirty when the data is saved but the structure fails', async () => {
    apply.mockResolvedValue({ success: false, executedCount: 0, error: 'table is locked' } as any);
    await openTable();
    await stageDelete();
    await toStructure();
    await editStructure();
    await click('grid-subview-data');
    await closeAndSave();
    expect(order).toEqual(['data']);
    expect(isMarkedDirty()).toBe(true);
    expect(screen.getByTestId('grid-structure-panel').hasAttribute('inert')).toBe(false);
    expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('table is locked');
  });

  it('Ctrl+S saves what is in front: data on Data, structure on Structure', async () => {
    await openTable();
    await stageDelete();
    await toStructure();
    await editStructure();
    await ctrlS();
    expect(order).toEqual(['schema']);
    await click('grid-subview-data');
    await ctrlS();
    expect(order).toEqual(['schema', 'data']);
  });

  it('Ctrl+S does not apply the structure of a hidden table tab', async () => {
    await openTable();
    await toStructure();
    await editStructure();
    await click(`tab-item-${BROWSER}`);
    await ctrlS();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('Data view follows a structure change applied from Structure', () => {
  const TABLE = 'table_s1_main_alpha';
  let data: ReturnType<typeof vi.spyOn>;
  let columns: string[];

  beforeEach(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
    columns = ['id', 'title'];
    data = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async () => ({
      rows: [Object.fromEntries(columns.map((c) => [c, c === 'id' ? 1 : `${c}-value`]))],
      columns: columns.map((c) => ({ name: c, type: 'TEXT', nullable: true, isPrimaryKey: c === 'id' })),
      primaryKeys: ['id'],
      totalRowCount: 1,
      page: 1,
      limit: 100,
      executionTimeMs: 1,
    }) as any);
    vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({ success: true, appliedCount: 1, statements: [] });
    apply.mockImplementation(async () => {
      columns = ['id', 'title', 'col_3'];
      return { success: true, executedCount: 1 };
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as any).clientHeight;
    delete (HTMLElement.prototype as any).offsetHeight;
  });

  async function openStructure() {
    await openApp();
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-alpha')));
    await click('grid-subview-structure');
    await screen.findAllByTestId('col-name-1');
  }
  const addColumnAndApply = async () => {
    await click('add-column-btn');
    await click('designer-save-btn');
  };
  const loadedNames = () => data.mock.calls.map((c: any) => c[0].table);

  it('shows the new column', async () => {
    await openStructure();
    await addColumnAndApply();
    await click('grid-subview-data');
    expect(screen.getByTestId('data-cell-0-col_3')).toHaveTextContent('col_3-value');
  });

  it('renames the tab, and loads by the new name from then on', async () => {
    await openStructure();
    data.mockClear();
    await act(async () => void fireEvent.change(screen.getByTestId('designer-table-name'), { target: { value: 'gamma' } }));
    await click('designer-save-btn');
    expect(screen.getByTestId(`tab-item-${TABLE}`)).toHaveTextContent('gamma');
    expect(loadedNames()).toEqual(['gamma']);
    await click(`tab-item-${BROWSER}`);
    await click(`tab-item-${TABLE}`);
    expect(loadedNames()).toEqual(['gamma', 'gamma']);
    expect((screen.getByTestId('designer-table-name') as HTMLInputElement).value).toBe('gamma');
  });

  it('waits for staged data edits, says so, and reloads once they are discarded', async () => {
    await openStructure();
    await click('grid-subview-data');
    await click('data-cell-0-title');
    await click('grid-delete-row-btn');
    await click('grid-subview-structure');
    data.mockClear();
    await addColumnAndApply();
    expect(data).not.toHaveBeenCalled();
    expect(screen.getByTestId('app-shell')).toHaveTextContent('data view is out of date');
    await click('grid-subview-data');
    await click('sql-preview-discard-btn');
    expect(screen.getByTestId('data-cell-0-col_3')).toBeInTheDocument();
  });
});
