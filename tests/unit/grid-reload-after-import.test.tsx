import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid, type ImportedTarget } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';

const tab: WorkspaceTab = {
  id: 'tab-imp',
  title: 'users',
  type: 'table',
  environment: 'dev',
  isDirty: false,
  sessionId: 's1',
  database: 'shop',
  data: { tableName: 'users', dialect: 'mysql' },
};
const target: ImportedTarget = { sessionId: 's1', database: 'shop', table: 'users' };

describe('Open grid after an import', () => {
  // jsdom has no layout; the virtualizer needs a height to render rows
  beforeAll(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const setup = async () => {
    const query = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async () => ({
      rows: [{ id: 1 }],
      columns: [{ name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true }],
      primaryKeys: ['id'],
      totalRowCount: 1,
      page: 1,
      limit: 100,
      executionTimeMs: 1,
    }));
    const ui = (importedTarget: ImportedTarget | null) => (
      <WorkspaceProvider>
        <VirtualDataGrid tab={tab} importedTarget={importedTarget} />
      </WorkspaceProvider>
    );
    const view = render(ui(null));
    await act(async () => {});
    query.mockClear();
    const imported = (t: ImportedTarget) =>
      act(async () => {
        view.rerender(ui(t));
      });
    return { query, imported };
  };

  it('reloads once when its own table was imported into', async () => {
    const { query, imported } = await setup();
    await imported({ ...target });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('ignores another connection, database or table', async () => {
    const { query, imported } = await setup();
    await imported({ ...target, sessionId: 's2' });
    await imported({ ...target, database: 'other' });
    await imported({ ...target, table: 'orders' });
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves a grid with unsaved edits alone', async () => {
    const { query, imported } = await setup();
    fireEvent.click(screen.getByTestId('data-cell-0-id'));
    fireEvent.click(screen.getByTestId('grid-delete-row-btn'));
    await imported({ ...target });
    expect(query).not.toHaveBeenCalled();
    expect(screen.getByTestId('sql-preview-apply-btn')).toBeInTheDocument();
  });

  it('drops a reload that returns after the user started adding a row', async () => {
    const { query, imported } = await setup();
    let respond!: (res: any) => void;
    query.mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
    await imported({ ...target });
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    await act(async () =>
      respond({ rows: [{ id: 9 }], columns: [], primaryKeys: ['id'], totalRowCount: 1, page: 1, limit: 100 })
    );
    expect(screen.getByTestId('data-cell-0-id')).toHaveTextContent('1');
    expect(screen.getByTestId('data-cell-1-id')).toBeInTheDocument();
  });

  it.each(['Enter', 'Escape'])('keeps a newly added row (editor closed with %s)', async (key) => {
    const { query, imported } = await setup();
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    fireEvent.keyDown(screen.getByTestId('cell-editor-input'), { key });
    await imported({ ...target });
    expect(query).not.toHaveBeenCalled();
    expect(screen.getByTestId('data-cell-1-id')).toBeInTheDocument();
  });
});
