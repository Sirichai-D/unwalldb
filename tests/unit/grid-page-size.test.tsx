/** Rows per page: typed in by the user, and kept for each table */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';

const tab = (table: string): WorkspaceTab => ({
  id: `tab-${table}`,
  title: table,
  type: 'table',
  environment: 'dev',
  isDirty: false,
  connectionId: 'sess-1',
  profileId: 'prof-1',
  database: 'shop',
  data: { tableName: table, dialect: 'mysql' },
});

function mockData() {
  const spy = vi.fn().mockResolvedValue({
    columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
    rows: [{ id: 1 }],
    primaryKeys: ['id'],
    totalRowCount: 5000,
    isEstimatedCount: false,
    hasMore: false,
    executionTimeMs: 1,
  });
  (window as any).unwalldbApi.table.queryTableData = spy;
  return spy;
}

const open = (table: string) =>
  render(
    <WorkspaceProvider>
      <VirtualDataGrid tab={tab(table)} />
    </WorkspaceProvider>
  );

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('grid rows per page', () => {
  it('takes a typed page size and uses it again when the same table is opened', async () => {
    const spy = mockData();
    open('orders');
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 })));

    fireEvent.change(screen.getByTestId('pagination-limit-select'), { target: { value: 'custom' } });
    const input = screen.getByTestId('pagination-custom-limit-input');
    fireEvent.change(input, { target: { value: '250' } });
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }));
    await act(async () => void fireEvent.blur(input));
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 250 })));
    expect((screen.getByTestId('pagination-limit-select') as HTMLSelectElement).value).toBe('250');

    cleanup();
    spy.mockClear();
    open('orders');
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ limit: 250 })));

    // another table keeps its own
    cleanup();
    spy.mockClear();
    open('customers');
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 })));
  });

  it('keeps a size chosen from the list, All Rows included', async () => {
    const spy = mockData();
    open('orders');
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await act(async () => void fireEvent.change(screen.getByTestId('pagination-limit-select'), { target: { value: '5000' } }));
    await act(async () => void fireEvent.change(screen.getByTestId('pagination-limit-select'), { target: { value: '0' } }));
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 0 })));

    cleanup();
    spy.mockClear();
    open('orders');
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ limit: 0 })));
    expect((screen.getByTestId('pagination-limit-select') as HTMLSelectElement).value).toBe('0');

    // a table never set still opens with the default, not All Rows
    cleanup();
    spy.mockClear();
    open('customers');
    await waitFor(() => expect(spy).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 })));
  });
});
