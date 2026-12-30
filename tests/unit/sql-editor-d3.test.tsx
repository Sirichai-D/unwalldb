/**
 * D3: SQL editor connection switch, Open / Save file, one production prompt, EXPLAIN ANALYZE of a write.
 */
import React, { useEffect, useRef } from 'react';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { getValue, type as typeSql } from '../helpers/sql-editor';

const fake = vi.hoisted(() => {
  const profiles = [
    { id: 'p-prod', name: 'Prod', dialect: 'mysql', environment: 'production', database: 'live' },
    { id: 'p-dev', name: 'Dev', dialect: 'mysql' },
  ];
  const activeSessions = new Map(
    profiles.map((p) => {
      const sessionId = p.id.replace('p-', 's-');
      return [sessionId, { sessionId, profileId: p.id, serverInfo: { dialect: 'mysql' } }];
    })
  );
  return { connection: { profiles, activeSessions, currentSessionId: 's-prod' } };
});
vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({
  useOptionalConnection: () => fake.connection,
  useConnection: () => fake.connection,
}));

let workspace: ReturnType<typeof useWorkspace>;
const Host: React.FC = () => {
  workspace = useWorkspace();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    workspace.openTab({
      id: 'd3',
      title: 'Query @ live',
      type: 'query',
      profileId: 'p-prod',
      sessionId: 's-prod',
      connectionId: 's-prod',
      connectionName: 'Prod',
      database: 'live',
      environment: 'prod',
      data: { sessionId: 's-prod', database: 'live', dialect: 'mysql', sql: '' },
    });
  }, [workspace]);
  const tab = workspace.tabs.find((t) => t.id === 'd3');
  return tab ? <SQLEditorPane tab={tab} /> : null;
};

const api = () => window.unwalldbApi as any;
const editorText = () => getValue(screen.getByTestId('sql-code-editor'));
const type = (value: string) => typeSql(value, screen.getByTestId('sql-code-editor'));
const click = async (testId: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
};
const tab = () => workspace.tabs.find((t) => t.id === 'd3')!;
const opening = (content: string, filePath = 'D:\\q\\a.sql') => {
  api().query.openSqlFile = vi.fn(async () => ({ success: true, filePath, content }));
};

beforeEach(async () => {
  api().query.saveSqlFile = vi.fn(async (p: any) => ({ success: true, filePath: p.filePath || 'D:\\q\\new.sql' }));
  render(
    <WorkspaceProvider>
      <Host />
    </WorkspaceProvider>
  );
  await screen.findByTestId('sql-code-editor');
});

describe('D3 connection switch', () => {
  it('moves the tab, its database and its environment to the new connection', async () => {
    await act(async () => {
      fireEvent.change(screen.getByTestId('sql-session-select'), { target: { value: 's-dev' } });
    });

    expect(tab()).toMatchObject({ sessionId: 's-dev', profileId: 'p-dev', connectionName: 'Dev', environment: 'dev' });
    expect(tab().database).toBeUndefined();
    expect(tab().data?.database).toBeFalsy();
    expect(screen.getByTestId<HTMLSelectElement>('sql-database-select').value).toBe('');
    expect(screen.getByTestId('sql-env-pill')).toHaveTextContent('DEV');
  });
});

describe('D3 SQL files', () => {
  it('asks before Open replaces unsaved text, and not when nothing is unsaved', async () => {
    opening('SELECT 2;');
    type('SELECT 1;');
    await click('sql-open-file-btn');

    const dialog = screen.getByTestId('confirm-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(editorText()).toBe('SELECT 1;');

    await click('sql-open-file-btn');
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Replace' }));
    expect(editorText()).toBe('SELECT 2;');
    expect(tab().isDirty).toBe(false);

    opening('SELECT 3;');
    await click('sql-open-file-btn');
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(editorText()).toBe('SELECT 3;');
  });

  it('writes to the same file again, asks on Save As, and then closes without a question', async () => {
    type('SELECT 1;');
    await click('sql-save-file-btn');
    expect(api().query.saveSqlFile.mock.calls[0][0].filePath).toBeUndefined();
    expect(tab().isDirty).toBe(false);

    type('SELECT 2;');
    await click('sql-save-file-btn');
    expect(api().query.saveSqlFile.mock.calls[1][0]).toMatchObject({ filePath: 'D:\\q\\new.sql', content: 'SELECT 2;' });

    await click('sql-save-as-btn');
    expect(api().query.saveSqlFile.mock.calls[2][0].filePath).toBeUndefined();

    await act(async () => {
      await workspace.requestCloseTab(tab().id);
    });
    expect(tab()).toBeUndefined();
  });

  it('saves to the opened file from the close prompt', async () => {
    opening('SELECT 1;');
    await click('sql-open-file-btn');
    type('SELECT 2;');

    await act(async () => {
      void workspace.requestCloseTab(tab().id);
    });
    await click('unsaved-save-btn');

    expect(api().query.saveSqlFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'D:\\q\\a.sql', content: 'SELECT 2;' })
    );
    await waitFor(() => expect(tab()).toBeUndefined());
  });

  it('keeps CRLF line endings', async () => {
    opening('SELECT 1;\r\nSELECT 2;\r\n');
    await click('sql-open-file-btn');
    type('SELECT 1;\nSELECT 3;\n');
    await click('sql-save-file-btn');

    expect(api().query.saveSqlFile.mock.calls[0][0].content).toBe('SELECT 1;\r\nSELECT 3;\r\n');
  });

  it('does not remember the path of a file that is not UTF-8', async () => {
    opening("SELECT '��';");
    await click('sql-open-file-btn');
    await click('sql-save-file-btn');

    expect(api().query.saveSqlFile.mock.calls[0][0].filePath).toBeUndefined();
  });

  it('stays dirty when the save is cancelled', async () => {
    api().query.saveSqlFile = vi.fn(async () => ({ success: false, cancelled: true }));
    type('SELECT 1;');
    await click('sql-save-file-btn');

    expect(tab().isDirty).toBe(true);
  });
});

describe('D3 production prompts', () => {
  const executed = () => api().query.execute.mock.calls.filter((c: any[]) => c[0].sql.startsWith('DELETE'));

  it('asks once for a dangerous statement, and still records it in history', async () => {
    api().query.execute = vi.fn(async (o: any) => ({
      queryId: o.queryId,
      success: o.confirmedDangerous === true,
      totalExecutionTimeMs: 1,
      results: [],
      ...(o.confirmedDangerous ? {} : { requiresConfirmation: true, warningMessage: 'again?' }),
    }));
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    localStorage.clear();
    type('DELETE FROM t');
    await click('sql-run-btn');
    await click('guardrail-confirm-btn');

    expect(executed()).toHaveLength(1);
    expect(executed()[0][0].confirmedDangerous).toBe(true);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).toContain('DELETE FROM t');
    confirmSpy.mockRestore();
  });

  it.each(['EXPLAIN ANALYZE DELETE FROM t', 'explain (analyze, buffers) delete from t', 'ANALYZE DELETE FROM t', ';EXPLAIN ANALYZE DELETE FROM t'])(
    'does not ask before Explain of "%s", which the main process refuses to run',
    async (sql) => {
      type(sql);
      await click('sql-explain-btn');

      expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
      expect(api().query.explain).toHaveBeenCalledTimes(1);
      expect(api().query.execute.mock.calls.filter((c: any[]) => /delete/i.test(c[0].sql))).toHaveLength(0);
    }
  );

  it('explains a write without ANALYZE straight away', async () => {
    type('EXPLAIN DELETE FROM t');
    await click('sql-explain-btn');

    expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
    expect(api().query.explain).toHaveBeenCalledTimes(1);
  });
});

describe('D3 Stop', () => {
  it('cancels a running Explain and says so', async () => {
    let finish!: (res: unknown) => void;
    api().query.explain = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    type('SELECT 1');
    await click('sql-explain-btn');
    await click('sql-cancel-btn');

    const { queryId } = api().query.explain.mock.calls[0][0];
    expect(queryId).toBeTruthy();
    expect(api().query.cancel).toHaveBeenCalledWith(queryId);
    await act(async () => finish({ success: false, cancelled: true, nodes: [], rawRows: [], warnings: [], executionTimeMs: 1 }));
    expect(workspace.statusBarState.statusMessage).toBe('Explain cancelled');
  });
});
