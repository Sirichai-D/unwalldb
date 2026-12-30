import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid, type ImportedTarget } from '../../src/renderer/components/grid/VirtualDataGrid';
import { importJumpTarget } from '../../src/renderer/components/grid/import-boundary';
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

describe('importJumpTarget', () => {
  it('puts the last 5 old rows above the first imported row', () => {
    expect(importJumpTarget(240, 100)).toEqual({ page: 3, index: 35 });
    expect(importJumpTarget(25, 100)).toEqual({ page: 1, index: 20 });
  });
  it('starts the page at the first imported row when the old rows end on the page before', () => {
    expect(importJumpTarget(202, 100)).toEqual({ page: 3, index: 0 });
  });
  it('starts at the top when the table had fewer than 5 rows', () => {
    expect(importJumpTarget(3, 100)).toEqual({ page: 1, index: 0 });
    expect(importJumpTarget(0, 100)).toEqual({ page: 1, index: 0 });
  });
});

describe('Data Grid after an import: where the new rows start', () => {
  beforeAll(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  // 30 rows in all; the import added the last 5 (ids 26..30)
  const setup = async (total = 30, estimated = false) => {
    const query = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async (req: any) => {
      const start = (req.page - 1) * req.limit;
      const n = Math.max(0, Math.min(req.limit, total - start));
      return {
        rows: Array.from({ length: n }, (_, i) => ({ id: start + i + 1 })),
        columns: [{ name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true }],
        primaryKeys: ['id'],
        totalRowCount: total,
        isEstimatedCount: estimated && !req.exactCount,
        page: req.page,
        limit: req.limit,
        executionTimeMs: 1,
      };
    });
    const ui = (importedTarget: ImportedTarget | null) => (
      <WorkspaceProvider>
        <VirtualDataGrid tab={tab} importedTarget={importedTarget} initialLimit={100} />
      </WorkspaceProvider>
    );
    const view = render(ui(null));
    await act(async () => {});
    const imported = (t: ImportedTarget) =>
      act(async () => {
        view.rerender(ui(t));
      });
    return { query, imported };
  };
  const row = (i: number) => screen.getByTestId(`data-cell-${i}-id`).closest('.virtual-grid-row') as HTMLElement;

  it('offers a jump to the imported rows after rows were added', async () => {
    const { imported } = await setup();
    await imported({ ...target, added: 5, deleted: 0 });
    expect(screen.getByTestId('grid-import-bar')).toHaveTextContent('Imported 5 rows');
  });

  it('shows no bar when nothing was added or the table was emptied first', async () => {
    const { imported } = await setup();
    await imported({ ...target, added: 0, deleted: 0 });
    expect(screen.queryByTestId('grid-import-bar')).toBeNull();
    await imported({ ...target, added: 5, deleted: 25 });
    expect(screen.queryByTestId('grid-import-bar')).toBeNull();
  });

  it('jumps to the boundary, marks the first new row and tints the new rows', async () => {
    const { imported } = await setup();
    await imported({ ...target, added: 5, deleted: 0 });
    await act(async () => fireEvent.click(screen.getByTestId('grid-import-jump-btn')));
    expect(row(24).className).not.toMatch(/row-imported/);
    expect(row(25).className).toMatch(/row-import-first/);
    expect(row(25).className).toMatch(/row-imported/);
    expect(row(29).className).toMatch(/row-imported/);
    expect(row(26).className).not.toMatch(/row-import-first/);
  });

  it('clears sort and filter so the rows are in table order, and loads the right page', async () => {
    const { query, imported } = await setup(250);
    fireEvent.click(screen.getByTestId('grid-header-id'));
    await act(async () => {});
    await imported({ ...target, added: 10, deleted: 0 });
    query.mockClear();
    await act(async () => fireEvent.click(screen.getByTestId('grid-import-jump-btn')));
    const last = query.mock.calls.at(-1)![0] as any;
    expect(last.orderBy).toEqual([]);
    expect(last.filters).toEqual([]);
    expect(last.page).toBe(3);
  });

  it('asks for the exact count first when the total is an estimate', async () => {
    const { query, imported } = await setup(250, true);
    query.mockClear();
    await imported({ ...target, added: 10, deleted: 0 });
    await act(async () => fireEvent.click(screen.getByTestId('grid-import-jump-btn')));
    expect(query.mock.calls.some(([req]: any[]) => req.exactCount)).toBe(true);
    expect((query.mock.calls.at(-1)![0] as any).page).toBe(3);
  });

  it('the × closes the bar and removes the marks', async () => {
    const { imported } = await setup();
    await imported({ ...target, added: 5, deleted: 0 });
    await act(async () => fireEvent.click(screen.getByTestId('grid-import-jump-btn')));
    fireEvent.click(screen.getByTestId('grid-import-dismiss'));
    expect(screen.queryByTestId('grid-import-bar')).toBeNull();
    expect(row(25).className).not.toMatch(/row-imported/);
  });

  it('ignores an import into another table', async () => {
    const { imported } = await setup();
    await imported({ ...target, table: 'orders', added: 5, deleted: 0 });
    expect(screen.queryByTestId('grid-import-bar')).toBeNull();
  });
});
