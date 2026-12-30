import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryResultPane, countRowsFallbackSql } from '../../src/renderer/components/query/QueryResultPane';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { QueryExecutionResponse, QueryExecuteOptions } from '../../src/shared/types/query';
import type { DatabaseDialect } from '../../src/shared/types/connection';

function truncated(sql: string): QueryExecutionResponse {
  return {
    queryId: 'q1',
    success: true,
    totalExecutionTimeMs: 5,
    results: [
      {
        statementIndex: 0,
        sql,
        columns: [{ name: 'id' }],
        rows: [{ id: 1 }, { id: 2 }],
        executionTimeMs: 5,
        truncated: true,
        appliedLimit: 1000,
      },
    ],
  };
}

function mockCount(answer: Partial<QueryExecutionResponse['results'][number]>) {
  const execute = vi.fn(async (o: QueryExecuteOptions): Promise<QueryExecutionResponse> => ({
    queryId: o.queryId ?? 'c',
    success: !answer.error,
    totalExecutionTimeMs: 1,
    results: [
      { statementIndex: 0, sql: o.sql, columns: [], rows: [], executionTimeMs: 1, ...answer },
    ],
  }));
  window.unwalldbApi.query.execute = execute as any;
  return execute;
}

function renderPane(sql: string, dialect: DatabaseDialect = 'mysql', extra = {}) {
  return render(
    <QueryResultPane
      response={truncated(sql)}
      dialect={dialect}
      sessionId="s1"
      editorId="tab1"
      database="shop"
      {...extra}
    />
  );
}

describe('Query result: Count all rows', () => {
  it('counts a truncated SELECT on the tab connection and shows the real total', async () => {
    const execute = mockCount({ rows: [{ unwalldb_total: '48213' }] });
    const onRowsCounted = vi.fn();
    renderPane('SELECT * FROM events -- recent;', 'postgres', { onRowsCounted });

    await act(async () => {
      fireEvent.click(screen.getByTestId('query-count-rows-btn'));
    });

    await waitFor(() =>
      expect(screen.getByTestId('query-truncated-badge')).toHaveTextContent(
        'Showing first 1,000 of 48,213 rows'
      )
    );
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        editorId: 'tab1',
        database: 'shop',
        // the line comment must not swallow the closing parenthesis
        sql: 'SELECT COUNT(*) AS unwalldb_total FROM (\nSELECT * FROM events -- recent\n) unwalldb_count',
      })
    );
    expect(onRowsCounted).toHaveBeenCalledWith(0, 48213);
    expect(screen.queryByTestId('query-count-rows-btn')).toBeNull();
    expect(screen.getByTestId('export-row-scope')).toHaveTextContent('All rows (48,213)');
  });

  it('reports a failed count and keeps the button', async () => {
    mockCount({ error: 'permission denied' });
    renderPane('SELECT * FROM events');

    await act(async () => {
      fireEvent.click(screen.getByTestId('query-count-rows-btn'));
    });

    await waitFor(() => expect(screen.getByText(/Count failed: permission denied/)).toBeInTheDocument());
    expect(screen.getByTestId('query-count-rows-btn')).toBeEnabled();
    expect(screen.getByTestId('query-truncated-badge')).toHaveTextContent(
      'Showing first 1,000 rows (limit applied)'
    );
  });

  it.each([
    ['a statement that is not a SELECT', 'SHOW PROCESSLIST', 'mysql'],
    ['a CTE that writes', 'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d', 'postgres'],
    ['a SELECT that locks', 'SELECT * FROM t FOR UPDATE', 'mysql'],
    ['MongoDB', 'db.users.find({})', 'mongodb'],
  ] as const)('is not offered for %s', (_name, sql, dialect) => {
    renderPane(sql, dialect);
    expect(screen.getByTestId('query-truncated-badge')).toBeInTheDocument();
    expect(screen.queryByTestId('query-count-rows-btn')).toBeNull();
  });

  it('is offered after leading comments and for WITH', () => {
    renderPane('-- top\n/* x */ WITH a AS (SELECT 1) SELECT * FROM a');
    expect(screen.getByTestId('query-count-rows-btn')).toBeInTheDocument();
  });
});

describe('Query result: automatic count', () => {
  it('counts a truncated result by itself when auto count is on', async () => {
    const execute = mockCount({ rows: [{ unwalldb_total: 300000 }] });
    renderPane('SELECT * FROM events', 'mysql', { autoCount: true });

    await waitFor(() =>
      expect(screen.getByTestId('query-truncated-badge')).toHaveTextContent(
        'Showing first 1,000 of 300,000 rows'
      )
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('query-count-rows-btn')).toBeNull();
  });

  it('leaves it to the button when auto count is off', async () => {
    const execute = mockCount({ rows: [{ unwalldb_total: 5 }] });
    renderPane('SELECT * FROM events', 'mysql', { autoCount: false });
    await act(async () => {});
    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByTestId('query-count-rows-btn')).toBeInTheDocument();
  });

  it('does not retry a failed automatic count on its own', async () => {
    const execute = mockCount({ error: 'boom' });
    const response = truncated('SELECT * FROM events');
    const props = { response, dialect: 'mysql' as const, sessionId: 's1', autoCount: true };
    const view = render(<QueryResultPane {...props} />);
    await waitFor(() => expect(screen.getByText(/Count failed: boom/)).toBeInTheDocument());
    view.rerender(<QueryResultPane {...props} isRunning={false} />);
    await act(async () => {});
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('query-count-rows-btn')).toBeEnabled();
  });

  it('stops an automatic count that takes too long and offers the button', async () => {
    vi.useFakeTimers();
    try {
      const execute = vi.fn(() => new Promise<QueryExecutionResponse>(() => {}));
      window.unwalldbApi.query.execute = execute as any;
      const cancel = vi.fn(async (id: string) => ({ queryId: id, cancelled: true }));
      window.unwalldbApi.query.cancel = cancel as any;
      renderPane('SELECT * FROM events', 'mysql', { autoCount: true });
      await act(async () => {});
      expect(execute).toHaveBeenCalledTimes(1);
      const countId = (execute.mock.calls[0] as any)[0].queryId;

      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      expect(cancel).toHaveBeenCalledWith(countId);
      expect(screen.getByTestId('query-count-rows-btn')).toBeEnabled();
      expect(screen.getByText(/Count stopped after 10 s/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a count still running when a new result arrives', async () => {
    const execute = vi.fn(() => new Promise<QueryExecutionResponse>(() => {}));
    window.unwalldbApi.query.execute = execute as any;
    const cancel = vi.fn(async (id: string) => ({ queryId: id, cancelled: true }));
    window.unwalldbApi.query.cancel = cancel as any;
    const view = renderPane('SELECT * FROM events', 'mysql', { autoCount: true });
    await act(async () => {});
    const countId = (execute.mock.calls[0] as any)[0].queryId;

    view.rerender(<QueryResultPane response={null} dialect="mysql" sessionId="s1" autoCount />);
    await act(async () => {});
    expect(cancel).toHaveBeenCalledWith(countId);
  });
});

describe('SQLEditorPane: Auto rows switch', () => {
  const tab: WorkspaceTab = {
    id: 'tab-ac',
    title: 'Query 1',
    type: 'query',
    connectionId: 'sess-1',
    connectionName: 'Local',
    database: 'main',
    environment: 'dev',
    isDirty: false,
  };

  it('sits right after Autocomplete, is on by default and is remembered', async () => {
    window.localStorage.clear();
    const view = render(<SQLEditorPane tab={tab} initialSql="SELECT 1" />);
    await act(async () => {});
    const toggle = screen.getByTestId('sql-auto-count-toggle');
    expect(screen.getByTestId('sql-autocomplete-trigger-btn').nextElementSibling).toBe(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    view.unmount();

    render(<SQLEditorPane tab={tab} initialSql="SELECT 1" />);
    await act(async () => {});
    expect(screen.getByTestId('sql-auto-count-toggle')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('Query result: count when the result has two columns of one name', () => {
  const wrap = (inner: string) => `SELECT COUNT(*) AS unwalldb_total FROM (\n${inner}\n) unwalldb_count`;

  it('replaces the top-level select list with 1 and drops the top-level ORDER BY', () => {
    expect(countRowsFallbackSql('SELECT *\nFROM `a`\nJOIN `b` ON `a`.`CARDID` = `b`.`ID`;', 'mysql')).toBe(
      wrap('SELECT 1 FROM `a`\nJOIN `b` ON `a`.`CARDID` = `b`.`ID`')
    );
    expect(countRowsFallbackSql('SELECT a.id, b.id FROM a JOIN b ON a.x = b.x ORDER BY 2 DESC LIMIT 5', 'mysql')).toBe(
      wrap('SELECT 1 FROM a JOIN b ON a.x = b.x LIMIT 5')
    );
    expect(
      countRowsFallbackSql(
        'WITH t AS (SELECT id FROM a ORDER BY id) SELECT t.*, (SELECT MAX(x) FROM c) m, EXTRACT(YEAR FROM d) y FROM t JOIN b ON t.id = b.id WHERE b.s = \'FROM\'',
        'mysql'
      )
    ).toBe(wrap("WITH t AS (SELECT id FROM a ORDER BY id) SELECT 1 FROM t JOIN b ON t.id = b.id WHERE b.s = 'FROM'"));
  });

  it.each([
    'SELECT DISTINCT a.id, b.id FROM a JOIN b ON a.x = b.x',
    'SELECT a.id FROM a UNION SELECT b.id FROM b',
    'SELECT 1',
    'SHOW TABLES',
  ])('gives up on %s', (sql) => {
    expect(countRowsFallbackSql(sql, 'mysql')).toBeNull();
  });

  it('counts again without the select list after MySQL refuses the duplicate column', async () => {
    const sql = 'SELECT * FROM arablex_234 JOIN personx ON arablex_234.CARDID = personx.ID';
    const execute = vi.fn(async (o: QueryExecuteOptions): Promise<QueryExecutionResponse> => ({
      queryId: o.queryId ?? 'c',
      success: !o.sql.includes('SELECT *'),
      totalExecutionTimeMs: 1,
      results: [
        o.sql.includes('SELECT *')
          ? { statementIndex: 0, sql: o.sql, columns: [], rows: [], executionTimeMs: 1, error: "Duplicate column name 'ID'" }
          : { statementIndex: 0, sql: o.sql, columns: [], rows: [{ unwalldb_total: 5321 }], executionTimeMs: 1 },
      ],
    }));
    window.unwalldbApi.query.execute = execute as any;
    renderPane(sql);
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-count-rows-btn'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('query-truncated-badge')).toHaveTextContent('Showing first 1,000 of 5,321 rows')
    );
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0].sql).toBe(wrap('SELECT 1 FROM arablex_234 JOIN personx ON arablex_234.CARDID = personx.ID'));
  });

  it('does not retry other failures', async () => {
    const execute = mockCount({ error: "Table 'shop.nope' doesn't exist" });
    renderPane('SELECT * FROM a JOIN nope ON a.id = nope.id');
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-count-rows-btn'));
    });
    await waitFor(() => expect(screen.getByTestId('query-count-rows-btn')).not.toBeDisabled());
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
