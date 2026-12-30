import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  Plus,
  FileCode2,
  Table2,
  GitCompare,
  Layers,
  ArrowLeftRight,
  Play,
  Shield,
  RefreshCw,
  Database,
  ChevronRight,
  ChevronDown,
  Plug,
  Unplug,
  Pencil,
  Trash2,
  Wrench,
  Copy,
  Eraser,
  Zap,
  Folder,
  FolderOpen,
  Eye,
  Code2,
  Network,
  Search,
  Archive,
  X,
  Upload,
  Download,
} from 'lucide-react';
import { splitMongoCredentials } from '@shared/mongo-uri';
import type {
  ConnectionProfile,
  DatabaseDialect,
  EnvironmentTag,
} from '../../../shared/types/connection';
import type { DatabaseObjectSummary } from '../../../shared/types/table';
import type {
  DatabaseObjectKind,
  EnvironmentType,
  ResolvedTargetContext,
} from '../../../shared/types/workspace';
import { useConnection } from '../../contexts/ConnectionContext';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { DeleteTransactionWarning, useDisconnectGuard } from '../common/useDisconnectGuard';
import { bareObjectName, quoteObjectName } from '../../../shared/sql/object-name';
import { ConfirmDialog } from '../common';
import { BackupCleanupDialog } from '../dialogs/BackupCleanupDialog';
import './ConnectionSidebar.css';

export type GlobalModalType =
  | 'dump-sql'
  | 'exec-sql'
  | 'data-transfer'
  | 'server-objects'
  | 'import-wizard'
  | 'export-wizard'
  | 'sync-er'
  | 'admin-tools';

export interface GlobalModalContext {
  sessionId?: string;
  database?: string;
  dialect?: DatabaseDialect;
  tables?: string[];
  table?: string;
  dumpMode?: 'structure_and_data' | 'structure_only';
  initialTab?: string;
  /** Existing object the modal opens for editing */
  objectName?: string;
  modalMode?: 'sync' | 'model' | 'profile' | 'all';
}

export interface LoadedTableRef {
  sessionId: string;
  profileId: string;
  connectionName: string;
  database: string;
  tableName: string;
  dialect: DatabaseDialect;
  environment: EnvironmentType;
  kind?: DatabaseObjectKind;
}

export interface ConnectionSidebarProps {
  isOpen?: boolean;
  onNewConnection: () => void;
  onEditConnection: (profile: ConnectionProfile) => void;
  /** True when it asked for a missing password, so there is nothing to connect with yet */
  askForSecrets?: (profile: ConnectionProfile) => Promise<boolean>;
  onCreateDatabase: (
    sessionId: string,
    dialect: DatabaseDialect,
    connectionName: string,
    environment: EnvironmentType
  ) => void;
  onDropDatabase: (
    sessionId: string,
    databaseName: string,
    connectionId: string,
    connectionName: string,
    dialect: DatabaseDialect,
    environment: EnvironmentType
  ) => void;
  onDuplicateTable: (
    sessionId: string,
    database: string,
    table: string,
    dialect: DatabaseDialect
  ) => void;
  onTruncateTable: (
    sessionId: string,
    database: string,
    table: string,
    dialect: DatabaseDialect,
    environment: EnvironmentType
  ) => void;
  onMaintainTable: (
    sessionId: string,
    database: string,
    table: string,
    dialect: DatabaseDialect
  ) => void;
  onOpenGlobalModal: (modal: GlobalModalType, context?: GlobalModalContext) => void;
  onTablesDiscovered?: (tables: LoadedTableRef[]) => void;
  onSelectionChange?: (ctx: ResolvedTargetContext) => void;
  onOpenObjectBrowser?: (ctx: ResolvedTargetContext) => void;
  refreshSignal?: number;
  /** A new object per failure, so the same message can show twice; null clears it */
  externalError?: { message: string } | null;
}

export interface CommandPaletteAction {
  id: string;
  label: string;
  category: string;
  path?: string;
  shortcut?: string;
  keywords?: string;
  disabled?: boolean;
  disabledReason?: string;
  onSelect: () => void;
}

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
}

type ObjectFolderKind = 'tables' | 'views' | 'routines' | 'triggers' | 'queries';

/** A new connection (no id yet) with the settings of `profile` and none of its secrets */
function copyOfProfile(profile: ConnectionProfile, all: ConnectionProfile[]): ConnectionProfile {
  const taken = new Set(all.map((p) => p.name.trim().toLowerCase()));
  let name = `${profile.name} (Copy)`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${profile.name} (Copy ${n})`;
  let host = profile.host;
  if (profile.dialect === 'mongodb' && host) {
    try {
      host = splitMongoCredentials(host)?.host ?? host;
    } catch {
      host = undefined; // it holds a password that cannot be told apart
    }
  }
  return {
    ...profile,
    id: '',
    name,
    host,
    password: undefined,
    ssh: profile.ssh && { ...profile.ssh, password: undefined, passphrase: undefined, privateKey: undefined },
  };
}

type ContextMenuState =
  | { kind: 'connection'; x: number; y: number; profile: ConnectionProfile }
  | {
      kind: 'database';
      x: number;
      y: number;
      profile: ConnectionProfile;
      sessionId: string;
      dbName: string;
    }
  | {
      kind: 'object';
      x: number;
      y: number;
      profile: ConnectionProfile;
      sessionId: string;
      dbName: string;
      objectName: string;
      objectSchema?: string;
      objectKind: DatabaseObjectKind;
    };

export function toWorkspaceEnv(env?: EnvironmentTag): EnvironmentType {
  if (env === 'production' || env === 'prod') return 'prod';
  if (env === 'staging') return 'staging';
  return 'dev';
}

function clampMenuCoords(clientX: number, clientY: number): { x: number; y: number } {
  const maxW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
  return {
    x: Math.max(8, Math.min(clientX, maxW - 280)),
    y: Math.max(8, Math.min(clientY, maxH - 380)),
  };
}

export const ConnectionSidebar: React.FC<ConnectionSidebarProps> = ({
  isOpen = true,
  onNewConnection,
  onEditConnection,
  askForSecrets,
  onCreateDatabase,
  onDropDatabase,
  onDuplicateTable,
  onTruncateTable,
  onMaintainTable,
  onOpenGlobalModal,
  onTablesDiscovered,
  onSelectionChange,
  onOpenObjectBrowser,
  refreshSignal = 0,
  externalError,
}) => {
  const {
    profiles,
    activeSessions,
    setCurrentSessionId,
    loadProfiles,
    saveProfile,
    deleteProfile,
    connect,
    listDatabases,
  } = useConnection();
  const { openTab, updateStatusBar, renameTableTabs } = useWorkspace();
  const { workAtRisk, guardedDisconnect, dialog: disconnectDialog } = useDisconnectGuard();

  const [filterText, setFilterText] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // A failure from a connect button outside the sidebar shows in the same place
  useEffect(() => {
    if (externalError !== undefined) setErrorMsg(externalError?.message ?? null);
  }, [externalError]);
  const [profileToDelete, setProfileToDelete] = useState<ConnectionProfile | null>(null);
  const [expandedProfiles, setExpandedProfiles] = useState<Set<string>>(new Set());
  const [expandedDbs, setExpandedDbs] = useState<Set<string>>(new Set());
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [databasesByProfile, setDatabasesByProfile] = useState<Record<string, string[]>>({});
  const [objectsByDbKey, setObjectsByDbKey] = useState<Record<string, DatabaseObjectSummary[]>>({});
  /** Databases whose last table-list load failed */
  const [loadErrorsByDbKey, setLoadErrorsByDbKey] = useState<Record<string, string>>({});
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // Where the database menu's "Export SQL File" submenu opens (null: closed)
  const [dumpSubmenu, setDumpSubmenu] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => setDumpSubmenu(null), [contextMenu]);
  // Beside the item, or on its left when the right edge of the window is too close
  const openDumpSubmenu = (item: HTMLElement) => {
    const r = item.getBoundingClientRect();
    setDumpSubmenu({ left: r.right + 200 > window.innerWidth ? r.left - 200 : r.right - 2, top: r.top - 4 });
  };
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = typeof window !== 'undefined' ? window.localStorage?.getItem('unwalldb:sidebar-width') : null;
      const num = saved ? Number(saved) : 300;
      return Number.isFinite(num) && num >= 200 && num <= 600 ? num : 300;
    } catch {
      return 300;
    }
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState<boolean>(false);

  const [renameTarget, setRenameTarget] = useState<{
    sessionId: string;
    profile: ConnectionProfile;
    dbName: string;
    objectName: string;
    objectSchema?: string;
    objectKind: DatabaseObjectKind;
  } | null>(null);
  const [renameNewName, setRenameNewName] = useState<string>('');
  const [deleteTarget, setDeleteTarget] = useState<{
    sessionId: string;
    profile: ConnectionProfile;
    dbName: string;
    objectName: string;
    objectSchema?: string;
    objectKind: DatabaseObjectKind;
  } | null>(null);
  const [objectOpBusy, setObjectOpBusy] = useState<boolean>(false);
  const [backupCleanup, setBackupCleanup] = useState<{ sessionId: string; profile: ConnectionProfile; dbName: string } | null>(null);

  const connectingProfilesRef = useRef<Set<string>>(new Set());
  const treeRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!contextMenu) {
      setMenuPos(null);
      return;
    }
    const maxW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = contextMenuRef.current?.getBoundingClientRect();
    const w = rect?.width || 270;
    const h = rect?.height || 360;
    setMenuPos({
      x: Math.max(8, Math.min(contextMenu.x, maxW - w - 8)),
      y: Math.max(8, Math.min(contextMenu.y, maxH - h - 8)),
    });
  }, [contextMenu]);

  useEffect(() => {
    if (!isResizingSidebar) return;
    const handleMouseMove = (e: MouseEvent) => {
      const next = Math.max(200, Math.min(600, e.clientX));
      setSidebarWidth(next);
    };
    const handleMouseUp = () => {
      setIsResizingSidebar(false);
      try {
        window.localStorage?.setItem('unwalldb:sidebar-width', String(sidebarWidth));
      } catch {}
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingSidebar, sidebarWidth]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-testid="sidebar-context-menu"]')) return;
      setContextMenu(null);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

  const getSessionForProfile = useCallback(
    (profileId: string) => {
      for (const sess of activeSessions.values()) {
        if (sess.profileId === profileId && sess.status === 'CONNECTED') {
          return sess;
        }
      }
      return undefined;
    },
    [activeSessions]
  );

  const emitSelection = useCallback(
    (ctx: ResolvedTargetContext, key: string) => {
      setSelectedKey(key);
      if (ctx.sessionId) {
        setCurrentSessionId(ctx.sessionId);
      }
      onSelectionChange?.(ctx);
    },
    [onSelectionChange, setCurrentSessionId]
  );

  const fetchObjectsForDatabase = useCallback(
    async (
      sessionId: string,
      profile: ConnectionProfile,
      dbName: string
    ): Promise<DatabaseObjectSummary[]> => {
      const dbKey = `${profile.id}::${dbName}`;
      let objects: DatabaseObjectSummary[] = [];
      let loadError: string | undefined;

      try {
        if (window.unwalldbApi?.table?.listObjects) {
          objects = await window.unwalldbApi.table.listObjects(sessionId, dbName);
        }
      } catch (err: any) {
        loadError = err?.message || String(err);
      }

      if (objects.length === 0 && window.unwalldbApi?.query?.execute) {
        try {
          if (profile.dialect === 'sqlite') {
            const res = await window.unwalldbApi.query.execute({
              sessionId,
              database: dbName,
              sql: `SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name;`,
            });
            const rows = res.results?.[0]?.rows || [];
            objects = rows
              .map((row: Record<string, any>) => ({
                name: String(row.name ?? ''),
                kind: (row.type === 'view' ? 'view' : 'table') as DatabaseObjectSummary['kind'],
              }))
              .filter((o) => Boolean(o.name));
          } else if (profile.dialect === 'mysql') {
            const res = await window.unwalldbApi.query.execute({
              sessionId,
              database: dbName,
              sql: `SHOW FULL TABLES FROM \`${dbName.replace(/`/g, '``')}\`;`,
            });
            const rows = res.results?.[0]?.rows || [];
            objects = rows
              .map((row: Record<string, any>) => {
                const vals = Object.values(row);
                const name = vals[0] !== undefined && vals[0] !== null ? String(vals[0]) : '';
                const tableType = String(row.Table_type ?? vals[1] ?? '').toUpperCase();
                return {
                  name,
                  kind: (tableType.includes('VIEW') ? 'view' : 'table') as DatabaseObjectSummary['kind'],
                };
              })
              .filter((o) => Boolean(o.name));
          } else if (profile.dialect === 'postgres') {
            const res = await window.unwalldbApi.query.execute({
              sessionId,
              database: dbName,
              sql: `SELECT table_schema, table_name AS name, table_type
FROM information_schema.tables
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
  AND table_schema NOT LIKE 'pg_toast%'
  AND table_schema NOT LIKE 'pg_temp_%'
  AND table_type IN ('BASE TABLE', 'VIEW', 'FOREIGN TABLE', 'PARTITIONED TABLE')
ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_schema, table_name;`,
            });
            const rows = res.results?.[0]?.rows || [];
            objects = rows
              .map((row: Record<string, any>) => {
                const rawName = String(row.name ?? row.table_name ?? '');
                const rowSchema = String(row.table_schema ?? 'public');
                const tType = String(row.table_type ?? '').toUpperCase();
                const qualifiedName =
                  rowSchema && rowSchema !== 'public' ? `${rowSchema}.${rawName}` : rawName;
                return {
                  name: rawName ? qualifiedName : '',
                  kind: (tType.includes('VIEW') ? 'view' : 'table') as DatabaseObjectSummary['kind'],
                  schema: rowSchema || 'public',
                };
              })
              .filter((o) => Boolean(o.name));
          }
        } catch {
          // Fall through to ER fallback
        }
      }

      if (objects.length === 0 && window.unwalldbApi?.phase6?.buildERDiagram) {
        try {
          const erRes = await window.unwalldbApi.phase6.buildERDiagram(sessionId, dbName);
          if (erRes.success && Array.isArray(erRes.nodes)) {
            objects = erRes.nodes.map((n) => ({ name: n.tableName, kind: 'table' }));
          }
        } catch {
          // Ignore fallback errors
        }
      }

      // the fallbacks answer nothing when they fail too, so an empty result does not clear the error
      const failed = objects.length === 0 && loadError !== undefined;
      setLoadErrorsByDbKey((prev) => {
        const next = { ...prev };
        if (failed) next[dbKey] = loadError!;
        else delete next[dbKey];
        return next;
      });
      // a failed reload keeps the list loaded before
      if (!failed) setObjectsByDbKey((prev) => ({ ...prev, [dbKey]: objects }));

      return objects;
    },
    []
  );

  // The tables of every loaded database on a live connection, for the command palette
  const onTablesDiscoveredRef = useRef(onTablesDiscovered);
  onTablesDiscoveredRef.current = onTablesDiscovered;
  useEffect(() => {
    const refs: LoadedTableRef[] = [];
    for (const [dbKey, objects] of Object.entries(objectsByDbKey)) {
      const [profileId, dbName] = dbKey.split('::');
      const profile = profiles.find((p) => p.id === profileId);
      const sess = getSessionForProfile(profileId);
      if (!profile || !sess || databasesByProfile[profileId]?.includes(dbName) === false) continue;
      for (const obj of objects) {
        if (obj.kind !== 'table' && obj.kind !== 'view' && obj.kind !== 'collection') continue;
        refs.push({
          sessionId: sess.sessionId,
          profileId,
          connectionName: profile.name,
          database: dbName,
          tableName: obj.name,
          dialect: profile.dialect,
          environment: toWorkspaceEnv(profile.environment),
          kind: obj.kind,
        });
      }
    }
    onTablesDiscoveredRef.current?.(refs);
  }, [objectsByDbKey, databasesByProfile, profiles, activeSessions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync databases whenever activeSessions updates
  useEffect(() => {
    let cancelled = false;
    const syncConnected = async () => {
      for (const sess of activeSessions.values()) {
        if (sess.status !== 'CONNECTED') continue;
        if (!databasesByProfile[sess.profileId]) {
          try {
            const dbs = await listDatabases(sess.sessionId);
            if (!cancelled) {
              setDatabasesByProfile((prev) => ({
                ...prev,
                [sess.profileId]: dbs,
              }));
            }
          } catch {
            // Ignore transient listing errors
          }
        }
      }
    };
    void syncConnected();
    return () => {
      cancelled = true;
    };
  }, [activeSessions, databasesByProfile, listDatabases]);

  // Refresh profiles & expanded databases when refreshSignal changes
  useEffect(() => {
    if (refreshSignal === 0) return;
    const doRefresh = async () => {
      await loadProfiles();
      for (const dbKey of expandedDbs) {
        const [profileId, dbName] = dbKey.split('::');
        const profile = profiles.find((p) => p.id === profileId);
        const sess = getSessionForProfile(profileId);
        if (profile && sess && dbName) {
          await fetchObjectsForDatabase(sess.sessionId, profile, dbName);
        }
      }
    };
    void doRefresh();
  }, [refreshSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  const connectAndExpandProfile = async (profile: ConnectionProfile) => {
    setErrorMsg(null);
    const existingSess = getSessionForProfile(profile.id);
    if (existingSess) {
      setExpandedProfiles((prev) => new Set(prev).add(profile.id));
      emitSelection(
        {
          profileId: profile.id,
          sessionId: existingSess.sessionId,
          connectionName: profile.name,
          dialect: profile.dialect,
          environment: toWorkspaceEnv(profile.environment),
        },
        `conn:${profile.id}`
      );
      return;
    }

    if (connectingProfilesRef.current.has(profile.id)) return;
    connectingProfilesRef.current.add(profile.id);
    try {
      if (await askForSecrets?.(profile)) return;
      const { sessionId } = await connect(profile.id);
      const dbs = await listDatabases(sessionId);
      setDatabasesByProfile((prev) => ({ ...prev, [profile.id]: dbs }));
      setExpandedProfiles((prev) => new Set(prev).add(profile.id));
      const env = toWorkspaceEnv(profile.environment);
      emitSelection(
        {
          profileId: profile.id,
          sessionId,
          connectionName: profile.name,
          dialect: profile.dialect,
          environment: env,
        },
        `conn:${profile.id}`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || `Failed to connect to ${profile.name}`);
    } finally {
      connectingProfilesRef.current.delete(profile.id);
    }
  };

  const toggleProfileExpand = (profile: ConnectionProfile) => {
    setExpandedProfiles((prev) => {
      const next = new Set(prev);
      if (next.has(profile.id)) next.delete(profile.id);
      else next.add(profile.id);
      return next;
    });
  };

  const expandDatabase = async (
    profile: ConnectionProfile,
    sessionId: string,
    dbName: string,
    forceExpand = false
  ) => {
    const dbKey = `${profile.id}::${dbName}`;
    const isExpanded = expandedDbs.has(dbKey);
    if (isExpanded && !forceExpand) {
      setExpandedDbs((prev) => {
        const next = new Set(prev);
        next.delete(dbKey);
        return next;
      });
      return;
    }

    setExpandedDbs((prev) => new Set(prev).add(dbKey));
    setExpandedFolders((prev) => {
      const next = new Set(prev).add(`${dbKey}::tables`);
      if (profile.dialect === 'postgres') {
        next.add(`${dbKey}::tables::schema::public`);
      }
      return next;
    });
    await fetchObjectsForDatabase(sessionId, profile, dbName);
  };

  const toggleFolder = (folderKey: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderKey)) next.delete(folderKey);
      else next.add(folderKey);
      return next;
    });
  };

  const handleQuickSqlite = async () => {
    setErrorMsg(null);
    const demoProfile: ConnectionProfile = {
      id: 'quick-sqlite-demo',
      name: 'Quick SQLite (Temporary Demo)',
      dialect: 'sqlite',
      filePath: ':memory:',
      database: 'main',
      environment: 'dev',
    };

    try {
      const profileId = await saveProfile(demoProfile);
      const { sessionId } = await connect(profileId);

      if (window.unwalldbApi?.query?.execute) {
        const checkRes = await window.unwalldbApi.query.execute({
          sessionId,
          database: 'main',
          sql: `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';`,
        });
        const existingCount = checkRes.results?.[0]?.rows?.length ?? 0;
        if (existingCount === 0) {
          await window.unwalldbApi.query.execute({
            sessionId,
            database: 'main',
            sql: `CREATE TABLE IF NOT EXISTS arablex_234 (id INTEGER PRIMARY KEY, crop TEXT NOT NULL, area_rai REAL);
                  INSERT INTO arablex_234 (id, crop, area_rai) VALUES (1, 'Rice', 12.5), (2, 'Corn', 8.0);
                  CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, balance REAL);
                  INSERT INTO accounts (id, owner, balance) VALUES (1, 'Alice', 2500.0), (2, 'Bob', 1750.5);`,
          });
        }
      }

      const dbs = await listDatabases(sessionId);
      setDatabasesByProfile((prev) => ({
        ...prev,
        [profileId]: dbs.length > 0 ? dbs : ['main'],
      }));
      setExpandedProfiles((prev) => new Set(prev).add(profileId));
      setExpandedDbs((prev) => new Set(prev).add(`${profileId}::main`));
      setExpandedFolders((prev) => new Set(prev).add(`${profileId}::main::tables`));
      await fetchObjectsForDatabase(sessionId, { ...demoProfile, id: profileId }, 'main');

      emitSelection(
        {
          profileId,
          sessionId,
          connectionName: demoProfile.name,
          dialect: 'sqlite',
          environment: 'dev',
          database: 'main',
        },
        `db:${profileId}:main`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to initialize Quick SQLite.');
    }
  };

  const handleRefreshAll = async () => {
    setErrorMsg(null);
    await loadProfiles();
    for (const sess of activeSessions.values()) {
      if (sess.status !== 'CONNECTED') continue;
      const dbs = await listDatabases(sess.sessionId);
      setDatabasesByProfile((prev) => ({ ...prev, [sess.profileId]: dbs }));
      const profile = profiles.find((p) => p.id === sess.profileId);
      if (profile) {
        for (const dbName of dbs) {
          if (expandedDbs.has(`${profile.id}::${dbName}`)) {
            await fetchObjectsForDatabase(sess.sessionId, profile, dbName);
          }
        }
      }
    }
  };

  const handleOpenQueryTab = (
    sessionId?: string,
    profile?: ConnectionProfile,
    dbName?: string,
    initialSql?: string,
    titleOverride?: string
  ) => {
    const env = toWorkspaceEnv(profile?.environment);
    openTab({
      title: titleOverride || (dbName ? `Query @ ${dbName}` : 'New Query'),
      type: 'query',
      profileId: profile?.id,
      sessionId,
      connectionId: sessionId,
      connectionName: profile?.name,
      database: dbName,
      environment: env,
      data: {
        sessionId,
        database: dbName,
        dialect: profile?.dialect || 'mysql',
        ...(initialSql ? { sql: initialSql } : {}),
      },
    });
  };

  const handleOpenNewTableDesigner = (
    sessionId?: string,
    profile?: ConnectionProfile,
    dbName?: string
  ) => {
    const env = toWorkspaceEnv(profile?.environment);
    openTab({
      title: 'new_table',
      type: 'designer',
      profileId: profile?.id,
      sessionId,
      connectionId: sessionId,
      connectionName: profile?.name,
      database: dbName,
      environment: env,
      data: {
        sessionId,
        database: dbName,
        dialect: profile?.dialect || 'mysql',
      },
    });
  };

  const editDefinition = (
    sessionId: string,
    profile: ConnectionProfile,
    dbName: string,
    objectName: string,
    objKind: DatabaseObjectKind
  ) => {
    onOpenGlobalModal('server-objects', {
      sessionId,
      database: dbName,
      dialect: profile.dialect,
      initialTab: `${objKind}s`,
      objectName,
    });
  };

  const openTableObject = (
    sessionId: string,
    profile: ConnectionProfile,
    dbName: string,
    objName: string,
    objKind: DatabaseObjectKind
  ) => {
    const env = toWorkspaceEnv(profile.environment);
    if (objKind === 'routine' || objKind === 'trigger') {
      editDefinition(sessionId, profile, dbName, objName, objKind);
      return;
    }

    openTab({
      id: `table_${sessionId}_${dbName}_${objName}`,
      title: objName,
      type: 'table',
      profileId: profile.id,
      sessionId,
      connectionId: sessionId,
      connectionName: profile.name,
      database: dbName,
      environment: env,
      data: {
        tableName: objName,
        database: dbName,
        dialect: profile.dialect,
        sessionId,
      },
    });
    updateStatusBar({
      dialect: profile.dialect,
      connectionName: profile.name,
      environment: env,
    });
  };

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const container = treeRef.current;
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-tree-row="true"]'));
    const current = document.activeElement as HTMLElement | null;
    const idx = current ? rows.indexOf(current) : -1;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, idx + 1)];
      next?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = rows[Math.max(0, idx - 1)];
      prev?.focus();
    } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      if (current) {
        e.preventDefault();
        const rect = current.getBoundingClientRect();
        current.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 24,
            clientY: rect.top + 16,
          })
        );
      }
    }
  };

  if (!isOpen) return null;

  const normalizedFilter = filterText.trim().toLowerCase();

  return (
    <div className="cs-shell-sidebar-wrap">
      <aside
        className="cs-explorer-panel"
        data-testid="connection-sidebar"
        style={{ width: `${sidebarWidth}px` }}
      >
        <div className="cs-header">
          <div className="cs-header-top">
            <h2 className="cs-header-title">Connections &amp; Explorer</h2>
            <button
              type="button"
              className="cs-icon-btn"
              title="Refresh Connections"
              aria-label="Refresh Connections"
              onClick={() => void handleRefreshAll()}
              data-testid="sidebar-refresh-btn"
            >
              <RefreshCw size={14} color="#38bdf8" />
            </button>
          </div>
          <div className="cs-header-actions">
            <button
              type="button"
              className="cs-mini-btn primary"
              onClick={onNewConnection}
              data-testid="sidebar-new-connection-btn"
              title="Add a database connection"
            >
              <Plus size={13} color="#ffffff" /> New Connection
            </button>
            <button
              type="button"
              className="cs-mini-btn"
              onClick={() => void handleQuickSqlite()}
              data-testid="sidebar-quick-sqlite-btn"
            >
              <Zap size={13} color="#fbbf24" /> Quick SQLite
            </button>
          </div>
        </div>

        <div className="cs-filter-bar">
          <input
            type="text"
            className="cs-filter-input"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter connections, databases, objects..."
            data-testid="sidebar-filter-input"
          />
          {normalizedFilter && (
            <div className="cs-filter-scope-badge" data-testid="sidebar-filter-scope">
              Filtering: Connections, Databases &amp; Objects
            </div>
          )}
        </div>

        {errorMsg && <div className="cs-error-banner">{errorMsg}</div>}

        <div
          ref={treeRef}
          className="cs-tree-scroll"
          role="tree"
          aria-label="Object Explorer"
          onKeyDown={handleTreeKeyDown}
        >
          {profiles.length === 0 ? (
            <div className="cs-empty-state">
              No connections yet. Click <strong>New Connection</strong> or <strong>Quick SQLite</strong> to
              begin.
            </div>
          ) : (
            profiles.map((profile) => {
              const session = getSessionForProfile(profile.id);
              const isConnected = Boolean(session);
              const isConnExpanded = expandedProfiles.has(profile.id);
              const dbs = databasesByProfile[profile.id] || [];
              const env = toWorkspaceEnv(profile.environment);

              const matchesProfile =
                !normalizedFilter || profile.name.toLowerCase().includes(normalizedFilter);
              const matchingDbs = dbs.filter((dbName) => {
                if (!normalizedFilter || matchesProfile) return true;
                if (dbName.toLowerCase().includes(normalizedFilter)) return true;
                const objs = objectsByDbKey[`${profile.id}::${dbName}`] || [];
                return objs.some(
                  (o) =>
                    o.name.toLowerCase().includes(normalizedFilter) ||
                    Boolean(o.schema?.toLowerCase().includes(normalizedFilter))
                );
              });

              if (normalizedFilter && !matchesProfile && matchingDbs.length === 0) {
                return null;
              }

              const connCtx: ResolvedTargetContext = {
                profileId: profile.id,
                sessionId: session?.sessionId,
                connectionName: profile.name,
                dialect: profile.dialect,
                environment: env,
              };

              return (
                <div key={profile.id} role="treeitem" aria-expanded={isConnExpanded}>
                  <div
                    className={`cs-tree-row ${selectedKey === `conn:${profile.id}` ? 'selected' : ''}`}
                    tabIndex={0}
                    data-tree-row="true"
                    onClick={() => emitSelection(connCtx, `conn:${profile.id}`)}
                    onDoubleClick={() => void connectAndExpandProfile(profile)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void connectAndExpandProfile(profile);
                      } else if (e.key === 'ArrowRight' && isConnected && !isConnExpanded) {
                        e.preventDefault();
                        toggleProfileExpand(profile);
                      } else if (e.key === 'ArrowLeft' && isConnExpanded) {
                        e.preventDefault();
                        toggleProfileExpand(profile);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const { x, y } = clampMenuCoords(e.clientX, e.clientY);
                      emitSelection(connCtx, `conn:${profile.id}`);
                      setContextMenu({ kind: 'connection', x, y, profile });
                    }}
                    data-testid={`sidebar-conn-${profile.id}`}
                  >
                    <div className="cs-tree-label">
                      <button
                        type="button"
                        className="cs-chevron-btn"
                        aria-label={isConnExpanded ? 'Collapse connection' : 'Expand connection'}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isConnected) {
                            toggleProfileExpand(profile);
                          } else {
                            void connectAndExpandProfile(profile);
                          }
                        }}
                      >
                        {isConnExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                      <span className={`cs-status-dot ${isConnected ? 'connected' : ''}`} />
                      <span className="cs-tree-text" title={profile.name}>
                        {profile.name}
                      </span>
                      <span className="cs-dialect-pill">{profile.dialect}</span>
                    </div>
                  </div>

                  {isConnected &&
                    session &&
                    isConnExpanded &&
                    matchingDbs.map((dbName) => {
                      const dbKey = `${profile.id}::${dbName}`;
                      const isDbExpanded = expandedDbs.has(dbKey);
                      const allObjs = objectsByDbKey[dbKey] || [];
                      const filteredObjs = allObjs.filter(
                        (o) =>
                          !normalizedFilter ||
                          matchesProfile ||
                          dbName.toLowerCase().includes(normalizedFilter) ||
                          o.name.toLowerCase().includes(normalizedFilter) ||
                          Boolean(o.schema?.toLowerCase().includes(normalizedFilter))
                      );

                      const tableItems = filteredObjs.filter(
                        (o) => o.kind === 'table' || o.kind === 'collection'
                      );
                      const viewItems = filteredObjs.filter((o) => o.kind === 'view');
                      // overloads, and PostgreSQL's one row per trigger event, are one name: the editor lists them
                      const byName = (kind: string) =>
                        Array.from(new Map(filteredObjs.filter((o) => o.kind === kind).map((o) => [o.name, o])).values());
                      const routineItems = byName('routine');
                      const triggerItems = byName('trigger');

                      const dbCtx: ResolvedTargetContext = {
                        profileId: profile.id,
                        sessionId: session.sessionId,
                        connectionName: profile.name,
                        dialect: profile.dialect,
                        environment: env,
                        database: dbName,
                      };

                      const folders: {
                        key: ObjectFolderKind;
                        label: string;
                        items: DatabaseObjectSummary[];
                      }[] = [
                        {
                          key: 'tables',
                          label: profile.dialect === 'mongodb' ? 'Collections' : 'Tables',
                          items: tableItems,
                        },
                        {
                          key: 'views',
                          label: 'Views',
                          items: viewItems,
                        },
                        {
                          key: 'routines',
                          label: 'Functions & Procedures',
                          items: routineItems,
                        },
                        ...(profile.dialect === 'mongodb'
                          ? []
                          : [{ key: 'triggers' as const, label: 'Triggers', items: triggerItems }]),
                        {
                          key: 'queries',
                          label: 'Saved Queries',
                          items: [],
                        },
                      ];

                      return (
                        <div key={dbKey} role="treeitem" aria-expanded={isDbExpanded}>
                          <div
                            className={`cs-tree-row level-2 ${selectedKey === `db:${dbKey}` ? 'selected' : ''}`}
                            tabIndex={0}
                            data-tree-row="true"
                            onClick={() => emitSelection(dbCtx, `db:${dbKey}`)}
                            onDoubleClick={() => {
                              emitSelection(dbCtx, `db:${dbKey}`);
                              void expandDatabase(profile, session.sessionId, dbName);
                              onOpenObjectBrowser?.(dbCtx);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === 'ArrowRight') {
                                e.preventDefault();
                                void expandDatabase(profile, session.sessionId, dbName, true);
                              } else if (e.key === 'ArrowLeft' && isDbExpanded) {
                                e.preventDefault();
                                void expandDatabase(profile, session.sessionId, dbName);
                              }
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const { x, y } = clampMenuCoords(e.clientX, e.clientY);
                              emitSelection(dbCtx, `db:${dbKey}`);
                              if (!objectsByDbKey[dbKey]) {
                                void fetchObjectsForDatabase(session.sessionId, profile, dbName);
                              }
                              setContextMenu({
                                kind: 'database',
                                x,
                                y,
                                profile,
                                sessionId: session.sessionId,
                                dbName,
                              });
                            }}
                            data-testid={`sidebar-db-${profile.id}-${dbName}`}
                          >
                            <div className="cs-tree-label">
                              <button
                                type="button"
                                className="cs-chevron-btn"
                                aria-label={isDbExpanded ? 'Collapse database' : 'Expand database'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void expandDatabase(profile, session.sessionId, dbName);
                                }}
                              >
                                {isDbExpanded ? (
                                  <ChevronDown size={13} />
                                ) : (
                                  <ChevronRight size={13} />
                                )}
                              </button>
                              <Database size={14} color="#fbbf24" />
                              <span className="cs-tree-text" title={dbName}>
                                {dbName}
                              </span>
                            </div>
                          </div>

                          {isDbExpanded && loadErrorsByDbKey[dbKey] && (
                            <div
                              className="cs-tree-row level-3"
                              role="alert"
                              data-testid={`sidebar-load-error-${profile.id}-${dbName}`}
                              style={{ height: 'auto', color: '#f87171', gap: 6 }}
                            >
                              <span className="cs-tree-text" title={loadErrorsByDbKey[dbKey]}>
                                Could not load tables: {loadErrorsByDbKey[dbKey]}
                              </span>
                              <button
                                type="button"
                                className="fluent-btn-subtle btn-xs"
                                onClick={() => void fetchObjectsForDatabase(session.sessionId, profile, dbName)}
                              >
                                Retry
                              </button>
                            </div>
                          )}

                          {isDbExpanded &&
                            !(loadErrorsByDbKey[dbKey] && !objectsByDbKey[dbKey]) &&
                            folders.map((folder) => {
                              const folderId = `${dbKey}::${folder.key}`;
                              const isFolderOpen =
                                expandedFolders.has(folderId) ||
                                (Boolean(normalizedFilter) && folder.items.length > 0);
                              const folderColor =
                                folder.key === 'tables'
                                  ? '#38bdf8'
                                  : folder.key === 'views'
                                  ? '#c084fc'
                                  : folder.key === 'routines'
                                  ? '#fb923c'
                                  : '#facc15';
                              return (
                                <div key={folderId}>
                                  <div
                                    className={`cs-tree-row level-3 ${selectedKey === `folder:${folderId}` ? 'selected' : ''}`}
                                    tabIndex={0}
                                    data-tree-row="true"
                                    onClick={() => {
                                      emitSelection(dbCtx, `folder:${folderId}`);
                                      if (folder.key === 'tables') {
                                        // the row opens the Objects page and never collapses; the chevron does
                                        if (!expandedFolders.has(folderId)) toggleFolder(folderId);
                                        onOpenObjectBrowser?.(dbCtx);
                                      } else {
                                        toggleFolder(folderId);
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === 'ArrowRight') {
                                        e.preventDefault();
                                        if (!isFolderOpen) toggleFolder(folderId);
                                      } else if (e.key === 'ArrowLeft' && isFolderOpen) {
                                        e.preventDefault();
                                        toggleFolder(folderId);
                                      }
                                    }}
                                    data-testid={`sidebar-folder-${dbName}-${folder.key}`}
                                  >
                                    <div className="cs-tree-label">
                                      <span
                                        className="cs-chevron-btn"
                                        aria-hidden="true"
                                        onClick={(e) => {
                                          if (folder.key !== 'tables') return;
                                          e.stopPropagation();
                                          toggleFolder(folderId);
                                        }}
                                      >
                                        {isFolderOpen ? (
                                          <ChevronDown size={12} />
                                        ) : (
                                          <ChevronRight size={12} />
                                        )}
                                      </span>
                                      {isFolderOpen ? (
                                        <FolderOpen size={14} color={folderColor} />
                                      ) : (
                                        <Folder size={14} color={folderColor} />
                                      )}
                                      <span className="cs-tree-text">{folder.label}</span>
                                      <span className="cs-count-badge">{folder.items.length}</span>
                                    </div>
                                  </div>

                                  {isFolderOpen && (() => {
                                    const renderObjectRow = (
                                      obj: DatabaseObjectSummary,
                                      levelClass: 'level-4' | 'level-5',
                                      displayLabel: string
                                    ) => {
                                      const objKind = obj.kind as DatabaseObjectKind;
                                      const objKey = `obj:${dbKey}::${objKind}::${obj.name}`;
                                      const objCtx: ResolvedTargetContext = {
                                        ...dbCtx,
                                        objectKind: objKind,
                                        objectName: obj.name,
                                        schema: obj.schema,
                                      };
                                      const ObjIcon =
                                        objKind === 'view'
                                          ? Eye
                                          : objKind === 'routine'
                                          ? Code2
                                          : objKind === 'trigger'
                                          ? Zap
                                          : Table2;
                                      const objColor =
                                        objKind === 'view'
                                          ? '#a78bfa'
                                          : objKind === 'routine'
                                          ? '#fb923c'
                                          : '#34d399';

                                      return (
                                        <div
                                          key={objKey}
                                          className={`cs-tree-row ${levelClass} ${selectedKey === objKey ? 'selected' : ''}`}
                                          tabIndex={0}
                                          data-tree-row="true"
                                          onClick={() => emitSelection(objCtx, objKey)}
                                          onDoubleClick={() =>
                                            openTableObject(
                                              session.sessionId,
                                              profile,
                                              dbName,
                                              obj.name,
                                              objKind
                                            )
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              openTableObject(
                                                session.sessionId,
                                                profile,
                                                dbName,
                                                obj.name,
                                                objKind
                                              );
                                            }
                                          }}
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const { x, y } = clampMenuCoords(e.clientX, e.clientY);
                                            emitSelection(objCtx, objKey);
                                            setContextMenu({
                                              kind: 'object',
                                              x,
                                              y,
                                              profile,
                                              sessionId: session.sessionId,
                                              dbName,
                                              objectName: obj.name,
                                              objectSchema: obj.schema,
                                              objectKind: objKind,
                                            });
                                          }}
                                          data-testid={`sidebar-table-${dbName}-${obj.name}`}
                                        >
                                          <div className="cs-tree-label">
                                            <ObjIcon size={13} color={objColor} />
                                            <span className="cs-tree-text" title={obj.name}>
                                              {displayLabel}
                                            </span>
                                          </div>
                                        </div>
                                      );
                                    };

                                    const isPostgresGrouped =
                                      profile.dialect === 'postgres' && folder.key !== 'queries';

                                    if (!isPostgresGrouped) {
                                      return folder.items.map((obj) =>
                                        renderObjectRow(obj, 'level-4', obj.name)
                                      );
                                    }

                                    const schemaMap = new Map<string, DatabaseObjectSummary[]>();
                                    for (const obj of folder.items) {
                                      const itemSchema =
                                        obj.schema ||
                                        (obj.name.includes('.') ? obj.name.split('.')[0] : 'public');
                                      const list = schemaMap.get(itemSchema) || [];
                                      list.push(obj);
                                      schemaMap.set(itemSchema, list);
                                    }

                                    const sortedSchemas = Array.from(schemaMap.entries()).sort(
                                      ([a], [b]) =>
                                        a === 'public' ? -1 : b === 'public' ? 1 : a.localeCompare(b)
                                    );

                                    return sortedSchemas.map(([schemaName, schemaItems]) => {
                                      const schemaFolderId = `${folderId}::schema::${schemaName}`;
                                      const isSchemaOpen =
                                        expandedFolders.has(schemaFolderId) ||
                                        (Boolean(normalizedFilter) && schemaItems.length > 0);
                                      return (
                                        <div key={schemaFolderId}>
                                          <div
                                            className={`cs-tree-row level-4 ${selectedKey === `folder:${schemaFolderId}` ? 'selected' : ''}`}
                                            tabIndex={0}
                                            data-tree-row="true"
                                            onClick={() => {
                                              emitSelection({ ...dbCtx, schema: schemaName }, `folder:${schemaFolderId}`);
                                              toggleFolder(schemaFolderId);
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === 'ArrowRight') {
                                                e.preventDefault();
                                                if (!isSchemaOpen) toggleFolder(schemaFolderId);
                                              } else if (e.key === 'ArrowLeft' && isSchemaOpen) {
                                                e.preventDefault();
                                                toggleFolder(schemaFolderId);
                                              }
                                            }}
                                            data-testid={`sidebar-schema-${dbName}-${folder.key}-${schemaName}`}
                                          >
                                            <div className="cs-tree-label">
                                              <span className="cs-chevron-btn" aria-hidden="true">
                                                {isSchemaOpen ? (
                                                  <ChevronDown size={12} />
                                                ) : (
                                                  <ChevronRight size={12} />
                                                )}
                                              </span>
                                              <Layers size={13} color="#38bdf8" />
                                              <span className="cs-tree-text" title={schemaName}>
                                                {schemaName}
                                              </span>
                                              <span className="cs-count-badge">
                                                {schemaItems.length}
                                              </span>
                                            </div>
                                          </div>

                                          {isSchemaOpen &&
                                            schemaItems.map((obj) =>
                                              renderObjectRow(
                                                obj,
                                                'level-5',
                                                obj.name.startsWith(`${schemaName}.`)
                                                  ? obj.name.slice(schemaName.length + 1)
                                                  : obj.name
                                              )
                                            )}
                                        </div>
                                      );
                                    });
                                  })()}
                                </div>
                              );
                            })}
                        </div>
                      );
                    })}
                </div>
              );
            })
          )}
        </div>
      </aside>
      <div
        className={`cs-resize-handle ${isResizingSidebar ? 'active' : ''}`}
        data-testid="sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Connections & Explorer sidebar"
        onMouseDown={(e) => {
          e.preventDefault();
          setIsResizingSidebar(true);
        }}
      />

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="cs-context-menu"
          style={{ left: menuPos?.x ?? contextMenu.x, top: menuPos?.y ?? contextMenu.y }}
          data-testid="sidebar-context-menu"
          role="menu"
        >
          {contextMenu.kind === 'connection' && (() => {
            const prof = contextMenu.profile;
            const sess = getSessionForProfile(prof.id);
            const env = toWorkspaceEnv(prof.environment);
            return (
              <>
                <div className="cs-context-menu-header">
                  <Plug size={13} /> {prof.name}
                </div>
                {sess ? (
                  <button
                    type="button"
                    className="cs-context-menu-item"
                    onClick={async () => {
                      setContextMenu(null);
                      guardedDisconnect(sess.sessionId, () =>
                        setExpandedProfiles((prev) => {
                          const next = new Set(prev);
                          next.delete(prof.id);
                          return next;
                        })
                      );
                    }}
                  >
                    <Unplug size={14} /> Disconnect
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cs-context-menu-item"
                    onClick={async () => {
                      setContextMenu(null);
                      await connectAndExpandProfile(prof);
                    }}
                  >
                    <Plug size={14} /> Connect
                  </button>
                )}
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onEditConnection(prof);
                  }}
                >
                  <Pencil size={14} /> Edit Connection...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-conn-duplicate"
                  onClick={() => {
                    setContextMenu(null);
                    onEditConnection(copyOfProfile(prof, profiles));
                  }}
                >
                  <Copy size={14} /> Duplicate Connection...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={async () => {
                    setContextMenu(null);
                    let sid = sess?.sessionId;
                    if (!sid) {
                      try {
                        if (await askForSecrets?.(prof)) return;
                        const res = await connect(prof.id);
                        sid = res.sessionId;
                        setCurrentSessionId(sid);
                      } catch (err: any) {
                        setErrorMsg(err?.message || `Failed to connect to ${prof.name}`);
                        return;
                      }
                    }
                    onCreateDatabase(sid, prof.dialect, prof.name, env);
                  }}
                >
                  <Plus size={14} /> New Database...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    handleOpenQueryTab(sess?.sessionId, prof, prof.database);
                  }}
                >
                  <FileCode2 size={14} /> New Query
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('data-transfer', {
                      sessionId: sess?.sessionId,
                      dialect: prof.dialect,
                    });
                  }}
                >
                  <ArrowLeftRight size={14} /> Transfer Data...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('admin-tools', {
                      sessionId: sess?.sessionId,
                      dialect: prof.dialect,
                    });
                  }}
                >
                  <Shield size={14} /> Administration...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item danger"
                  onClick={() => {
                    setContextMenu(null);
                    setProfileToDelete(prof);
                  }}
                >
                  <Trash2 size={14} /> Delete Connection
                </button>
              </>
            );
          })()}

          {contextMenu.kind === 'database' && (() => {
            const { profile, sessionId, dbName } = contextMenu;
            const env = toWorkspaceEnv(profile.environment);
            const dbTables = (objectsByDbKey[`${profile.id}::${dbName}`] || [])
              .filter((o) => o.kind === 'table' || o.kind === 'collection')
              .map((o) => o.name);
            // a dump holds views too; a transfer copies tables only
            const dumpObjects = [
              ...dbTables,
              ...(objectsByDbKey[`${profile.id}::${dbName}`] || []).filter((o) => o.kind === 'view').map((o) => o.name),
            ];
            return (
              <>
                <div className="cs-context-menu-header">
                  <Database size={13} /> {dbName}
                </div>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-open"
                  onClick={async () => {
                    setContextMenu(null);
                    await expandDatabase(profile, sessionId, dbName, true);
                  }}
                >
                  <RefreshCw size={14} /> Refresh Objects
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-new-query"
                  onClick={() => {
                    setContextMenu(null);
                    handleOpenQueryTab(sessionId, profile, dbName, undefined, `Query @ ${dbName}`);
                  }}
                >
                  <FileCode2 size={14} /> New Query in &quot;{dbName}&quot;
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-new-table"
                  onClick={() => {
                    setContextMenu(null);
                    handleOpenNewTableDesigner(sessionId, profile, dbName);
                  }}
                >
                  <Plus size={14} /> New Table in &quot;{dbName}&quot;...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-data-transfer"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('data-transfer', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      tables: dbTables,
                    });
                  }}
                >
                  <ArrowLeftRight size={14} /> Transfer Data...
                </button>
                <div
                  onMouseEnter={(e) => openDumpSubmenu(e.currentTarget)}
                  onMouseLeave={() => setDumpSubmenu(null)}
                >
                  <button
                    type="button"
                    className="cs-context-menu-item"
                    data-testid="ctx-db-dump"
                    aria-haspopup="menu"
                    aria-expanded={dumpSubmenu !== null}
                    onClick={(e) => openDumpSubmenu(e.currentTarget)}
                  >
                    <Upload size={14} /> Export SQL File
                    <ChevronRight size={14} style={{ marginLeft: 'auto' }} />
                  </button>
                  {dumpSubmenu && (
                    <div
                      className="cs-context-menu cs-context-submenu"
                      style={{ left: dumpSubmenu.left, top: dumpSubmenu.top }}
                      role="menu"
                      data-testid="ctx-db-dump-submenu"
                    >
                      <button
                        type="button"
                        className="cs-context-menu-item"
                        role="menuitem"
                        data-testid="ctx-db-dump-full"
                        onClick={() => {
                          setContextMenu(null);
                          onOpenGlobalModal('dump-sql', {
                            sessionId,
                            database: dbName,
                            dialect: profile.dialect,
                            tables: dumpObjects,
                            dumpMode: 'structure_and_data',
                          });
                        }}
                      >
                        Structure + Data...
                      </button>
                      <button
                        type="button"
                        className="cs-context-menu-item"
                        role="menuitem"
                        data-testid="ctx-db-dump-struct"
                        onClick={() => {
                          setContextMenu(null);
                          onOpenGlobalModal('dump-sql', {
                            sessionId,
                            database: dbName,
                            dialect: profile.dialect,
                            tables: dumpObjects,
                            dumpMode: 'structure_only',
                          });
                        }}
                      >
                        Structure Only...
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-exec-sql"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('exec-sql', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                    });
                  }}
                >
                  <Play size={14} /> Execute SQL File...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-import"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('import-wizard', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                    });
                  }}
                >
                  <Download size={14} /> Import Data...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-export"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('export-wizard', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      tables: dbTables,
                    });
                  }}
                >
                  <Upload size={14} /> Export Data...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-sync"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('sync-er', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      initialTab: 'structure',
                      modalMode: 'sync',
                    });
                  }}
                >
                  <GitCompare size={14} /> Synchronize Structure &amp; Data...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-er"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('sync-er', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      initialTab: 'er',
                      modalMode: 'model',
                    });
                  }}
                >
                  <Network size={14} /> ER Diagram &amp; Data Dictionary...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-find"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('admin-tools', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      initialTab: 'find',
                    });
                  }}
                >
                  <Search size={14} /> Find in Database...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-backup"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('admin-tools', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      initialTab: 'backup',
                    });
                  }}
                >
                  <Archive size={14} /> Backup / Restore...
                </button>
                {profile.dialect !== 'mongodb' && (
                  <button
                    type="button"
                    className="cs-context-menu-item"
                    data-testid="ctx-db-cleanup-backups"
                    onClick={() => {
                      setContextMenu(null);
                      setBackupCleanup({ sessionId, profile, dbName });
                    }}
                  >
                    <Eraser size={14} /> Clean up Backups...
                  </button>
                )}
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-db-objects"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('server-objects', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                    });
                  }}
                >
                  <Layers size={14} /> Views, Routines &amp; Triggers...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item danger"
                  data-testid="ctx-db-drop"
                  onClick={() => {
                    setContextMenu(null);
                    onDropDatabase(
                      sessionId,
                      dbName,
                      profile.id,
                      profile.name,
                      profile.dialect,
                      env
                    );
                  }}
                >
                  <Trash2 size={14} /> Delete Database &quot;{dbName}&quot;...
                </button>
              </>
            );
          })()}

          {contextMenu.kind === 'object' && (() => {
            const { profile, sessionId, dbName, objectName, objectSchema, objectKind } = contextMenu;
            const env = toWorkspaceEnv(profile.environment);
            const header = (
              <div className="cs-context-menu-header">
                <Table2 size={13} /> {dbName}.{objectName}
              </div>
            );
            const editItem = (
              <button
                type="button"
                className="cs-context-menu-item"
                data-testid="ctx-obj-edit-definition"
                onClick={() => {
                  setContextMenu(null);
                  editDefinition(sessionId, profile, dbName, objectName, objectKind);
                }}
              >
                <Code2 size={14} /> Edit Definition
              </button>
            );
            if (objectKind === 'routine' || objectKind === 'trigger') {
              return (
                <>
                  {header}
                  {editItem}
                </>
              );
            }
            return (
              <>
                {header}
                {objectKind === 'view' && editItem}
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-open"
                  onClick={() => {
                    setContextMenu(null);
                    openTableObject(sessionId, profile, dbName, objectName, objectKind);
                  }}
                >
                  <Table2 size={14} /> Open Table
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-design"
                  onClick={() => {
                    setContextMenu(null);
                    openTab({
                      id: `designer_${sessionId}_${dbName}_${objectName}`,
                      title: `Design: ${objectName}`,
                      type: 'designer',
                      profileId: profile.id,
                      sessionId,
                      connectionId: sessionId,
                      connectionName: profile.name,
                      database: dbName,
                      environment: env,
                      data: {
                        table: objectName,
                        tableName: objectName,
                        database: dbName,
                        dialect: profile.dialect,
                        sessionId,
                      },
                    });
                  }}
                >
                  <Pencil size={14} /> Design Table
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-query"
                  onClick={() => {
                    setContextMenu(null);
                    handleOpenQueryTab(
                      sessionId,
                      profile,
                      dbName,
                      profile.dialect === 'mongodb'
                        ? JSON.stringify({ find: objectName, limit: 100 })
                        : `SELECT * FROM ${objectName} LIMIT 100;`,
                      `Query @ ${dbName}`
                    );
                  }}
                >
                  <FileCode2 size={14} /> New Query (
                  {profile.dialect === 'mongodb' ? `find ${objectName}` : `SELECT * FROM ${objectName}`})
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-transfer"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('data-transfer', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      tables: [objectName],
                    });
                  }}
                >
                  <ArrowLeftRight size={14} /> Transfer Data...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-dump"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('dump-sql', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      tables: [objectName],
                      dumpMode: 'structure_and_data',
                    });
                  }}
                >
                  <Upload size={14} /> Export SQL File...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('import-wizard', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      table: objectName,
                      tables: [objectName],
                    });
                  }}
                >
                  <Download size={14} /> Import into &quot;{objectName}&quot;...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenGlobalModal('export-wizard', {
                      sessionId,
                      database: dbName,
                      dialect: profile.dialect,
                      table: objectName,
                      tables: [objectName],
                    });
                  }}
                >
                  <Upload size={14} /> Export &quot;{objectName}&quot;...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onDuplicateTable(sessionId, dbName, objectName, profile.dialect);
                  }}
                >
                  <Copy size={14} /> Duplicate Table...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  onClick={() => {
                    setContextMenu(null);
                    onMaintainTable(sessionId, dbName, objectName, profile.dialect);
                  }}
                >
                  <Wrench size={14} /> Maintain Table...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item danger"
                  onClick={() => {
                    setContextMenu(null);
                    onTruncateTable(sessionId, dbName, objectName, profile.dialect, env);
                  }}
                >
                  <Eraser size={14} /> Empty Table (Truncate)...
                </button>
                <div className="cs-context-menu-sep" />
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-refresh"
                  onClick={() => {
                    setContextMenu(null);
                    void fetchObjectsForDatabase(sessionId, profile, dbName);
                  }}
                >
                  <RefreshCw size={14} /> Refresh
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item"
                  data-testid="ctx-tbl-rename"
                  onClick={() => {
                    setContextMenu(null);
                    setRenameNewName(bareObjectName(profile.dialect, objectName, objectSchema));
                    setRenameTarget({ sessionId, profile, dbName, objectName, objectSchema, objectKind });
                  }}
                >
                  <Pencil size={14} /> Rename...
                </button>
                <button
                  type="button"
                  className="cs-context-menu-item danger"
                  data-testid="ctx-tbl-delete"
                  onClick={() => {
                    setContextMenu(null);
                    setDeleteTarget({ sessionId, profile, dbName, objectName, objectSchema, objectKind });
                  }}
                >
                  <Trash2 size={14} /> Delete Table...
                </button>
              </>
            );
          })()}
        </div>
      )}

      {renameTarget && (
        <div className="cs-modal-backdrop" data-testid="rename-object-dialog" role="dialog" aria-modal="true">
          <div className="cs-modal-dialog" style={{ maxWidth: 400 }}>
            <h4 style={{ margin: '0 0 8px' }}>Rename {renameTarget.objectKind === 'view' ? 'View' : 'Table'}</h4>
            <p style={{ margin: '0 0 10px', fontSize: 13 }}>
              Enter a new name for <strong>{renameTarget.objectName}</strong>:
            </p>
            <input
              type="text"
              className="cs-filter-input"
              style={{ width: '100%', marginBottom: 12, padding: '6px 10px' }}
              data-testid="input-rename-object"
              value={renameNewName}
              onChange={(e) => setRenameNewName(e.target.value)}
              disabled={objectOpBusy}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="cs-mini-btn"
                disabled={objectOpBusy}
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cs-mini-btn primary"
                data-testid="btn-confirm-rename-object"
                disabled={
                  objectOpBusy ||
                  !renameNewName.trim() ||
                  renameNewName.trim() ===
                    bareObjectName(renameTarget.profile.dialect, renameTarget.objectName, renameTarget.objectSchema)
                }
                onClick={async () => {
                  const nextName = renameNewName.trim();
                  if (!nextName || !window.unwalldbApi?.query?.execute) return;
                  setObjectOpBusy(true);
                  try {
                    const { dialect } = renameTarget.profile;
                    const from = quoteObjectName(dialect, renameTarget.objectName, renameTarget.objectSchema);
                    // the new name takes no schema: the object stays where it is
                    const to = quoteObjectName(dialect, nextName);
                    const sql =
                      dialect === 'mysql' ? `RENAME TABLE ${from} TO ${to};` : `ALTER TABLE ${from} RENAME TO ${to};`;
                    const res = await window.unwalldbApi.query.execute({
                      sessionId: renameTarget.sessionId,
                      database: renameTarget.dbName,
                      sql,
                    });
                    if (!res.success) {
                      setErrorMsg(res.error || res.results?.[0]?.error || 'Rename failed');
                    } else {
                      const { objectName, objectSchema } = renameTarget;
                      const bare = bareObjectName(dialect, objectName, objectSchema);
                      const renamed = objectName.slice(0, objectName.length - bare.length) + nextName;
                      renameTableTabs(renameTarget.sessionId, renameTarget.dbName, objectName, renamed);
                      await fetchObjectsForDatabase(renameTarget.sessionId, renameTarget.profile, renameTarget.dbName);
                    }
                    setRenameTarget(null);
                  } catch (err: any) {
                    setErrorMsg(err?.message || 'Rename failed');
                  } finally {
                    setObjectOpBusy(false);
                  }
                }}
              >
                {objectOpBusy ? 'Renaming...' : 'Rename'}
              </button>
            </div>
          </div>
        </div>
      )}

      {disconnectDialog}

      {profileToDelete && (
        <ConfirmDialog
          title="Delete Connection"
          confirmLabel="Delete Connection"
          onCancel={() => setProfileToDelete(null)}
          onConfirm={() => {
            const { id, name } = profileToDelete;
            setProfileToDelete(null);
            void deleteProfile(id).catch((err: any) => setErrorMsg(err?.message || `Failed to delete ${name}`));
          }}
        >
          Delete the saved connection <strong>{profileToDelete.name}</strong> (
          {profileToDelete.environment || 'no environment set'}), including its saved password? The databases on the
          server are not touched.
          <DeleteTransactionWarning profileId={profileToDelete.id} />
          {(() => {
            // by profile: tabs left over from an earlier Disconnect have no live session
            const risk = workAtRisk((t) => t.profileId === profileToDelete.id);
            return (
              risk && (
                <p>
                  It has {risk}. Once the connection is deleted, staged table changes can no longer be applied; SQL text
                  can still be saved to a file.
                </p>
              )
            );
          })()}
        </ConfirmDialog>
      )}

      {backupCleanup && (
        <BackupCleanupDialog
          sessionId={backupCleanup.sessionId}
          database={backupCleanup.dbName}
          profile={backupCleanup.profile}
          onClose={() => setBackupCleanup(null)}
          onDropped={() => void fetchObjectsForDatabase(backupCleanup.sessionId, backupCleanup.profile, backupCleanup.dbName)}
        />
      )}

      {deleteTarget && (
        <div className="cs-modal-backdrop" data-testid="delete-object-dialog" role="dialog" aria-modal="true">
          <div className="cs-modal-dialog" style={{ maxWidth: 400 }}>
            <h4 style={{ margin: '0 0 8px' }}>Delete {deleteTarget.objectKind === 'view' ? 'View' : 'Table'}</h4>
            <p style={{ margin: '0 0 12px', fontSize: 13 }}>
              Are you sure you want to permanently drop <strong>{deleteTarget.dbName}.{deleteTarget.objectName}</strong> on{' '}
              <strong>{deleteTarget.profile.name}</strong> ({deleteTarget.profile.environment || 'no environment set'})?
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="cs-mini-btn"
                disabled={objectOpBusy}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cs-mini-btn primary"
                style={{ background: '#d13438', borderColor: '#d13438' }}
                data-testid="btn-confirm-delete-object"
                disabled={objectOpBusy}
                onClick={async () => {
                  if (!window.unwalldbApi?.query?.execute) return;
                  setObjectOpBusy(true);
                  try {
                    const kindKeyword = deleteTarget.objectKind === 'view' ? 'VIEW' : 'TABLE';
                    const { dialect } = deleteTarget.profile;
                    const sql = `DROP ${kindKeyword} ${quoteObjectName(dialect, deleteTarget.objectName, deleteTarget.objectSchema)};`;
                    const res = await window.unwalldbApi.query.execute({
                      sessionId: deleteTarget.sessionId,
                      database: deleteTarget.dbName,
                      sql,
                      // this dialog is the production confirmation
                      confirmedDangerous: true,
                    });
                    if (!res.success) {
                      setErrorMsg(res.error || res.results?.[0]?.error || 'Delete failed');
                    } else {
                      await fetchObjectsForDatabase(deleteTarget.sessionId, deleteTarget.profile, deleteTarget.dbName);
                    }
                    setDeleteTarget(null);
                  } catch (err: any) {
                    setErrorMsg(err?.message || 'Delete failed');
                  } finally {
                    setObjectOpBusy(false);
                  }
                }}
              >
                {objectOpBusy ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  actions,
}) => {
  const [query, setQuery] = useState<string>('');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      wasOpenRef.current = true;
      setQuery('');
      setActiveIndex(0);
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const filteredActions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => {
      const hay = `${a.label} ${a.category} ${a.path || ''} ${a.keywords || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!isOpen) return null;

  return (
    <div className="cp-backdrop" data-testid="command-palette-modal">
      <div className="cp-modal" role="dialog" aria-modal="true" aria-label="Command Palette">
        <div className="cp-input-wrap">
          <input
            type="text"
            className="cp-input"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(filteredActions.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filteredActions.length > 0) {
                e.preventDefault();
                const target = filteredActions[activeIndex] || filteredActions[0];
                if (target && !target.disabled) {
                  target.onSelect();
                  onClose();
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Type a command or jump to Connection > Database > Object..."
            data-testid="command-palette-input"
          />
          <button
            type="button"
            className="cs-icon-btn"
            aria-label="Close command palette"
            onClick={onClose}
            data-testid="cp-close-btn"
          >
            <X size={16} />
          </button>
        </div>
        <div className="cp-list" role="listbox">
          {filteredActions.length === 0 ? (
            <div className="cs-empty-state">No matching commands.</div>
          ) : (
            filteredActions.map((action, idx) => (
              <button
                key={action.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                disabled={action.disabled}
                title={action.disabled ? action.disabledReason : action.path}
                className={`cp-item ${idx === activeIndex ? 'active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  if (action.disabled) return;
                  action.onSelect();
                  onClose();
                }}
              >
                <div className="cp-item-left">
                  <div>
                    <span className="cp-item-cat">[{action.category}]</span>
                    <span>{action.label}</span>
                  </div>
                  {(action.path || (action.disabled && action.disabledReason)) && (
                    <div className="cp-item-path">
                      {action.disabled && action.disabledReason
                        ? action.disabledReason
                        : action.path}
                    </div>
                  )}
                </div>
                {action.shortcut && <span className="cp-item-shortcut">{action.shortcut}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
