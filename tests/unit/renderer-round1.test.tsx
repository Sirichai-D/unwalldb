import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { ServerObjectsModal } from '../../src/renderer/components/objects/ServerObjectsModal';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import type { TableColumnMeta } from '../../src/shared/types/table';

// Lets one test break something outside every tab
const crashShell = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/renderer/components/shell/StatusBar', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/renderer/components/shell/StatusBar')>();
  return {
    ...real,
    StatusBar: () => {
      if (crashShell.on) throw new Error('boom in shell');
      return <real.StatusBar />;
    },
  };
});

// Lets one test make one table's grid throw while rendering, the rest stay real
const crash = vi.hoisted(() => ({ table: '' }));
vi.mock('../../src/renderer/components/grid/InspectorDrawer', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/renderer/components/grid/InspectorDrawer')>();
  return {
    ...real,
    InspectorDrawer: (props: any) => {
      if (crash.table && props.selectedCell?.value === `${crash.table}-row`) throw new Error('boom in grid');
      return <real.InspectorDrawer {...props} />;
    },
  };
});

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});
beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  crash.table = '';
  crashShell.on = false;
});
afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));

const result = (rows: Record<string, any>[], columns: TableColumnMeta[], extra: object = {}) => ({
  rows,
  columns,
  primaryKeys: ['id'],
  totalRowCount: rows.length,
  page: 1,
  limit: 1000,
  executionTimeMs: 1,
  ...extra,
});

const col = (name: string, type: string, isPrimaryKey = false): TableColumnMeta => ({
  name,
  type,
  nullable: !isPrimaryKey,
  isPrimaryKey,
});

async function renderGrid() {
  await act(async () => {
    render(
      <WorkspaceProvider>
        <VirtualDataGrid
          tab={{ id: 't', title: 'items', type: 'table', environment: 'dev', isDirty: false, data: { tableName: 'items', dialect: 'mysql' } }}
        />
      </WorkspaceProvider>
    );
  });
}

describe('A1: grid cell editing', () => {
  const columns = [
    col('id', 'BIGINT UNSIGNED', true),
    col('price', 'DECIMAL(10,2)'),
    col('meta', 'JSON'),
    col('flag', 'TINYINT(1)'),
    col('span', 'INTERVAL'),
    col('qty', 'INT(11)'),
    col('note', 'TEXT'),
  ];
  const row = { id: '9007199254740993', price: '12.50', meta: { a: 1 }, flag: 0, span: '1 day', qty: 5, note: null };
  let apply: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue(result([row], columns));
    apply = vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({ success: true, appliedCount: 1, statements: [] });
    await renderGrid();
  });

  const open = (name: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(`data-cell-0-${name}`)));
  const editor = () => (screen.queryByTestId('cell-editor-input') ?? screen.getByTestId('cell-editor-select')) as HTMLInputElement;
  const type = async (name: string, text: string) => {
    await open(name);
    await act(async () => void fireEvent.change(editor(), { target: { value: text } }));
    await act(async () => void fireEvent.keyDown(editor(), { key: 'Enter' }));
  };

  it('stages nothing when a cell is opened and committed unchanged', async () => {
    for (const c of columns) {
      await open(c.name);
      await act(async () => void fireEvent.blur(editor()));
      expect(screen.queryByTestId('sql-preview-footer'), c.name).not.toBeInTheDocument();
    }
  });

  it('shows a JSON object as JSON text', async () => {
    await open('meta');
    expect(editor().value).toBe('{"a":1}');
  });

  it('keeps BIGINT and DECIMAL as typed, and saves them as strings', async () => {
    await type('id', '9007199254740995');
    await type('price', '13.10');
    await type('qty', '7');
    await type('span', '2 days');
    await click('sql-preview-apply-btn');
    expect((apply.mock.calls[0] as any)[0].operations[0].changes).toStrictEqual({
      id: '9007199254740995',
      price: '13.10',
      qty: 7,
      span: '2 days',
    });
  });

  it('drops the staged change when the original is typed back', async () => {
    await type('qty', '7');
    await type('meta', '{"a":2}');
    await type('flag', 'true');
    await type('qty', '5');
    await type('meta', '{"a":1}');
    await type('flag', 'false');
    expect(screen.queryByTestId('sql-preview-footer')).not.toBeInTheDocument();
  });
});

describe('A10: grid filter and sort', () => {
  const columns = [col('id', 'INTEGER', true), col('name', 'TEXT')];
  let query: ReturnType<typeof vi.spyOn>;
  const last = () => (query.mock.calls.at(-1) as any)[0];

  beforeEach(async () => {
    query = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async (o) =>
      result([{ id: 1, name: `p${o.page}` }], columns, { totalRowCount: 5000, page: o.page })
    );
    await renderGrid();
    await click('pagination-next-btn');
    query.mockClear();
  });

  const addFilter = async (value: string) => {
    await click('grid-toggle-filter-btn');
    await click('filter-add-btn');
    await act(async () => void fireEvent.change(screen.getByTestId(/filter-value-input/), { target: { value } }));
    await click('filter-apply-btn');
  };

  it('header click fetches the new order from page 1, and shows rows in server order', async () => {
    query.mockImplementation(async () => result([{ id: '9', name: 'a' }, { id: '10', name: 'b' }], columns));
    await click('grid-header-id');
    expect(query).toHaveBeenCalledTimes(1);
    expect(last()).toMatchObject({ page: 1, orderBy: [{ column: 'id', direction: 'ASC' }] });
    expect(screen.getByTestId('data-cell-0-id')).toHaveTextContent('9');
  });

  it('applying, toggling and clearing a filter fetch the new values from page 1', async () => {
    await addFilter('bob');
    expect(last()).toMatchObject({ page: 1, filters: [{ column: 'id', operator: '=', value: 'bob' }] });
    await click('filter-master-toggle');
    expect(last().filters).toEqual([]);
    await click('filter-master-toggle');
    expect(last().filters).toHaveLength(1);
    await click('filter-clear-all-btn');
    expect(last().filters).toEqual([]);
  });

  it('adding a condition that has no value yet does not fetch', async () => {
    await click('grid-toggle-filter-btn');
    await click('filter-add-btn');
    expect(query).not.toHaveBeenCalled();
  });

  it('Clear All also cancels a filter still waiting to be applied', async () => {
    await addFilter('bob');
    vi.useFakeTimers();
    try {
      await act(async () => void fireEvent.change(screen.getByTestId(/filter-value-input/), { target: { value: 'eve' } }));
      await click('filter-clear-all-btn');
      await act(async () => void vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }
    expect(last().filters).toEqual([]);
  });

  it('keeps the filter row when Clear All is cancelled', async () => {
    await addFilter('bob');
    await click('data-cell-0-name');
    await click('grid-delete-row-btn');
    await click('filter-clear-all-btn');
    await click('grid-draft-guard-cancel');
    expect(screen.getByTestId(/filter-value-input/)).toHaveValue('bob');
  });

  it('does not move rows under an edit started while a sort was loading', async () => {
    let finish!: () => void;
    query.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(result([{ id: 7, name: 'sorted' }], columns))))
    );
    query.mockImplementation(async () => result([{ id: 7, name: 'sorted' }], columns));
    await click('grid-header-id');
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('data-cell-0-name')));
    await act(async () => finish());
    expect(screen.getByTestId('cell-editor-input')).toHaveValue('p2');
    await act(async () => void fireEvent.keyDown(screen.getByTestId('cell-editor-input'), { key: 'Escape' }));
    expect(screen.getByTestId('data-cell-0-name')).toHaveTextContent('sorted');
  });

  it('ignores a slow response that arrives after a newer one', async () => {
    let finishSlow!: () => void;
    query.mockImplementationOnce(
      () => new Promise((resolve) => (finishSlow = () => resolve(result([{ id: 1, name: 'stale' }], columns))))
    );
    query.mockImplementationOnce(async () => result([{ id: 1, name: 'fresh' }], columns));
    await click('grid-header-id');
    await click('grid-header-id');
    await act(async () => finishSlow());
    expect(screen.getByTestId('data-cell-0-name')).toHaveTextContent('fresh');
  });

  it('still asks before sorting away staged edits', async () => {
    await click('data-cell-0-name');
    await click('grid-delete-row-btn');
    await click('grid-header-id');
    expect(screen.getByTestId('grid-draft-guard-banner')).toBeInTheDocument();
    expect(query).not.toHaveBeenCalled();
    await click('grid-draft-guard-discard');
    expect(last()).toMatchObject({ page: 1, orderBy: [{ column: 'id', direction: 'ASC' }] });
  });
});

describe('B4: confirmations', () => {
  it('Drop View asks first', async () => {
    const dropObject = vi.fn(async () => ({ success: true, executionTimeMs: 1 }));
    (window as any).unwalldbApi = { ...window.unwalldbApi, objects: { ...window.unwalldbApi.objects, dropObject } };
    render(<ServerObjectsModal isOpen sessionId="s1" database="app_db" dialect="mysql" onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId('obj-view-name-input'), { target: { value: 'v_users' } });
    await click('obj-view-drop-btn');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('app_db.v_users');
    await click('confirm-dialog-cancel');
    expect(dropObject).not.toHaveBeenCalled();
    await click('obj-view-drop-btn');
    await click('confirm-dialog-ok');
    expect(dropObject).toHaveBeenCalledWith('s1', 'view', 'v_users', 'app_db');
  });

  const phase6 = (overrides: object) => {
    const api = {
      executeStructureSync: vi.fn(async () => ({ success: true, executedStatements: 1, errors: [], executionTimeMs: 1 })),
      executeDataSync: vi.fn(async () => ({ success: true, appliedStatements: 1, affectedRows: 1, errors: [], executionTimeMs: 1 })),
      ...overrides,
    };
    (window as any).unwalldbApi = { ...window.unwalldbApi, phase6: api };
    return api;
  };

  it('Structure Sync leaves DROPs unchecked and confirms what will run', async () => {
    const ddl = [
      'ALTER TABLE `a` ADD COLUMN `drop` TEXT;',
      'ALTER TABLE `a` DROP COLUMN `old`;',
      'DROP TABLE IF EXISTS `gone`;',
      'ALTER TABLE `b` DROP PRIMARY KEY;',
      'ALTER TABLE `b` ADD PRIMARY KEY (`id`, `k`);',
      'ALTER TABLE "c" ALTER COLUMN "x" DROP NOT NULL;',
    ];
    const api = phase6({
      compareStructure: vi.fn(async () => ({ success: true, items: [], totalDdlStatements: ddl, executionTimeMs: 1 })),
    });
    render(<SyncAndModelingModal isOpen sessionId="s1" database="shop" dialect="mysql" initialTab="structure" onClose={vi.fn()} />);
    await click('btn-compare-structure');
    const boxes = () => ddl.map((_, i) => (screen.getByTestId(`ddl-check-${i}`) as HTMLInputElement).checked);
    expect(boxes()).toEqual([true, false, false, false, false, true]);

    // the two halves of a primary key change are checked together
    await click('ddl-check-4');
    expect(boxes()).toEqual([true, false, false, true, true, true]);

    await click('btn-exec-structure-sync');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('shop');
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('1 DROP');
    expect(api.executeStructureSync).not.toHaveBeenCalled();
    await click('confirm-dialog-ok');
    expect((api.executeStructureSync.mock.calls[0] as any)[0].ddlStatements).toEqual([ddl[0], ddl[3], ddl[4], ddl[5]]);
  });

  it('Data Sync confirms the target and row counts', async () => {
    const api = phase6({
      compareData: vi.fn(async () => ({
        success: true,
        tableName: 'users',
        primaryKeys: ['id'],
        insertCount: 2,
        updateCount: 3,
        deleteCount: 4,
        identicalCount: 0,
        rowDiffs: [],
        syncSqlStatements: ['DELETE FROM users'],
        executionTimeMs: 1,
      })),
    });
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'users', kind: 'table' }] as any);
    render(<SyncAndModelingModal isOpen sessionId="s1" database="shop" dialect="mysql" initialTab="data" onClose={vi.fn()} />);
    await act(async () => {});
    await click('btn-compare-data');
    await click('btn-exec-data-sync');
    const dialog = screen.getByTestId('confirm-dialog');
    for (const text of ['shop.users', '2 insert', '3 update', '4 delete']) expect(dialog).toHaveTextContent(text);
    expect(api.executeDataSync).not.toHaveBeenCalled();
    await click('confirm-dialog-ok');
    expect(api.executeDataSync).toHaveBeenCalledTimes(1);
  });
});

describe('App: delete confirmation, error boundary, connection errors', () => {
  let connect: ReturnType<typeof vi.spyOn>;
  let remove: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: ':memory:', database: 'main', environment: 'prod' },
    ] as any);
    connect = vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
    remove = vi.spyOn(window.unwalldbApi.connection, 'deleteProfile');
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
      { name: 'alpha', kind: 'table' },
      { name: 'beta', kind: 'table' },
    ] as any);
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async (o) =>
      result([{ id: 1, name: `${o.table}-row` }], [col('id', 'INTEGER', true), col('name', 'TEXT')])
    );
  });

  const renderApp = () =>
    act(async () => {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>
      );
    });

  it('Delete Connection asks first', async () => {
    await renderApp();
    const openMenu = () => act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p1')));
    const choose = () => act(async () => void fireEvent.click(within(screen.getByTestId('sidebar-context-menu')).getByText('Delete Connection')));
    await openMenu();
    await choose();
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('Local');
    await click('confirm-dialog-cancel');
    expect(remove).not.toHaveBeenCalled();
    await openMenu();
    await choose();
    await click('confirm-dialog-ok');
    expect(remove).toHaveBeenCalledWith('p1');
  });

  it('shows why a connection from the Welcome page or the toolbar failed', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
    ] as any);
    window.localStorage.setItem('unwalldb:recent-objects', '[{"profileId":"p1","database":"main","time":0}]');
    connect.mockRejectedValue(new Error('Access denied for user'));
    await renderApp();
    await click('welcome-opened-p1/main');
    expect(screen.getByTestId('connection-sidebar')).toHaveTextContent('Access denied for user');

    connect.mockRejectedValue(new Error('Host unreachable'));
    await act(async () => void fireEvent.click(screen.getByTestId('sidebar-conn-p1')));
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-connect');
    expect(screen.getByTestId('connection-sidebar')).toHaveTextContent('Host unreachable');
  });

  it('an error outside the tabs shows a message instead of a white screen', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    crashShell.on = true;
    await renderApp();
    expect(screen.getByTestId('error-boundary')).toHaveTextContent('boom in shell');
    crashShell.on = false;
    await act(async () => void fireEvent.click(screen.getByText('Reload')));
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
  });

  it('a crashing tab shows its error and leaves the other tab and its edits alone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderApp();
    await openObjectsPage('p1', 'main');
    const browserTab = screen.getByTestId('tab-item-browser_s1_main');
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-alpha')));
    await act(async () => void fireEvent.click(browserTab));
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-beta')));

    const pane = (name: string) => within(screen.getByTestId(`table-tab-table_s1_main_${name}`));
    await click('tab-item-table_s1_main_alpha');
    await act(async () => void fireEvent.click(pane('alpha').getByTestId('data-cell-0-name')));
    await act(async () => void fireEvent.click(pane('alpha').getByTestId('grid-delete-row-btn')));

    await click('tab-item-table_s1_main_beta');
    crash.table = 'beta';
    await act(async () => void fireEvent.click(pane('beta').getByTestId('data-cell-0-name')));
    expect(pane('beta').getByTestId('error-boundary')).toHaveTextContent('boom in grid');
    expect(pane('alpha').getByTestId('sql-preview-footer')).toBeInTheDocument();

    crash.table = '';
    await act(async () => void fireEvent.click(pane('beta').getByText('Reload this tab')));
    expect(pane('beta').getByTestId('data-cell-0-name')).toHaveTextContent('beta-row');
  });
});
