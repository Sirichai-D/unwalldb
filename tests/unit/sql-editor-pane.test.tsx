import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { formatSql } from '../../src/renderer/components/query/sql-formatter';
import {
  analyzeDangerousSql,
  stripCommentsAndStrings,
  extractStatementAtCursor,
} from '../../src/renderer/components/query/safety-guardrail';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { ConnectionProvider, useConnection } from '../../src/renderer/contexts/ConnectionContext';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { App } from '../../src/renderer/App';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { QueryExecutionResponse, QueryExplainResponse } from '../../src/shared/types/query';
import { getValue, openList, press, select, settle, sqlEditor, suggestionRow, suggestions, type } from '../helpers/sql-editor';
import { thaiCtrl } from '../helpers/thai-key';

describe('Unit: SQLEditorPane, SQL Formatter & Safety Guardrail', () => {
  const devTab: WorkspaceTab = {
    id: 'tab-q-1',
    title: 'Query 1',
    type: 'query',
    connectionId: 'sess-1',
    connectionName: 'Local SQLite',
    database: 'main',
    environment: 'dev',
    isDirty: false,
  };

  const prodTab: WorkspaceTab = {
    id: 'tab-q-prod',
    title: 'Prod Query',
    type: 'query',
    connectionId: 'sess-prod',
    connectionName: 'Production PG',
    database: 'prod_db',
    environment: 'prod',
    isDirty: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==========================================================================
  // 1. SQL Formatter Helper Tests
  // ==========================================================================
  describe('1. formatSql helper', () => {
    it('uppercases SQL keywords and breaks major clauses onto readable lines', () => {
      const formatted = formatSql(
        "select id, name from users where active = 1 and role = 'admin' order by id desc limit 10;"
      );
      expect(formatted).toContain('SELECT id, name');
      expect(formatted).toContain('\nFROM users');
      expect(formatted).toContain('\nWHERE active = 1');
      expect(formatted).toContain('\n  AND role = ');
      expect(formatted).toContain('\nORDER BY id DESC');
      expect(formatted).toContain('\nLIMIT 10;');
    });

    it('preserves string literals, quoted identifiers, and comments without altering case inside them', () => {
      const sql =
        "select 'select from where' as txt, \"from\" -- drop table inside comment\nfrom /* truncate */ users;";
      const formatted = formatSql(sql);
      expect(formatted).toContain("'select from where'");
      expect(formatted).toContain('"from"');
      expect(formatted).toContain('-- drop table inside comment');
      expect(formatted).toContain('/* truncate */');
      expect(formatted).toContain('SELECT ');
    });
  });

  // ==========================================================================
  // 2. Production Safety Guardrail Helper Tests
  // ==========================================================================
  describe('2. analyzeDangerousSql & stripCommentsAndStrings', () => {
    it('strips comments and strings cleanly before analysis', () => {
      const stripped = stripCommentsAndStrings(
        "SELECT 'DROP TABLE users' FROM items -- TRUNCATE logs\n/* DELETE FROM accounts */ WHERE id = 1;"
      );
      expect(stripped).not.toContain('DROP');
      expect(stripped).not.toContain('TRUNCATE');
      expect(stripped).not.toContain('DELETE');
    });

    it('does NOT trigger false positives for keywords inside strings or comments', () => {
      const res = analyzeDangerousSql(
        "SELECT 'DROP TABLE users; DELETE FROM users;' AS note; -- TRUNCATE TABLE audit;\n/* UPDATE users SET role='admin' */"
      );
      expect(res.isDangerous).toBe(false);
      expect(res.reasons).toHaveLength(0);
    });

    it('detects DROP, TRUNCATE, unfiltered DELETE, and unfiltered UPDATE statements', () => {
      expect(analyzeDangerousSql('DROP TABLE users;').reasons).toContain('DROP statement detected');
      expect(analyzeDangerousSql('TRUNCATE TABLE logs;').reasons).toContain(
        'TRUNCATE statement detected'
      );
      expect(analyzeDangerousSql('DELETE FROM users;').reasons).toContain(
        'DELETE without WHERE clause detected'
      );
      expect(analyzeDangerousSql("UPDATE users SET active = 0;").reasons).toContain(
        'UPDATE without WHERE clause detected'
      );
    });

    it('allows filtered DELETE and UPDATE statements with WHERE clauses', () => {
      expect(analyzeDangerousSql('DELETE FROM users WHERE id = 42;').isDangerous).toBe(false);
      expect(analyzeDangerousSql("UPDATE users SET name = 'Bob' WHERE id = 1;").isDangerous).toBe(
        false
      );
    });

    it('extractStatementAtCursor returns statement containing cursor offset', () => {
      const sql = 'SELECT 1; SELECT 2 FROM users; SELECT 3;';
      expect(extractStatementAtCursor(sql, 3)).toBe('SELECT 1');
      expect(extractStatementAtCursor(sql, 15)).toBe('SELECT 2 FROM users');
      expect(extractStatementAtCursor(sql, 35)).toBe('SELECT 3');
    });
  });

  // ==========================================================================
  // 3. Editor UI, Gutter Sync & Tab Indentation
  // ==========================================================================
  describe('3. Editor Line Gutter Sync & Tab Indentation', () => {
    it('renders matching line numbers in gutter and updates as lines change', () => {
      render(<SQLEditorPane tab={devTab} initialSql={'SELECT 1;\nSELECT 2;\nSELECT 3;'} />);
      // CodeMirror keeps one hidden element to size the gutter
      const numbers = () =>
        [...sqlEditor().dom.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')]
          .filter((el) => el.style.visibility !== 'hidden')
          .map((el) => el.textContent);
      expect(numbers()).toEqual(['1', '2', '3']);

      type('SELECT 1;\nSELECT 2;');
      expect(numbers()).toEqual(['1', '2']);
    });

    it('inserts 2 spaces on Tab key without losing editor value integrity', () => {
      render(<SQLEditorPane tab={devTab} initialSql="SELECT" />);
      select(6);

      press({ key: 'Tab', code: 'Tab' });
      expect(getValue()).toBe('SELECT  ');
      expect(sqlEditor().state.selection.main.head).toBe(8);
    });

    it('leaves Ctrl+Tab to the tab switcher and unindents on Shift+Tab', () => {
      render(<SQLEditorPane tab={devTab} initialSql="  SELECT" />);
      select(8);

      expect(press({ key: 'Tab', code: 'Tab', keyCode: 9, ctrlKey: true })).toBe(true);
      expect(getValue()).toBe('  SELECT');
      press({ key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
      expect(getValue()).toBe('SELECT');
    });

    it('formats SQL in editor when Format SQL button is clicked', () => {
      render(<SQLEditorPane tab={devTab} initialSql="select id from users where id = 1;" />);
      fireEvent.click(screen.getByTestId('sql-format-btn'));
      expect(getValue()).toContain('SELECT id');
      expect(getValue()).toContain('FROM users');
      expect(getValue()).toContain('WHERE id = 1;');
    });
  });

  // ==========================================================================
  // 4. Query Execution, Hotkeys, Selectors & Cancel
  // ==========================================================================
  describe('4. Execution, Hotkeys, Selectors & Cancel', () => {
    it('executes full SQL on Run button and F5 hotkey', async () => {
      render(<SQLEditorPane tab={devTab} initialSql="SELECT * FROM users;" />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-run-btn'));
      });
      expect(window.unwalldbApi.query.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-1',
          database: 'main',
          sql: 'SELECT * FROM users;',
        })
      );

      await act(async () => {
        press({ key: 'F5', code: 'F5' });
      });
      expect(window.unwalldbApi.query.execute).toHaveBeenCalledTimes(2);
    });

    it('executes selected text or statement at cursor on Ctrl+Enter and Run Selection', async () => {
      render(
        <SQLEditorPane tab={devTab} initialSql="SELECT 1; SELECT * FROM orders WHERE id = 5;" />
      );

      // Cursor in second statement
      select(15);
      await act(async () => {
        press({ key: 'Enter', ctrlKey: true });
      });
      expect(window.unwalldbApi.query.execute).toHaveBeenLastCalledWith(
        expect.objectContaining({ sql: 'SELECT * FROM orders WHERE id = 5' })
      );

      // Explicit selection
      select(0, 8);
      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-run-selection-btn'));
      });
      expect(window.unwalldbApi.query.execute).toHaveBeenLastCalledWith(
        expect.objectContaining({ sql: 'SELECT 1' })
      );
    });

    it('invokes window.unwalldbApi.query.cancel when Cancel is clicked during execution', async () => {
      let resolveExec!: (res: QueryExecutionResponse) => void;
      (window.unwalldbApi.query.execute as any).mockImplementationOnce(
        () =>
          new Promise<QueryExecutionResponse>((resolve) => {
            resolveExec = resolve;
          })
      );

      render(<SQLEditorPane tab={devTab} initialSql="SELECT pg_sleep(10);" />);
      const runBtn = screen.getByTestId('sql-run-btn');
      const cancelBtn = screen.getByTestId('sql-cancel-btn');

      expect(cancelBtn).toBeDisabled();
      fireEvent.click(runBtn);

      await waitFor(() => expect(cancelBtn).not.toBeDisabled());
      fireEvent.click(cancelBtn);

      expect(window.unwalldbApi.query.cancel).toHaveBeenCalledTimes(1);
      const sentQueryId = (window.unwalldbApi.query.execute as any).mock.calls[0][0].queryId;
      expect(window.unwalldbApi.query.cancel).toHaveBeenCalledWith(sentQueryId);

      await act(async () => {
        resolveExec({
          queryId: sentQueryId,
          success: false,
          cancelled: true,
          totalExecutionTimeMs: 100,
          results: [],
          error: 'Cancelled',
        });
      });

      await waitFor(() => expect(cancelBtn).toBeDisabled());
    });

    it('populates database dropdown from session and passes selected database on execute', async () => {
      vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValueOnce([
        'main',
        'analytics',
        'reporting',
      ]);

      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
        </WorkspaceProvider>
      );

      const dbSelect = screen.getByTestId('sql-database-select') as HTMLSelectElement;
      await waitFor(() => {
        expect(screen.getByRole('option', { name: 'analytics' })).toBeInTheDocument();
      });

      fireEvent.change(dbSelect, { target: { value: 'analytics' } });
      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-run-btn'));
      });

      expect(window.unwalldbApi.query.execute).toHaveBeenCalledWith(
        expect.objectContaining({ database: 'analytics' })
      );
    });

    it('switches active session via sql-session-select when multiple sessions exist', async () => {
      vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
        { id: 'prof-1', name: 'Dev SQLite', dialect: 'sqlite', database: 'main', environment: 'dev' },
        { id: 'prof-2', name: 'Staging PG', dialect: 'postgres', database: 'app', environment: 'staging' },
      ]);
      vi.spyOn(window.unwalldbApi.connection, 'connect')
        .mockResolvedValueOnce({
          sessionId: 'sess-a',
          serverInfo: { version: '3.45', dialect: 'sqlite' },
        })
        .mockResolvedValueOnce({
          sessionId: 'sess-b',
          serverInfo: { version: '16.1', dialect: 'postgres' },
        });
      vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);

      const ConnectHarness = () => {
        const { connect } = useConnection();
        return (
          <button
            data-testid="connect-both-btn"
            onClick={async () => {
              await connect('prof-1');
              await connect('prof-2');
            }}
          >
            Connect Both
          </button>
        );
      };

      render(
        <ConnectionProvider>
          <ConnectHarness />
          <WorkspaceProvider initialTabs={[{ ...devTab, connectionId: 'sess-a' }]}>
            <SQLEditorPane tab={{ ...devTab, connectionId: 'sess-a' }} initialSql="SELECT 1;" />
          </WorkspaceProvider>
        </ConnectionProvider>
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId('connect-both-btn'));
      });

      const sessionSelect = screen.getByTestId('sql-session-select') as HTMLSelectElement;
      await waitFor(() => {
        expect(sessionSelect.querySelector('option[value="sess-b"]')).toBeInTheDocument();
      });

      await act(async () => {
        fireEvent.change(sessionSelect, { target: { value: 'sess-b' } });
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-run-btn'));
      });

      expect(window.unwalldbApi.query.execute).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'sess-b' })
      );
    });
  });

  // ==========================================================================
  // 5. Production Safety Guardrail Modal & App Integration
  // ==========================================================================
  describe('5. Production Safety Guardrail Modal & App.tsx Integration', () => {
    it('blocks dangerous SQL in production until confirmed, and aborts on cancel', async () => {
      render(<SQLEditorPane tab={prodTab} initialSql="DELETE FROM customers;" />);

      fireEvent.click(screen.getByTestId('sql-run-btn'));

      const modal = screen.getByTestId('safety-guardrail-modal');
      expect(modal).toBeInTheDocument();
      expect(modal).toHaveTextContent('DELETE without WHERE');
      expect(window.unwalldbApi.query.execute).not.toHaveBeenCalled();

      // Cancel aborts execution
      fireEvent.click(screen.getByTestId('guardrail-cancel-btn'));
      expect(screen.queryByTestId('safety-guardrail-modal')).not.toBeInTheDocument();
      expect(window.unwalldbApi.query.execute).not.toHaveBeenCalled();

      // Re-run and confirm proceeds with execution
      fireEvent.click(screen.getByTestId('sql-run-btn'));
      expect(screen.getByTestId('safety-guardrail-modal')).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByTestId('guardrail-confirm-btn'));
      });
      expect(screen.queryByTestId('safety-guardrail-modal')).not.toBeInTheDocument();
      expect(window.unwalldbApi.query.execute).toHaveBeenCalledWith(
        expect.objectContaining({ sql: 'DELETE FROM customers;' })
      );
    });

    it('starts on WelcomeView in App.tsx and mounts SQLEditorPane when New Query is clicked', async () => {
      await act(async () => {
        render(
          <ThemeProvider>
            <App />
          </ThemeProvider>
        );
      });
      expect(screen.getByTestId('welcome-view')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('toolbar-new-query-btn'));
      expect(screen.getByTestId('sql-editor-pane')).toBeInTheDocument();
    });
  });

  // ==========================================================================
  // 6. Phase 3 Extensions (Explain, Open/Save .sql) & Server Objects Launcher
  // ==========================================================================
  describe('6. Phase 3 Extensions & Server Objects Modal Launcher', () => {
    it('runs EXPLAIN via sql-explain-btn (full SQL and selection) and displays Explain Plan panel', async () => {
      const mockExplain: QueryExplainResponse = {
        success: true,
        sql: 'SELECT * FROM users;',
        dialect: 'sqlite',
        executionTimeMs: 2.5,
        hasFullTableScan: true,
        warnings: ['SCAN users without index'],
        nodes: [
          {
            id: 0,
            operation: 'SCAN',
            target: 'users',
            isFullScan: true,
            extra: 'SCAN users',
            raw: { id: 0, detail: 'SCAN users' },
          },
        ],
        rawRows: [{ id: 0, detail: 'SCAN users' }],
      };
      vi.spyOn(window.unwalldbApi.query, 'explain').mockResolvedValue(mockExplain);

      render(<SQLEditorPane tab={devTab} initialSql="SELECT 1; SELECT * FROM users;" />);

      // Select only the second statement
      select(10, 30);
      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-explain-btn'));
      });

      expect(window.unwalldbApi.query.explain).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        queryId: expect.any(String),
        database: 'main',
        editorId: devTab.id,
        sql: 'SELECT * FROM users;',
      });

      expect(screen.getByTestId('result-tab-explain')).toBeInTheDocument();
      expect(screen.getByTestId('query-explain-panel')).toBeInTheDocument();
      expect(screen.getByTestId('explain-full-scan-warning')).toHaveTextContent(
        'SCAN users without index'
      );
    });

    it('opens a .sql file via sql-open-file-btn and updates editor content', async () => {
      vi.spyOn(window.unwalldbApi.query, 'openSqlFile').mockResolvedValueOnce({
        success: true,
        filePath: 'C:/queries/report.sql',
        content: 'SELECT count(*) FROM invoices;',
      });

      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
        </WorkspaceProvider>
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-open-file-btn'));
      });

      expect(window.unwalldbApi.query.openSqlFile).toHaveBeenCalledTimes(1);
      expect(getValue()).toBe('SELECT count(*) FROM invoices;');
    });

    it('saves current SQL via sql-save-file-btn with tab title defaultFileName', async () => {
      vi.spyOn(window.unwalldbApi.query, 'saveSqlFile').mockResolvedValueOnce({
        success: true,
        filePath: 'C:/queries/Query 1.sql',
        fileSizeBytes: 21,
      });

      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT * FROM orders;" />
        </WorkspaceProvider>
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-save-file-btn'));
      });

      expect(window.unwalldbApi.query.saveSqlFile).toHaveBeenCalledWith({
        content: 'SELECT * FROM orders;',
        defaultFileName: 'Query 1.sql',
      });
    });

    it('Ctrl+S in the editor saves once', async () => {
      const save = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile');
      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
        </WorkspaceProvider>
      );

      await act(async () => {
        expect(press({ key: 's', ctrlKey: true })).toBe(false);
        press({ key: 's', ctrlKey: true, repeat: true });
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({ content: 'SELECT 1;', defaultFileName: 'Query 1.sql' });
    });

    it('Ctrl+S works with focus outside the editor, and only for the tab in front', async () => {
      const save = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile');
      render(
        <WorkspaceProvider initialTabs={[devTab, prodTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
          <SQLEditorPane tab={prodTab} initialSql="SELECT 2;" />
        </WorkspaceProvider>
      );

      await act(async () => void fireEvent.keyDown(document.body, { key: 's', ctrlKey: true }));
      expect(save.mock.calls.map(([payload]) => payload.content)).toEqual(['SELECT 1;']);

      fireEvent.keyDown(document.body, { key: 'Tab', ctrlKey: true });
      await act(async () => void fireEvent.keyDown(document.body, { key: 's', ctrlKey: true }));
      expect(save.mock.calls.map(([payload]) => payload.content)).toEqual(['SELECT 1;', 'SELECT 2;']);
    });

    it('Ctrl+S works with the Thai layout, and typing ś with AltGr+S on the Polish one saves nothing', async () => {
      const save = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile');
      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
        </WorkspaceProvider>
      );

      // Windows reports AltGr as Ctrl+Alt
      await act(async () => void press({ key: 'ś', code: 'KeyS', keyCode: 83, ctrlKey: true, altKey: true }));
      expect(save).not.toHaveBeenCalled();
      await act(async () => expect(press(thaiCtrl('s'))).toBe(false));
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('Ctrl+S on empty SQL saves nothing, like the disabled button', async () => {
      const save = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile');
      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <SQLEditorPane tab={devTab} initialSql={'  \n'} />
        </WorkspaceProvider>
      );

      await act(async () => {
        expect(press({ key: 's', ctrlKey: true })).toBe(false);
      });
      expect(screen.getByTestId('sql-save-file-btn')).toBeDisabled();
      expect(save).not.toHaveBeenCalled();
    });

    it('keeps SQL toolbar focused per SQL-01 without unrelated admin/transfer/import/export modal buttons', () => {
      render(<SQLEditorPane tab={devTab} initialSql="SELECT 1;" />);

      // Focused SQL controls present
      expect(screen.getByTestId('sql-run-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-run-selection-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-cancel-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-explain-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-format-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-open-file-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-save-file-btn')).toBeInTheDocument();
      expect(screen.getByTestId('sql-session-select')).toBeInTheDocument();
      expect(screen.getByTestId('sql-database-select')).toBeInTheDocument();
      // the selects name the target: no second Target row
      expect(screen.queryByTestId('sql-active-target-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId('sql-autocomplete-trigger-btn')).toBeInTheDocument();

      // Unrelated modal launchers removed from SQL toolbar
      expect(screen.queryByTestId('open-server-objects-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-import-wizard-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-export-wizard-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-data-transfer-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-admin-diagnostics-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-sync-modeling-btn')).not.toBeInTheDocument();
    });
  });

  describe('6b. CodeMirror editor', () => {
    it('keeps the tab clean when a file is opened, and undo cannot bring the old text back', async () => {
      vi.spyOn(window.unwalldbApi.query, 'openSqlFile').mockResolvedValueOnce({
        success: true,
        filePath: 'C:/q.sql',
        content: 'SELECT 2;\r\nSELECT 3;',
      });
      let workspace!: ReturnType<typeof useWorkspace>;
      const Probe = () => {
        workspace = useWorkspace();
        return null;
      };
      render(
        <WorkspaceProvider initialTabs={[devTab]}>
          <Probe />
          <SQLEditorPane tab={devTab} initialSql="SELECT 1;" />
        </WorkspaceProvider>
      );
      // an edit that would be there to undo
      type('SELECT 0;');
      type('SELECT 1;');

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-open-file-btn'));
      });
      expect(getValue()).toBe('SELECT 2;\nSELECT 3;');
      expect(workspace.tabs[0].isDirty).toBe(false);
      await settle();
      expect(suggestions()).toEqual([]);

      await act(async () => {
        press({ key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true });
      });
      expect(getValue()).toBe('SELECT 2;\nSELECT 3;');
      expect(workspace.tabs[0].isDirty).toBe(false);

      // edits made to the file can still be undone, back to the file and no further
      type('SELECT 4;');
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          press({ key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true });
        });
        expect(getValue()).toBe('SELECT 2;\nSELECT 3;');
      }
    });

    it('does not dismiss the production warning on Ctrl+Enter', async () => {
      render(<SQLEditorPane tab={prodTab} initialSql="DROP TABLE t" />);
      await act(async () => {
        press({ key: 'Enter', keyCode: 13, ctrlKey: true });
      });
      expect(screen.getByTestId('safety-guardrail-modal')).toBeInTheDocument();

      await act(async () => {
        press({ key: 'Enter', keyCode: 13, ctrlKey: true });
      });
      expect(screen.getByTestId('safety-guardrail-modal')).toBeInTheDocument();
      expect(getValue()).toBe('DROP TABLE t');
      expect(window.unwalldbApi.query.execute).not.toHaveBeenCalled();
    });

    it.each([false, true])('keeps the production warning on Tab (Shift: %s) and moves to its buttons', async (shiftKey) => {
      render(<SQLEditorPane tab={prodTab} initialSql="  DROP TABLE t" />);
      await act(async () => {
        press({ key: 'Enter', keyCode: 13, ctrlKey: true });
      });
      await act(async () => {
        press({ key: 'Tab', keyCode: 9, shiftKey });
      });

      expect(screen.getByTestId('safety-guardrail-modal')).toBeInTheDocument();
      expect(getValue()).toBe('  DROP TABLE t');
      expect(document.activeElement).toBe(screen.getByTestId('guardrail-cancel-btn'));
    });
  });

  // ==========================================================================
  // 7. SQL Autocomplete / IntelliSense
  // ==========================================================================
  describe('7. SQL Autocomplete / IntelliSense', () => {
    it('shows COUNT() suggestion when typing partial function COU and inserts it on click/Enter', async () => {
      render(<SQLEditorPane tab={devTab} initialSql="" />);

      type('SELECT COU');

      expect((await openList())[0]).toBe('COUNT');
      fireEvent.mouseDown(suggestionRow(0));

      expect(getValue()).toBe('SELECT COUNT()');
      // between the parentheses
      expect(sqlEditor().state.selection.main.head).toBe(13);
      await settle();
      expect(suggestions()).toEqual([]);
    });

    it('discovers tables via table.listObjects and suggests them after FROM ', async () => {
      vi.spyOn(window.unwalldbApi.table, 'listObjects' as any).mockResolvedValueOnce([
        { name: 'customers', kind: 'table' },
        { name: 'invoices', kind: 'table' },
        { name: 'active_customers_view', kind: 'view' },
      ]);

      await act(async () => {
        render(<SQLEditorPane tab={devTab} initialSql="" />);
      });

      await waitFor(() => {
        expect(screen.getByTestId('sql-autocomplete-trigger-btn')).toHaveTextContent('2 tables');
      });

      type('SELECT * FROM ');

      expect(await openList()).toEqual(['customers', 'invoices', 'active_customers_view']);

      // Press Tab to insert first table
      press({ key: 'Tab' });
      expect(getValue()).toBe('SELECT * FROM customers');
    });

    it('supports multi-line SQL autocomplete: Enter takes the highlighted suggestion, ArrowDown + Enter the next', async () => {
      vi.spyOn(window.unwalldbApi.table, 'listObjects' as any).mockResolvedValueOnce([
        { name: 'users', kind: 'table' },
        { name: 'user_roles', kind: 'table' },
      ]);

      await act(async () => {
        render(<SQLEditorPane tab={devTab} initialSql="" />);
      });

      await waitFor(() => {
        expect(screen.getByTestId('sql-autocomplete-trigger-btn')).toHaveTextContent('2 tables');
      });

      const multiLineSql = 'SELECT * FROM \n  us';
      type(multiLineSql);

      expect(await openList()).toEqual(['users', 'user_roles']);

      // Enter takes the first suggestion without the arrows
      press({ key: 'Enter', keyCode: 13 });
      expect(getValue()).toBe('SELECT * FROM \n  users');
      type(multiLineSql);
      await openList();

      // ArrowDown navigates to second item ('user_roles') and Enter inserts it
      press({ key: 'ArrowDown' });
      press({ key: 'Enter' });
      expect(getValue()).toBe('SELECT * FROM \n  user_roles');
    });
  });
});
