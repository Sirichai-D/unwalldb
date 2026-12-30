// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { ConnectionSidebar, CommandPaletteModal } from '../../src/renderer/components/shell/ConnectionSidebar';
import { AppToolbar } from '../../src/renderer/components/shell/AppToolbar';
import { WelcomeView } from '../../src/renderer/components/shell/WelcomeView';
import { ObjectBrowser } from '../../src/renderer/components/shell/ObjectBrowser';
import type { ResolvedTargetContext } from '../../src/shared/types/workspace';

describe('Unit: AppToolbar, WelcomeView, ConnectionSidebar, ObjectBrowser & CommandPalette (Stage 2A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('AppToolbar renders English commands, disabled reasons, and target pill', () => {
    const onNewQuery = vi.fn();
    const onOpenSync = vi.fn();
    const ctx: ResolvedTargetContext = {
      profileId: 'p1',
      sessionId: 'sess-1',
      connectionName: 'Local MySQL',
      dialect: 'mysql',
      database: 'app_db',
      objectKind: 'table',
      objectName: 'users',
    };

    const { rerender } = render(
      <AppToolbar
        targetContext={{}}
        onNewConnection={vi.fn()}
        onConnectSelected={vi.fn()}
        onDisconnectSelected={vi.fn()}
        onEditSelectedConnection={vi.fn()}
        onNewQuery={onNewQuery}
        onNewTable={vi.fn()}
        onOpenSelectedTable={vi.fn()}
        onDesignSelectedTable={vi.fn()}
        onOpenServerObjects={vi.fn()}
        onOpenImportWizard={vi.fn()}
        onOpenExportWizard={vi.fn()}
        onOpenDumpSql={vi.fn()}
        onOpenExecuteSql={vi.fn()}
        onOpenDataTransfer={vi.fn()}
        onOpenSynchronize={onOpenSync}
        onOpenModel={vi.fn()}
        onOpenBackup={vi.fn()}
        onOpenAdministration={vi.fn()}
        onOpenAbout={vi.fn()}
        onOpenAiSettings={vi.fn()}
      />
    );

    expect(screen.getByTestId('app-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-sync-btn')).toBeDisabled();
    expect(screen.getByTestId('toolbar-sync-btn')).toHaveAttribute(
      'title',
      'Select a connected database first'
    );

    fireEvent.click(screen.getByTestId('toolbar-new-query-btn'));
    expect(onNewQuery).toHaveBeenCalledTimes(1);

    rerender(
      <AppToolbar
        targetContext={ctx}
        onNewConnection={vi.fn()}
        onConnectSelected={vi.fn()}
        onDisconnectSelected={vi.fn()}
        onEditSelectedConnection={vi.fn()}
        onNewQuery={onNewQuery}
        onNewTable={vi.fn()}
        onOpenSelectedTable={vi.fn()}
        onDesignSelectedTable={vi.fn()}
        onOpenServerObjects={vi.fn()}
        onOpenImportWizard={vi.fn()}
        onOpenExportWizard={vi.fn()}
        onOpenDumpSql={vi.fn()}
        onOpenExecuteSql={vi.fn()}
        onOpenDataTransfer={vi.fn()}
        onOpenSynchronize={onOpenSync}
        onOpenModel={vi.fn()}
        onOpenBackup={vi.fn()}
        onOpenAdministration={vi.fn()}
        onOpenAbout={vi.fn()}
        onOpenAiSettings={vi.fn()}
      />
    );

    // the target is shown in the title bar now, not in the toolbar
    expect(screen.queryByTestId('toolbar-target-pill')).toBeNull();
    expect(screen.getByTestId('toolbar-sync-btn')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('toolbar-sync-btn'));
    expect(onOpenSync).toHaveBeenCalledTimes(1);
  });

  it('AppToolbar ends with an About button that works with no connection', () => {
    const onOpenAbout = vi.fn();
    const onOpenAiSettings = vi.fn();
    render(
      <AppToolbar
        targetContext={{}}
        onNewConnection={vi.fn()}
        onConnectSelected={vi.fn()}
        onDisconnectSelected={vi.fn()}
        onEditSelectedConnection={vi.fn()}
        onNewQuery={vi.fn()}
        onNewTable={vi.fn()}
        onOpenSelectedTable={vi.fn()}
        onDesignSelectedTable={vi.fn()}
        onOpenServerObjects={vi.fn()}
        onOpenImportWizard={vi.fn()}
        onOpenExportWizard={vi.fn()}
        onOpenDumpSql={vi.fn()}
        onOpenExecuteSql={vi.fn()}
        onOpenDataTransfer={vi.fn()}
        onOpenSynchronize={vi.fn()}
        onOpenModel={vi.fn()}
        onOpenBackup={vi.fn()}
        onOpenAdministration={vi.fn()}
        onOpenAbout={onOpenAbout}
        onOpenAiSettings={onOpenAiSettings}
      />
    );
    const about = screen.getByTestId('toolbar-about-btn');
    expect(about).not.toBeDisabled();
    expect(about).toHaveTextContent('About');
    const buttons = within(screen.getByTestId('app-toolbar')).getAllByRole('button');
    expect(buttons[buttons.length - 1]).toBe(about);
    fireEvent.click(about);
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
    // AI Settings sits just before About and also needs no connection
    const ai = screen.getByTestId('toolbar-ai-settings-btn');
    expect(ai).not.toBeDisabled();
    expect(buttons[buttons.length - 2]).toBe(ai);
    fireEvent.click(ai);
    expect(onOpenAiSettings).toHaveBeenCalledTimes(1);
  });

  it('WelcomeView triggers New Connection, Open SQLite File picker, Quick SQLite Demo, and Recently Opened', async () => {
    const onNewConnection = vi.fn();
    const onOpenSqliteFile = vi.fn();
    const onQuickSqliteDemo = vi.fn();
    const onOpenRecentObject = vi.fn();
    const onOpenAiSettings = vi.fn();

    (window.unwalldbApi as any).dialog = {
      pickOpenFile: vi.fn().mockResolvedValue({ canceled: false, filePath: 'D:\\data\\sample.db' }),
    };

    const profile = {
      id: 'mysql-1',
      name: 'Dev MySQL',
      dialect: 'mysql' as const,
      host: '127.0.0.1',
      port: 3306,
      database: 'app_db',
      username: 'secret_user',
    };
    const item = { profileId: profile.id, database: 'app_db', time: Date.now() };
    window.localStorage.setItem('unwalldb:recent-objects', JSON.stringify([item]));

    render(
      <WelcomeView
        profiles={[profile]}
        version=""
        onAboutClick={vi.fn()}
        onOpenRecentObject={onOpenRecentObject}
        onNewConnection={onNewConnection}
        onOpenSqliteFile={onOpenSqliteFile}
        onQuickSqliteDemo={onQuickSqliteDemo}
        onNewQuery={vi.fn()}
        onOpenSqlFile={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenAiSettings={onOpenAiSettings}
      />
    );

    expect(screen.getByTestId('welcome-view')).toBeInTheDocument();
    expect(screen.queryByText(/secret_user/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('welcome-new-connection-btn'));
    expect(onNewConnection).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('welcome-open-sqlite-btn'));
    });
    expect(onOpenSqliteFile).toHaveBeenCalledWith('D:\\data\\sample.db');

    // AI Settings comes right after Open SQLite File
    const aiItem = screen.getByTestId('welcome-ai-settings-btn');
    expect(screen.getByTestId('welcome-open-sqlite-btn').nextElementSibling).toBe(aiItem);
    expect(aiItem).toHaveTextContent('AI Settings…');
    fireEvent.click(aiItem);
    expect(onOpenAiSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('welcome-quick-sqlite-btn'));
    expect(onQuickSqliteDemo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('welcome-opened-mysql-1/app_db'));
    expect(onOpenRecentObject).toHaveBeenCalledWith(profile, item);
  });

  it('ConnectionSidebar connects Quick SQLite, groups objects into folders, emits ResolvedTargetContext, and opens English context menu', async () => {
    const sqliteProfile = {
      id: 'sqlite-mem-1',
      name: 'Quick SQLite (Temporary Demo)',
      dialect: 'sqlite' as const,
      filePath: ':memory:',
      database: 'main',
      environment: 'development' as const,
    };

    vi.spyOn(window.unwalldbApi.connection, 'listProfiles')
      .mockResolvedValueOnce([])
      .mockResolvedValue([sqliteProfile]);
    vi.spyOn(window.unwalldbApi.connection, 'saveProfile').mockResolvedValue('sqlite-mem-1');
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
      sessionId: 'sess-sqlite-1',
      serverInfo: { version: '3.45.0', dialect: 'sqlite', currentDatabase: 'main' },
    });
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
    (window.unwalldbApi.table as any).listObjects = vi.fn().mockResolvedValue([
      { name: 'users', kind: 'table', estimatedRows: 10 },
      { name: 'active_users', kind: 'view' },
    ]);
    vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({
      queryId: 'q-seed',
      success: true,
      totalExecutionTimeMs: 1,
      results: [{ statementIndex: 0, sql: 'SELECT 1', columns: [], rows: [], executionTimeMs: 1 }],
    });

    const onSelectionChange = vi.fn();
    const onOpenGlobalModal = vi.fn();

    await act(async () => {
      render(
        <ConnectionProvider>
          <WorkspaceProvider>
            <ConnectionSidebar
              onNewConnection={vi.fn()}
              onEditConnection={vi.fn()}
              onCreateDatabase={vi.fn()}
              onDropDatabase={vi.fn()}
              onDuplicateTable={vi.fn()}
              onTruncateTable={vi.fn()}
              onMaintainTable={vi.fn()}
              onOpenGlobalModal={onOpenGlobalModal}
              onSelectionChange={onSelectionChange}
            />
          </WorkspaceProvider>
        </ConnectionProvider>
      );
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('sidebar-quick-sqlite-btn'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sidebar-conn-sqlite-mem-1')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-db-sqlite-mem-1-main')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-folder-main-tables')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-folder-main-views')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-table-main-users')).toBeInTheDocument();
    });

    // Right-click database -> context menu -> Transfer Data
    fireEvent.contextMenu(screen.getByTestId('sidebar-db-sqlite-mem-1-main'));
    expect(screen.getByTestId('sidebar-context-menu')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-db-new-query')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-db-data-transfer')).toBeInTheDocument();
    // Export SQL File holds both kinds in a submenu that opens on hover
    expect(screen.queryByTestId('ctx-db-dump-full')).toBeNull();
    fireEvent.mouseEnter(screen.getByTestId('ctx-db-dump').parentElement!);
    expect(screen.getByTestId('ctx-db-dump-full')).toHaveTextContent('Structure + Data');
    expect(screen.getByTestId('ctx-db-dump-struct')).toHaveTextContent('Structure Only');

    fireEvent.click(screen.getByTestId('ctx-db-data-transfer'));
    expect(onOpenGlobalModal).toHaveBeenCalledWith(
      'data-transfer',
      expect.objectContaining({
        sessionId: 'sess-sqlite-1',
        database: 'main',
        tables: ['users'],
      })
    );

    // Export SQL File from the database takes its views too
    for (const item of ['ctx-db-dump-full', 'ctx-db-dump-struct']) {
      fireEvent.contextMenu(screen.getByTestId('sidebar-db-sqlite-mem-1-main'));
      fireEvent.click(screen.getByTestId('ctx-db-dump')); // a click opens it too
      fireEvent.click(screen.getByTestId(item));
      expect(onOpenGlobalModal).toHaveBeenLastCalledWith(
        'dump-sql',
        expect.objectContaining({ tables: ['users', 'active_users'] })
      );
    }

    // Keyboard Shift+F10 on table row opens table context menu
    const tableRow = screen.getByTestId('sidebar-table-main-users');
    tableRow.focus();
    fireEvent.keyDown(tableRow, { key: 'F10', shiftKey: true });
    expect(screen.getByTestId('sidebar-context-menu')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-tbl-open')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-tbl-design')).toBeInTheDocument();
  });

  it('ObjectBrowser lists objects, filters, selects, and opens on double-click', async () => {
    (window.unwalldbApi.table as any).listObjects = vi.fn().mockResolvedValue([
      { name: 'accounts', kind: 'table', estimatedRows: 120, engine: 'InnoDB' },
      { name: 'orders', kind: 'table', engine: 'InnoDB' },
    ]);
    const onOpenObject = vi.fn();

    await act(async () => {
      render(
        <ObjectBrowser
          sessionId="sess-1"
          database="app_db"
          dialect="mysql"
          onOpenObject={onOpenObject}
          onDesignObject={vi.fn()}
          onNewTable={vi.fn()}
          onImportObject={vi.fn()}
          onExportObject={vi.fn()}
        />
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('ob-row-accounts')).toBeInTheDocument();
      expect(screen.getByTestId('ob-row-orders')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('object-browser-search'), { target: { value: 'ord' } });
    expect(screen.queryByTestId('ob-row-accounts')).not.toBeInTheDocument();
    expect(screen.getByTestId('ob-row-orders')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ob-row-orders'));
    expect(screen.getByTestId('ob-row-orders')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('ob-open-btn')).toBeEnabled();

    fireEvent.doubleClick(screen.getByTestId('ob-row-orders'));
    expect(onOpenObject).toHaveBeenCalledWith(expect.objectContaining({ name: 'orders' }));
  });

  it('CommandPaletteModal supports keyboard navigation, paths, and disabled items', () => {
    const onSelectEnabled = vi.fn();
    const onSelectDisabled = vi.fn();
    const onClose = vi.fn();

    render(
      <CommandPaletteModal
        isOpen={true}
        onClose={onClose}
        actions={[
          {
            id: 'a1',
            label: 'Open users',
            category: 'Table',
            path: 'Local MySQL > app_db > users',
            onSelect: onSelectEnabled,
          },
          {
            id: 'a2',
            label: 'Synchronize',
            category: 'Tools',
            disabled: true,
            disabledReason: 'Select a database first',
            onSelect: onSelectDisabled,
          },
        ]}
      />
    );

    const modal = screen.getByTestId('command-palette-modal');
    expect(within(modal).getByText('Local MySQL > app_db > users')).toBeInTheDocument();
    expect(within(modal).getByText('Select a database first')).toBeInTheDocument();

    const input = screen.getByTestId('command-palette-input');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectEnabled).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ConnectionSidebar separates PostgreSQL objects into schema folders, opens schema-qualified tables, and filters by schema name', async () => {
    const pgProfile = {
      id: 'pg-multi-1',
      name: 'Local Postgres',
      dialect: 'postgres' as const,
      host: '127.0.0.1',
      port: 5432,
      database: 'corp_db',
      environment: 'development' as const,
    };

    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([pgProfile]);
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
      sessionId: 'sess-pg-1',
      serverInfo: { version: '16.0', dialect: 'postgres', currentDatabase: 'corp_db' },
    });
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['corp_db']);
    (window.unwalldbApi.table as any).listObjects = vi.fn().mockResolvedValue([
      { name: 'users', kind: 'table', schema: 'public' },
      { name: 'hr.employees', kind: 'table', schema: 'hr' },
    ]);

    const onSelectionChange = vi.fn();

    await act(async () => {
      render(
        <ConnectionProvider>
          <WorkspaceProvider>
            <ConnectionSidebar
              onNewConnection={vi.fn()}
              onEditConnection={vi.fn()}
              onCreateDatabase={vi.fn()}
              onDropDatabase={vi.fn()}
              onDuplicateTable={vi.fn()}
              onTruncateTable={vi.fn()}
              onMaintainTable={vi.fn()}
              onOpenGlobalModal={vi.fn()}
              onSelectionChange={onSelectionChange}
            />
          </WorkspaceProvider>
        </ConnectionProvider>
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('sidebar-conn-pg-multi-1')).toBeInTheDocument();
    });

    // Double-click connection to connect & expand
    await act(async () => {
      fireEvent.doubleClick(screen.getByTestId('sidebar-conn-pg-multi-1'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sidebar-db-pg-multi-1-corp_db')).toBeInTheDocument();
    });

    // Expand database -> public schema auto-opens, hr schema collapsed
    await act(async () => {
      fireEvent.doubleClick(screen.getByTestId('sidebar-db-pg-multi-1-corp_db'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sidebar-schema-corp_db-tables-public')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-schema-corp_db-tables-hr')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-table-corp_db-users')).toBeInTheDocument();
      expect(screen.queryByTestId('sidebar-table-corp_db-hr.employees')).not.toBeInTheDocument();
    });

    // Click hr schema folder to expand -> shows short label "employees"
    fireEvent.click(screen.getByTestId('sidebar-schema-corp_db-tables-hr'));
    const empRow = screen.getByTestId('sidebar-table-corp_db-hr.employees');
    expect(empRow).toHaveTextContent('employees');
    expect(empRow).not.toHaveTextContent('hr.employees');

    // Click hr.employees selects full qualified objectName "hr.employees", double-click opens it
    fireEvent.click(empRow);
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ objectName: 'hr.employees' })
    );
    fireEvent.doubleClick(empRow);

    // Collapse hr schema, then filter by schema name "hr" -> reveals hr.employees
    fireEvent.click(screen.getByTestId('sidebar-schema-corp_db-tables-hr'));
    expect(screen.queryByTestId('sidebar-table-corp_db-hr.employees')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('sidebar-filter-input'), { target: { value: 'hr' } });
    expect(screen.getByTestId('sidebar-table-corp_db-hr.employees')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-table-corp_db-users')).not.toBeInTheDocument();
  });

  it('ObjectBrowser renders schema filter when multiple PostgreSQL schemas exist and filters rows by schema', async () => {
    (window.unwalldbApi.table as any).listObjects = vi.fn().mockResolvedValue([
      { name: 'users', kind: 'table', schema: 'public', estimatedRows: 10 },
      { name: 'hr.employees', kind: 'table', schema: 'hr', estimatedRows: 25 },
    ]);

    await act(async () => {
      render(
        <ObjectBrowser
          sessionId="sess-pg-1"
          database="corp_db"
          dialect="postgres"
          onOpenObject={vi.fn()}
          onDesignObject={vi.fn()}
          onNewTable={vi.fn()}
          onImportObject={vi.fn()}
          onExportObject={vi.fn()}
        />
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('object-browser-schema-filter')).toBeInTheDocument();
      expect(screen.getByTestId('ob-row-users')).toBeInTheDocument();
      expect(screen.getByTestId('ob-row-hr.employees')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('object-browser-schema-filter'), {
      target: { value: 'hr' },
    });
    expect(screen.queryByTestId('ob-row-users')).not.toBeInTheDocument();
    expect(screen.getByTestId('ob-row-hr.employees')).toBeInTheDocument();
  });
});
