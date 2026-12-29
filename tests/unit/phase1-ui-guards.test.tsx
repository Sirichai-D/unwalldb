import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { QueryExecutionResponse } from '../../src/shared/types/query';

describe('Unit: Phase 1 Large-DB UI Guards', () => {
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 800 });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 800 });
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    }
    vi.restoreAllMocks();
  });

  const tableTab: WorkspaceTab = {
    id: 'tab-table-big',
    title: 'events',
    type: 'table',
    environment: 'dev',
    isDirty: false,
    connectionId: 'sess-1',
    database: 'analytics',
  };

  it('VirtualDataGrid renders estimated row count and triggers exactCount: true when Exact Count is clicked', async () => {
    const queryTableDataSpy = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
        rows: [{ id: 1 }, { id: 2 }],
        primaryKeys: ['id'],
        totalRowCount: 250000,
        isEstimatedCount: true,
        hasMore: true,
        executionTimeMs: 4,
      })
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
        rows: [{ id: 1 }, { id: 2 }],
        primaryKeys: ['id'],
        totalRowCount: 251432,
        isEstimatedCount: false,
        hasMore: true,
        executionTimeMs: 95,
      });

    (window as any).craftdbApi = {
      table: {
        queryTableData: queryTableDataSpy,
      },
    };

    render(
      <WorkspaceProvider>
        <VirtualDataGrid tab={tableTab} />
      </WorkspaceProvider>
    );

    const exactBtn = await screen.findByTestId('grid-exact-count-btn');
    expect(screen.getByTestId('grid-pagination-bar')).toHaveTextContent('~250,000 rows (est.)');

    await act(async () => {
      fireEvent.click(exactBtn);
    });

    await waitFor(() => {
      expect(queryTableDataSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-1',
          database: 'analytics',
          table: 'events',
          exactCount: true,
        })
      );
    });

    expect(screen.queryByTestId('grid-exact-count-btn')).toBeNull();
    expect(screen.getByTestId('grid-pagination-bar')).toHaveTextContent('251,432 rows');
  });

  it('VirtualDataGrid prompts window.confirm on Show All when totalRowCount > 50000 and shows Capped badge when confirmed', async () => {
    const queryTableDataSpy = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
        rows: [{ id: 1 }],
        primaryKeys: ['id'],
        totalRowCount: 120000,
        isEstimatedCount: true,
        hasMore: true,
        executionTimeMs: 3,
      })
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
        rows: [{ id: 1 }],
        primaryKeys: ['id'],
        totalRowCount: 900000,
        isEstimatedCount: false,
        hasMore: true,
        executionTimeMs: 120,
      });

    (window as any).craftdbApi = {
      table: {
        queryTableData: queryTableDataSpy,
      },
    };

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(
      <WorkspaceProvider>
        <VirtualDataGrid tab={tableTab} />
      </WorkspaceProvider>
    );

    await screen.findByTestId('grid-exact-count-btn');

    // First click: cancelled
    await act(async () => {
      fireEvent.click(screen.getByTestId('pagination-show-all-btn'));
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(queryTableDataSpy).toHaveBeenCalledTimes(1);

    // Second click: confirmed
    await act(async () => {
      fireEvent.click(screen.getByTestId('pagination-show-all-btn'));
    });
    expect(confirmSpy).toHaveBeenCalledTimes(2);

    await waitFor(() => {
      expect(queryTableDataSpy).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 0 })
      );
    });
    expect(await screen.findByTestId('grid-capped-badge')).toHaveTextContent('800,000 rows per page');
    expect(screen.getByTestId('pagination-page-indicator')).toHaveTextContent('Page 1 of 2');
  });

  it('SQLEditorPane defaults query-row-limit-select to 1000 and passes defaultRowLimit to query.execute', async () => {
    const executeSpy = vi.fn().mockResolvedValue({
      queryId: 'q-1',
      success: true,
      totalExecutionTimeMs: 5,
      results: [],
    });

    (window as any).craftdbApi = {
      query: {
        execute: executeSpy,
      },
    };

    const queryTab: WorkspaceTab = {
      id: 'tab-q-limit',
      title: 'Query Limit',
      type: 'query',
      connectionId: 'sess-1',
      connectionName: 'Local MySQL',
      database: 'main',
      environment: 'dev',
      isDirty: false,
    };

    render(
      <WorkspaceProvider>
        <SQLEditorPane tab={queryTab} initialSql="SELECT * FROM users;" />
      </WorkspaceProvider>
    );

    const limitSelect = screen.getByTestId('query-row-limit-select') as HTMLSelectElement;
    expect(limitSelect.value).toBe('1000');

    await act(async () => {
      fireEvent.click(screen.getByTestId('sql-run-btn'));
    });

    await waitFor(() => {
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sql: 'SELECT * FROM users;',
          defaultRowLimit: 1000,
        })
      );
    });

    await act(async () => {
      fireEvent.change(limitSelect, { target: { value: '0' } });
    });
    expect(limitSelect.value).toBe('0');

    await act(async () => {
      fireEvent.click(screen.getByTestId('sql-run-btn'));
    });

    await waitFor(() => {
      expect(executeSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sql: 'SELECT * FROM users;',
          defaultRowLimit: undefined,
        })
      );
    });
  });

  it('QueryResultPane renders query-truncated-badge when truncated is true and omits it otherwise', () => {
    const truncatedRes: QueryExecutionResponse = {
      queryId: 'q-trunc',
      success: true,
      totalExecutionTimeMs: 12,
      results: [
        {
          statementIndex: 0,
          sql: 'SELECT * FROM events',
          columns: [{ name: 'id' }],
          rows: [{ id: 1 }, { id: 2 }],
          executionTimeMs: 12,
          truncated: true,
          appliedLimit: 1000,
        },
      ],
    };

    const { rerender } = render(<QueryResultPane response={truncatedRes} />);
    expect(screen.getByTestId('query-truncated-badge')).toHaveTextContent(
      'Showing first 1,000 rows (limit applied)'
    );

    const fullRes: QueryExecutionResponse = {
      ...truncatedRes,
      results: [{ ...truncatedRes.results[0], truncated: false }],
    };
    rerender(<QueryResultPane response={fullRes} />);
    expect(screen.queryByTestId('query-truncated-badge')).toBeNull();
  });
});
