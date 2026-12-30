import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { TableColumnMeta } from '../../src/shared/types/table';

const tab: WorkspaceTab = {
  id: 'tab-total',
  title: 'users',
  type: 'table',
  environment: 'dev',
  isDirty: false,
  data: { tableName: 'users', dialect: 'mysql' },
};

const columns: TableColumnMeta[] = [
  { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
  { name: 'name', type: 'TEXT', nullable: false, isPrimaryKey: false },
];
const rows = [
  { id: 1, name: 'Alice' },
  { id: 2, name: 'Bob' },
];

describe('VirtualDataGrid total after Apply Changes', () => {
  // jsdom has no layout; the virtualizer needs a height to render rows
  beforeAll(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  // The server keeps answering with the same number, like a row estimate that has not been refreshed yet
  const setup = async ({ total = 100, estimated = true, success = true } = {}) => {
    const server = { total, estimated };
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async (options) => ({
      rows: rows.map((r) => ({ ...r })),
      columns,
      primaryKeys: ['id'],
      totalRowCount: server.total,
      isEstimatedCount: server.estimated,
      page: options.page ?? 1,
      limit: options.limit ?? 100,
      executionTimeMs: 1,
      hasMore: true,
    }));
    vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({
      success,
      appliedCount: success ? 1 : 0,
      ...(success ? {} : { failedIndex: 0, error: 'boom' }),
      statements: [],
    });
    render(
      <WorkspaceProvider>
        <VirtualDataGrid tab={tab} />
      </WorkspaceProvider>
    );
    await act(async () => {});
    return server;
  };

  const footer = () => screen.getByText(/Total:/, { selector: 'span' });
  const addRow = () => {
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    const input = screen.getByTestId('cell-editor-input');
    fireEvent.change(input, { target: { value: 'Zed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  const deleteFirstRow = () => {
    fireEvent.click(screen.getByTestId('data-cell-0-name'));
    fireEvent.click(screen.getByTestId('grid-delete-row-btn'));
  };
  const apply = () =>
    act(async () => {
      fireEvent.click(screen.getByTestId('sql-preview-apply-btn'));
    });
  const refresh = () =>
    act(async () => {
      fireEvent.click(screen.getByTestId('grid-refresh-btn'));
    });

  it('adds an inserted row to the estimate and keeps it on refresh until the server estimate moves', async () => {
    const server = await setup();
    expect(footer()).toHaveTextContent('~100 rows');

    addRow();
    await apply();
    expect(footer()).toHaveTextContent('~101 rows');
    await refresh();
    expect(footer()).toHaveTextContent('~101 rows');

    server.total = 140;
    await refresh();
    expect(footer()).toHaveTextContent('~140 rows');
  });

  it('subtracts a deleted row from the estimate', async () => {
    await setup();
    deleteFirstRow();
    await apply();
    expect(footer()).toHaveTextContent('~99 rows');
  });

  it('adjusts from the total on screen when applied with Ctrl+S', async () => {
    const server = await setup();
    deleteFirstRow();
    Object.assign(server, { total: 120, estimated: false });
    await act(async () => {
      fireEvent.click(screen.getByTestId('grid-exact-count-btn'));
    });
    Object.assign(server, { total: 100, estimated: true });
    await act(async () => {
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    });
    expect(footer()).toHaveTextContent('~119 rows');
  });

  it('uses the server count as is when it is exact', async () => {
    const server = await setup({ estimated: false });
    deleteFirstRow();
    server.total = 99;
    await apply();
    expect(footer()).toHaveTextContent('Total: 99 rows');
  });

  it('leaves the total alone when the apply fails', async () => {
    await setup({ success: false });
    deleteFirstRow();
    await apply();
    expect(screen.getByTestId('sql-preview-apply-error')).toHaveTextContent('boom');
    expect(footer()).toHaveTextContent('~100 rows');
  });
});
