import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { openObjectsPage } from '../helpers/open-objects-page';

// jsdom has no layout; the virtualizer needs a height to render rows
beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let query: ReturnType<typeof vi.spyOn>;
let apply: ReturnType<typeof vi.spyOn>;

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
  query = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async (o) => ({
    rows: [{ id: 1, name: `${o.table}-row` }],
    columns: [
      { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
      { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
    ],
    primaryKeys: ['id'],
    totalRowCount: 1,
    page: 1,
    limit: 100,
    executionTimeMs: 1,
  }));
  apply = vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({
    success: true,
    appliedCount: 1,
    statements: [],
  });
});
afterEach(() => vi.restoreAllMocks());

const TAB_A = 'table_s1_main_alpha';
const TAB_B = 'table_s1_main_beta';
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
// Falls back to the whole screen so these tests also run against a build that mounts one grid
const grid = (tabId: string) => within(screen.queryByTestId(`table-tab-${tabId}`) ?? document.body);
const ctrlS = () => act(async () => void fireEvent.keyDown(window, { key: 's', ctrlKey: true }));

async function openBoth() {
  await act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
  await openObjectsPage('p1', 'main');
  const browser = screen.getByTestId('object-browser');
  const browserTab = screen.getByTestId('tab-item-browser_s1_main');
  await act(async () => void fireEvent.doubleClick(within(browser).getByTestId('ob-row-alpha')));
  await act(async () => void fireEvent.click(browserTab));
  await act(async () => void fireEvent.doubleClick(screen.getByTestId('ob-row-beta')));
  await click(`tab-item-${TAB_A}`);
}

const stageDelete = async (tabId: string) => {
  await act(async () => void fireEvent.click(grid(tabId).getByTestId('data-cell-0-name')));
  await act(async () => void fireEvent.click(grid(tabId).getByTestId('grid-delete-row-btn')));
};
const switchAwayAndBack = async () => {
  await click(`tab-item-${TAB_B}`);
  await click(`tab-item-${TAB_A}`);
};
const appliedTables = () => apply.mock.calls.map((c: any) => c[0].table);

describe('Table tabs keep their unsaved edits', () => {
  it('keeps a staged edit across a tab switch, and can still save it', async () => {
    await openBoth();
    await stageDelete(TAB_A);
    await switchAwayAndBack();
    expect(grid(TAB_A).getByTestId('sql-preview-badge')).toHaveTextContent('1 unsaved change');
    await ctrlS();
    expect(appliedTables()).toEqual(['alpha']);
  });

  it('Ctrl+S saves only the grid in front', async () => {
    await openBoth();
    await stageDelete(TAB_A);
    await click(`tab-item-${TAB_B}`);
    await stageDelete(TAB_B);
    await ctrlS();
    expect(appliedTables()).toEqual(['beta']);
  });

  it('reloads a clean grid on return, but not one with edits', async () => {
    await openBoth();
    query.mockClear();
    await switchAwayAndBack();
    expect(query.mock.calls.map((c: any) => c[0].table)).toEqual(['beta', 'alpha']);
    await stageDelete(TAB_A);
    query.mockClear();
    await switchAwayAndBack();
    expect(query.mock.calls.map((c: any) => c[0].table)).toEqual(['beta']);
  });
});

describe('Tab close prompt: Save on a table tab', () => {
  it('applies the staged changes of a background tab, then closes it', async () => {
    await openBoth();
    await stageDelete(TAB_A);
    await click(`tab-item-${TAB_B}`);
    await click(`tab-close-${TAB_A}`);
    await click('unsaved-save-btn');
    expect(appliedTables()).toEqual(['alpha']);
    expect(screen.queryByTestId(`tab-item-${TAB_A}`)).toBeNull();
  });

  it('keeps the tab, in front with the error, when the save fails', async () => {
    apply.mockResolvedValue({ success: false, appliedCount: 0, error: 'row is locked', statements: [] });
    await openBoth();
    await stageDelete(TAB_A);
    await click(`tab-item-${TAB_B}`);
    await click(`tab-close-${TAB_A}`);
    await click('unsaved-save-btn');
    expect(screen.queryByTestId('unsaved-changes-dialog')).toBeNull();
    expect(screen.getByTestId(`table-tab-${TAB_A}`).hasAttribute('inert')).toBe(false);
    expect(grid(TAB_A).getByTestId('sql-preview-footer')).toHaveTextContent('row is locked');
  });
});

describe('Closing the window', () => {
  const requestClose = () => {
    const calls = vi.mocked(window.unwalldbApi.window.onCloseRequest).mock.calls;
    return act(async () => calls[calls.length - 1][0]());
  };
  const confirmClose = () => window.unwalldbApi.window.confirmClose;
  const lastUnsaved = () => vi.mocked(window.unwalldbApi.window.setUnsaved).mock.lastCall?.[0];

  it('reports whether anything is unsaved', async () => {
    await openBoth();
    expect(lastUnsaved()).toBe(false);
    await stageDelete(TAB_A);
    expect(lastUnsaved()).toBe(true);
  });

  it('closes at once when nothing is unsaved', async () => {
    await openBoth();
    await requestClose();
    expect(screen.queryByTestId('unsaved-changes-dialog')).toBeNull();
    expect(confirmClose()).toHaveBeenCalledTimes(1);
  });

  it('Cancel keeps the window and the edits; Discard closes', async () => {
    await openBoth();
    await stageDelete(TAB_A);
    await requestClose();
    await click('unsaved-cancel-btn');
    expect(confirmClose()).not.toHaveBeenCalled();
    await requestClose();
    await click('unsaved-discard-btn');
    expect(confirmClose()).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
  });

  it('Save All saves every dirty grid, then closes', async () => {
    await openBoth();
    await stageDelete(TAB_A);
    await click(`tab-item-${TAB_B}`);
    await stageDelete(TAB_B);
    await requestClose();
    expect(screen.getByTestId('unsaved-save-btn')).toHaveTextContent('Save All');
    await click('unsaved-save-btn');
    expect(appliedTables()).toEqual(['alpha', 'beta']);
    expect(confirmClose()).toHaveBeenCalledTimes(1);
  });

  it('Save All does not close when a save fails', async () => {
    apply.mockResolvedValue({ success: false, appliedCount: 0, error: 'row is locked', statements: [] });
    await openBoth();
    await stageDelete(TAB_A);
    await requestClose();
    await click('unsaved-save-btn');
    expect(confirmClose()).not.toHaveBeenCalled();
  });
});
