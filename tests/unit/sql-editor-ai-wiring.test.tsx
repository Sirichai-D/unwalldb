// The query tab's side of the AI assistant: the toggle, putting AI SQL in the editor, Fix with AI.
// The panel itself is replaced, so these tests see exactly what the tab hands it.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { undo } from '@codemirror/commands';
import type { AiAssistantPanelProps } from '../../src/renderer/components/ai/AiAssistantPanel';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { QueryExecutionResponse } from '../../src/shared/types/query';
import { getValue, select, sqlEditor } from '../helpers/sql-editor';

const panel = vi.hoisted(() => ({ props: null as AiAssistantPanelProps | null, mounts: 0 }));
vi.mock('../../src/renderer/components/ai/AiAssistantPanel', async () => {
  const React = await import('react');
  return {
    AiAssistantPanel: (props: AiAssistantPanelProps) => {
      panel.props = props;
      React.useEffect(() => {
        panel.mounts += 1;
      }, []);
      return <div data-testid="ai-panel-stub" hidden={props.hidden} />;
    },
  };
});

import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';

const tab = (environment: 'dev' | 'prod'): WorkspaceTab => ({
  id: `tab-ai-${environment}`,
  title: 'Query 1',
  type: 'query',
  connectionId: 'sess-1',
  connectionName: 'Local',
  database: 'main',
  environment,
  isDirty: false,
});

const flushFrame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));

describe('SQLEditorPane: AI wiring', () => {
  beforeEach(() => {
    window.localStorage.clear();
    panel.props = null;
    panel.mounts = 0;
  });

  it('is off at first, and on dev the choice is remembered', () => {
    const { unmount } = render(<SQLEditorPane tab={tab('dev')} initialSql="SELECT 1;" />);
    expect(screen.queryByTestId('ai-panel-stub')).toBeNull();
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    expect(screen.getByTestId('sql-ai-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(panel.props?.hidden).toBe(false);
    expect(window.localStorage.getItem('unwalldb:ai-enabled')).toBe('1');
    unmount();

    render(<SQLEditorPane tab={tab('dev')} initialSql="SELECT 1;" />);
    expect(screen.getByTestId('sql-ai-toggle').getAttribute('aria-pressed')).toBe('true');
  });

  it('on prod is off even when dev remembered it on, and turning it on is not remembered', () => {
    window.localStorage.setItem('unwalldb:ai-enabled', '1');
    render(<SQLEditorPane tab={tab('prod')} initialSql="SELECT 1;" />);
    expect(screen.getByTestId('sql-ai-toggle').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    expect(screen.getByTestId('sql-ai-toggle').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    expect(window.localStorage.getItem('unwalldb:ai-enabled')).toBe('1');
  });

  it('closing hides the panel without unmounting it, and History and AI take turns', () => {
    render(<SQLEditorPane tab={tab('dev')} initialSql="SELECT 1;" />);
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    fireEvent.click(screen.getByTestId('btn-toggle-history-drawer'));
    expect(screen.getByTestId('query-history-drawer')).toBeTruthy();
    expect(panel.props?.hidden).toBe(true);

    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    expect(screen.queryByTestId('query-history-drawer')).toBeNull();
    expect(panel.props?.hidden).toBe(false);

    act(() => panel.props!.onClose());
    expect(panel.props?.hidden).toBe(true);
    expect(panel.mounts).toBe(1);
  });

  it('inserts at the cursor as one undo step, and never runs anything', async () => {
    render(<SQLEditorPane tab={tab('dev')} initialSql={'SELECT 1;\n'} />);
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    select(10);
    act(() => panel.props!.onApply('insert-at-cursor', 'SELECT 2;'));
    expect(getValue()).toBe('SELECT 1;\nSELECT 2;');
    await flushFrame();
    act(() => {
      undo(sqlEditor());
    });
    expect(getValue()).toBe('SELECT 1;\n');
    expect(window.unwalldbApi.query.execute).not.toHaveBeenCalled();
  });

  it('replaces the statement only while it is still in the editor, once', () => {
    render(<SQLEditorPane tab={tab('dev')} initialSql={'SELECT 1;\nSELEC * FROM t;\n'} />);
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    act(() => panel.props!.onApply('replace-target', 'SELECT * FROM t;', 'SELEC * FROM t;'));
    expect(getValue()).toBe('SELECT 1;\nSELECT * FROM t;\n');

    // gone now: nothing changes
    act(() => panel.props!.onApply('replace-target', 'SELECT 9;', 'SELEC * FROM t;'));
    expect(getValue()).toBe('SELECT 1;\nSELECT * FROM t;\n');
  });

  it('replaces a statement that ran without its semicolon, keeping one', () => {
    render(<SQLEditorPane tab={tab('dev')} initialSql={'SELECT 1;\nSELEC 2;\n'} />);
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    act(() => panel.props!.onApply('replace-target', 'SELECT 2;', 'SELEC 2'));
    expect(getValue()).toBe('SELECT 1;\nSELECT 2;\n');
  });

  it('inserts below the statement, after its semicolon', () => {
    render(<SQLEditorPane tab={tab('dev')} initialSql={'SELECT a FROM t;\nSELECT 2;'} />);
    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    act(() => panel.props!.onApply('insert-below', 'CREATE INDEX i ON t (a);', 'SELECT a FROM t'));
    expect(getValue()).toBe('SELECT a FROM t;\n\nCREATE INDEX i ON t (a);\n\nSELECT 2;');
  });

  it('offers Fix with AI only while AI is on, with the failed statement and its own error', async () => {
    const failed: QueryExecutionResponse = {
      queryId: 'q1',
      success: false,
      totalExecutionTimeMs: 1,
      error: 'Statement 2 failed',
      results: [
        { statementIndex: 0, sql: 'SELECT 1', rows: [], columns: [], executionTimeMs: 1 },
        { statementIndex: 1, sql: 'SELEC 2', rows: [], columns: [], executionTimeMs: 1, error: 'syntax error near SELEC' },
      ],
    };
    vi.mocked(window.unwalldbApi.query.execute).mockResolvedValue(failed);
    render(<SQLEditorPane tab={tab('dev')} initialSql={'SELECT 1; SELEC 2;'} />);
    fireEvent.click(screen.getByTestId('sql-run-btn'));
    await waitFor(() => expect(screen.getAllByTestId('query-error-message').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('query-fix-with-ai-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('sql-ai-toggle'));
    fireEvent.click(screen.getAllByTestId('query-fix-with-ai-btn')[0]);
    expect(panel.props?.fixRequest).toMatchObject({ id: 1, sql: 'SELEC 2', errorMessage: 'syntax error near SELEC' });
  });
});
