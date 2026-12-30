// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AdminDiagnosticsModal } from '../../src/renderer/components/phase6/AdminDiagnosticsModal';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import type { Phase6Api } from '../../src/shared/types/phase6';

function createMockPhase6Api(): Phase6Api {
  return {
    compareStructure: vi.fn(async () => ({
      success: true,
      sourceDatabase: 'main',
      targetDatabase: 'target_db',
      items: [
        {
          tableName: 'users',
          status: 'modified' as const,
          ddlStatements: ['ALTER TABLE users ADD COLUMN role TEXT;'],
          summary: '1 column added',
        },
      ],
      totalDdlStatements: ['ALTER TABLE users ADD COLUMN role TEXT;'],
      executionTimeMs: 12,
    })),
    executeStructureSync: vi.fn(async () => ({
      success: true,
      executedStatements: 1,
      errors: [],
      executionTimeMs: 8,
    })),
    compareData: vi.fn(async (opts) => ({
      success: true,
      tableName: opts.tableName || 'users',
      primaryKeys: ['id'],
      insertCount: 1,
      updateCount: 0,
      deleteCount: 0,
      identicalCount: 2,
      rowDiffs: [
        {
          pk: { id: 3 },
          action: 'insert' as const,
          sourceRow: { id: 3, name: 'Charlie' },
          sqlPreview: "INSERT INTO users (id, name) VALUES (3, 'Charlie');",
        },
      ],
      syncSqlStatements: ["INSERT INTO users (id, name) VALUES (3, 'Charlie');"],
      executionTimeMs: 14,
    })),
    executeDataSync: vi.fn(async () => ({
      success: true,
      appliedStatements: 1,
      affectedRows: 1,
      errors: [],
      executionTimeMs: 5,
    })),
    buildERDiagram: vi.fn(async () => ({
      success: true,
      database: 'main',
      dialect: 'sqlite' as const,
      nodes: [
        {
          tableName: 'users',
          x: 40,
          y: 40,
          width: 220,
          height: 120,
          columns: [
            { name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false },
          ],
        },
        {
          tableName: 'orders',
          x: 320,
          y: 40,
          width: 220,
          height: 120,
          columns: [
            { name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false },
            { name: 'user_id', type: 'INTEGER', isPrimaryKey: false, isForeignKey: true, nullable: false },
          ],
        },
      ],
      edges: [
        {
          id: 'fk_orders_user',
          constraintName: 'fk_orders_user',
          sourceTable: 'orders',
          sourceColumn: 'user_id',
          targetTable: 'users',
          targetColumn: 'id',
          relationType: '1:N' as const,
        },
      ],
      ddlScript: 'CREATE TABLE users (id INTEGER PRIMARY KEY);',
      executionTimeMs: 9,
    })),
    exportDataDictionary: vi.fn(async (opts) => ({
      success: true,
      filePath: 'C:\\exports\\dictionary.md',
      format: opts.format,
      tableCount: 2,
      contentPreview: '# Data Dictionary',
      executionTimeMs: 11,
    })),
    profileColumn: vi.fn(async (opts) => ({
      success: true,
      table: opts.table || 'users',
      column: opts.column || 'role',
      dataType: 'TEXT',
      totalRows: 100,
      nullCount: 5,
      nullPercentage: 5,
      uniqueCount: 3,
      uniquePercentage: 3,
      duplicateCount: 92,
      topValues: [{ value: 'user', count: 80, percentage: 80 }],
      executionTimeMs: 6,
    })),
    getServerMonitor: vi.fn(async () => ({
      success: true,
      dialect: 'sqlite' as const,
      processes: [
        {
          id: 101,
          user: 'admin',
          host: 'localhost',
          database: 'main',
          command: 'Query',
          timeSec: 2,
          state: 'executing',
          query: 'SELECT * FROM users',
        },
      ],
      variables: [{ name: 'journal_mode', value: 'WAL' }],
      statusMetrics: [{ name: 'Threads_connected', value: '1' }],
      executionTimeMs: 4,
    })),
    killProcess: vi.fn(async (_sid, pid) => ({
      success: true,
      processId: pid,
      message: `Killed process ${pid}`,
    })),
    findInDatabase: vi.fn(async (opts) => ({
      success: true,
      query: opts.query,
      totalMatches: 2,
      tableMatches: [
        {
          tableName: 'users',
          matchedColumns: ['name'],
          matchCount: 2,
          sampleRows: [{ id: 1, name: 'Alice' }],
        },
      ],
      executionTimeMs: 7,
    })),
    createBackup: vi.fn(async () => ({
      success: true,
      filePath: 'C:\\backups\\main_snapshot.json',
      tableCount: 3,
      totalRows: 150,
      bytesWritten: 4096,
      executionTimeMs: 18,
    })),
    restoreBackup: vi.fn(async () => ({
      success: true,
      filePath: 'C:\\backups\\main_snapshot.json',
      restoredTables: 3,
      restoredRows: 150,
      executionTimeMs: 22,
    })),
    managePrivilege: vi.fn(async (opts) => ({
      success: true,
      sql: `${opts.action.toUpperCase()} ${opts.privileges.join(', ')} ON ${opts.database || '*'}.${opts.table || '*'} TO '${opts.username}';`,
      applied: Boolean(opts.applyImmediately),
      executionTimeMs: 5,
    })),
    getHistoryLogs: vi.fn(async () => ({
      success: true,
      logFilePath: 'C:\\logs\\history.log',
      entries: ['[2026-11-16] SELECT * FROM users;', '[2026-11-16] EXPLAIN SELECT 1;'],
    })),
    clearHistoryLogs: vi.fn(async () => ({ success: true })),
  };
}

describe('Unit: Phase 6 UI Modals (AdminDiagnosticsModal & SyncAndModelingModal)', () => {
  let mockPhase6Api: Phase6Api;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPhase6Api = createMockPhase6Api();
    (window as any).unwalldbApi = {
      ...(window as any).unwalldbApi,
      phase6: mockPhase6Api,
    };
  });

  it('renders AdminDiagnosticsModal, honors initialTab, confirms process kill, and exercises all 5 tabs', async () => {
    const onClose = vi.fn();
    const onOpenObject = vi.fn();
    const { rerender } = render(
      <AdminDiagnosticsModal
        isOpen={false}
        sessionId="sess-1"
        database="main"
        dialect="sqlite"
        onClose={onClose}
      />
    );

    expect(screen.queryByTestId('admin-diagnostics-modal')).not.toBeInTheDocument();

    // Direct initialTab="find" routing (OBS-04)
    rerender(
      <AdminDiagnosticsModal
        isOpen={true}
        sessionId="sess-1"
        database="main"
        dialect="sqlite"
        initialTab="find"
        onOpenObject={onOpenObject}
        onClose={onClose}
      />
    );
    expect(screen.getByTestId('admin-diagnostics-modal')).toBeInTheDocument();
    expect(screen.getByTestId('panel-find-in-db')).toBeInTheDocument();

    // 1. Server Monitor + Two-step Kill Process confirmation (POP-13)
    fireEvent.click(screen.getByTestId('tab-server-monitor'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-refresh-monitor'));
    });
    expect(mockPhase6Api.getServerMonitor).toHaveBeenCalledWith('sess-1', 'main');
    expect(screen.getByTestId('monitor-processes-table')).toHaveTextContent('admin');

    fireEvent.click(screen.getByTestId('btn-request-kill-101'));
    expect(screen.getByTestId('kill-confirm-banner')).toBeInTheDocument();
    expect(mockPhase6Api.killProcess).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-kill-process-101'));
    });
    expect(mockPhase6Api.killProcess).toHaveBeenCalledWith('sess-1', 101);
    expect(screen.getByTestId('monitor-kill-status')).toHaveTextContent('Killed process 101');

    // 2. Find in Database + Open Object action
    fireEvent.click(screen.getByTestId('tab-find-in-db'));
    fireEvent.change(screen.getByTestId('input-find-in-db'), { target: { value: 'Alice' } });
    fireEvent.click(screen.getByTestId('checkbox-find-regex'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-find-in-db'));
    });
    expect(mockPhase6Api.findInDatabase).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'main',
        query: 'Alice',
        isRegex: true,
      })
    );
    expect(screen.getByTestId('find-results-container')).toHaveTextContent('users');
    fireEvent.click(screen.getByTestId('btn-open-found-users'));
    expect(onOpenObject).toHaveBeenCalledWith('users');

    // 3. Backup & Restore
    fireEvent.click(screen.getByTestId('tab-backup-restore'));
    fireEvent.change(screen.getByTestId('input-backup-comment'), {
      target: { value: 'Pre-migration' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-create-backup'));
    });
    expect(mockPhase6Api.createBackup).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'main',
        comment: 'Pre-migration',
      })
    );
    expect(screen.getByTestId('backup-restore-summary')).toHaveTextContent('3 table(s), 150 row(s)');

    fireEvent.click(screen.getByTestId('checkbox-restore-drop'));
    fireEvent.change(screen.getByTestId('input-restore-filepath'), {
      target: { value: 'C:/tmp/snap.dbbak' },
    });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-restore-backup'));
    });
    expect(mockPhase6Api.restoreBackup).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'main',
        dropExisting: true,
      })
    );
    confirmSpy.mockRestore();

    // 4. Security & Privileges
    fireEvent.click(screen.getByTestId('tab-privileges'));
    fireEvent.change(screen.getByTestId('input-priv-username'), { target: { value: 'analyst' } });
    fireEvent.click(screen.getByTestId('checkbox-priv-apply'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-apply-privilege'));
    });
    expect(mockPhase6Api.managePrivilege).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        action: 'grant',
        username: 'analyst',
        privileges: ['SELECT'],
        applyImmediately: true,
      })
    );
    expect(screen.getByTestId('priv-sql-preview')).toHaveTextContent("GRANT SELECT ON main.* TO 'analyst';");

    // 5. History Log
    fireEvent.click(screen.getByTestId('tab-history-log'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-refresh-history-log'));
    });
    expect(mockPhase6Api.getHistoryLogs).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('history-log-entries')).toHaveTextContent('SELECT * FROM users;');

    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-clear-history-log'));
    });
    expect(mockPhase6Api.clearHistoryLogs).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('history-log-entries')).toHaveTextContent('No history log entries.');

    // Close modal
    fireEvent.click(screen.getByTestId('btn-close-admin-diagnostics'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders SyncAndModelingModal, honors initialTab, avoids hardcoded defaults, and exercises all 4 tabs', async () => {
    render(
      <SyncAndModelingModal
        isOpen={true}
        sessionId="sess-1"
        database="main"
        dialect="sqlite"
        initialTab="er"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('sync-modeling-modal')).toBeInTheDocument();
    vi.spyOn(window, 'confirm').mockReturnValue(true); // replacing the auto-loaded diagram
    // initialTab="er" opens ER Diagram directly
    fireEvent.click(screen.getByTestId('btn-er-open-menu'));
    expect(screen.getByTestId('btn-load-er-diagram')).toBeInTheDocument();

    // 1. Structure Sync
    fireEvent.click(screen.getByTestId('tab-structure-sync'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-compare-structure'));
    });
    expect(mockPhase6Api.compareStructure).toHaveBeenCalled();

    // 2. Data Sync
    fireEvent.click(screen.getByTestId('tab-data-sync'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-compare-data'));
    });
    expect(mockPhase6Api.compareData).toHaveBeenCalled();

    // 3. ER Diagram & Data Dictionary
    fireEvent.click(screen.getByTestId('tab-er-diagram'));
    fireEvent.click(screen.getByTestId('btn-er-open-menu'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-load-er-diagram'));
    });
    expect(mockPhase6Api.buildERDiagram).toHaveBeenCalledWith('sess-1', 'main');

    fireEvent.click(screen.getByTestId('btn-er-export-menu'));
    fireEvent.click(screen.getByTestId('btn-er-export-dictionary-menu'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-export-dictionary'));
    });
    expect(mockPhase6Api.exportDataDictionary).toHaveBeenCalled();

    // 4. Column Profiling (no hardcoded users/id default; picking and profiling: profile-pickers.test.tsx)
    fireEvent.click(screen.getByTestId('tab-column-profile'));
    expect((screen.getByTestId('input-profile-table') as HTMLSelectElement).value).toBe('');
    expect((screen.getByTestId('input-profile-column') as HTMLSelectElement).value).toBe('');
  });
});
