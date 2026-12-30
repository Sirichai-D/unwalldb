import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ConnectionForm } from '../../src/renderer/components/dialogs/ConnectionDialog/ConnectionForm';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { QueryExecutionResponse } from '../../src/shared/types/query';
import { type as typeSql } from '../helpers/sql-editor';

describe('Unit: Phase 3 Production UI Guardrails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ConnectionForm toggles conn-readonly-checkbox and sets conn-query-timeout-input on save', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onTest = vi.fn().mockResolvedValue({ success: true, latencyMs: 5 });
    const onCancel = vi.fn();

    render(<ConnectionForm onSave={onSave} onTest={onTest} onCancel={onCancel} />);

    const readonlyCheckbox = screen.getByTestId('conn-readonly-checkbox') as HTMLInputElement;
    const timeoutInput = screen.getByTestId('conn-query-timeout-input') as HTMLInputElement;

    expect(readonlyCheckbox.checked).toBe(false);
    expect(timeoutInput.value).toBe('');

    fireEvent.click(readonlyCheckbox);
    fireEvent.change(timeoutInput, { target: { value: '5000' } });

    expect(readonlyCheckbox.checked).toBe(true);
    expect(timeoutInput.value).toBe('5000');

    await act(async () => {
      fireEvent.submit(screen.getByTestId('connection-form'));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const savedProfile = onSave.mock.calls[0][0];
    expect(savedProfile.readOnly).toBe(true);
    expect(savedProfile.queryTimeoutMs).toBe(5000);
  });

  it('SQLEditorPane prompts window.confirm on requiresConfirmation: true and does not re-execute when cancelled', async () => {
    const executeSpy = vi.fn().mockImplementation(async (opts: any) => {
      if (opts.sql.includes('sqlite_master')) {
        return { queryId: opts.queryId, success: true, totalExecutionTimeMs: 1, results: [{ statementIndex: 0, sql: opts.sql, columns: [], rows: [], executionTimeMs: 1 }] };
      }
      return {
        queryId: opts.queryId,
        success: false,
        totalExecutionTimeMs: 0,
        results: [],
        requiresConfirmation: true,
        warningMessage: 'Production table drop detected. Proceed?',
      } satisfies QueryExecutionResponse;
    });

    (window as any).unwalldbApi = {
      query: {
        execute: executeSpy,
      },
    };

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);

    const tab: WorkspaceTab = {
      id: 'tab-q-guard-1',
      title: 'Query 1',
      type: 'query',
      connectionId: 'sess-1',
      connectionName: 'Prod MySQL',
      database: 'app_db',
      environment: 'dev',
      isDirty: false,
    };

    render(
      <WorkspaceProvider>
        <SQLEditorPane tab={tab} />
      </WorkspaceProvider>
    );

    // with a WHERE: on dev the pre-flight window does not open, so main's confirmation is what asks
    typeSql('DELETE FROM logs WHERE id = 1;', screen.getByTestId('sql-code-editor'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('sql-run-btn'));
    });

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith('Production table drop detected. Proceed?');
    });
    const userCalls = executeSpy.mock.calls.filter((c) => c[0].sql === 'DELETE FROM logs WHERE id = 1;');
    expect(userCalls).toHaveLength(1);
    expect(userCalls[0][0].confirmedDangerous).toBeUndefined();
  });

  it('SQLEditorPane re-executes with confirmedDangerous: true when window.confirm is accepted', async () => {
    let userExecCount = 0;
    const executeSpy = vi.fn().mockImplementation(async (opts: any) => {
      if (opts.sql.includes('sqlite_master')) {
        return { queryId: opts.queryId, success: true, totalExecutionTimeMs: 1, results: [{ statementIndex: 0, sql: opts.sql, columns: [], rows: [], executionTimeMs: 1 }] };
      }
      userExecCount += 1;
      if (userExecCount === 1) {
        return {
          queryId: opts.queryId,
          success: false,
          totalExecutionTimeMs: 0,
          results: [],
          requiresConfirmation: true,
          warningMessage: 'Are you sure you want to run DELETE in production?',
        } satisfies QueryExecutionResponse;
      }
      return {
        queryId: opts.queryId,
        success: true,
        totalExecutionTimeMs: 12,
        results: [
          {
            statementIndex: 0,
            sql: 'DELETE FROM logs WHERE id = 1;',
            columns: [],
            rows: [],
            affectedRows: 1,
            executionTimeMs: 12,
          },
        ],
      } satisfies QueryExecutionResponse;
    });

    (window as any).unwalldbApi = {
      query: {
        execute: executeSpy,
      },
    };

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(true);

    const tab: WorkspaceTab = {
      id: 'tab-q-guard-2',
      title: 'Query 2',
      type: 'query',
      connectionId: 'sess-1',
      connectionName: 'Prod MySQL',
      database: 'app_db',
      environment: 'dev',
      isDirty: false,
    };

    render(
      <WorkspaceProvider>
        <SQLEditorPane tab={tab} />
      </WorkspaceProvider>
    );

    typeSql('DELETE FROM logs WHERE id = 1;', screen.getByTestId('sql-code-editor'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('sql-run-btn'));
    });

    await waitFor(() => {
      const userCalls = executeSpy.mock.calls.filter((c) => c[0].sql === 'DELETE FROM logs WHERE id = 1;');
      expect(userCalls).toHaveLength(2);
    });

    expect(confirmSpy).toHaveBeenCalledWith('Are you sure you want to run DELETE in production?');
    const userCalls = executeSpy.mock.calls.filter((c) => c[0].sql === 'DELETE FROM logs WHERE id = 1;');
    expect(userCalls[1][0]).toEqual(
      expect.objectContaining({
        sql: 'DELETE FROM logs WHERE id = 1;',
        confirmedDangerous: true,
      })
    );
  });
});
