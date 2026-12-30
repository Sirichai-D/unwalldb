/** G3: the Explain tab shows a tree with cost bars, and measures through its own explain call. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { type } from '../helpers/sql-editor';
import type { QueryExplainResponse } from '../../src/shared/types/query';

const node = (id: number, parentId: number | undefined, operation: string, costShare: number, extra = {}) => ({
  id, parentId, operation, costShare, isFullScan: false, rows: 10, cost: costShare * 100, raw: {}, ...extra,
});
const plan: QueryExplainResponse = {
  success: true,
  sql: 'SELECT 1',
  dialect: 'postgres',
  nodes: [node(0, undefined, 'Hash Join', 0.1), node(1, 0, 'Seq Scan', 0.7, { isFullScan: true }), node(2, 0, 'Hash', 0.2), node(3, 2, 'Index Scan', 0)],
  hasFullTableScan: true,
  warnings: [],
  rawRows: [],
  executionTimeMs: 1,
  hints: ['Reads all ~5000 rows of c; an index on column "city" may help'],
  measurable: true,
};
const measured: QueryExplainResponse = {
  ...plan,
  measured: true,
  measurable: true,
  nodes: [node(0, undefined, 'Hash Join', 1, { actualRows: 4321, loops: 1, actualTimeMs: 2.5 })],
  hints: [],
};

let explain: ReturnType<typeof vi.fn>;
let cancel: ReturnType<typeof vi.fn>;
beforeEach(() => {
  explain = (window.unwalldbApi.query as any).explain = vi.fn().mockResolvedValue(measured);
  cancel = (window.unwalldbApi.query as any).cancel = vi.fn().mockResolvedValue({ cancelled: true });
});
afterEach(() => vi.restoreAllMocks());

const pane = (explainPlan: QueryExplainResponse, database = 'shop') => (
  <QueryResultPane response={null} explainPlan={explainPlan} sessionId="s1" editorId="tab1" database={database} />
);
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));

describe('explain tree', () => {
  it('indents children, collapses them, and marks the heaviest node', async () => {
    render(pane(plan));
    expect(screen.getByTestId('explain-node-3')).toHaveAttribute('data-depth', '2');
    expect(screen.getByTestId('explain-node-1')).toHaveClass('explain-heaviest-row');
    expect(screen.getByTestId('explain-node-1')).toHaveTextContent('70%');
    expect(screen.getByTestId('explain-full-scan-badge-1')).toBeInTheDocument();
    expect(screen.getByTestId('explain-hints')).toHaveTextContent('index on column "city"');

    await click('explain-toggle-2');
    expect(screen.queryByTestId('explain-node-3')).toBeNull();
    await click('explain-toggle-0');
    expect(screen.queryByTestId('explain-node-1')).toBeNull();
    await click('explain-toggle-0');
    expect(screen.getByTestId('explain-node-2')).toBeInTheDocument();
  });

  it('has no cost bars for a plan without costs', () => {
    render(pane({ ...plan, dialect: 'sqlite', measurable: false, nodes: plan.nodes.map((n) => ({ ...n, costShare: undefined })) }));
    expect(screen.getByTestId('explain-node-3')).toHaveAttribute('data-depth', '2');
    expect(screen.queryByTestId('explain-share-0')).toBeNull();
    expect(screen.queryByTestId('explain-measure-btn')).toBeNull();
  });
});

describe('measure actual time', () => {
  it('keeps the hints of the plan it measures', async () => {
    explain.mockResolvedValue({ ...measured, hints: ['Estimated 1 row, got 4,321'] });
    render(pane(plan));
    await click('explain-measure-btn');
    expect(screen.getByTestId('explain-hints')).toHaveTextContent('Estimated 1 row');
    expect(screen.getByTestId('explain-hints')).toHaveTextContent('index on column "city"');
  });

  it('explains the statement again where the plan came from and shows actual rows', async () => {
    const { rerender } = render(pane(plan));
    expect(screen.getByTestId('explain-measure')).toHaveTextContent('separate read-only connection');
    // the tab moved to another database since
    rerender(pane(plan, 'other'));
    await click('explain-measure-btn');
    expect(explain).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', editorId: 'tab1', database: 'shop', sql: 'SELECT 1', analyze: true })
    );
    expect(screen.getByTestId('explain-node-0')).toHaveTextContent('4321');
  });

  it('can be stopped, and shows why it failed', async () => {
    let answer!: (value: QueryExplainResponse) => void;
    explain.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(pane(plan));
    await click('explain-measure-btn');
    await click('explain-measure-stop');
    expect(cancel).toHaveBeenCalledWith(explain.mock.calls[0][0].queryId);
    await act(async () => answer({ ...measured, success: false, nodes: [], error: 'boom' }));
    expect(screen.getByTestId('explain-measure-error')).toHaveTextContent('boom');
    expect(screen.getByTestId('explain-node-3')).toBeInTheDocument();
  });

  it('drops an answer that arrives after a newer plan', async () => {
    let answer!: (value: QueryExplainResponse) => void;
    explain.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { rerender } = render(pane(plan));
    await click('explain-measure-btn');
    rerender(pane({ ...plan, sql: 'SELECT 2' }));
    expect(cancel).toHaveBeenCalled();
    await act(async () => answer(measured));
    expect(screen.getByTestId('explain-node-3')).toBeInTheDocument();
    expect(screen.getByTestId('explain-node-0')).not.toHaveTextContent('4321');
  });
});

describe('in the SQL editor', () => {
  it('offers Measure after Explain alone, on the connection Explain ran on', async () => {
    const tab = { id: 'tab-g3', title: 'Query 1', type: 'query', connectionId: 'sess-g3', database: 'shop', environment: 'dev', isDirty: false };
    render(<SQLEditorPane tab={tab as any} />);
    type('SELECT 1');
    await click('sql-explain-btn');
    await click('explain-measure-btn');
    expect(explain).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: 'sess-g3', database: 'shop', editorId: 'tab-g3', analyze: true })
    );
  });
});
