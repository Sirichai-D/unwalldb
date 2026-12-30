import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { WorkspaceProvider, TabStatusScope } from '../../src/renderer/contexts/WorkspaceContext';
import { SQLEditorPane } from '../../src/renderer/components/query';
import { StatusBar } from '../../src/renderer/components/shell/StatusBar';
import type { WorkspaceTab } from '../../src/shared/types/workspace';

const tab: WorkspaceTab = {
  id: 'q1',
  title: 'Q',
  type: 'query',
  connectionId: 's1',
  database: 'main',
  environment: 'dev',
};

/** Behaves like the executor: caps rows at defaultRowLimit, else displayLimit, else returns all. */
const mockExecute = (total: number) =>
  vi.mocked(window.unwalldbApi.query.execute).mockImplementation(async (opts) => {
    const limit = opts.defaultRowLimit ?? opts.displayLimit ?? total;
    const rows = Array.from({ length: Math.min(total, limit) }, (_, n) => ({ n }));
    return {
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [
        {
          statementIndex: 0,
          sql: opts.sql,
          rows,
          columns: [{ name: 'n' }],
          executionTimeMs: 1,
          truncated: rows.length < total,
        },
      ],
    } as any;
  });

const runWithLimit = async (value: string | null) => {
  render(
    <WorkspaceProvider initialTabs={[tab]}>
      <TabStatusScope tabId="q1">
        <SQLEditorPane tab={tab} initialSql="SELECT * FROM t" />
      </TabStatusScope>
      <StatusBar />
    </WorkspaceProvider>
  );
  if (value !== null) {
    fireEvent.change(screen.getByTestId('query-row-limit-select'), { target: { value } });
  }
  fireEvent.click(screen.getByTestId('sql-run-btn'));
  await screen.findByTestId('export-row-scope');
  // Auto rows may follow the run with a COUNT(*) call, so pick the run itself.
  return vi.mocked(window.unwalldbApi.query.execute).mock.calls.find((c) => c[0].sql === 'SELECT * FROM t')![0];
};
const rowStats = () => screen.getByTestId('status-row-stats').textContent;
const scope = () => screen.getByTestId('export-row-scope').textContent;

describe('single SQL editor row limit', () => {
  it('offers the six choices and no Status Bar limit control', () => {
    render(
      <WorkspaceProvider initialTabs={[tab]}>
        <SQLEditorPane tab={tab} />
        <StatusBar />
      </WorkspaceProvider>
    );
    const select = screen.getByTestId('query-row-limit-select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['100', '1000', '5000', '10000', '50000', '0']);
    expect(select.value).toBe('1000');
    expect(screen.queryByTestId('status-pagination-limit')).toBeNull();
  });

  it('shows everything fetched at the default limit', async () => {
    mockExecute(300);
    const sent = await runWithLimit(null);
    expect(sent.defaultRowLimit).toBe(1000);
    expect(sent.displayLimit).toBeUndefined();
    expect(scope()).toContain('Displayed rows (300)');
    await waitFor(() => expect(rowStats()).toContain('300/300'));
  });

  it('fetches and shows 100 when 100 is selected', async () => {
    mockExecute(300);
    const sent = await runWithLimit('100');
    expect(sent.defaultRowLimit).toBe(100);
    expect(scope()).toContain('Displayed rows (100)');
    await waitFor(() => expect(rowStats()).toContain('100/100+'));
  });

  it('sends no limit for No Limit and shows every row', async () => {
    mockExecute(1500);
    const sent = await runWithLimit('0');
    expect(sent.defaultRowLimit).toBeUndefined();
    expect(sent.displayLimit).toBeUndefined();
    expect(sent.limit).toBeUndefined();
    expect(scope()).toContain('Displayed rows (1,500)');
    await waitFor(() => expect(rowStats()).toContain('1,500/1,500'));
  });
});
