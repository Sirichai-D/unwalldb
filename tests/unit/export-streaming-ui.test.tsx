import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { runningExports } from '../../src/renderer/components/query/running-exports';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import { StatusBar } from '../../src/renderer/components/shell/StatusBar';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { MongoAdapter } from '../../src/main/services/connection/adapters/mongo-adapter';

describe('Export cancel button and lower-bound row total', () => {
  it('shows Cancel while exporting and cancels with the export queryId', async () => {
    let finish: (value: any) => void = () => {};
    const exportQueryResult = vi.fn(() => new Promise<any>((resolve) => (finish = resolve)));
    const cancel = vi.fn().mockResolvedValue({ cancelled: true });
    window.unwalldbApi.export.exportQueryResult = exportQueryResult;
    window.unwalldbApi.query.cancel = cancel;

    render(
      <QueryResultPane
        sessionId="s1"
        response={{
          queryId: 'q',
          success: true,
          totalExecutionTimeMs: 1,
          results: [
            { statementIndex: 0, sql: 'SELECT 1', rows: [{ a: 1 }], columns: [{ name: 'a' }], executionTimeMs: 1, truncated: true },
          ],
        }}
      />
    );
    expect(screen.queryByTestId('export-cancel-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('export-btn'));
    expect(screen.getByTestId('export-btn')).toBeDisabled();

    fireEvent.click(screen.getByTestId('result-tab-messages'));
    fireEvent.click(screen.getByTestId('export-cancel-btn'));
    const sent = (exportQueryResult.mock.calls[0] as any[])[0];
    expect(sent.queryId).toBeTruthy();
    expect(cancel).toHaveBeenCalledWith(sent.queryId);

    finish({ success: false, cancelled: true });
    await waitFor(() => expect(screen.queryByTestId('export-cancel-btn')).toBeNull());
  });

  it('Status Bar can still cancel after the result pane is unmounted', async () => {
    let finish: (value: any) => void = () => {};
    const exportQueryResult = vi.fn(() => new Promise<any>((resolve) => (finish = resolve)));
    const cancel = vi.fn().mockResolvedValue({ cancelled: true });
    window.unwalldbApi.export.exportQueryResult = exportQueryResult;
    window.unwalldbApi.query.cancel = cancel;
    const view = (showPane: boolean) => (
      <WorkspaceProvider>
        {showPane && (
          <QueryResultPane
            sessionId="s1"
            response={{
              queryId: 'q',
              success: true,
              totalExecutionTimeMs: 1,
              results: [
                { statementIndex: 0, sql: 'SELECT 1', rows: [{ a: 1 }], columns: [{ name: 'a' }], executionTimeMs: 1, truncated: true },
              ],
            }}
          />
        )}
        <StatusBar />
      </WorkspaceProvider>
    );

    const { rerender } = render(view(true));
    fireEvent.click(screen.getByTestId('export-btn'));
    rerender(view(false));

    fireEvent.click(screen.getByTestId('status-export-cancel-btn'));
    expect(cancel).toHaveBeenCalledWith((exportQueryResult.mock.calls[0] as any[])[0].queryId);

    finish({ success: false, cancelled: true });
    await waitFor(() => expect(screen.queryByTestId('status-export-cancel-btn')).toBeNull());
  });

  it.each([
    ['xls', 65_536],
    ['xlsx', 1_048_576],
  ])('refuses to export held rows above the %s limit', async (format, count) => {
    const exportResult = vi.fn();
    const onStatusMessage = vi.fn();
    window.unwalldbApi.export.exportResult = exportResult;
    render(
      <QueryResultPane
        onStatusMessage={onStatusMessage}
        response={{
          queryId: 'q',
          success: true,
          totalExecutionTimeMs: 1,
          results: [
            { statementIndex: 0, sql: 'SELECT 1', rows: new Array(count).fill({ a: 1 }), columns: [{ name: 'a' }], executionTimeMs: 1 },
          ],
        }}
      />
    );
    fireEvent.change(screen.getByTestId('export-format-select'), { target: { value: format } });
    fireEvent.click(screen.getByTestId('export-btn'));
    await waitFor(() => expect(onStatusMessage).toHaveBeenCalledWith(expect.stringContaining('holds at most')));
    expect(exportResult).not.toHaveBeenCalled();
  });

  it.each([
    ['xlsx', 32767, '2 cell(s) were truncated to 32,767 characters (Excel limit)'],
    ['csv', 40000, null],
  ])('%s export of held rows with over-long cells', async (format, length, notice) => {
    const exportResult = vi.fn().mockResolvedValue({ success: true, rowCount: 1 });
    window.unwalldbApi.export.exportResult = exportResult;
    const row = { a: 'x'.repeat(40000), b: { long: 'y'.repeat(40000) } };
    render(
      <QueryResultPane
        response={{
          queryId: 'q',
          success: true,
          totalExecutionTimeMs: 1,
          results: [
            { statementIndex: 0, sql: 'SELECT 1', rows: [row], columns: [{ name: 'a' }, { name: 'b' }], executionTimeMs: 1 },
          ],
        }}
      />
    );
    fireEvent.change(screen.getByTestId('export-format-select'), { target: { value: format } });
    fireEvent.click(screen.getByTestId('export-btn'));
    await screen.findByTestId('export-success-popup');

    const sent = exportResult.mock.calls[0][0].rows[0];
    expect(sent.a.length).toBe(length);
    expect(row.a.length).toBe(40000); // the grid's own data is untouched
    expect(screen.queryByTestId('export-truncated-cells')?.textContent ?? null).toBe(notice);
  });

  it('StatusBar shows x/y+ when more rows exist', () => {
    render(
      <WorkspaceProvider initialStatusBarState={{ rowCount: 100, totalRowCount: 1000, totalIsLowerBound: true }}>
        <StatusBar />
      </WorkspaceProvider>
    );
    expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 100/1,000+');
  });
});

describe('Running query export is visible', () => {
  const truncatedResponse = {
    queryId: 'q',
    success: true,
    totalExecutionTimeMs: 1,
    results: [
      { statementIndex: 0, sql: 'SELECT 1', rows: [{ a: 1 }], columns: [{ name: 'a' }], executionTimeMs: 1, truncated: true },
    ],
  };

  function holdExport() {
    let finish: (value: any) => void = () => {};
    const exportQueryResult = vi.fn(() => new Promise<any>((resolve) => (finish = resolve)));
    window.unwalldbApi.export.exportQueryResult = exportQueryResult;
    return {
      sentId: () => (exportQueryResult.mock.calls[0] as any[])[0].queryId as string,
      finish: () => finish({ success: false, cancelled: true }),
    };
  }

  it('Export button says Exporting… with a spinner while running', async () => {
    const held = holdExport();
    render(<QueryResultPane sessionId="s1" response={truncatedResponse} />);
    fireEvent.click(screen.getByTestId('export-btn'));

    const button = screen.getByTestId('export-btn');
    expect(button).toHaveTextContent('Exporting…');
    expect(button.querySelector('.status-spinner')).not.toBeNull();
    expect(button).toBeDisabled();
    expect(button.style.opacity).toBe('1');
    // the last run's "Export cancelled" / "Exported …" message gives way while this one runs
    expect(screen.getByText('Exporting all rows (CSV)…')).toBeInTheDocument();

    held.finish();
    await waitFor(() => expect(screen.getByTestId('export-btn')).toHaveTextContent(/^Export$/));
    expect(screen.getByTestId('export-btn').querySelector('.status-spinner')).toBeNull();
  });

  it('Status Bar shows the row count of running exports only', async () => {
    let progress: (p: { queryId: string; rowCount: number }) => void = () => {};
    const unsubscribe = vi.fn();
    (window.unwalldbApi.export as any).onQueryExportProgress = vi.fn((callback) => {
      progress = callback;
      return unsubscribe;
    });
    const held = holdExport();
    const { unmount } = render(
      <WorkspaceProvider>
        <QueryResultPane sessionId="s1" response={truncatedResponse} />
        <StatusBar />
      </WorkspaceProvider>
    );
    fireEvent.click(screen.getByTestId('export-btn'));
    const pill = screen.getByTestId('status-export-cancel-btn').parentElement!;
    expect(pill).toHaveClass('status-export-pill');
    // orange, the toolbar's own, in both themes
    const css = readFileSync(resolve(__dirname, '../../src/renderer/components/shell/StatusBar.css'), 'utf8');
    expect(css).toMatch(/\.status-export-pill \{[^}]*border: 1px solid var\(--toolbar-icon-orange\)/);
    expect(pill.querySelector('.status-spinner')).not.toBeNull();
    expect(pill).toHaveTextContent('Exporting…');
    expect(pill).not.toHaveTextContent('rows');

    act(() => progress({ queryId: 'not-running', rowCount: 999 }));
    expect(pill).not.toHaveTextContent('rows');
    act(() => progress({ queryId: held.sentId(), rowCount: 125000 }));
    expect(pill).toHaveTextContent(`Exporting… ${(125000).toLocaleString()} rows`);

    held.finish();
    await waitFor(() => expect(screen.queryByTestId('status-export-cancel-btn')).toBeNull());
    // A late event must not bring the finished export's count back
    act(() => progress({ queryId: held.sentId(), rowCount: 130000 }));
    expect(runningExports.getProgress()).toEqual({});

    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('success popup opens the folder of the exported file', async () => {
    const filePath = 'C:\\out\\query_result.csv';
    const revealFile = vi.fn().mockResolvedValue({ success: true });
    window.unwalldbApi.dialog!.revealFile = revealFile;
    window.unwalldbApi.export.exportResult = vi.fn().mockResolvedValue({ success: true, rowCount: 1, filePath });
    render(
      <QueryResultPane
        response={{ ...truncatedResponse, results: [{ ...truncatedResponse.results[0], truncated: false }] }}
      />
    );
    fireEvent.click(screen.getByTestId('export-btn'));
    fireEvent.click(await screen.findByTestId('export-success-open-folder-btn'));
    expect(revealFile).toHaveBeenCalledWith(filePath);
    // the folder opens in its own window; the popup has done its job
    expect(screen.queryByTestId('export-success-popup')).toBeNull();
  });
});

describe('VirtualDataGrid status bar with an estimated count', () => {
  it('shows the rows reached so far with "+" instead of the estimate', async () => {
    window.unwalldbApi.table.queryTableData = vi.fn().mockResolvedValue({
      columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
      rows: [{ id: 1 }, { id: 2 }],
      primaryKeys: ['id'],
      totalRowCount: 250000,
      isEstimatedCount: true,
      hasMore: true,
      executionTimeMs: 1,
    });
    render(
      <WorkspaceProvider>
        <VirtualDataGrid
          tab={{ id: 't', title: 'events', type: 'table', environment: 'dev', connectionId: 's1', database: 'd' }}
        />
        <StatusBar />
      </WorkspaceProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 2/2+')
    );
  });
});

describe('MongoAdapter.streamQuery', () => {
  it('batches cursor documents and closes the cursor', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const cursor = {
      setBatchSize: vi.fn(),
      close,
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 5; i++) yield { i };
      },
    };
    const adapter = new MongoAdapter();
    (adapter as any).client = { db: () => ({ runCursorCommand: () => cursor }) };

    const sizes: number[] = [];
    await adapter.streamQuery('{"find":"c"}', (rows) => void sizes.push(rows.length), { batchSize: 2 });
    expect(sizes).toEqual([2, 2, 1]);
    expect(close).toHaveBeenCalled();
  });
});
