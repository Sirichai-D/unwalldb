import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { DumpSqlModal } from '../../src/renderer/components/dump-transfer/DumpSqlModal';
import { ExecuteSqlModal } from '../../src/renderer/components/dump-transfer/ExecuteSqlModal';
import { DataTransferWizard } from '../../src/renderer/components/dump-transfer/DataTransferWizard';

describe('Unit: Phase 4/6 Staged UI Wizards (DumpSql, ExecuteSql, DataTransfer)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('DumpSqlModal on one page enforces empty-selection guard, and submits safe defaults via dumpTransfer.dumpSql', async () => {
    render(
      <DumpSqlModal
        isOpen={true}
        sessionId="sess-1"
        database="sample_db"
        availableTables={['arablex_234', 'personx']}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('dump-sql-modal')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('dump-filepath-input'), {
      target: { value: 'C:\\dumps\\sample_db.sql' },
    });

    // Empty-selection guard: Clear disables Start
    fireEvent.click(screen.getByTestId('dump-clear-btn'));
    expect(screen.getByTestId('dump-start-btn')).toBeDisabled();
    expect(screen.getByTestId('dump-start-blocker')).toHaveTextContent('Select at least one table');

    // Select All re-enables Start
    fireEvent.click(screen.getByTestId('dump-select-all-btn'));
    expect(screen.getByTestId('dump-start-btn')).not.toBeDisabled();

    fireEvent.change(screen.getByTestId('dump-mode-select'), { target: { value: 'structure_only' } });

    await act(async () => {
      fireEvent.click(screen.getByTestId('dump-start-btn'));
    });

    expect(window.unwalldbApi.dumpTransfer.dumpSql).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'sample_db',
        tables: ['arablex_234', 'personx'],
        mode: 'structure_only',
        filePath: 'C:\\dumps\\sample_db.sql',
        includeDropTable: false,
        disableForeignKeyChecks: false,
      })
    );
    expect(screen.getByTestId('dump-result-banner')).toHaveTextContent('Dumped');
  });

  it('ExecuteSqlModal navigates staged steps and submits inline SQL batch execution options via IPC', async () => {
    render(
      <ExecuteSqlModal isOpen={true} sessionId="sess-1" database="main" onClose={vi.fn()} />
    );

    expect(screen.getByTestId('execute-sql-modal')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('exec-sql-content-input'), {
      target: { value: 'CREATE TABLE a (id INT); INSERT INTO a VALUES (1);' },
    });

    // Step 1 -> Step 2 (Target & Options)
    fireEvent.click(screen.getByTestId('exec-next-btn'));
    fireEvent.click(screen.getByTestId('exec-continue-error-checkbox'));

    // Step 2 -> Step 3 (Review)
    fireEvent.click(screen.getByTestId('exec-next-btn'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('exec-start-btn'));
    });

    expect(window.unwalldbApi.dumpTransfer.executeSqlFile).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'main',
        sqlContent: 'CREATE TABLE a (id INT); INSERT INTO a VALUES (1);',
        continueOnError: true,
        useTransaction: true,
      })
    );
    expect(screen.getByTestId('exec-result-banner')).toHaveTextContent('Executed 3/3 statement(s)');
  });

  it('DataTransferWizard guards self-transfer collision and transfers to SQL file with case conversion & bounded extended insert', async () => {
    render(
      <DataTransferWizard
        isOpen={true}
        sourceSessionId="sess-src"
        sourceDatabase="src_db"
        availableTables={['users']}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('data-transfer-wizard')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('transfer-target-type-select'), { target: { value: 'file' } });
    fireEvent.change(screen.getByTestId('transfer-target-filepath-input'), {
      target: { value: 'D:\\out\\migrated.sql' },
    });

    fireEvent.change(screen.getByTestId('transfer-case-select'), { target: { value: 'lower' } });
    fireEvent.change(screen.getByTestId('transfer-max-size-input'), { target: { value: '256' } });


    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-start-btn'));
    });

    expect(window.unwalldbApi.dumpTransfer.transferData).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceSessionId: 'sess-src',
        sourceDatabase: 'src_db',
        targetType: 'file',
        targetFilePath: 'D:\\out\\migrated.sql',
        convertObjectNameCase: 'lower',
        maxStatementSizeKb: 256,
        dropTargetTable: false,
        useExtendedInsert: true,
        completeInsert: true,
        useTransaction: true,
      })
    );
    expect(screen.getByTestId('transfer-result-banner')).toHaveTextContent('Transferred');
  });

  it('DataTransferWizard lists the tables of a source database picked after opening, not the opening ones', async () => {
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockImplementation(async (_s: string, db: string) =>
      (db === 'other_db' ? ['customers', 'orders'] : ['users']).map((name) => ({ name, kind: 'table' }) as any)
    );
    render(
      <DataTransferWizard
        isOpen={true}
        sourceSessionId="sess-src"
        sourceDatabase="src_db"
        availableTables={['users']}
        onClose={vi.fn()}
      />
    );
    // no connection context here, so the source database is typed in
    const dbSelect = screen.getByLabelText('Source Database');
    await act(async () => {
      fireEvent.change(dbSelect, { target: { value: 'other_db' } });
    });
    fireEvent.change(screen.getByTestId('transfer-target-type-select'), { target: { value: 'file' } });
    fireEvent.change(screen.getByTestId('transfer-target-filepath-input'), { target: { value: 'D:\\out\\x.sql' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-start-btn'));
    });
    expect(window.unwalldbApi.dumpTransfer.transferData).toHaveBeenCalledWith(
      expect.objectContaining({ sourceDatabase: 'other_db', tables: ['customers', 'orders'] })
    );
  });

  it('DataTransferWizard Save Log option and live progress, log console & Save Log button work end-to-end', async () => {
    let progressCb: ((p: any) => void) | null = null;
    let resolveTransfer: ((val: any) => void) | null = null;

    (window.unwalldbApi.dumpTransfer as any).onTransferProgress = vi.fn((cb: (p: any) => void) => {
      progressCb = cb;
      return () => {
        progressCb = null;
      };
    });
    vi.mocked(window.unwalldbApi.dumpTransfer.transferData).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTransfer = resolve;
        })
    );
    (window.unwalldbApi as any).dialog = {
      pickSaveFile: vi.fn().mockResolvedValue({ canceled: false, filePath: 'D:\\logs\\xfer.log' }),
      revealFile: vi.fn().mockResolvedValue({ success: true }),
    };
    const saveSqlSpy = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile').mockResolvedValue({
      success: true,
      filePath: 'D:\\logs\\xfer.log',
    });

    render(
      <DataTransferWizard
        isOpen={true}
        sourceSessionId="sess-src"
        sourceDatabase="src_db"
        availableTables={['users', 'orders']}
        onClose={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId('transfer-target-type-select'), { target: { value: 'file' } });
    fireEvent.change(screen.getByTestId('transfer-target-filepath-input'), {
      target: { value: 'D:\\out\\migrated.sql' },
    });

    // Advanced: Save Operation Log to File
    fireEvent.click(screen.getByTestId('transfer-save-log-checkbox'));
    fireEvent.change(screen.getByTestId('transfer-log-filepath-input'), {
      target: { value: 'D:\\logs\\auto-xfer.log' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-start-btn'));
    });

    const callArg = vi.mocked(window.unwalldbApi.dumpTransfer.transferData).mock.calls[0][0];
    expect(callArg.logFilePath).toBe('D:\\logs\\auto-xfer.log');

    expect(screen.getByTestId('transfer-progress-bar')).toBeInTheDocument();
    expect(screen.getByTestId('transfer-progress-percent')).toHaveTextContent('0%');
    expect(screen.getByTestId('transfer-log-console')).toHaveTextContent('Initializing Data Transfer...');

    // Push live IPC progress update
    await act(async () => {
      progressCb?.({
        jobId: callArg.jobId,
        phase: 'copying_rows',
        currentTable: 'users',
        processedTables: 1,
        totalTables: 2,
        transferredRows: 250,
        currentTableRows: 250,
        currentTableTotalRows: 250,
        percent: 50,
        elapsedMs: 120,
        logLine: '[10:00:01] Copied 250 row(s) from users',
      });
    });

    expect(screen.getByTestId('transfer-progress-percent')).toHaveTextContent('50%');
    expect(screen.getByTestId('transfer-log-console')).toHaveTextContent('Copied 250 row(s) from users');

    // Finish transfer
    await act(async () => {
      resolveTransfer?.({
        jobId: callArg.jobId,
        success: true,
        tablesTransferred: 2,
        rowsTransferred: 500,
        elapsedMs: 300,
        errors: [],
        logs: ['[10:00:01] Copied 250 row(s) from users', '[10:00:02] Transfer completed'],
        logFilePath: 'D:\\logs\\auto-xfer.log',
      });
    });

    expect(screen.getByTestId('transfer-progress-percent')).toHaveTextContent('100%');
    expect(screen.getByTestId('transfer-result-banner')).toHaveTextContent('Transferred 2 table(s), 500 row(s)');

    // Save Log button
    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-save-log-btn'));
    });
    expect(saveSqlSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: expect.stringMatching(/^D:\\logs\\xfer_\d{4}-\d{2}-\d{2}_\d{6}\.log$/),
        content: expect.stringContaining('Transfer completed'),
      })
    );
    expect(saveSqlSpy.mock.calls[0][0].content).toContain('Saved at: ');
  });

  describe('DataTransferWizard on one page', () => {
    // No connection context in these tests, so the destination is typed in
    const renderToDb = async (targetTables: string[]) => {
      vi.spyOn(window.unwalldbApi.table, 'listObjects').mockImplementation(async (_s: string, db: string) =>
        (db === 'dst_db' ? targetTables : ['users', 'orders']).map((name) => ({ name, kind: 'table' }) as any)
      );
      render(
        <DataTransferWizard
          isOpen={true}
          sourceSessionId="sess-src"
          sourceDatabase="src_db"
          availableTables={['users', 'orders']}
          onClose={vi.fn()}
        />
      );
      fireEvent.change(screen.getByTestId('transfer-target-session-input'), { target: { value: 'sess-dst' } });
      await act(async () => {
        fireEvent.change(screen.getByTestId('transfer-target-db-input'), { target: { value: 'dst_db' } });
      });
    };

    const start = async () => {
      await act(async () => {
        fireEvent.click(screen.getByTestId('transfer-start-btn'));
      });
      return vi.mocked(window.unwalldbApi.dumpTransfer.transferData).mock.calls[0]?.[0];
    };

    it('starts straight away when nothing clashes, and never drops', async () => {
      await renderToDb(['unrelated']);
      expect(screen.queryByTestId('transfer-existing-warning')).toBeNull();
      const arg = await start();
      expect(arg).toEqual(
        expect.objectContaining({ targetSessionId: 'sess-dst', targetDatabase: 'dst_db', dropTargetTable: false })
      );
    });

    it('needs a destination database and at least one table', async () => {
      render(
        <DataTransferWizard
          isOpen={true}
          sourceSessionId="sess-src"
          sourceDatabase="src_db"
          availableTables={['users']}
          onClose={vi.fn()}
        />
      );
      fireEvent.change(screen.getByTestId('transfer-target-session-input'), { target: { value: 'sess-dst' } });
      expect(screen.getByTestId('transfer-start-btn')).toBeDisabled();
      expect(screen.getByTestId('transfer-start-blocker')).toHaveTextContent('Choose a destination database');

      await act(async () => {
        fireEvent.change(screen.getByTestId('transfer-target-db-input'), { target: { value: 'dst_db' } });
      });
      expect(screen.getByTestId('transfer-start-btn')).not.toBeDisabled();

      fireEvent.click(screen.getByText('Clear'));
      expect(screen.getByTestId('transfer-start-btn')).toBeDisabled();
      expect(screen.getByTestId('transfer-start-blocker')).toHaveTextContent('Select at least one table');
    });

    it('asks about tables that already exist, and drops only after Replace', async () => {
      await renderToDb(['USERS']);
      expect(screen.getByTestId('transfer-existing-warning')).toHaveTextContent('1 table(s) already exist in dst_db, 1 new table(s)');
      // the counts only, not the names: a long list buried the buttons
      expect(screen.getByTestId('transfer-existing-warning')).not.toHaveTextContent('users');
      expect(screen.getByTestId('transfer-start-btn')).toBeDisabled();

      fireEvent.click(screen.getByTestId('transfer-existing-replace-btn'));
      expect(screen.getByTestId('transfer-start-btn')).toHaveTextContent('Replace 1 Table(s) & Start');
      expect(screen.getByTestId('transfer-existing-warning')).toHaveTextContent('1 table(s) will be dropped and recreated in dst_db; their current data will be lost. 1 new table(s).');
      expect(screen.getByTestId('transfer-existing-warning')).not.toHaveTextContent('users');
      const arg = await start();
      expect(arg).toEqual(expect.objectContaining({ dropTargetTable: true, tables: ['users', 'orders'] }));
    });

    it('Skip leaves the existing tables out and does not drop', async () => {
      await renderToDb(['users']);
      fireEvent.click(screen.getByTestId('transfer-existing-skip-btn'));
      expect(screen.queryByTestId('transfer-existing-warning')).toBeNull();
      const arg = await start();
      expect(arg).toEqual(expect.objectContaining({ dropTargetTable: false, tables: ['orders'] }));
    });

    it('a different destination database forgets the Replace choice', async () => {
      await renderToDb(['users']);
      fireEvent.click(screen.getByTestId('transfer-existing-replace-btn'));
      await act(async () => {
        fireEvent.change(screen.getByTestId('transfer-target-db-input'), { target: { value: 'other_dst' } });
      });
      await act(async () => {
        fireEvent.change(screen.getByTestId('transfer-target-db-input'), { target: { value: 'dst_db' } });
      });
      expect(screen.getByTestId('transfer-start-btn')).toBeDisabled();
      expect(screen.getByTestId('transfer-existing-replace-btn')).toBeInTheDocument();
    });

    it('shows the destination tables beside the source ones', async () => {
      await renderToDb(['USERS', 'audit_log']);
      const box = screen.getByTestId('transfer-target-tables');
      expect(box).toHaveTextContent('Destination Tables in dst_db');
      expect(screen.getByTestId('transfer-target-row-users')).toHaveTextContent('exists');
      expect(screen.getByTestId('transfer-target-row-orders')).toHaveTextContent('new');
      expect(box).toHaveTextContent('audit_lognot touched');

      fireEvent.click(screen.getByTestId('transfer-existing-replace-btn'));
      expect(screen.getByTestId('transfer-target-row-users')).toHaveTextContent('replace');

      fireEvent.change(screen.getByTestId('transfer-case-select'), { target: { value: 'upper' } });
      expect(screen.getByTestId('transfer-target-row-orders')).toHaveTextContent('ORDERS');
    });

    it('table filter is an icon that opens a box, and Escape closes it', async () => {
      await renderToDb([]);
      const box = screen.getByTestId('transfer-source-tables');
      expect(screen.queryByLabelText('Filter source tables')).toBeNull();
      fireEvent.click(screen.getByTestId('transfer-table-search-btn'));
      const input = screen.getByLabelText('Filter source tables');
      expect(input).toHaveFocus();
      fireEvent.change(input, { target: { value: 'ord' } });
      expect(box).toHaveTextContent('orders');
      expect(box).not.toHaveTextContent('users');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByLabelText('Filter source tables')).toBeNull();
      expect(box).toHaveTextContent('users');
    });

    it('with Create Tables off, existing tables receive the rows without a question', async () => {
      await renderToDb(['users']);
      fireEvent.click(screen.getByText(/Create Tables/));
      expect(screen.queryByTestId('transfer-existing-warning')).toBeNull();
      const arg = await start();
      expect(arg).toEqual(expect.objectContaining({ createTables: false, dropTargetTable: false }));
    });
  });
});
