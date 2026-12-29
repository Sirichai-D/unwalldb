import React, { useState, useEffect } from 'react';
import {
  Plug,
  Unplug,
  Pencil,
  Plus,
  FileCode2,
  Table2,
  Layers,
  Download,
  Upload,
  FileCode,
  Play,
  ArrowLeftRight,
  GitCompare,
  Network,
  Archive,
  Shield,
  ChevronDown,
  BarChart3,
  Search,
  Activity,
  ScrollText,
  KeyRound,
  Info,
  Bot,
} from 'lucide-react';
import type { ConnectionProfile } from '../../../shared/types/connection';
import type { ResolvedTargetContext } from '../../../shared/types/workspace';
import './AppToolbar.css';

export interface AppToolbarProps {
  targetContext: ResolvedTargetContext;
  /** What the sidebar selection points at: Connect, Disconnect, Edit, Open and Design Table */
  selectionContext?: ResolvedTargetContext;
  activeProfile?: ConnectionProfile;
  onNewConnection: () => void;
  onConnectSelected: () => void;
  onDisconnectSelected: () => void;
  onEditSelectedConnection: () => void;
  onExportConnections?: () => void;
  onImportConnections?: () => void;
  hasConnections?: boolean;
  onNewQuery: () => void;
  onNewTable: () => void;
  onOpenSelectedTable: () => void;
  onDesignSelectedTable: () => void;
  onOpenServerObjects: () => void;
  onOpenImportWizard: () => void;
  onOpenExportWizard: () => void;
  onOpenDumpSql: () => void;
  onOpenExecuteSql: () => void;
  onOpenDataTransfer: () => void;
  onOpenSynchronize: () => void;
  onOpenModel: () => void;
  onOpenColumnProfiling?: () => void;
  onOpenBackup: () => void;
  onOpenAdministration: (tab?: 'monitor' | 'find' | 'backup' | 'privileges' | 'history') => void;
  onOpenAbout: () => void;
  onOpenAiSettings: () => void;
}

type OpenMenu = 'connection' | 'table' | 'sqlfile' | 'model' | 'admin' | null;

export const AppToolbar: React.FC<AppToolbarProps> = ({
  targetContext,
  selectionContext = targetContext,
  activeProfile,
  onNewConnection,
  onConnectSelected,
  onDisconnectSelected,
  onEditSelectedConnection,
  onExportConnections,
  onImportConnections,
  hasConnections,
  onNewQuery,
  onNewTable,
  onOpenSelectedTable,
  onDesignSelectedTable,
  onOpenServerObjects,
  onOpenImportWizard,
  onOpenExportWizard,
  onOpenDumpSql,
  onOpenExecuteSql,
  onOpenDataTransfer,
  onOpenSynchronize,
  onOpenModel,
  onOpenColumnProfiling,
  onOpenBackup,
  onOpenAdministration,
  onOpenAbout,
  onOpenAiSettings,
}) => {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);

  useEffect(() => {
    if (!openMenu) return;
    // anywhere but the open menu and its own button, the empty part of the toolbar row included;
    // that button toggles the menu itself
    const handleOutside = (e: MouseEvent) => {
      const group = (e.target as Element | null)?.closest?.('.app-toolbar-group');
      if (!group?.querySelector('[role="menu"]')) setOpenMenu(null);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenu]);

  const hasSession = Boolean(targetContext.sessionId);
  const hasDatabase = Boolean(targetContext.sessionId && targetContext.database);
  const hasSelectedSession = Boolean(selectionContext.sessionId);
  const hasSelectedTable = Boolean(
    hasSelectedSession &&
      selectionContext.database &&
      selectionContext.objectName &&
      (selectionContext.objectKind === 'table' ||
        selectionContext.objectKind === 'view' ||
        selectionContext.objectKind === 'collection')
  );

  const needSessionTitle = 'Connect to a database server first';
  const needDbTitle = 'Select a connected database first';
  const needTableTitle = 'Select a table or view in the Explorer first';

  const closeAndRun = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <div
      className="app-toolbar"
      role="toolbar"
      aria-label="Application Toolbar"
      data-testid="app-toolbar"
    >
      {/* Connection Menu */}
      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-toolbar-btn"
          onClick={() => setOpenMenu((m) => (m === 'connection' ? null : 'connection'))}
          title="Connections"
          data-testid="toolbar-connection-menu-btn"
          aria-expanded={openMenu === 'connection'}
        >
          <Plug size={26} style={{ color: 'var(--toolbar-icon-sky)' }} />
          <span className="app-toolbar-btn-label">
            <span>Connection</span>
            <ChevronDown size={11} />
          </span>
        </button>
        {openMenu === 'connection' && (
          <div className="app-toolbar-dropdown" role="menu">
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(onNewConnection)}
              data-testid="toolbar-menu-new-connection"
            >
              <Plus size={14} /> New Connection
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!activeProfile || hasSelectedSession}
              title={!activeProfile ? 'Select a connection profile first' : hasSelectedSession ? 'Already connected' : `Connect to ${activeProfile.name}`}
              onClick={() => closeAndRun(onConnectSelected)}
              data-testid="toolbar-menu-connect"
            >
              <Plug size={14} /> Connect
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!hasSelectedSession}
              title={!hasSelectedSession ? needSessionTitle : `Disconnect ${selectionContext.connectionName ?? 'session'}`}
              onClick={() => closeAndRun(onDisconnectSelected)}
              data-testid="toolbar-menu-disconnect"
            >
              <Unplug size={14} /> Disconnect
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!activeProfile}
              title={!activeProfile ? 'Select a connection profile first' : `Edit ${activeProfile.name}`}
              onClick={() => closeAndRun(onEditSelectedConnection)}
              data-testid="toolbar-menu-edit-connection"
            >
              <Pencil size={14} /> Edit Connection
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!hasConnections}
              title={!hasConnections ? 'There is no connection to export' : 'Save connections to a file, without passwords'}
              onClick={() => closeAndRun(() => onExportConnections?.())}
              data-testid="toolbar-menu-export-connections"
            >
              <Upload size={14} /> Export Connections...
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onImportConnections?.())}
              data-testid="toolbar-menu-import-connections"
            >
              <Download size={14} /> Import Connections...
            </button>
          </div>
        )}
      </div>

      {/* New Query */}
      <button
        type="button"
        className="app-toolbar-btn"
        onClick={onNewQuery}
        title={hasDatabase ? `New Query in ${targetContext.database}` : 'Open a new SQL query tab'}
        data-testid="toolbar-new-query-btn"
      >
        <FileCode2 size={26} style={{ color: 'var(--toolbar-icon-amber)' }} />
        <span>New Query</span>
      </button>

      {/* Table Menu */}
      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-toolbar-btn"
          onClick={() => setOpenMenu((m) => (m === 'table' ? null : 'table'))}
          title="New, open or design a table"
          data-testid="toolbar-table-menu-btn"
          aria-expanded={openMenu === 'table'}
        >
          <Table2 size={26} style={{ color: 'var(--toolbar-icon-emerald)' }} />
          <span className="app-toolbar-btn-label">
            <span>Table</span>
            <ChevronDown size={11} />
          </span>
        </button>
        {openMenu === 'table' && (
          <div className="app-toolbar-dropdown" role="menu">
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!hasSession}
              title={!hasSession ? needSessionTitle : 'Create a new table'}
              onClick={() => closeAndRun(onNewTable)}
              data-testid="toolbar-menu-new-table"
            >
              <Plus size={14} /> New Table
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!hasSelectedTable}
              title={!hasSelectedTable ? needTableTitle : `Open ${selectionContext.objectName}`}
              onClick={() => closeAndRun(onOpenSelectedTable)}
              data-testid="toolbar-menu-open-table"
            >
              <Table2 size={14} /> Open Table
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              disabled={!hasSelectedTable}
              title={!hasSelectedTable ? needTableTitle : `Design ${selectionContext.objectName}`}
              onClick={() => closeAndRun(onDesignSelectedTable)}
              data-testid="toolbar-menu-design-table"
            >
              <Pencil size={14} /> Design Table
            </button>
          </div>
        )}
      </div>

      {/* Objects (Views & Routines) */}
      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasSession}
        title={!hasSession ? needSessionTitle : 'Views, Routines, Triggers, Events & Aggregation'}
        onClick={onOpenServerObjects}
        data-testid="toolbar-objects-btn"
      >
        <Layers size={26} style={{ color: 'var(--toolbar-icon-purple)' }} />
        <span>Objects</span>
      </button>

      <div className="app-toolbar-sep" />

      {/* Import / Export */}
      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasSession}
        title={!hasSession ? needSessionTitle : 'Import data from CSV, Excel, JSON, or XML'}
        onClick={onOpenImportWizard}
        data-testid="toolbar-import-btn"
      >
        <Download size={26} style={{ color: 'var(--toolbar-icon-teal)' }} />
        <span>Import</span>
      </button>

      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasSession}
        title={!hasSession ? needSessionTitle : 'Export data to CSV, Excel, JSON, XML, HTML, or SQL'}
        onClick={onOpenExportWizard}
        data-testid="toolbar-export-btn"
      >
        <Upload size={26} style={{ color: 'var(--toolbar-icon-sky)' }} />
        <span>Export</span>
      </button>

      {/* SQL File Menu */}
      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-toolbar-btn"
          disabled={!hasSession}
          title={!hasSession ? needSessionTitle : 'Export or execute SQL script files'}
          onClick={() => setOpenMenu((m) => (m === 'sqlfile' ? null : 'sqlfile'))}
          data-testid="toolbar-sql-file-menu-btn"
          aria-expanded={openMenu === 'sqlfile'}
        >
          <FileCode size={26} style={{ color: 'var(--toolbar-icon-orange)' }} />
          <span className="app-toolbar-btn-label">
            <span>SQL File</span>
            <ChevronDown size={11} />
          </span>
        </button>
        {openMenu === 'sqlfile' && (
          <div className="app-toolbar-dropdown" role="menu">
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(onOpenDumpSql)}
              data-testid="toolbar-menu-dump-sql"
            >
              <Upload size={14} style={{ color: 'var(--toolbar-icon-orange)' }} /> Export SQL File (Dump)
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(onOpenExecuteSql)}
              data-testid="toolbar-menu-exec-sql"
            >
              <Play size={14} style={{ color: 'var(--toolbar-icon-green)' }} /> Execute SQL File
            </button>
          </div>
        )}
      </div>

      <div className="app-toolbar-sep" />

      {/* Transfer, Sync, Model, Backup, Administration */}
      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasSession}
        title={!hasSession ? needSessionTitle : 'Transfer tables and data between connections'}
        onClick={onOpenDataTransfer}
        data-testid="toolbar-transfer-btn"
      >
        <ArrowLeftRight size={26} style={{ color: 'var(--toolbar-icon-indigo)' }} />
        <span>Transfer Data</span>
      </button>

      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasDatabase}
        title={!hasDatabase ? needDbTitle : 'Compare and synchronize structure or data'}
        onClick={onOpenSynchronize}
        data-testid="toolbar-sync-btn"
      >
        <GitCompare size={26} style={{ color: 'var(--toolbar-icon-pink)' }} />
        <span>Synchronize</span>
      </button>

      {/* Model Menu */}
      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-toolbar-btn"
          disabled={!hasDatabase}
          title={!hasDatabase ? needDbTitle : 'ER Diagram, Data Dictionary & Column Profiling'}
          onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
          data-testid="toolbar-model-btn"
          aria-expanded={openMenu === 'model'}
        >
          <Network size={26} style={{ color: 'var(--toolbar-icon-cyan)' }} />
          <span className="app-toolbar-btn-label">
            <span>Model</span>
            <ChevronDown size={11} />
          </span>
        </button>
        {openMenu === 'model' && (
          <div className="app-toolbar-dropdown" role="menu" data-testid="toolbar-model-dropdown">
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(onOpenModel)}
              data-testid="toolbar-model-er"
            >
              <Network size={14} style={{ color: 'var(--toolbar-icon-cyan)' }} /> ER Diagram &amp; Dictionary
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onOpenColumnProfiling?.())}
              data-testid="toolbar-model-profiling"
            >
              <BarChart3 size={14} style={{ color: 'var(--toolbar-icon-sky)' }} /> Column Profiling
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        className="app-toolbar-btn"
        disabled={!hasDatabase}
        title={!hasDatabase ? needDbTitle : 'Snapshot Backup & Restore'}
        onClick={onOpenBackup}
        data-testid="toolbar-backup-btn"
      >
        <Archive size={26} style={{ color: 'var(--toolbar-icon-yellow)' }} />
        <span>Backup</span>
      </button>

      {/* Administration Menu (it also holds what a "More Tools" menu once repeated) */}
      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-toolbar-btn"
          disabled={!hasSession}
          title={!hasSession ? needSessionTitle : 'Server Monitor, Find in Database, Privileges & History'}
          onClick={() => setOpenMenu((m) => (m === 'admin' ? null : 'admin'))}
          data-testid="toolbar-admin-btn"
          aria-expanded={openMenu === 'admin'}
        >
          <Shield size={26} style={{ color: 'var(--toolbar-icon-red)' }} />
          <span className="app-toolbar-btn-label">
            <span>Administration</span>
            <ChevronDown size={11} />
          </span>
        </button>
        {openMenu === 'admin' && (
          <div className="app-toolbar-dropdown" role="menu" data-testid="toolbar-admin-dropdown">
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onOpenAdministration('monitor'))}
              data-testid="toolbar-admin-monitor"
            >
              <Activity size={14} style={{ color: 'var(--toolbar-icon-emerald)' }} /> Server Monitor
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onOpenAdministration('find'))}
              data-testid="toolbar-admin-find"
            >
              <Search size={14} style={{ color: 'var(--toolbar-icon-violet)' }} /> Find in Database
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onOpenAdministration('privileges'))}
              data-testid="toolbar-admin-privileges"
            >
              <KeyRound size={14} style={{ color: 'var(--toolbar-icon-amber)' }} /> User &amp; Privileges
            </button>
            <button
              type="button"
              className="app-toolbar-menu-item"
              onClick={() => closeAndRun(() => onOpenAdministration('history'))}
              data-testid="toolbar-admin-history"
            >
              <ScrollText size={14} style={{ color: 'var(--toolbar-icon-slate)' }} /> History Log
            </button>
          </div>
        )}
      </div>

      {/* AI Settings and About: need no connection */}
      <button
        type="button"
        className="app-toolbar-btn"
        title="AI Settings"
        onClick={onOpenAiSettings}
        data-testid="toolbar-ai-settings-btn"
      >
        <Bot size={26} style={{ color: 'var(--toolbar-icon-violet)' }} />
        <span>AI</span>
      </button>

      <button
        type="button"
        className="app-toolbar-btn"
        title="About UnwallDB"
        onClick={onOpenAbout}
        data-testid="toolbar-about-btn"
      >
        <Info size={26} style={{ color: 'var(--toolbar-icon-sky)' }} />
        <span>About</span>
      </button>

      <div className="app-toolbar-spacer" />

    </div>
  );
};
