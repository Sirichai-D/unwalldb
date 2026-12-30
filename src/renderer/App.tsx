import React, { Suspense, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { CustomTitlebar } from './components/shell/CustomTitlebar';
import { ErrorBoundary, FluentTooltipHost } from './components/common';
import { AppToolbar } from './components/shell/AppToolbar';
import { WelcomeView } from './components/shell/WelcomeView';
import { ObjectBrowser } from './components/shell/ObjectBrowser';
import {
  ConnectionSidebar, toWorkspaceEnv,
  CommandPaletteModal,
  type GlobalModalType,
  type GlobalModalContext,
  type LoadedTableRef,
  type CommandPaletteAction,
} from './components/shell/ConnectionSidebar';
import { MultiTabBar } from './components/workspace/MultiTabBar';
import { StatusBar, type StatusBarConnection } from './components/shell/StatusBar';
import { WorkspaceProvider, TabStatusScope, useWorkspace } from './contexts/WorkspaceContext';
import { ConnectionProvider, useConnection } from './contexts/ConnectionContext';
import { VirtualDataGrid, type GridExportScope, type ImportedTarget } from './components/grid/VirtualDataGrid';
import { useDisconnectGuard, tabSession } from './components/common/useDisconnectGuard';
import { isKey } from './components/common/is-key';
import { MongoCollectionView } from './components/mongo/MongoCollectionView';
import type { ExportScopeData } from './components/wizards/ExportWizardModal';
import { SQLEditorPane } from './components/query';
import { readSqlFile } from './components/query/sql-file';
import { ConnectionDialog } from './components/dialogs/ConnectionDialog/ConnectionDialog';
import {
  ConnectionTransferModal,
  pickImportFile,
  type ConnectionTransferRequest,
} from './components/dialogs/ConnectionTransferModal';
import { AboutDialog } from './components/dialogs/AboutDialog';
import type { MissingSecret } from '@shared/types/connection-transfer';
import {
  DuplicateTableModal,
  TruncateTableModal,
  TableMaintenanceModal,
} from './components/quick-ops';

const TableSchemaDesigner = React.lazy(() =>
  import('./components/designer/TableSchemaDesigner').then((m) => ({ default: m.TableSchemaDesigner }))
);
const CreateDatabaseDialog = React.lazy(() =>
  import('./components/dialogs/CreateDatabaseDialog/CreateDatabaseDialog').then((m) => ({
    default: m.CreateDatabaseDialog,
  }))
);
const DropDatabaseDialog = React.lazy(() =>
  import('./components/dialogs/DropDatabaseDialog/DropDatabaseDialog').then((m) => ({
    default: m.DropDatabaseDialog,
  }))
);
const DumpSqlModal = React.lazy(() =>
  import('./components/dump-transfer/DumpSqlModal').then((m) => ({ default: m.DumpSqlModal }))
);
const ExecuteSqlModal = React.lazy(() =>
  import('./components/dump-transfer/ExecuteSqlModal').then((m) => ({ default: m.ExecuteSqlModal }))
);
const DataTransferWizard = React.lazy(() =>
  import('./components/dump-transfer/DataTransferWizard').then((m) => ({ default: m.DataTransferWizard }))
);
const ServerObjectsModal = React.lazy(() =>
  import('./components/objects/ServerObjectsModal').then((m) => ({ default: m.ServerObjectsModal }))
);
const ImportWizardModal = React.lazy(() =>
  import('./components/wizards/ImportWizardModal').then((m) => ({ default: m.ImportWizardModal }))
);
const ExportWizardModal = React.lazy(() =>
  import('./components/wizards/ExportWizardModal').then((m) => ({ default: m.ExportWizardModal }))
);
const SyncAndModelingModal = React.lazy(() =>
  import('./components/phase6/SyncAndModelingModal').then((m) => ({ default: m.SyncAndModelingModal }))
);
const ErDiagramTab = React.lazy(() =>
  import('./components/phase6/ErDiagramTab').then((m) => ({ default: m.ErDiagramTab }))
);
const AdminDiagnosticsModal = React.lazy(() =>
  import('./components/phase6/AdminDiagnosticsModal').then((m) => ({ default: m.AdminDiagnosticsModal }))
);
const AiSettingsModal = React.lazy(() =>
  import('./components/ai/AiSettingsModal').then((m) => ({ default: m.AiSettingsModal }))
);
import type { ConnectionProfile, DatabaseDialect } from '../shared/types/connection';
import type { EnvironmentType, ResolvedTargetContext } from '../shared/types/workspace';
import './App.css';

interface CreateDbTarget {
  sessionId: string;
  dialect: DatabaseDialect;
  connectionName: string;
  environment: EnvironmentType;
}

interface DropDbTarget {
  sessionId: string;
  databaseName: string;
  connectionId: string;
  connectionName: string;
  dialect: DatabaseDialect;
  environment: EnvironmentType;
}

interface TableOpTarget {
  sessionId: string;
  database: string;
  table: string;
  dialect: DatabaseDialect;
  environment?: EnvironmentType;
}

type ExportScopeType = 'entire_table' | 'filtered' | 'current_page' | 'selected_rows';

interface FrozenModalContext extends GlobalModalContext {
  initialScope?: ExportScopeType;
  initialScopeData?: ExportScopeData;
}

function mapGridScopeToExportScope(scope: GridExportScope): ExportScopeType {
  if (scope === 'filtered_rows') return 'filtered';
  return scope;
}

/** One spelling per file: Windows paths differ in slashes and case only by how they were typed */
function sqlitePathKey(filePath: string): string {
  const path = filePath.replace(/\\/g, '/');
  return /^([a-z]:|\/\/)/i.test(path) ? path.toLowerCase() : path;
}

const UPDATE_CHECK_DELAY_MS = 3000;
const SKIPPED_UPDATE_KEY = 'unwalldb_skipped_update_version';

const AppContent: React.FC = () => {
  const { tabs, activeTab, openTab, updateTab, updateStatusBar, setTabDirty, registerTabSaver, renameTableTabs } =
    useWorkspace();
  const { activeSessions, currentSessionId, profiles, saveProfile, connect } =
    useConnection();

  const [refreshSignal, setRefreshSignal] = useState(0);
  const [loadedTables, setLoadedTables] = useState<LoadedTableRef[]>([]);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
  // the query tabs' AI panels open the settings, and re-read them once it closes
  useEffect(() => {
    const open = () => setIsAiSettingsOpen(true);
    window.addEventListener('unwalldb:open-ai-settings', open);
    return () => window.removeEventListener('unwalldb:open-ai-settings', open);
  }, []);
  const closeAiSettings = useCallback(() => {
    setIsAiSettingsOpen(false);
    window.dispatchEvent(new CustomEvent('unwalldb:ai-config-changed'));
  }, []);
  const [appVersion, setAppVersion] = useState('');
  useEffect(() => {
    void window.unwalldbApi?.app?.getVersion().then(setAppVersion);
  }, []);
  // One quiet check, late enough not to compete with startup; failures show nothing
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      window.unwalldbApi?.app
        ?.checkForUpdates?.()
        .then((result) => {
          if (result.status !== 'update-available') return;
          if (localStorage.getItem(SKIPPED_UPDATE_KEY) === result.latestVersion) return;
          setUpdate({ version: result.latestVersion, url: result.releaseUrl });
        })
        .catch(() => {});
    }, UPDATE_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const dismissUpdate = () => {
    if (update) localStorage.setItem(SKIPPED_UPDATE_KEY, update.version);
    setUpdate(null);
  };
  const [explorerSelection, setExplorerSelection] = useState<ResolvedTargetContext>({});

  // Dialog & Quick Ops states
  const [isConnDialogOpen, setIsConnDialogOpen] = useState(false);
  const [profileToEdit, setProfileToEdit] = useState<ConnectionProfile | undefined>(undefined);
  const [createDbTarget, setCreateDbTarget] = useState<CreateDbTarget | null>(null);
  const [dropDbTarget, setDropDbTarget] = useState<DropDbTarget | null>(null);
  const [dupTableTarget, setDupTableTarget] = useState<TableOpTarget | null>(null);
  const [truncTableTarget, setTruncTableTarget] = useState<TableOpTarget | null>(null);
  const [maintTableTarget, setMaintTableTarget] = useState<TableOpTarget | null>(null);

  // Global Phase 4-6 modal state (frozen when opened)
  const [activeGlobalModal, setActiveGlobalModal] = useState<GlobalModalType | null>(null);
  const [globalModalContext, setGlobalModalContext] = useState<FrozenModalContext>({});

  // The last table an import wrote into; the open grid for it reloads
  const [importedTarget, setImportedTarget] = useState<ImportedTarget | null>(null);

  const triggerRefresh = useCallback(() => {
    setRefreshSignal((prev) => prev + 1);
  }, []);

  const { guardedDisconnect, dialog: disconnectDialog } = useDisconnectGuard();

  // Tabs belong to a profile: once it is connected again, they move to the new session
  const sessionTargetsRef = useRef(new Map<string, string>());
  const refusedRef = useRef(new Set<string>());
  useEffect(() => {
    const targets = sessionTargetsRef.current;
    for (const session of activeSessions.values()) {
      const p = profiles.find((profile) => profile.id === session.profileId);
      // what the session connected to; a later edit of the profile does not change it
      if (p && !targets.has(session.sessionId)) {
        targets.set(
          session.sessionId,
          JSON.stringify([p.dialect, p.host, p.port, p.filePath, p.database, p.ssh?.host, p.ssh?.port])
        );
      }
    }
    for (const tab of tabs) {
      const sessionId = tabSession(tab);
      if (!sessionId) continue;
      const own = activeSessions.get(sessionId);
      if (own) {
        if (tab.profileId !== own.profileId) updateTab(tab.id, { profileId: own.profileId });
        continue;
      }
      const next = Array.from(activeSessions.values()).find(
        (s) => s.profileId === tab.profileId && s.status === 'CONNECTED'
      );
      if (!next) continue;
      const was = targets.get(sessionId);
      if (tab.isDirty && was !== undefined && was !== targets.get(next.sessionId)) {
        if (!refusedRef.current.has(`${tab.id} ${next.sessionId}`)) {
          refusedRef.current.add(`${tab.id} ${next.sessionId}`);
          const why = {
            statusMessage: `"${tab.title}" was not reconnected: it has unsaved changes and the connection now points elsewhere`,
          };
          // on the tab itself, and wherever the user is looking now
          updateStatusBar(why, tab.id);
          updateStatusBar(why);
        }
        continue;
      }
      // the profile may have been renamed or retagged meanwhile
      const p = profiles.find((profile) => profile.id === next.profileId);
      updateTab(tab.id, {
        sessionId: next.sessionId,
        connectionId: next.sessionId,
        ...(p ? { connectionName: p.name, environment: toWorkspaceEnv(p.environment) } : {}),
        data: { ...(tab.data || {}), sessionId: next.sessionId, ...(p ? { dialect: p.dialect } : {}) },
      });
    }
  }, [tabs, activeSessions, profiles, updateTab, updateStatusBar]);

  // Global Ctrl+K / Ctrl+P shortcut for Command Palette
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (isKey(e, 'k') || isKey(e, 'p'))) {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Which of the two the user used last decides where a command goes
  const [lastTouched, setLastTouched] = useState<'sidebar' | 'tab'>('tab');
  const handleSelectionChange = useCallback((selection: ResolvedTargetContext) => {
    setExplorerSelection(selection);
    setLastTouched('sidebar');
  }, []);
  const activeTabId = activeTab?.id;
  useEffect(() => {
    if (activeTabId) setLastTouched('tab');
  }, [activeTabId]);

  /** A whole target from one source: nothing is filled in from another one */
  const buildTarget = useCallback(
    (source: ResolvedTargetContext): ResolvedTargetContext => {
      // a selection or tab can name a session that has ended, or be older than its profile's
      // connection and name none: take the profile's live one, the same one the sidebar shows
      const sessionId =
        source.sessionId && activeSessions.has(source.sessionId)
          ? source.sessionId
          : Array.from(activeSessions.values()).find(
              (s) => s.profileId === source.profileId && s.status === 'CONNECTED'
            )?.sessionId;
      const sess = sessionId ? activeSessions.get(sessionId) : undefined;
      const profileId = sess?.profileId ?? source.profileId;
      const profile = profileId ? profiles.find((p) => p.id === profileId) : undefined;
      return {
        profileId,
        sessionId,
        database: source.database || sess?.serverInfo?.currentDatabase || profile?.database,
        dialect: sess?.serverInfo?.dialect || profile?.dialect || source.dialect,
        connectionName: profile?.name || source.connectionName,
        environment: profile ? toWorkspaceEnv(profile.environment) : source.environment || 'dev',
        objectKind: source.objectKind,
        objectName: source.objectName,
        selectedObjects: source.selectedObjects,
      };
    },
    [activeSessions, profiles]
  );

  // liveTargetContext: where commands go. selectionTarget: what the sidebar selection points at.
  const { liveTargetContext, selectionTarget } = useMemo(() => {
    const names = (source: ResolvedTargetContext) => Boolean(source.sessionId || source.profileId);
    const tabSource: ResolvedTargetContext = activeTab
      ? {
          sessionId: tabSession(activeTab) || undefined,
          profileId: activeTab.profileId,
          database: activeTab.database || (activeTab.data?.database as string | undefined),
          dialect: activeTab.data?.dialect as DatabaseDialect | undefined,
          connectionName: activeTab.connectionName,
          environment: activeTab.environment,
          // the table of the tab, so Import and Export start on it
          objectName: (activeTab.data?.tableName ?? activeTab.data?.table) as string | undefined,
          objectKind: activeTab.data?.tableName || activeTab.data?.table ? 'table' : undefined,
        }
      : {};
    const fallback = buildTarget({ sessionId: currentSessionId || Array.from(activeSessions.keys())[0] });
    const fromTab = names(tabSource) ? buildTarget(tabSource) : undefined;
    const fromSelection = names(explorerSelection) ? buildTarget(explorerSelection) : undefined;
    // the last touched one that is connected; without one, no database that another session would get
    const order = lastTouched === 'sidebar' ? [fromSelection, fromTab] : [fromTab, fromSelection];
    const named = order.find(Boolean);
    return {
      liveTargetContext:
        order.find((t) => t?.sessionId) ?? (named ? { ...named, database: undefined } : fallback),
      selectionTarget: fromSelection ?? fromTab ?? fallback,
    };
  }, [explorerSelection, activeTab, lastTouched, currentSessionId, activeSessions, buildTarget]);

  // What the Status Bar shows: the session the tab itself names, never another one of its profile,
  // because a tab with unsaved changes can stay on a session that has ended
  const tabConnection = useMemo((): StatusBarConnection | null => {
    if (!activeTab) return null;
    const sessionId = tabSession(activeTab);
    const session = activeSessions.get(sessionId);
    const profileId = session?.profileId ?? activeTab.profileId;
    if (!sessionId && !profileId) return null;
    const profile = profiles.find((p) => p.id === profileId);
    return {
      dialect:
        session?.serverInfo?.dialect ?? profile?.dialect ?? (activeTab.data?.dialect as DatabaseDialect) ?? null,
      connectionName: profile?.name ?? activeTab.connectionName ?? null,
      environment: profile ? toWorkspaceEnv(profile.environment) : activeTab.environment,
      status: session?.status ?? 'DISCONNECTED',
      detail: session?.statusMessage,
    };
  }, [activeTab, activeSessions, profiles]);

  const activeProfile = useMemo(
    () =>
      selectionTarget.profileId
        ? profiles.find((p) => p.id === selectionTarget.profileId)
        : undefined,
    [selectionTarget.profileId, profiles]
  );

  // Frozen modal target values (never retargeted by background tab switches while open)
  // one source here too: a context that names its session is not completed from the current target
  const modalFrom = globalModalContext.sessionId ? globalModalContext : liveTargetContext;
  const modalSessionId = modalFrom.sessionId ?? '';
  const modalDatabase = modalFrom.database ?? '';
  const modalDialect: DatabaseDialect = modalFrom.dialect ?? 'sqlite';

  const handleOpenGlobalModal = useCallback(
    (modal: GlobalModalType, context?: FrozenModalContext) => {
      // a caller that names a session gets that session's database and dialect, not the current target's
      const base = context?.sessionId
        ? buildTarget({ sessionId: context.sessionId, database: context.database })
        : liveTargetContext;
      if (modal === 'admin-tools' && context?.initialTab === 'find') {
        openTab({
          // the profile, not the session: after a reconnect it is still the same tab
          id: `find_${base.profileId}_${base.database ?? ''}`,
          title: base.database ? `Find: ${base.database}` : 'Find in Database',
          type: 'find',
          profileId: base.profileId,
          sessionId: base.sessionId,
          connectionId: base.sessionId,
          connectionName: base.connectionName,
          database: base.database,
          environment: base.environment || 'dev',
          data: { sessionId: base.sessionId, database: base.database, dialect: base.dialect },
        });
        return;
      }
      if (modal === 'admin-tools' && context?.initialTab === 'monitor') {
        // per server, so without a database
        openTab({
          id: `monitor_${base.profileId}`,
          title: base.connectionName ? `Monitor: ${base.connectionName}` : 'Server Monitor',
          type: 'monitor',
          profileId: base.profileId,
          sessionId: base.sessionId,
          connectionId: base.sessionId,
          connectionName: base.connectionName,
          environment: base.environment || 'dev',
          data: { sessionId: base.sessionId, dialect: base.dialect },
        });
        return;
      }
      if (modal === 'admin-tools' && context?.initialTab === 'history') {
        // the app's one log: it belongs to no connection
        openTab({ id: 'history', title: 'History Log', type: 'history' });
        return;
      }
      if (modal === 'sync-er' && context?.initialTab === 'er') {
        openTab({
          id: `er_${base.profileId}_${base.database ?? ''}`,
          title: base.database ? `ER: ${base.database}` : 'ER Diagram',
          type: 'er',
          profileId: base.profileId,
          sessionId: base.sessionId,
          connectionId: base.sessionId,
          connectionName: base.connectionName,
          database: base.database,
          environment: base.environment || 'dev',
          data: { sessionId: base.sessionId, database: base.database, dialect: base.dialect },
        });
        return;
      }
      setGlobalModalContext({
        sessionId: context?.sessionId ?? base.sessionId,
        database: context?.database ?? base.database,
        dialect: context?.dialect ?? base.dialect,
        tables: context?.tables,
        table: context?.table,
        dumpMode: context?.dumpMode,
        initialTab: context?.initialTab,
        objectName: context?.objectName,
        initialScope: context?.initialScope,
        initialScopeData: context?.initialScopeData,
      });
      setActiveGlobalModal(modal);
    },
    [liveTargetContext, buildTarget, openTab]
  );

  const closeGlobalModal = useCallback(() => {
    setActiveGlobalModal(null);
  }, []);

  const handleOpenNewQuery = useCallback(
    (
      overrideCtx?: ResolvedTargetContext,
      initialSql?: string,
      file?: { title: string; data: Record<string, unknown> }
    ) => {
      const ctx = overrideCtx || liveTargetContext;
      openTab({
        id: `query-${Date.now()}`,
        title: file?.title ?? (ctx.database ? `Query @ ${ctx.database}` : 'New Query'),
        type: 'query',
        profileId: ctx.profileId,
        sessionId: ctx.sessionId,
        connectionId: ctx.sessionId,
        connectionName: ctx.connectionName,
        database: ctx.database,
        environment: ctx.environment || 'dev',
        isDirty: false,
        data: {
          sessionId: ctx.sessionId,
          database: ctx.database,
          dialect: ctx.dialect || 'mysql',
          ...(initialSql ? { sql: initialSql } : {}),
          ...file?.data,
        },
      });
    },
    [liveTargetContext, openTab]
  );

  const handleOpenSqlFile = useCallback(async () => {
    // the message of an attempt that failed before
    updateStatusBar({ statusMessage: 'Ready' });
    try {
      const res = await window.unwalldbApi.query.openSqlFile();
      if (res.success && typeof res.content === 'string') {
        const { data, statusMessage } = readSqlFile({ content: res.content, filePath: res.filePath });
        const title = res.filePath?.split(/[/\\]/).pop() || 'SQL file';
        handleOpenNewQuery(undefined, undefined, { title, data });
        updateStatusBar({ statusMessage });
      } else if (!res.cancelled && res.error) {
        updateStatusBar({ statusMessage: `Open file failed: ${res.error}` });
      }
    } catch (err: any) {
      updateStatusBar({ statusMessage: `Open file failed: ${err?.message || String(err)}` });
    }
  }, [handleOpenNewQuery, updateStatusBar]);

  // Global Ctrl+T: same as the "+" of the tab bar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && isKey(e, 't')) {
        e.preventDefault();
        if (!e.repeat) handleOpenNewQuery();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleOpenNewQuery]);

  const handleOpenNewTable = useCallback(() => {
    openTab({
      id: `designer-new-${Date.now()}`,
      title: 'new_table',
      type: 'designer',
      profileId: liveTargetContext.profileId,
      sessionId: liveTargetContext.sessionId,
      connectionId: liveTargetContext.sessionId,
      connectionName: liveTargetContext.connectionName,
      database: liveTargetContext.database,
      environment: liveTargetContext.environment || 'dev',
      isDirty: false,
      data: {
        sessionId: liveTargetContext.sessionId,
        database: liveTargetContext.database,
        dialect: liveTargetContext.dialect || 'mysql',
      },
    });
  }, [liveTargetContext, openTab]);

  const handleOpenObjectBrowser = useCallback(
    (ctx: ResolvedTargetContext) => {
      if (!ctx.sessionId || !ctx.database) return;
      openTab({
        id: `browser_${ctx.sessionId}_${ctx.database}`,
        title: `Objects: ${ctx.database}`,
        type: 'browser',
        profileId: ctx.profileId,
        sessionId: ctx.sessionId,
        connectionId: ctx.sessionId,
        connectionName: ctx.connectionName,
        database: ctx.database,
        environment: ctx.environment || 'dev',
        data: {
          sessionId: ctx.sessionId,
          database: ctx.database,
          dialect: ctx.dialect || 'sqlite',
        },
      });
    },
    [openTab]
  );

  const handleOpenTableByName = useCallback(
    (tableName: string, overrideSessionId?: string, overrideDb?: string, overrideDialect?: DatabaseDialect) => {
      const from = overrideSessionId
        ? buildTarget({ sessionId: overrideSessionId, database: overrideDb, dialect: overrideDialect })
        : liveTargetContext;
      const sid = from.sessionId || '';
      const db = overrideDb || from.database || '';
      const dia = overrideDialect || from.dialect || 'sqlite';
      openTab({
        id: `table_${sid}_${db}_${tableName}`,
        title: tableName,
        type: 'table',
        profileId: from.profileId,
        sessionId: sid,
        connectionId: sid,
        connectionName: from.connectionName,
        database: db,
        environment: from.environment || 'dev',
        data: { tableName, database: db, dialect: dia, sessionId: sid },
      });
    },
    [liveTargetContext, buildTarget, openTab]
  );

  const [connectError, setConnectError] = useState<{ message: string } | null>(null);
  const handleOpenSqliteFile = useCallback(
    async (filePath: string) => {
      setConnectError(null);
      const existing = profiles.find(
        (p) => p.dialect === 'sqlite' && p.filePath && sqlitePathKey(p.filePath) === sqlitePathKey(filePath)
      );
      const [fileName, folder] = filePath.split(/[/\\]/).reverse();
      // names are unique across all connections, whatever their case
      const isTaken = (name: string) =>
        profiles.some((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase());
      let name = fileName;
      if (folder && isTaken(name)) name = `${fileName} (${folder})`;
      for (let n = 2; isTaken(name); n++) name = `${fileName} (${n})`;
      const profile: ConnectionProfile = existing ?? {
        id: `sqlite-file-${Date.now()}`,
        name,
        dialect: 'sqlite',
        filePath,
        database: 'main',
        environment: 'dev',
      };
      try {
        const profileId = existing ? existing.id : await saveProfile(profile);
        const live = Array.from(activeSessions.values()).find(
          (s) => s.profileId === profileId && s.status === 'CONNECTED'
        );
        const { sessionId } = live ?? (await connect(profileId));
        triggerRefresh();
        handleOpenObjectBrowser({
          profileId,
          sessionId,
          connectionName: profile.name,
          dialect: 'sqlite',
          environment: toWorkspaceEnv(profile.environment),
          database: profile.database || 'main',
        });
      } catch (err: any) {
        setConnectError({ message: err?.message || `Failed to open ${filePath}` });
      }
    },
    [profiles, activeSessions, saveProfile, connect, triggerRefresh, handleOpenObjectBrowser]
  );

  const handleQuickSqliteDemo = useCallback(async () => {
    const demoProfile: ConnectionProfile = {
      id: 'quick-sqlite-demo',
      name: 'Quick SQLite (Temporary Demo)',
      dialect: 'sqlite',
      filePath: ':memory:',
      database: 'main',
      environment: 'dev',
    };
    try {
      const savedId = await saveProfile(demoProfile);
      const { sessionId } = await connect(savedId);
      triggerRefresh();
      handleOpenNewQuery(
        {
          profileId: savedId,
          sessionId,
          connectionName: demoProfile.name,
          dialect: 'sqlite',
          environment: 'dev',
          database: 'main',
        },
        '-- Temporary SQLite In-Memory Workspace\nCREATE TABLE IF NOT EXISTS demo_notes (id INTEGER PRIMARY KEY, note TEXT);\nSELECT * FROM demo_notes;'
      );
      updateStatusBar({
        dialect: 'sqlite',
        connectionName: demoProfile.name,
        environment: 'dev',
        statusMessage: 'Temporary SQLite workspace ready',
      });
    } catch {
      handleOpenNewQuery(
        undefined,
        '-- Temporary SQLite In-Memory Workspace\nCREATE TABLE demo_notes (id INTEGER PRIMARY KEY, note TEXT);'
      );
    }
  }, [saveProfile, connect, triggerRefresh, updateStatusBar, handleOpenNewQuery]);

  const [askFor, setAskFor] = useState<MissingSecret[]>();
  const [connectionTransfer, setConnectionTransfer] = useState<ConnectionTransferRequest | null>(null);
  // A connect with a password that was never entered opens the connection to ask for it
  const askForSecrets = useCallback(async (profile: ConnectionProfile) => {
    const missing = await window.unwalldbApi.connection.missingSecrets(profile.id);
    if (missing.length === 0) return false;
    setProfileToEdit(profile);
    setAskFor(missing);
    setIsConnDialogOpen(true);
    return true;
  }, []);

  // Profiles being connected: a second click must not open another session
  const connectingProfilesRef = useRef(new Set<string>());
  // For connect buttons outside the sidebar, which report failures in the sidebar like its own
  const tryConnect = useCallback(
    async (profile: ConnectionProfile) => {
      setConnectError(null);
      const live = Array.from(activeSessions.values()).find(
        (s) => s.profileId === profile.id && s.status === 'CONNECTED'
      );
      if (live) return live;
      if (connectingProfilesRef.current.has(profile.id)) return null;
      connectingProfilesRef.current.add(profile.id);
      try {
        if (await askForSecrets(profile)) return null;
        return await connect(profile.id);
      } catch (err: any) {
        setConnectError({ message: err?.message || `Failed to connect to ${profile.name}` });
        return null;
      } finally {
        connectingProfilesRef.current.delete(profile.id);
      }
    },
    [activeSessions, connect, askForSecrets]
  );

  const commandPaletteActions = useMemo<CommandPaletteAction[]>(() => {
    const hasSession = Boolean(liveTargetContext.sessionId);
    const hasDb = Boolean(liveTargetContext.sessionId && liveTargetContext.database);

    const actions: CommandPaletteAction[] = [
      {
        id: 'cmd-new-connection',
        label: 'New Connection',
        category: 'Connections',
        keywords: 'connect database profile',
        onSelect: () => {
          setProfileToEdit(undefined);
          setIsConnDialogOpen(true);
        },
      },
      {
        id: 'cmd-new-query',
        label: 'New SQL Query',
        category: 'Workspace',
        keywords: 'sql editor console',
        onSelect: () => handleOpenNewQuery(),
      },
      {
        id: 'cmd-new-table',
        label: 'Design New Table',
        category: 'Workspace',
        keywords: 'schema designer create table',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: handleOpenNewTable,
      },
      {
        id: 'cmd-import-wizard',
        label: 'Import Data Wizard',
        category: 'Tools',
        keywords: 'csv json xml xlsx import',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('import-wizard'),
      },
      {
        id: 'cmd-export-wizard',
        label: 'Export Data Wizard',
        category: 'Tools',
        keywords: 'csv json xml xlsx html sql export',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('export-wizard'),
      },
      {
        id: 'cmd-dump-sql',
        label: 'Export SQL File (Dump)',
        category: 'Tools',
        keywords: 'backup sql script dump',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('dump-sql'),
      },
      {
        id: 'cmd-exec-sql',
        label: 'Execute SQL File',
        category: 'Tools',
        keywords: 'batch run sql script file',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('exec-sql'),
      },
      {
        id: 'cmd-data-transfer',
        label: 'Transfer Data',
        category: 'Tools',
        keywords: 'migrate copy database dbms',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('data-transfer'),
      },
      {
        id: 'cmd-sync-er',
        label: 'Synchronize Structure & Data / ER',
        category: 'Modeling & Sync',
        keywords: 'er diagram data dictionary column profile compare sync',
        disabled: !hasDb,
        disabledReason: 'Select a connected database first',
        onSelect: () => handleOpenGlobalModal('sync-er'),
      },
      {
        id: 'cmd-er-diagram',
        label: 'ER Diagram & Data Dictionary',
        category: 'Modeling & Sync',
        keywords: 'er diagram model data dictionary relationships',
        disabled: !hasDb,
        disabledReason: 'Select a connected database first',
        onSelect: () => handleOpenGlobalModal('sync-er', { initialTab: 'er' }),
      },
      {
        id: 'cmd-server-objects',
        label: 'Server Objects (Views, Routines, Triggers)',
        category: 'Database Objects',
        keywords: 'view procedure function trigger event mongodb aggregation',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('server-objects'),
      },
      {
        id: 'cmd-server-monitor',
        label: 'Server Monitor',
        category: 'Administration',
        keywords: 'administration processlist processes kill variables status',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('admin-tools', { initialTab: 'monitor' }),
      },
      {
        id: 'cmd-find-in-db',
        label: 'Find in Database',
        category: 'Administration',
        keywords: 'administration search value tables',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('admin-tools', { initialTab: 'find' }),
      },
      {
        id: 'cmd-backup',
        label: 'Backup & Restore',
        category: 'Administration',
        keywords: 'administration snapshot',
        disabled: !hasDb,
        disabledReason: 'Select a connected database first',
        onSelect: () => handleOpenGlobalModal('admin-tools', { initialTab: 'backup' }),
      },
      {
        id: 'cmd-privileges',
        label: 'User & Privileges',
        category: 'Administration',
        keywords: 'administration security grant revoke create user',
        disabled: !hasSession,
        disabledReason: 'Connect to a database server first',
        onSelect: () => handleOpenGlobalModal('admin-tools', { initialTab: 'privileges' }),
      },
      {
        id: 'cmd-history-log',
        label: 'History Log',
        category: 'Administration',
        keywords: 'administration executed sql',
        onSelect: () => handleOpenGlobalModal('admin-tools', { initialTab: 'history' }),
      },
      {
        id: 'cmd-ai-settings',
        label: 'AI Settings',
        category: 'Help',
        keywords: 'ai assistant provider model ollama openai api key',
        onSelect: () => setIsAiSettingsOpen(true),
      },
      {
        id: 'cmd-about',
        label: 'About UnwallDB',
        category: 'Help',
        keywords: 'version credits license',
        onSelect: () => setIsAboutOpen(true),
      },
    ];

    for (const tbl of loadedTables) {
      actions.push({
        id: `table-${tbl.sessionId}-${tbl.database}-${tbl.tableName}`,
        label: `Open ${tbl.tableName}`,
        category: tbl.kind === 'view' ? 'View' : 'Table',
        path: `${tbl.connectionName} > ${tbl.database} > ${tbl.tableName}`,
        keywords: `${tbl.tableName} ${tbl.database} ${tbl.dialect}`,
        onSelect: () => {
          openTab({
            id: `table_${tbl.sessionId}_${tbl.database}_${tbl.tableName}`,
            title: tbl.tableName,
            type: 'table',
            profileId: tbl.profileId,
            sessionId: tbl.sessionId,
            connectionId: tbl.sessionId,
            connectionName: tbl.connectionName,
            database: tbl.database,
            environment: tbl.environment,
            isDirty: false,
            data: {
              tableName: tbl.tableName,
              database: tbl.database,
              sessionId: tbl.sessionId,
              dialect: tbl.dialect,
            },
          });
        },
      });
    }

    return actions;
  }, [
    liveTargetContext,
    loadedTables,
    openTab,
    handleOpenNewQuery,
    handleOpenNewTable,
    handleOpenGlobalModal,
  ]);

  return (
    <div className="app-shell-root" data-testid="app-shell">
      {/* 1. Custom Draggable Frameless Titlebar */}
      <CustomTitlebar
        title="UnwallDB"
        environment={activeTab?.environment}
        connectionName={activeTab?.connectionName}
        target={
          liveTargetContext.connectionName || liveTargetContext.database
            ? `${liveTargetContext.connectionName || 'Session'}${liveTargetContext.database ? ` / ${liveTargetContext.database}` : ''}`
            : undefined
        }
        onSearchClick={() => setIsCommandPaletteOpen(true)}
      />

      {/* 2. Top Application Toolbar (NAV-01) */}
      {disconnectDialog}
      <AppToolbar
        targetContext={liveTargetContext}
        selectionContext={selectionTarget}
        activeProfile={activeProfile}
        onNewConnection={() => {
          setProfileToEdit(undefined);
          setIsConnDialogOpen(true);
        }}
        onConnectSelected={() => {
          if (activeProfile) void tryConnect(activeProfile);
        }}
        onDisconnectSelected={() => {
          if (selectionTarget.sessionId) guardedDisconnect(selectionTarget.sessionId);
        }}
        onEditSelectedConnection={() => {
          if (activeProfile) {
            setProfileToEdit(activeProfile);
            setIsConnDialogOpen(true);
          }
        }}
        onExportConnections={() => setConnectionTransfer({ mode: 'export' })}
        onImportConnections={() => void pickImportFile().then(setConnectionTransfer)}
        hasConnections={profiles.length > 0}
        onNewQuery={() => handleOpenNewQuery()}
        onNewTable={handleOpenNewTable}
        onOpenSelectedTable={() => {
          if (selectionTarget.objectName) {
            handleOpenTableByName(
              selectionTarget.objectName,
              selectionTarget.sessionId,
              selectionTarget.database,
              selectionTarget.dialect
            );
          }
        }}
        onDesignSelectedTable={() => {
          if (selectionTarget.objectName && selectionTarget.database) {
            openTab({
              id: `designer_${selectionTarget.sessionId}_${selectionTarget.database}_${selectionTarget.objectName}`,
              title: `Design: ${selectionTarget.objectName}`,
              type: 'designer',
              profileId: selectionTarget.profileId,
              sessionId: selectionTarget.sessionId,
              connectionId: selectionTarget.sessionId,
              connectionName: selectionTarget.connectionName,
              database: selectionTarget.database,
              environment: selectionTarget.environment || 'dev',
              data: {
                table: selectionTarget.objectName,
                tableName: selectionTarget.objectName,
                database: selectionTarget.database,
                dialect: selectionTarget.dialect || 'sqlite',
                sessionId: selectionTarget.sessionId,
              },
            });
          }
        }}
        onOpenServerObjects={() => handleOpenGlobalModal('server-objects')}
        onOpenImportWizard={() =>
          handleOpenGlobalModal('import-wizard', {
            table: liveTargetContext.objectName,
            tables: liveTargetContext.objectName ? [liveTargetContext.objectName] : undefined,
          })
        }
        onOpenExportWizard={() =>
          handleOpenGlobalModal('export-wizard', {
            table: liveTargetContext.objectName,
            tables: liveTargetContext.objectName ? [liveTargetContext.objectName] : undefined,
          })
        }
        onOpenDumpSql={() => handleOpenGlobalModal('dump-sql')}
        onOpenExecuteSql={() => handleOpenGlobalModal('exec-sql')}
        onOpenDataTransfer={() => handleOpenGlobalModal('data-transfer')}
        onOpenSynchronize={() => handleOpenGlobalModal('sync-er', { initialTab: 'structure', modalMode: 'sync' })}
        onOpenModel={() => handleOpenGlobalModal('sync-er', { initialTab: 'er', modalMode: 'model' })}
        onOpenColumnProfiling={() => handleOpenGlobalModal('sync-er', { initialTab: 'profile', modalMode: 'profile' })}
        onOpenBackup={() => handleOpenGlobalModal('admin-tools', { initialTab: 'backup' })}
        onOpenAdministration={(tab = 'monitor') => handleOpenGlobalModal('admin-tools', { initialTab: tab })}
        onOpenAbout={() => setIsAboutOpen(true)}
        onOpenAiSettings={() => setIsAiSettingsOpen(true)}
      />

      {/* 3. Workspace Row: Explorer Sidebar & Main Editor/Grid Column */}
      <div className="app-shell-workspace-row">
        <ConnectionSidebar
          onNewConnection={() => {
            setProfileToEdit(undefined);
            setIsConnDialogOpen(true);
          }}
          onEditConnection={(profile) => {
            setProfileToEdit(profile);
            setIsConnDialogOpen(true);
          }}
          onCreateDatabase={(sessionId, dialect, connectionName, environment) => {
            setCreateDbTarget({ sessionId, dialect, connectionName, environment });
          }}
          onDropDatabase={(sessionId, databaseName, connectionId, connectionName, dialect, environment) => {
            setDropDbTarget({
              sessionId,
              databaseName,
              connectionId,
              connectionName,
              dialect,
              environment,
            });
          }}
          onDuplicateTable={(sessionId, database, table, dialect) => {
            setDupTableTarget({ sessionId, database, table, dialect });
          }}
          onTruncateTable={(sessionId, database, table, dialect, environment) => {
            setTruncTableTarget({ sessionId, database, table, dialect, environment });
          }}
          onMaintainTable={(sessionId, database, table, dialect) => {
            setMaintTableTarget({ sessionId, database, table, dialect });
          }}
          onOpenGlobalModal={handleOpenGlobalModal}
          onTablesDiscovered={setLoadedTables}
          onSelectionChange={handleSelectionChange}
          onOpenObjectBrowser={handleOpenObjectBrowser}
          refreshSignal={refreshSignal}
          externalError={connectError}
          askForSecrets={askForSecrets}
        />

        <div
          className="app-shell-main-column"
          onMouseDownCapture={(e) => {
            if (!(e.target as Element).closest('[data-testid="tab-add-button"]')) setLastTouched('tab');
          }}
          onClickCapture={(e) => {
            // "+" opens something new for the current target; it is not a use of the tab in front
            if (!(e.target as Element).closest('[data-testid="tab-add-button"]')) setLastTouched('tab');
          }}
        >
          <MultiTabBar onNewTab={() => handleOpenNewQuery()} />

          <main className="app-shell-body" data-testid="app-body">
            {tabs.length === 0 || !activeTab ? (
              <WelcomeView
                profiles={profiles}
                version={appVersion}
                onAboutClick={() => setIsAboutOpen(true)}
                onOpenRecentObject={(profile, { database, table }) => {
                  void tryConnect(profile).then((connected) => {
                    if (!connected) return;
                    const { sessionId } = connected;
                    const target = {
                      profileId: profile.id,
                      sessionId,
                      connectionName: profile.name,
                      database,
                      environment: toWorkspaceEnv(profile.environment),
                    };
                    if (!table) {
                      handleOpenObjectBrowser({ ...target, dialect: profile.dialect });
                      return;
                    }
                    // not handleOpenTableByName: it does not know a session made just now
                    openTab({
                      ...target,
                      id: `table_${sessionId}_${database}_${table}`,
                      title: table,
                      type: 'table',
                      connectionId: sessionId,
                      data: { tableName: table, database, dialect: profile.dialect, sessionId },
                    });
                  });
                }}
                onNewConnection={() => {
                  setProfileToEdit(undefined);
                  setIsConnDialogOpen(true);
                }}
                onOpenSqliteFile={(fp) => void handleOpenSqliteFile(fp)}
                onQuickSqliteDemo={() => void handleQuickSqliteDemo()}
                onNewQuery={() => handleOpenNewQuery()}
                onOpenSqlFile={() => void handleOpenSqlFile()}
                onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
                onOpenAiSettings={() => setIsAiSettingsOpen(true)}
              />
            ) : activeTab.type === 'browser' ? (
              <ErrorBoundary key={activeTab.id} retryLabel="Reload this tab">
              <ObjectBrowser
                sessionId={
                  (typeof activeTab.data?.sessionId === 'string'
                    ? activeTab.data.sessionId
                    : activeTab.sessionId) || ''
                }
                database={activeTab.database || ''}
                dialect={(activeTab.data?.dialect as DatabaseDialect) || 'sqlite'}
                onOpenObject={(obj) =>
                  handleOpenTableByName(
                    obj.name,
                    typeof activeTab.data?.sessionId === 'string'
                      ? activeTab.data.sessionId
                      : activeTab.sessionId,
                    activeTab.database,
                    activeTab.data?.dialect as DatabaseDialect | undefined
                  )
                }
                onDesignObject={(obj) => {
                  const sid =
                    typeof activeTab.data?.sessionId === 'string'
                      ? activeTab.data.sessionId
                      : activeTab.sessionId;
                  openTab({
                    id: `designer_${sid}_${activeTab.database}_${obj.name}`,
                    title: `Design: ${obj.name}`,
                    type: 'designer',
                    profileId: activeTab.profileId,
                    sessionId: sid,
                    connectionId: sid,
                    connectionName: activeTab.connectionName,
                    database: activeTab.database,
                    environment: activeTab.environment,
                    data: {
                      table: obj.name,
                      tableName: obj.name,
                      database: activeTab.database,
                      dialect: activeTab.data?.dialect || 'sqlite',
                      sessionId: sid,
                    },
                  });
                }}
                onNewTable={handleOpenNewTable}
                onImportObject={(obj) =>
                  handleOpenGlobalModal('import-wizard', {
                    sessionId:
                      typeof activeTab.data?.sessionId === 'string'
                        ? activeTab.data.sessionId
                        : activeTab.sessionId,
                    database: activeTab.database,
                    dialect: activeTab.data?.dialect as DatabaseDialect | undefined,
                    table: obj?.name,
                    tables: obj ? [obj.name] : undefined,
                  })
                }
                onExportObject={(obj) =>
                  handleOpenGlobalModal('export-wizard', {
                    sessionId:
                      typeof activeTab.data?.sessionId === 'string'
                        ? activeTab.data.sessionId
                        : activeTab.sessionId,
                    database: activeTab.database,
                    dialect: activeTab.data?.dialect as DatabaseDialect | undefined,
                    table: obj?.name,
                    tables: obj ? [obj.name] : undefined,
                  })
                }
              />
              </ErrorBoundary>
            ) : ['query', 'table', 'designer', 'find', 'er', 'monitor', 'history'].includes(activeTab.type) ? null : (
              <section className="app-workspace-placeholder" data-testid="workspace-container">
                <div className="workspace-welcome">
                  <h2>UnwallDB Desktop Workspace</h2>
                  <p>Tab: {activeTab.title}</p>
                </div>
              </section>
            )}
            {/* Opened table tabs stay mounted too, so staged edits survive a tab switch */}
            {tabs
              .filter((t) => t.type === 'table')
              .map((t) => ({ t, TableTabView: t.data?.dialect === 'mongodb' ? MongoCollectionView : VirtualDataGrid }))
              .map(({ t, TableTabView }) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`table-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab" onError={() => setTabDirty(t.id, false)}>
                  <TabStatusScope tabId={t.id}>
                    <TableTabView
                      tab={t}
                      isActive={t.id === activeTab?.id}
                      importedTarget={importedTarget}
                      onOpenImport={(ctx) =>
                        handleOpenGlobalModal('import-wizard', {
                          sessionId: ctx.sessionId,
                          database: ctx.database,
                          dialect: ctx.dialect,
                          table: ctx.table,
                          tables: [ctx.table],
                        })
                      }
                      onOpenExport={(ctx) =>
                        handleOpenGlobalModal('export-wizard', {
                          sessionId: ctx.sessionId,
                          database: ctx.database,
                          dialect: ctx.dialect,
                          table: ctx.table,
                          tables: [ctx.table],
                          initialScope: mapGridScopeToExportScope(ctx.scope),
                          initialScopeData: { rows: ctx.rows, filters: ctx.filters, orderBy: ctx.orderBy },
                        })
                      }
                    />
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
            {tabs
              .filter((t) => t.type === 'designer')
              .map((t) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`designer-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab" onError={() => setTabDirty(t.id, false)}>
                  <TabStatusScope tabId={t.id}>
                    <Suspense fallback={null}>
                      <TableSchemaDesigner
                        tab={t}
                        isActive={t.id === activeTab?.id}
                        setTabDirty={setTabDirty}
                        registerTabSaver={registerTabSaver}
                        onApplied={(schema) => {
                          const from = (t.data?.table ?? t.data?.tableName) as string | undefined;
                          if (from && schema.tableName !== from) {
                            renameTableTabs(t.connectionId, t.database, from, schema.tableName);
                          }
                        }}
                      />
                    </Suspense>
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
            {tabs
              .filter((t) => t.type === 'find')
              .map((t) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`find-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab">
                  <TabStatusScope tabId={t.id}>
                    <Suspense fallback={null}>
                      <AdminDiagnosticsModal
                        embedded
                        isOpen
                        initialTab="find"
                        sessionId={tabSession(t)}
                        connected={activeSessions.has(tabSession(t))}
                        database={t.database || ''}
                        dialect={(t.data?.dialect as DatabaseDialect) || 'sqlite'}
                        onOpenObject={(tbl) =>
                          handleOpenTableByName(tbl, tabSession(t), t.database, t.data?.dialect as DatabaseDialect | undefined)
                        }
                        onClose={() => {}}
                      />
                    </Suspense>
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
            {tabs
              .filter((t) => t.type === 'monitor' || t.type === 'history')
              .map((t) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`${t.type}-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab">
                  <TabStatusScope tabId={t.id}>
                    <Suspense fallback={null}>
                      <AdminDiagnosticsModal
                        embedded
                        isOpen
                        isActive={t.id === activeTab?.id}
                        initialTab={t.type as 'monitor' | 'history'}
                        sessionId={tabSession(t)}
                        connected={t.type === 'history' || activeSessions.has(tabSession(t))}
                        database=""
                        dialect={(t.data?.dialect as DatabaseDialect) || 'sqlite'}
                        onClose={() => {}}
                      />
                    </Suspense>
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
            {tabs
              .filter((t) => t.type === 'er')
              .map((t) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`er-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab">
                  <TabStatusScope tabId={t.id}>
                    <Suspense fallback={null}>
                      <ErDiagramTab
                        tabId={t.id}
                        isActive={t.id === activeTab?.id}
                        sessionId={tabSession(t)}
                        database={t.database || ''}
                        dialect={(t.data?.dialect as DatabaseDialect) || 'sqlite'}
                      />
                    </Suspense>
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
            {/* Query tabs stay mounted so results survive a tab switch. Hidden with visibility,
                not display, to keep scroll positions; inert keeps keys and focus out. */}
            {tabs
              .filter((t) => t.type === 'query')
              .map((t) => (
                <div
                  key={t.id}
                  className={`app-query-tab${t.id === activeTab?.id ? '' : ' app-query-tab-hidden'}`}
                  data-testid={`query-tab-${t.id}`}
                  inert={t.id !== activeTab?.id}
                >
                  <ErrorBoundary retryLabel="Reload this tab">
                  <TabStatusScope tabId={t.id}>
                    <SQLEditorPane
                      tab={t}
                      initialSql={typeof t.data?.sql === 'string' ? t.data.sql : undefined}
                    />
                  </TabStatusScope>
                  </ErrorBoundary>
                </div>
              ))}
          </main>
        </div>
      </div>

      {/* 4. Reactive Status Bar */}
      <StatusBar
        connection={tabConnection}
        version={appVersion}
        onAboutClick={() => setIsAboutOpen(true)}
        updateVersion={update?.version}
        onUpdateClick={() => update && void window.unwalldbApi.app.openReleasePage(update.url)}
        onUpdateDismiss={dismissUpdate}
      />

      {/* 5. Connection & Database Dialogs */}
      {connectionTransfer && (
        <ConnectionTransferModal request={connectionTransfer} onClose={() => setConnectionTransfer(null)} />
      )}
      <ConnectionDialog
        isOpen={isConnDialogOpen}
        profileToEdit={profileToEdit}
        askFor={askFor}
        onClose={() => {
          setIsConnDialogOpen(false);
          setAskFor(undefined);
          setProfileToEdit(undefined);
        }}
        onSuccess={() => {
          triggerRefresh();
        }}
      />

      <Suspense fallback={null}>
        {createDbTarget && (
          <CreateDatabaseDialog
            isOpen={true}
            sessionId={createDbTarget.sessionId}
            defaultDialect={createDbTarget.dialect}
            connectionName={createDbTarget.connectionName}
            environment={createDbTarget.environment}
            onClose={() => setCreateDbTarget(null)}
            onSuccess={() => {
              triggerRefresh();
              setCreateDbTarget(null);
            }}
          />
        )}

        {dropDbTarget && (
          <DropDatabaseDialog
            isOpen={true}
            sessionId={dropDbTarget.sessionId}
            databaseName={dropDbTarget.databaseName}
            connectionId={dropDbTarget.connectionId}
            connectionName={dropDbTarget.connectionName}
            dialect={dropDbTarget.dialect}
            environment={dropDbTarget.environment}
            onClose={() => setDropDbTarget(null)}
            onSuccess={() => {
              triggerRefresh();
              setDropDbTarget(null);
            }}
          />
        )}
      </Suspense>

      {/* 6. Quick Table Operations Modals */}
      {dupTableTarget && (
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId={dupTableTarget.sessionId}
          sourceDatabase={dupTableTarget.database}
          sourceTable={dupTableTarget.table}
          dialect={dupTableTarget.dialect}
          onClose={() => setDupTableTarget(null)}
          onSuccess={() => {
            triggerRefresh();
            setDupTableTarget(null);
          }}
        />
      )}

      {truncTableTarget && (
        <TruncateTableModal
          isOpen={true}
          sessionId={truncTableTarget.sessionId}
          database={truncTableTarget.database}
          table={truncTableTarget.table}
          dialect={truncTableTarget.dialect}
          environment={truncTableTarget.environment}
          onClose={() => setTruncTableTarget(null)}
          onSuccess={() => {
            triggerRefresh();
            setTruncTableTarget(null);
          }}
        />
      )}

      {maintTableTarget && (
        <TableMaintenanceModal
          isOpen={true}
          sessionId={maintTableTarget.sessionId}
          database={maintTableTarget.database}
          table={maintTableTarget.table}
          dialect={maintTableTarget.dialect}
          onClose={() => setMaintTableTarget(null)}
        />
      )}

      {/* 7. Global Phase 4-6 Modals (Target Frozen on Open, Lazy-Loaded) */}
      <Suspense fallback={null}>
      {activeGlobalModal === 'dump-sql' && (
        <DumpSqlModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          availableTables={globalModalContext.tables}
          initialMode={globalModalContext.dumpMode}
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'exec-sql' && (
        <ExecuteSqlModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'data-transfer' && (
        <DataTransferWizard
          isOpen={true}
          sourceSessionId={modalSessionId}
          sourceDatabase={modalDatabase}
          availableTables={globalModalContext.tables}
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'server-objects' && (
        <ServerObjectsModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          dialect={modalDialect}
          initialTab={globalModalContext.initialTab as any}
          objectName={globalModalContext.objectName}
          schema={
            explorerSelection.sessionId === modalSessionId && explorerSelection.database === modalDatabase
              ? explorerSelection.schema
              : undefined
          }
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'import-wizard' && (
        <ImportWizardModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          dialect={modalDialect}
          initialTable={globalModalContext.table || globalModalContext.tables?.[0]}
          onImported={(target) => {
            setImportedTarget(target);
            triggerRefresh();
          }}
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'export-wizard' && (
        <ExportWizardModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          dialect={modalDialect}
          initialTable={globalModalContext.table || globalModalContext.tables?.[0]}
          initialTables={globalModalContext.tables}
          initialScope={globalModalContext.initialScope}
          initialScopeData={globalModalContext.initialScopeData}
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'sync-er' && (
        <SyncAndModelingModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          dialect={modalDialect}
          initialTab={globalModalContext.initialTab as any}
          mode={
            globalModalContext.modalMode ||
            (globalModalContext.initialTab === 'er'
              ? 'model'
              : globalModalContext.initialTab === 'profile'
                ? 'profile'
                : globalModalContext.initialTab === 'structure' || globalModalContext.initialTab === 'data'
                  ? 'sync'
                  : 'all')
          }
          onClose={closeGlobalModal}
        />
      )}
      {activeGlobalModal === 'admin-tools' && (
        <AdminDiagnosticsModal
          isOpen={true}
          sessionId={modalSessionId}
          database={modalDatabase}
          dialect={modalDialect}
          initialTab={globalModalContext.initialTab as any}
          onOpenObject={(tbl) => {
            closeGlobalModal();
            handleOpenTableByName(tbl, modalSessionId, modalDatabase, modalDialect);
          }}
          onClose={closeGlobalModal}
        />
      )}
      </Suspense>

      {/* 8. Command Palette */}
      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        actions={commandPaletteActions}
      />

      {/* AI Settings */}
      {isAiSettingsOpen && (
        <Suspense fallback={null}>
          <AiSettingsModal onClose={closeAiSettings} />
        </Suspense>
      )}

      {/* About UnwallDB */}
      {isAboutOpen && appVersion && <AboutDialog version={appVersion} onClose={() => setIsAboutOpen(false)} />}

      {/* 9. Theme-Aware Fluent Tooltip Host */}
      <FluentTooltipHost />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <ConnectionProvider>
        <WorkspaceProvider initialTabs={[]}>
          <AppContent />
        </WorkspaceProvider>
      </ConnectionProvider>
    </ErrorBoundary>
  );
};

export default App;
