import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import type { QueryExecutionResponse, QueryExplainResponse } from '../../src/shared/types/query';

describe('Unit: QueryResultPane Component Suite', () => {
  const multiStatementResponse: QueryExecutionResponse = {
    queryId: 'q-multi-1',
    success: true,
    totalExecutionTimeMs: 42.5,
    results: [
      {
        statementIndex: 0,
        sql: 'SELECT id, name, amount FROM orders;',
        columns: [{ name: 'id' }, { name: 'name' }, { name: 'amount' }],
        rows: [
          { id: 1, name: 'สมชาย, Jr.', amount: 1500 },
          { id: 2, name: 'Alice "A"', amount: null },
        ],
        executionTimeMs: 25.0,
      },
      {
        statementIndex: 1,
        sql: 'SELECT code FROM coupons;',
        columns: [{ name: 'code' }],
        rows: [{ code: 'SAVE50' }],
        affectedRows: 1,
        executionTimeMs: 17.5,
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it('renders empty state when no response has arrived yet', () => {
    render(<QueryResultPane response={null} />);
    expect(screen.getByTestId('query-result-pane')).toHaveTextContent(
      'Run a SQL query (Ctrl+Enter or F5) to see results.'
    );
  });

  it('renders tabbed results for multi-statement execution and switches between sets and Messages', () => {
    render(<QueryResultPane response={multiStatementResponse} dialect="postgres" tableName="orders" />);

    expect(screen.getByTestId('result-tab-0')).toHaveTextContent('Result 1 (2)');
    expect(screen.getByTestId('result-tab-1')).toHaveTextContent('Result 2 (1)');
    expect(screen.getByTestId('result-tab-messages')).toBeInTheDocument();

    // Result 1 cells including Thai Unicode & NULL display
    expect(screen.getByTestId('result-cell-0-1')).toHaveTextContent('สมชาย, Jr.');
    expect(screen.getByTestId('result-cell-1-2')).toHaveTextContent('NULL');

    // Switch to Result 2
    fireEvent.click(screen.getByTestId('result-tab-1'));
    expect(screen.getByTestId('result-cell-0-0')).toHaveTextContent('SAVE50');

    // Switch to Messages
    fireEvent.click(screen.getByTestId('result-tab-messages'));
    const messagesPanel = screen.getByTestId('query-messages-panel');
    expect(messagesPanel).toHaveTextContent('42.5 ms');
    expect(messagesPanel).toHaveTextContent('Affected rows: 1');
  });

  it('auto-selects Messages tab and shows error banner on failed query', () => {
    const errorResponse: QueryExecutionResponse = {
      queryId: 'q-err-1',
      success: false,
      totalExecutionTimeMs: 4.2,
      error: 'syntax error near "FROM"',
      results: [
        {
          statementIndex: 0,
          sql: 'SELECT FROM;',
          columns: [],
          rows: [],
          executionTimeMs: 4.2,
          error: 'syntax error near "FROM"',
        },
      ],
    };

    render(<QueryResultPane response={errorResponse} />);
    expect(screen.getByTestId('query-messages-panel')).toBeInTheDocument();
    expect(screen.getByTestId('query-error-message')).toHaveTextContent('syntax error near "FROM"');
  });

  it('triggers window.unwalldbApi.export.exportResult for xls, xlsx, csv, json, and sql formats', async () => {
    render(
      <QueryResultPane response={multiStatementResponse} dialect="mysql" tableName="orders_export" />
    );

    const formats = ['xls', 'xlsx', 'csv', 'json', 'sql'] as const;
    for (const fmt of formats) {
      await act(async () => {
        fireEvent.change(screen.getByTestId('export-format-select'), { target: { value: fmt } });
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('export-btn'));
      });

      expect(window.unwalldbApi.export.exportResult).toHaveBeenLastCalledWith({
        format: fmt,
        rows: multiStatementResponse.results[0].rows,
        columns: ['id', 'name', 'amount'],
        tableName: 'orders_export',
        dialect: 'mysql',
      });
    }
  });

  it('copies table TSV, table CSV, selected row JSON, and selected cell to clipboard', async () => {
    render(<QueryResultPane response={multiStatementResponse} />);

    // Copy table as TSV
    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-table-tsv-btn'));
    });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
      'id\tname\tamount\n1\tสมชาย, Jr.\t1500\n2\tAlice "A"\t'
    );

    // Copy table as CSV
    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-table-csv-btn'));
    });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
      'id,name,amount\r\n1,"สมชาย, Jr.",1500\r\n2,"Alice ""A""",'
    );

    // Select cell (row 0, col 1) -> enables Copy Row & Copy Cell
    fireEvent.click(screen.getByTestId('result-cell-0-1'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-cell-btn'));
    });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('สมชาย, Jr.');

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-row-btn'));
    });
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
      JSON.stringify(multiStatementResponse.results[0].rows[0], null, 2)
    );
  });

  it('renders Explain Plan tab with full table scan warning and node highlights', () => {
    const explainWithFullScan: QueryExplainResponse = {
      success: true,
      sql: 'SELECT * FROM orders;',
      dialect: 'mysql',
      executionTimeMs: 12.4,
      hasFullTableScan: true,
      warnings: ['Full table scan on table "orders". Consider adding an index.'],
      nodes: [
        {
          id: 1,
          operation: 'ALL',
          target: 'orders',
          isFullScan: true,
          rows: 50000,
          cost: 5120.5,
          extra: 'Using where',
          raw: { id: 1, type: 'ALL', table: 'orders' },
        },
        {
          id: 2,
          operation: 'eq_ref',
          target: 'customers',
          isFullScan: false,
          rows: 1,
          cost: 0.35,
          extra: 'Using index',
          raw: { id: 2, type: 'eq_ref', table: 'customers' },
        },
      ],
      rawRows: [{ id: 1, type: 'ALL', table: 'orders' }],
    };

    render(<QueryResultPane response={null} explainPlan={explainWithFullScan} />);

    expect(screen.getByTestId('result-tab-explain')).toBeInTheDocument();
    const panel = screen.getByTestId('query-explain-panel');
    expect(panel).toHaveTextContent('mysql');
    expect(panel).toHaveTextContent('12.4 ms');

    const warning = screen.getByTestId('explain-full-scan-warning');
    expect(warning).toHaveTextContent('Full Table Scan Warning');
    expect(warning).toHaveTextContent('Full table scan on table "orders". Consider adding an index.');

    const fullScanRow = screen.getByTestId('explain-node-0');
    expect(fullScanRow).toHaveClass('explain-full-scan-row');
    expect(screen.getByTestId('explain-full-scan-badge-0')).toHaveTextContent('FULL SCAN');
    expect(fullScanRow).toHaveTextContent('orders');
    expect(fullScanRow).toHaveTextContent('50000');
    expect(fullScanRow).toHaveTextContent('5120.5');
    expect(fullScanRow).toHaveTextContent('Using where');

    const indexRow = screen.getByTestId('explain-node-1');
    expect(indexRow).not.toHaveClass('explain-full-scan-row');
    expect(screen.queryByTestId('explain-full-scan-badge-1')).not.toBeInTheDocument();
  });

  it('switches to Explain Plan tab on new explainPlan and back to Result when new response arrives', () => {
    const cleanExplain: QueryExplainResponse = {
      success: true,
      sql: 'SELECT id FROM orders WHERE id = 1;',
      dialect: 'postgres',
      executionTimeMs: 3.1,
      hasFullTableScan: false,
      warnings: [],
      nodes: [
        {
          operation: 'Index Scan',
          target: 'orders_pkey',
          isFullScan: false,
          rows: 1,
          cost: 8.27,
          raw: { 'Node Type': 'Index Scan' },
        },
      ],
      rawRows: [{ 'QUERY PLAN': 'Index Scan using orders_pkey on orders' }],
    };

    const { rerender } = render(<QueryResultPane response={multiStatementResponse} />);
    expect(screen.getByTestId('query-result-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('result-tab-explain')).not.toBeInTheDocument();

    // New explainPlan arrives -> switches to Explain Plan tab
    rerender(<QueryResultPane response={multiStatementResponse} explainPlan={cleanExplain} />);
    expect(screen.getByTestId('result-tab-explain')).toBeInTheDocument();
    expect(screen.getByTestId('query-explain-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('explain-full-scan-warning')).not.toBeInTheDocument();

    // User can manually switch back to Result 1
    fireEvent.click(screen.getByTestId('result-tab-0'));
    expect(screen.getByTestId('query-result-grid')).toBeInTheDocument();

    // New query response supersedes explainPlan
    const nextResponse: QueryExecutionResponse = {
      ...multiStatementResponse,
      queryId: 'q-multi-2',
    };
    rerender(<QueryResultPane response={nextResponse} explainPlan={cleanExplain} />);
    expect(screen.getByTestId('query-result-grid')).toBeInTheDocument();
  });

  it('renders raw JSON fallback when explain nodes are empty', () => {
    const rawOnlyExplain: QueryExplainResponse = {
      success: true,
      sql: 'db.users.find({})',
      dialect: 'mongodb',
      executionTimeMs: 5.0,
      hasFullTableScan: false,
      warnings: [],
      nodes: [],
      rawRows: [{ stage: 'COLLSCAN', docsExamined: 100 }],
    };

    render(<QueryResultPane response={null} explainPlan={rawOnlyExplain} />);
    const rawJson = screen.getByTestId('explain-raw-json');
    expect(rawJson).toHaveTextContent('COLLSCAN');
    expect(rawJson).toHaveTextContent('100');
  });
});
