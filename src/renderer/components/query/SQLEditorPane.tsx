import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play,
  Square,
  Sparkles,
  ShieldCheck,
  PlayCircle,
  Activity,
  FolderOpen,
  Save,
  History,
  BookmarkPlus,
  Trash2,
  Bot,
} from 'lucide-react';
import type { EnvironmentType, WorkspaceTab } from '../../../shared/types/workspace';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { maskPasswords } from '../../../shared/sql/mask-passwords';
import type { QueryExecutionResponse, QueryExplainResponse } from '../../../shared/types/query';
import { useWorkspace, type WorkspaceContextValue } from '../../contexts/WorkspaceContext';
import { useConnection, type ConnectionContextValue } from '../../contexts/ConnectionContext';
import { readSqlFile } from './sql-file';
import { formatSql } from './sql-formatter';
import { SqlCodeEditor, type SqlCodeEditorHandle } from './SqlCodeEditor';
import { extractStatementAtCursor } from './safety-guardrail';
import { analyzePreflight, type PreflightResult } from './preflight-check';
import { tablesInSql } from '../../../shared/sql/table-refs';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { isKey } from '../common/is-key';
import { tabTransactionsText } from '../common/open-transactions';
import {
  getSqlAutocompleteContext,
  buildSqlSuggestions,
  findTableName,
  referencedTables,
  type SqlSuggestionItem,
} from './sql-autocomplete';
import { QueryResultPane } from './QueryResultPane';
import { AiAssistantPanel, type AiAssistantPanelProps } from '../ai/AiAssistantPanel';
import { AiPreflightModal } from '../ai/AiPreflightModal';
import type { AiExplainNode } from '../../../shared/types/ai';
import './query-editor.css';

export interface SQLEditorPaneProps {
  tab: WorkspaceTab;
  initialSql?: string;
}

interface PendingGuardrailState {
  sql: string;
  result: PreflightResult;
  /** Opened by the Pre-flight button rather than by Run */
  manual: boolean;
  /** Remounts the window for each check */
  key: number;
}

function useOptionalWorkspace(): WorkspaceContextValue | null {
  try {
    return useWorkspace();
  } catch {
    return null;
  }
}

function useOptionalConnection(): ConnectionContextValue | null {
  try {
    return useConnection();
  } catch {
    return null;
  }
}

const toLf = (text: string) => text.replace(/\r\n?/g, '\n');
const AI_ENABLED_KEY = 'unwalldb:ai-enabled';
/** Count a result cut at the row limit by itself; on unless turned off */
const AUTO_COUNT_KEY = 'unwalldb:auto-count';

const HISTORY_KEY = 'unwalldb:query-history';
const SNIPPETS_KEY = 'unwalldb:saved-queries';

/** `masked` entries had a password replaced, so running them again would set it to *** */
const toEnvironment = (tag?: string): EnvironmentType => {
  const raw = (tag || 'dev').toLowerCase();
  if (raw === 'production' || raw === 'prod') return 'prod';
  return raw === 'staging' ? 'staging' : 'dev';
};

type HistoryEntry = { id: string; sql: string; database?: string; ts: number; masked?: boolean };

function withoutPasswords(entry: HistoryEntry): HistoryEntry {
  // Judged by what matched, not by a change: SQL loaded from history already says ***
  const found: string[] = [];
  const sql = maskPasswords(entry.sql, found);
  return found.length === 0 ? entry : { ...entry, sql, masked: true };
}

function readStoredList<T>(key: string): T[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(key) : null;
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** Applies the change to what is stored now: every mounted query tab shares these lists. */
function updateStoredList<T>(key: string, change: (list: T[]) => T[]): T[] {
  const next = change(readStoredList<T>(key));
  try {
    window.localStorage?.setItem(key, JSON.stringify(next));
  } catch {}
  return next;
}

export const SQLEditorPane: React.FC<SQLEditorPaneProps> = ({ tab, initialSql }) => {
  const workspaceCtx = useOptionalWorkspace();
  const connectionCtx = useOptionalConnection();

  const initialText = initialSql ?? (typeof tab.data?.sql === 'string' ? tab.data.sql : '');
  const [sql, setSql] = useState<string>(initialText);

  const activeSessionsList = useMemo(() => {
    if (!connectionCtx?.activeSessions) return [];
    return Array.from(connectionCtx.activeSessions.values());
  }, [connectionCtx?.activeSessions]);

  const [sessionId, setSessionId] = useState<string>(() => {
    return (
      (tab.data?.sessionId as string) ||
      tab.connectionId ||
      connectionCtx?.currentSessionId ||
      activeSessionsList[0]?.sessionId ||
      ''
    );
  });

  const [database, setDatabase] = useState<string>(() => {
    return tab.database || (tab.data?.database as string) || '';
  });

  const [databases, setDatabases] = useState<string[]>([]);
  // What Open or Save last wrote or read; "dirty" means the text differs from it
  const savedSqlRef = useRef(typeof tab.data?.savedSql === 'string' ? tab.data.savedSql : initialText);
  // Read after an await, when the render's own `sql` and `tab` may be old
  const sqlRef = useRef(sql);
  sqlRef.current = sql;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  /** An opened file waiting for "replace the unsaved text?" */
  const [pendingOpen, setPendingOpen] = useState<{ content: string; filePath?: string } | null>(null);
  /** A chosen connection or database waiting for "roll back the open transaction?" */
  const [pendingSwitch, setPendingSwitch] = useState<{ text: string; confirm: () => void } | null>(null);
  const switchTurnRef = useRef(0);
  /** The database this tab's connection was last used on; a run with a blank choice stays on it */
  const connectionDbRef = useRef<string | undefined>(undefined);
  const [rowLimit, setRowLimit] = useState<number>(1000);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [response, setResponse] = useState<QueryExecutionResponse | null>(null);
  // Where the shown result came from; the dropdowns may have moved on since
  const [resultSource, setResultSource] = useState<{
    sessionId: string;
    database?: string;
    dialect: DatabaseDialect;
  } | null>(null);
  const [explainPlan, setExplainPlan] = useState<QueryExplainResponse | null>(null);
  const [explainSource, setExplainSource] = useState<{ sessionId: string; database?: string }>();
  const [pendingGuardrail, setPendingGuardrail] = useState<PendingGuardrailState | null>(null);

  const [resultPaneHeight, setResultPaneHeight] = useState<number>(() => {
    try {
      const saved = typeof window !== 'undefined' ? window.localStorage?.getItem('unwalldb:query-result-height') : null;
      const num = saved ? Number(saved) : 280;
      return Number.isFinite(num) && num >= 200 && num <= 600 ? num : 280;
    } catch {
      return 280;
    }
  });
  const [isResizingResult, setIsResizingResult] = useState<boolean>(false);
  const resizeStartRef = useRef<{ startY: number; startHeight: number } | null>(null);

  // Query History & Saved Snippets state
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState<boolean>(false);
  // AI: remembered for dev/staging; on prod off until turned on in this tab, never remembered
  const [aiSavedOn, setAiSavedOn] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(AI_ENABLED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [aiProdOn, setAiProdOn] = useState<boolean>(false);
  const [autoCount, setAutoCount] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(AUTO_COUNT_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const toggleAutoCount = useCallback(() => {
    setAutoCount((on) => {
      try {
        window.localStorage?.setItem(AUTO_COUNT_KEY, on ? '0' : '1');
      } catch {
        // not remembered
      }
      return !on;
    });
  }, []);
  /** The panel stays mounted once opened, so its feed outlives closing it */
  const [aiPanelMounted, setAiPanelMounted] = useState<boolean>(false);
  const [aiFixRequest, setAiFixRequest] = useState<AiAssistantPanelProps['fixRequest']>(null);
  const [historyDrawerTab, setHistoryDrawerTab] = useState<'history' | 'snippets'>('history');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [newSnippetName, setNewSnippetName] = useState<string>('');
  // Rewritten on mount: entries stored by an older version may hold passwords
  const [queryHistory, setQueryHistory] = useState<HistoryEntry[]>(() =>
    updateStoredList<HistoryEntry>(HISTORY_KEY, (list) => list.map(withoutPasswords))
  );
  const [savedSnippets, setSavedSnippets] = useState<Array<{ id: string; name: string; sql: string; ts: number }>>(
    () => readStoredList(SNIPPETS_KEY)
  );

  // Another query tab may have changed the lists while this one was hidden
  const isActiveTab = workspaceCtx?.activeTabId === tab.id;
  useEffect(() => {
    if (!isActiveTab) return;
    setQueryHistory(readStoredList(HISTORY_KEY));
    setSavedSnippets(readStoredList(SNIPPETS_KEY));
  }, [isActiveTab]);

  // SQL Autocomplete / IntelliSense state
  const [discoveredTables, setDiscoveredTables] = useState<string[]>([]);
  /** listObjects' estimates, for the pre-flight large-table rule; never COUNT(*) */
  const rowEstimatesRef = useRef<Record<string, number | undefined>>({});
  const [discoveredViews, setDiscoveredViews] = useState<string[]>([]);
  // Columns by table or view, or the load of them still running. Replaced, not emptied, when the
  // connection or database changes, so a late answer lands in a map nobody reads.
  const columnsRef = useRef(new Map<string, string[] | Promise<void>>());
  const editorRef = useRef<SqlCodeEditorHandle | null>(null);
  const cancelGuardrailRef = useRef<HTMLButtonElement | null>(null);
  const activeQueryIdRef = useRef<string | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isResizingResult) return;
    const handleMouseMove = (e: MouseEvent) => {
      if (!resizeStartRef.current) return;
      const deltaY = resizeStartRef.current.startY - e.clientY;
      const next = Math.max(200, Math.min(600, resizeStartRef.current.startHeight + deltaY));
      setResultPaneHeight(next);
    };
    const handleMouseUp = () => {
      setIsResizingResult(false);
      resizeStartRef.current = null;
      try {
        window.localStorage?.setItem('unwalldb:query-result-height', String(resultPaneHeight));
      } catch {}
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingResult, resultPaneHeight]);

  // Real totals the user counted for truncated results, kept with the response they belong to
  const [countedTotals, setCountedTotals] = useState<{ response: QueryExecutionResponse | null; totals: Record<number, number> }>({
    response: null,
    totals: {},
  });

  // Keep Status Bar Rows: <shown>/<total> in sync with the results; everything fetched is shown
  useEffect(() => {
    if (!response) return;
    const totals = countedTotals.response === response ? countedTotals.totals : {};
    const fetched = response.results.reduce((acc, r) => acc + r.rows.length, 0);
    workspaceCtx?.updateStatusBar({
      rowCount: fetched,
      totalRowCount: response.results.reduce((acc, r, i) => acc + (totals[i] ?? r.rows.length), 0),
      totalIsLowerBound: response.results.some((r, i) => r.truncated && totals[i] === undefined),
    });
  }, [response, countedTotals]);

  // Auto-select session when sessions connect and none chosen yet
  useEffect(() => {
    if (!sessionId && activeSessionsList.length > 0) {
      setSessionId(connectionCtx?.currentSessionId || activeSessionsList[0].sessionId);
    }
  }, [sessionId, activeSessionsList, connectionCtx?.currentSessionId]);

  // A tab opened without a connection gets the one picked here, so disconnect and reconnect see it
  useEffect(() => {
    if (!sessionId || tab.data?.sessionId || tab.connectionId) return;
    workspaceCtx?.updateTab(tab.id, {
      sessionId,
      connectionId: sessionId,
      data: { ...(tab.data || {}), sessionId },
    });
  }, [sessionId]);

  // Sync sessionId and database when tab metadata changes
  useEffect(() => {
    const nextSess =
      (tab.data?.sessionId as string) || tab.connectionId || '';
    if (nextSess && nextSess !== sessionId) {
      setSessionId(nextSess);
    }
  }, [tab.data?.sessionId, tab.connectionId]);

  useEffect(() => {
    const nextDb = tab.database || (tab.data?.database as string) || '';
    if (nextDb && nextDb !== database) {
      setDatabase(nextDb);
    }
  }, [tab.database, tab.data?.database]);

  // The tab has its own server connection: give it up when the tab closes or picks another one.
  // A tab switch only hides the pane, so it keeps the connection.
  useEffect(() => {
    if (!sessionId) return;
    return () => {
      connectionDbRef.current = undefined;
      window.unwalldbApi?.query?.releaseEditor?.(sessionId, tab.id)?.catch(() => {});
    };
  }, [sessionId, tab.id]);

  // Load database catalog for the selected session
  useEffect(() => {
    let cancelled = false;
    if (!sessionId || !window.unwalldbApi?.connection?.listDatabases) {
      return;
    }

    window.unwalldbApi.connection
      .listDatabases(sessionId)
      .then((dbs) => {
        if (!cancelled && isMountedRef.current && Array.isArray(dbs)) {
          setDatabases(dbs);
        }
      })
      .catch(() => {
        // Leave existing catalog options intact on failure
      });

    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  // Resolve active session & profile metadata
  const activeSession = useMemo(
    () => activeSessionsList.find((s) => s.sessionId === sessionId),
    [activeSessionsList, sessionId]
  );

  const activeProfile = useMemo(() => {
    if (!connectionCtx?.profiles) return undefined;
    if (activeSession) {
      return connectionCtx.profiles.find((p) => p.id === activeSession.profileId);
    }
    return connectionCtx.profiles.find((p) => p.id === sessionId || p.id === tab.connectionId);
  }, [connectionCtx?.profiles, activeSession, sessionId, tab.connectionId]);

  const activeDialect: DatabaseDialect = useMemo(() => {
    return (
      activeSession?.serverInfo?.dialect ||
      activeProfile?.dialect ||
      (tab.data?.dialect as DatabaseDialect) ||
      'sqlite'
    );
  }, [activeSession, activeProfile, tab.data?.dialect]);

  const effectiveEnvironment = toEnvironment(activeProfile?.environment || tab.environment);
  const aiEnabled = effectiveEnvironment === 'prod' ? aiProdOn : aiSavedOn;
  const aiPanelVisible = aiEnabled && !historyDrawerOpen;

  // another connection starts with AI off on prod
  useEffect(() => {
    setAiProdOn(false);
  }, [sessionId]);

  useEffect(() => {
    if (aiPanelVisible) setAiPanelMounted(true);
  }, [aiPanelVisible]);

  const setAiEnabled = useCallback(
    (on: boolean) => {
      if (effectiveEnvironment === 'prod') {
        setAiProdOn(on);
      } else {
        setAiSavedOn(on);
        try {
          window.localStorage?.setItem(AI_ENABLED_KEY, on ? '1' : '0');
        } catch {
          // not remembered
        }
      }
      if (on) setHistoryDrawerOpen(false);
    },
    [effectiveEnvironment]
  );

  const sessionOptions = useMemo(() => {
    const list = activeSessionsList.map((sess) => {
      const profile = connectionCtx?.profiles.find((p) => p.id === sess.profileId);
      return {
        value: sess.sessionId,
        label: `${profile?.name || sess.sessionId} (${sess.serverInfo?.dialect || 'db'})`,
      };
    });
    if (sessionId && !list.some((item) => item.value === sessionId)) {
      list.unshift({ value: sessionId, label: tab.connectionName || sessionId });
    }
    return list;
  }, [activeSessionsList, connectionCtx?.profiles, sessionId, tab.connectionName]);

  const databaseOptions = useMemo(() => {
    const set = new Set<string>(databases);
    if (database) {
      set.add(database);
    }
    return Array.from(set);
  }, [databases, database]);

  // Writing the text to the tab redraws every tab, so plain typing writes it after a pause.
  // Reads what is current when it runs: a save or a database change may have happened meanwhile.
  const writeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writeTextRef = useRef(() => {});
  writeTextRef.current = () => {
    clearTimeout(writeTimerRef.current);
    writeTimerRef.current = undefined;
    workspaceCtx?.updateTab(tab.id, {
      isDirty: sqlRef.current !== savedSqlRef.current,
      data: { ...(tabRef.current.data || {}), sql: sqlRef.current, savedSql: savedSqlRef.current, sessionId, database },
    });
  };
  // "Reload this tab" rebuilds the editor from what the tab holds
  useEffect(
    () => () => {
      if (writeTimerRef.current !== undefined) writeTextRef.current();
    },
    []
  );

  const handleSqlChange = useCallback((nextSql: string) => {
    sqlRef.current = nextSql;
    setSql(nextSql);
    setPendingGuardrail(null);
    clearTimeout(writeTimerRef.current);
    // the dirty mark and the close prompt cannot wait
    if ((nextSql !== savedSqlRef.current) !== Boolean(tabRef.current.isDirty)) writeTextRef.current();
    else writeTimerRef.current = setTimeout(() => writeTextRef.current(), 300);
  }, []);

  /** Asks before `change` gives up this tab's connection with a transaction open on it */
  const guardedSwitch = async (what: string, change: () => void, confirm = change) => {
    const turn = ++switchTurnRef.current;
    const text = await tabTransactionsText([sessionId], [tabRef.current], `Switching the ${what}`);
    // another choice was made meanwhile, or the tab is closed
    if (turn !== switchTurnRef.current || !isMountedRef.current) return;
    if (text) setPendingSwitch({ text, confirm });
    else change();
  };

  /** The tab, its title and its environment follow the connection, in that connection's default database */
  const switchSession = (nextSession: string) => {
    const session = activeSessionsList.find((s) => s.sessionId === nextSession);
    const profile = connectionCtx?.profiles.find((p) => p.id === session?.profileId);
    const nextDb = (profile?.dialect !== 'sqlite' && profile?.database) || '';
    setSessionId(nextSession);
    setDatabase(nextDb);
    setDatabases([]);
    if (!profile) return;
    const dialect = session?.serverInfo?.dialect || profile.dialect;
    const environment = toEnvironment(profile.environment);
    workspaceCtx?.updateTab(tab.id, {
      sessionId: nextSession,
      connectionId: nextSession,
      profileId: profile.id,
      connectionName: profile.name,
      environment,
      database: nextDb || undefined,
      title: `Query @ ${nextDb || profile.name}`,
      data: { ...(tabRef.current.data || {}), sessionId: nextSession, database: nextDb, dialect },
    });
    workspaceCtx?.updateStatusBar({ connectionName: profile.name, environment, dialect });
  };

  const handleSessionChange = (nextSession: string) => {
    if (!nextSession) return;
    const change = () => switchSession(nextSession);
    // only these give a tab a connection of its own
    if (activeDialect === 'mysql' || activeDialect === 'postgres') void guardedSwitch('connection', change);
    else change();
  };

  const handleDatabaseChange = (nextDb: string) => {
    const change = () => {
      setDatabase(nextDb);
      workspaceCtx?.updateTab(tab.id, {
        database: nextDb || undefined,
        title: nextDb ? `Query @ ${nextDb}` : tabRef.current.title,
        data: { ...(tabRef.current.data || {}), database: nextDb },
      });
    };
    // PostgreSQL needs a new connection for another database; a blank choice keeps the one it has
    if (activeDialect !== 'postgres' || !nextDb || nextDb === connectionDbRef.current) {
      switchTurnRef.current++;
      return change();
    }
    void guardedSwitch('database', change, () => {
      // now, not at the next run: until then the transaction would keep its locks
      connectionDbRef.current = undefined;
      window.unwalldbApi?.query?.releaseEditor?.(sessionId, tab.id)?.catch(() => {});
      change();
    });
  };

  // Discover tables & views for SQL Autocomplete
  useEffect(() => {
    let cancelled = false;
    // Never offer the previous database's objects while the new ones load
    setDiscoveredTables([]);
    setDiscoveredViews([]);
    rowEstimatesRef.current = {};
    const columns = new Map<string, string[] | Promise<void>>();
    columnsRef.current = columns;
    editorRef.current?.closeCompletion();
    if (!sessionId) return;

    const loadMetadata = async () => {
      let tables: string[] = [];
      let views: string[] = [];
      const estimates: Record<string, number | undefined> = {};

      if (typeof window.unwalldbApi?.table?.listObjects === 'function') {
        try {
          const objs = await window.unwalldbApi.table.listObjects(sessionId, database || '');
          if (Array.isArray(objs)) {
            tables = objs.filter((o) => o.kind === 'table' || o.kind === 'collection').map((o) => o.name);
            views = objs.filter((o) => o.kind === 'view').map((o) => o.name);
            for (const o of objs) if (o.kind === 'table' && typeof o.estimatedRows === 'number') estimates[o.name] = o.estimatedRows;
          }
        } catch {
          // ignore
        }
      }

      if (cancelled || !isMountedRef.current) return;
      setDiscoveredTables(tables);
      setDiscoveredViews(views);
      rowEstimatesRef.current = estimates;

      for (const table of tables.slice(0, 15)) void loadColumns(table);
    };

    void loadMetadata();
    return () => {
      cancelled = true;
    };
  }, [sessionId, database]);

  /** Asks once per name; a failure counts as no columns until the lists are loaded again */
  const loadColumns = (table: string): Promise<void> | undefined => {
    const columns = columnsRef.current;
    const known = columns.get(table);
    if (known) return Array.isArray(known) ? undefined : known;
    if (!sessionId || typeof window.unwalldbApi?.designer?.getTableSchema !== 'function') return;
    const load = (async () => {
      try {
        const schema = await window.unwalldbApi.designer.getTableSchema(sessionId, database || '', table);
        columns.set(table, schema?.columns?.map((c) => c.name) ?? []);
      } catch {
        columns.set(table, []);
      }
    })();
    columns.set(table, load);
    return load;
  };

  const suggest = (statement: string, cursor: number, explicit: boolean) => {
    const context = getSqlAutocompleteContext(statement, cursor, activeDialect);
    const build = (): SqlSuggestionItem[] => {
      const columnsByTable: Record<string, string[]> = {};
      for (const [table, columns] of columnsRef.current) {
        if (Array.isArray(columns)) columnsByTable[table] = columns;
      }
      return buildSqlSuggestions(
        context,
        { tables: discoveredTables, views: discoveredViews, columnsByTable },
        activeDialect,
        explicit
      );
    };
    const loads: Promise<void>[] = [];
    for (const name of referencedTables(context)) {
      const table = findTableName(name, [...discoveredTables, ...discoveredViews]);
      const load = table ? loadColumns(table) : undefined;
      if (load) loads.push(load);
    }
    return loads.length ? Promise.all(loads).then(build) : build();
  };

  const executeSqlNow = useCallback(
    async (targetSql: string, confirmedDangerous = false, isRetry = false) => {
      if (!targetSql.trim() || !window.unwalldbApi?.query?.execute) {
        return;
      }

      const queryId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      activeQueryIdRef.current = queryId;
      setIsRunning(true);
      workspaceCtx?.updateStatusBar({ isQueryRunning: true, statusMessage: 'Executing query...' });

      // Record executed query in local history
      const trimmedSql = targetSql.trim();
      if (!isRetry) {
        const entry = withoutPasswords({
          id: `qh_${Date.now()}`,
          sql: trimmedSql,
          database: database || undefined,
          ts: Date.now(),
        });
        setQueryHistory(
          updateStoredList<HistoryEntry>(HISTORY_KEY, (list) =>
            [entry, ...list.filter((item) => item.sql !== entry.sql)].slice(0, 100)
          )
        );
      }

      try {
        connectionDbRef.current = database || connectionDbRef.current || activeProfile?.database;
        const res = await window.unwalldbApi.query.execute({
          queryId,
          sessionId,
          editorId: tab.id,
          database: database || undefined,
          sql: targetSql,
          defaultRowLimit: rowLimit > 0 ? rowLimit : undefined,
          ...(confirmedDangerous ? { confirmedDangerous: true } : {}),
        });

        if (!isMountedRef.current) {
          workspaceCtx?.updateStatusBar({ statusMessage: 'Ready' });
          return;
        }

        if (res.requiresConfirmation && !confirmedDangerous) {
          const confirmed = window.confirm(
            res.warningMessage || 'This production query may modify or delete data. Proceed anyway?'
          );
          if (confirmed) {
            await executeSqlNow(targetSql, true, true);
          } else {
            workspaceCtx?.updateStatusBar({ statusMessage: 'Query cancelled' });
          }
          return;
        }

        setResponse(res);
        setResultSource({ sessionId, database: database || undefined, dialect: activeDialect });

        workspaceCtx?.updateStatusBar({
          dialect: activeDialect,
          environment: effectiveEnvironment,
          connectionName: activeProfile?.name || tab.connectionName,
          latencyMs: Math.round(res.totalExecutionTimeMs),
          statusMessage: res.cancelled
            ? 'Query cancelled'
            : res.success
              ? `Executed ${new Set(res.results.map((r) => r.statementIndex)).size} statement(s) in ${res.totalExecutionTimeMs.toFixed(1)} ms`
              : `Query error: ${res.error || res.results.find((r) => r.error)?.error || 'Unknown error'}`,
        });
      } catch (err: any) {
        if (!isMountedRef.current) return;
        const msg = err?.message || String(err);
        setResponse({
          queryId,
          success: false,
          totalExecutionTimeMs: 0,
          results: [],
          error: msg,
        });
        workspaceCtx?.updateStatusBar({ statusMessage: `Query error: ${msg}` });
      } finally {
        workspaceCtx?.updateStatusBar({ isQueryRunning: false });
        if (activeQueryIdRef.current === queryId) {
          activeQueryIdRef.current = null;
        }
        if (isMountedRef.current) {
          setIsRunning(false);
        }
      }
    },
    [sessionId, database, rowLimit, workspaceCtx, activeDialect, effectiveEnvironment, activeProfile?.name, activeProfile?.database, tab.connectionName, tab.id]
  );

  const runPreflight = useCallback(
    (targetSql: string) =>
      analyzePreflight(targetSql, {
        dialect: activeDialect,
        environment: effectiveEnvironment,
        database: database || undefined,
        rowEstimates: rowEstimatesRef.current,
      }),
    [activeDialect, effectiveEnvironment, database]
  );

  const attemptExecute = useCallback(
    (targetSql: string) => {
      if (!targetSql.trim() || isRunning) return;
      editorRef.current?.closeCompletion();

      const result = runPreflight(targetSql);
      if (result.shouldPrompt) {
        setPendingGuardrail((prev) => ({ sql: targetSql, result, manual: false, key: (prev?.key ?? 0) + 1 }));
        return;
      }

      void executeSqlNow(targetSql);
    },
    [isRunning, executeSqlNow, runPreflight]
  );

  const resolveTargetSql = useCallback((): string => {
    // the editor's positions are in LF text
    const text = toLf(sqlRef.current);
    const { from, to } = editorRef.current?.getSelection() ?? { from: 0, to: 0 };
    if (from !== to) {
      const selected = text.slice(from, to);
      if (selected.trim()) {
        return selected;
      }
    }
    const stmt = extractStatementAtCursor(text, from, activeDialect);
    return stmt.trim() ? stmt : text;
  }, [activeDialect]);

  const handleRunSelectionOrCursor = useCallback(() => {
    attemptExecute(resolveTargetSql());
  }, [resolveTargetSql, attemptExecute]);

  const runExplain = useCallback(async (targetSql: string) => {
    const queryId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    activeQueryIdRef.current = queryId;
    setIsRunning(true);
    workspaceCtx?.updateStatusBar({ isQueryRunning: true, statusMessage: 'Explaining...' });
    try {
      connectionDbRef.current = database || connectionDbRef.current || activeProfile?.database;
      const res = await window.unwalldbApi.query.explain({
        queryId,
        sessionId,
        editorId: tab.id,
        database: database || undefined,
        sql: targetSql,
      });
      if (!isMountedRef.current) return;
      if (res.cancelled) {
        workspaceCtx?.updateStatusBar({ statusMessage: 'Explain cancelled' });
        return;
      }
      setExplainPlan(res);
      setExplainSource({ sessionId, database: database || undefined });
      workspaceCtx?.updateStatusBar({
        dialect: activeDialect,
        environment: effectiveEnvironment,
        connectionName: activeProfile?.name || tab.connectionName,
        latencyMs: Math.round(res.executionTimeMs),
        statusMessage: res.success
          ? `Explain completed in ${res.executionTimeMs.toFixed(1)} ms`
          : `Explain error: ${res.error || 'Unknown error'}`,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = err?.message || String(err);
      setExplainPlan({
        success: false,
        sql: targetSql,
        dialect: activeDialect,
        nodes: [],
        hasFullTableScan: false,
        warnings: [],
        rawRows: [],
        executionTimeMs: 0,
        error: msg,
      });
      workspaceCtx?.updateStatusBar({ statusMessage: `Explain error: ${msg}` });
    } finally {
      workspaceCtx?.updateStatusBar({ isQueryRunning: false });
      if (activeQueryIdRef.current === queryId) {
        activeQueryIdRef.current = null;
      }
      if (isMountedRef.current) {
        setIsRunning(false);
      }
    }
  }, [
    sessionId,
    database,
    workspaceCtx,
    activeDialect,
    effectiveEnvironment,
    activeProfile?.name,
    activeProfile?.database,
    tab.connectionName,
    tab.id,
  ]);

  const handleExplain = useCallback(() => {
    const targetSql = resolveTargetSql();
    if (!targetSql.trim() || isRunning || !window.unwalldbApi?.query?.explain) {
      return;
    }
    editorRef.current?.closeCompletion();

    void runExplain(targetSql);
  }, [resolveTargetSql, isRunning, runExplain]);

  const replaceWithFile = useCallback(
    (file: { content: string; filePath?: string }) => {
      const { data, statusMessage } = readSqlFile(file);
      const text = data.sql;
      savedSqlRef.current = text;
      // what was typed before is gone with the old text
      clearTimeout(writeTimerRef.current);
      writeTimerRef.current = undefined;
      sqlRef.current = text;
      editorRef.current?.resetDoc(text);
      setSql(text);
      setPendingGuardrail(null);
      workspaceCtx?.updateTab(tab.id, {
        isDirty: false,
        data: { ...(tabRef.current.data || {}), ...data },
      });
      workspaceCtx?.updateStatusBar({ statusMessage });
    },
    [workspaceCtx, tab.id]
  );

  const handleOpenSqlFile = useCallback(async () => {
    if (!window.unwalldbApi?.query?.openSqlFile) return;
    try {
      const res = await window.unwalldbApi.query.openSqlFile();
      if (!isMountedRef.current) return;
      if (res.success && typeof res.content === 'string') {
        const file = { content: res.content, filePath: res.filePath };
        if (tabRef.current.isDirty) setPendingOpen(file);
        else replaceWithFile(file);
      } else if (!res.cancelled && res.error) {
        workspaceCtx?.updateStatusBar({
          statusMessage: `Open file failed: ${res.error}`,
        });
      }
    } catch (err: any) {
      if (!isMountedRef.current) return;
      workspaceCtx?.updateStatusBar({
        statusMessage: `Open file failed: ${err?.message || String(err)}`,
      });
    }
  }, [replaceWithFile, workspaceCtx]);

  /** Writes to the tab's file, or asks for one; false if the text is still not all saved */
  const saveSqlFile = async (saveAs: boolean): Promise<boolean> => {
    if (!window.unwalldbApi?.query?.saveSqlFile) return false;
    const text = sqlRef.current;
    const { data, title } = tabRef.current;
    const filePath = typeof data?.filePath === 'string' ? data.filePath : undefined;
    // a title can hold a connection name, and that can hold what a file name cannot; or it is a file name
    const defaultFileName = filePath ?? `${(title || 'query').replace(/\.sql$/i, '').replace(/[\\/:*?"<>|]/g, '_')}.sql`;
    try {
      const res = await window.unwalldbApi.query.saveSqlFile({
        content: data?.crlf ? text.replace(/\r?\n/g, '\r\n') : text,
        filePath: saveAs ? undefined : filePath,
        defaultFileName,
      });
      if (!res.success || res.cancelled) {
        if (!res.cancelled && res.error) {
          workspaceCtx?.updateStatusBar({ statusMessage: `Save file failed: ${res.error}` });
        }
        return false;
      }
      savedSqlRef.current = text;
      workspaceCtx?.updateTab(tab.id, {
        isDirty: sqlRef.current !== text,
        data: { ...(tabRef.current.data || {}), savedSql: text, filePath: res.filePath },
      });
      workspaceCtx?.updateStatusBar({ statusMessage: `Saved ${res.filePath || defaultFileName}` });
      return sqlRef.current === text;
    } catch (err: any) {
      workspaceCtx?.updateStatusBar({
        statusMessage: `Save file failed: ${err?.message || String(err)}`,
      });
      return false;
    }
  };

  // "Save" in the close prompt writes to the same file as the button
  const saveRef = useRef(saveSqlFile);
  saveRef.current = saveSqlFile;
  const registerTabSaver = workspaceCtx?.registerTabSaver;
  useEffect(() => registerTabSaver?.(tab.id, () => saveRef.current(false)), [registerTabSaver, tab.id]);

  // Ctrl+S anywhere in the window saves the tab in front, when the Save button would
  useEffect(() => {
    if (!isActiveTab) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && isKey(e, 's')) {
        e.preventDefault();
        if (!e.repeat && sqlRef.current.trim()) void saveRef.current(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActiveTab]);

  const handleCancel = useCallback(async () => {
    const qid = activeQueryIdRef.current;
    if (!qid || !window.unwalldbApi?.query?.cancel) return;
    await window.unwalldbApi.query.cancel(qid);
  }, []);

  const handleFormat = useCallback(() => {
    const formatted = formatSql(sql);
    handleSqlChange(formatted);
  }, [sql, handleSqlChange]);

  const getEditorSql = useCallback(() => toLf(sqlRef.current), []);

  /** The last plan, only when it is of this SQL on this tab's connection and database */
  const getExplainNodes = useCallback(
    (targetSql: string): AiExplainNode[] | undefined => {
      if (!explainPlan?.success || explainPlan.sql.trim() !== targetSql.trim()) return undefined;
      if (explainSource?.sessionId !== sessionId || (explainSource?.database || '') !== (database || '')) return undefined;
      return explainPlan.nodes.map((n) => ({
        operation: n.operation,
        ...(n.target !== undefined ? { target: n.target } : {}),
        isFullScan: n.isFullScan,
        ...(n.rows !== undefined ? { rows: n.rows } : {}),
      }));
    },
    [explainPlan, explainSource, sessionId, database]
  );

  /**
   * Puts AI SQL into the editor as one undo step; never runs it. `source` is the SQL the answer
   * is for: it is replaced, or followed, only where it still is, once.
   */
  const applyAiSql = useCallback<AiAssistantPanelProps['onApply']>(
    (kind, aiSql, source) => {
      const text = toLf(sqlRef.current);
      const insert = toLf(aiSql).trim();
      const found = source ? toLf(source).trim() : '';
      const at = found ? text.indexOf(found) : -1;
      const once = at >= 0 && text.indexOf(found, at + 1) < 0;
      let from: number;
      let to: number;
      let piece = insert;
      if (kind === 'replace-all') {
        from = 0;
        to = text.length;
      } else if (kind === 'replace-target') {
        if (!once) {
          workspaceCtx?.updateStatusBar({
            statusMessage: 'The statement has changed in the editor: use Insert Below or Copy instead',
          });
          return;
        }
        from = at;
        to = at + found.length;
        // the statement ran without its semicolon; the answer brings its own
        if (insert.endsWith(';') && text[to] === ';') to += 1;
      } else {
        // insert-at-cursor, or insert-below the statement (the end of the text when it is gone)
        const sel = editorRef.current?.getSelection() ?? { from: text.length, to: text.length };
        let pos = kind === 'insert-below' ? (once ? at + found.length : text.length) : Math.min(sel.to, text.length);
        if (kind === 'insert-below' && text[pos] === ';') pos += 1;
        from = to = pos;
        const head = text.slice(0, pos);
        const lead = !head.trim() ? '' : kind === 'insert-below' ? (head.endsWith('\n') ? '\n' : '\n\n') : head.endsWith('\n') ? '' : '\n';
        piece = `${lead}${insert}${text.slice(pos).trim() ? '\n' : ''}`;
      }
      const next = text.slice(0, from) + piece + text.slice(to);
      handleSqlChange(next);
      const start = from + piece.indexOf(insert);
      // after the editor has the new text
      requestAnimationFrame(() => {
        editorRef.current?.setSelection(start, start + insert.length);
        editorRef.current?.focus();
      });
    },
    [handleSqlChange, workspaceCtx]
  );

  const handleFixWithAi = useCallback(
    (failedSql: string, errorMessage: string) => {
      setAiFixRequest((prev) => ({
        id: (prev?.id ?? 0) + 1,
        sql: failedSql,
        errorMessage,
        sessionId: resultSource?.sessionId ?? sessionId,
        database: resultSource ? resultSource.database : database || undefined,
      }));
      setHistoryDrawerOpen(false);
    },
    [resultSource, sessionId, database]
  );

  /** True = handled here; anything else is the editor's own key */
  const handleKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      if (pendingGuardrail) {
        // A text change dismisses the warning, and Tab would type spaces: it goes to the warning instead
        if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          cancelGuardrailRef.current?.focus();
          return true;
        }
        // the editor would add a line
        return (e.ctrlKey || e.metaKey) && e.key === 'Enter';
      }
      const editor = editorRef.current;
      if (!editor) return false;
      if ((e.ctrlKey || e.metaKey) && e.code === 'Space') {
        editor.openCompletion();
        return true;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        handleRunSelectionOrCursor();
        return true;
      }

      if (e.key === 'F5') {
        attemptExecute(sqlRef.current);
        return true;
      }
      return false;
    },
    [pendingGuardrail, handleRunSelectionOrCursor, attemptExecute]
  );

  const handleConfirmGuardrail = useCallback(() => {
    if (!pendingGuardrail) return;
    const sqlToRun = pendingGuardrail.sql;
    setPendingGuardrail(null);
    void executeSqlNow(sqlToRun, true);
  }, [pendingGuardrail, executeSqlNow]);

  const handleCancelGuardrail = useCallback(() => {
    setPendingGuardrail(null);
  }, []);

  /** The Pre-flight button: checks the selection or the statement at the cursor, whatever the environment */
  const handlePreflightCheck = useCallback(() => {
    const targetSql = resolveTargetSql();
    if (!targetSql.trim()) return;
    editorRef.current?.closeCompletion();
    setPendingGuardrail((prev) => ({ sql: targetSql, result: runPreflight(targetSql), manual: true, key: (prev?.key ?? 0) + 1 }));
  }, [resolveTargetSql, runPreflight]);

  /** At the top of the editor, one undo step, selected so that Ctrl+Enter runs only the backup */
  const handleInsertBackup = useCallback(
    (script: string) => {
      const insert = toLf(script).trim();
      if (!insert) return;
      const text = toLf(sqlRef.current);
      handleSqlChange(text.trim() ? `${insert}\n\n${text}` : insert);
      requestAnimationFrame(() => {
        editorRef.current?.setSelection(0, insert.length);
        editorRef.current?.focus();
      });
      workspaceCtx?.updateStatusBar({ statusMessage: 'Backup inserted: run it on its own first (Ctrl+Enter)' });
    },
    [handleSqlChange, workspaceCtx]
  );

  return (
    <div className="sql-editor-pane" data-testid="sql-editor-pane">
      {/* Toolbar */}
      <div className="sql-editor-toolbar" data-testid="sql-editor-toolbar">
        <div className="sql-toolbar-group">
          <button
            type="button"
            className="sql-btn sql-btn-primary"
            data-testid="sql-run-btn"
            disabled={isRunning || !sql.trim()}
            onClick={() => attemptExecute(sql)}
            title="Run All (F5)"
          >
            <Play size={13} />
            Run All
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-run-selection-btn"
            disabled={isRunning || !sql.trim()}
            onClick={handleRunSelectionOrCursor}
            title="Run Statement / Selection (Ctrl+Enter)"
          >
            <PlayCircle size={13} />
            Run Statement
          </button>

          <button
            type="button"
            className="sql-btn sql-btn-danger"
            data-testid="sql-cancel-btn"
            disabled={!isRunning}
            onClick={handleCancel}
            title="Stop Running Query"
          >
            <Square size={13} />
            Stop
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-explain-btn"
            disabled={isRunning || !sql.trim()}
            onClick={handleExplain}
            title="Explain Query Execution Plan"
          >
            <Activity size={13} />
            Explain
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-preflight-btn"
            disabled={isRunning || !sql.trim()}
            onClick={handlePreflightCheck}
            title="Pre-flight Check: risks and a backup script for the selection or the statement at the cursor"
          >
            <ShieldCheck size={13} />
            Pre-flight
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-format-btn"
            disabled={!sql.trim()}
            onClick={handleFormat}
            title="Format SQL"
          >
            <Sparkles size={13} />
            Format
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-open-file-btn"
            onClick={handleOpenSqlFile}
            title="Open SQL File"
          >
            <FolderOpen size={13} />
            Open SQL File
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-save-file-btn"
            disabled={!sql.trim()}
            onClick={() => void saveSqlFile(false)}
            title="Save SQL File (Ctrl+S)"
          >
            <Save size={13} />
            Save SQL File
          </button>

          <button
            type="button"
            className="sql-btn"
            data-testid="sql-save-as-btn"
            disabled={!sql.trim()}
            onClick={() => void saveSqlFile(true)}
            title="Save to another file"
          >
            Save As
          </button>

          <button
            type="button"
            className={`sql-btn ${historyDrawerOpen ? 'primary' : ''}`}
            data-testid="btn-toggle-history-drawer"
            onClick={() => setHistoryDrawerOpen((v) => !v)}
            title="Query History & Saved Snippets"
          >
            <History size={13} />
            History / Snippets
          </button>
        </div>

        <div className="sql-toolbar-group">
          <select
            className="sql-select"
            data-testid="query-row-limit-select"
            aria-label="Row Limit"
            value={rowLimit}
            disabled={isRunning}
            onChange={(e) => setRowLimit(Number(e.target.value))}
          >
            <option value={100}>100 rows</option>
            <option value={1000}>1,000 rows</option>
            <option value={5000}>5,000 rows</option>
            <option value={10000}>10,000 rows</option>
            <option value={50000}>50,000 rows</option>
            <option value={0}>No Limit</option>
          </select>

          <select
            className="sql-select"
            data-testid="sql-session-select"
            aria-label="Active Connection Session"
            value={sessionId}
            onChange={(e) => handleSessionChange(e.target.value)}
          >
            <option value="">-- Select Connection --</option>
            {sessionOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            className="sql-select"
            data-testid="sql-database-select"
            aria-label="Target Database"
            value={database}
            onChange={(e) => handleDatabaseChange(e.target.value)}
          >
            <option value="">-- Select Database --</option>
            {databaseOptions.map((dbName) => (
              <option key={dbName} value={dbName}>
                {dbName}
              </option>
            ))}
          </select>

          {(activeProfile || tab.environment) && (
            <span className={`sql-env-pill ${effectiveEnvironment}`} data-testid="sql-env-pill">
              {effectiveEnvironment.toUpperCase()}
            </span>
          )}

          <button
            type="button"
            className={`sql-btn sql-ai-toggle ${aiEnabled ? 'on' : ''}`}
            data-testid="sql-ai-toggle"
            aria-pressed={aiEnabled}
            onClick={() => setAiEnabled(!aiPanelVisible || !aiEnabled)}
            title={
              effectiveEnvironment === 'prod'
                ? 'AI Assistant: off by default on production, for this tab only'
                : 'AI Assistant'
            }
          >
            <Bot size={13} />
            AI
          </button>

          {/* the connection and database are the two selects above: no second "Target" row */}
          <button
            type="button"
            className="sql-btn"
            data-testid="sql-autocomplete-trigger-btn"
            onClick={() => {
              editorRef.current?.focus();
              editorRef.current?.openCompletion();
            }}
            title="Trigger SQL Autocomplete (Ctrl+Space)"
          >
            Autocomplete ({discoveredTables.length} tables)
          </button>
          <button
            type="button"
            className={`sql-btn sql-ai-toggle ${autoCount ? 'on' : ''}`}
            data-testid="sql-auto-count-toggle"
            aria-pressed={autoCount}
            onClick={toggleAutoCount}
            title={
              autoCount
                ? 'Auto rows is on: a result cut at the row limit is counted with COUNT(*) right away'
                : 'Auto rows is off: use Count all rows on a result cut at the row limit'
            }
          >
            Auto rows
          </button>
        </div>
      </div>

      <div className="sql-editor-main">
      <div className="sql-editor-column">
      <div className="sql-editor-body">
        <SqlCodeEditor
          ref={editorRef}
          value={sql}
          dialect={activeDialect}
          placeholder="Write SQL query here... (Ctrl+Enter to run selection/statement, F5 to run all, Ctrl+Space for IntelliSense)"
          autoFocus
          onChange={handleSqlChange}
          onKeyDown={handleKeyDown}
          suggest={suggest}
        />

        {historyDrawerOpen && (
          <div className="sql-autocomplete-popup" data-testid="query-history-drawer" style={{ flex: '0 0 340px', width: 340 }}>
            <div className="sql-autocomplete-header">
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`sql-btn ${historyDrawerTab === 'history' ? 'primary' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                  onClick={() => setHistoryDrawerTab('history')}
                  data-testid="tab-query-history"
                >
                  History ({queryHistory.length})
                </button>
                <button
                  type="button"
                  className={`sql-btn ${historyDrawerTab === 'snippets' ? 'primary' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 11.5 }}
                  onClick={() => setHistoryDrawerTab('snippets')}
                  data-testid="tab-saved-snippets"
                >
                  Saved ({savedSnippets.length})
                </button>
              </div>
              <button
                type="button"
                className="sql-btn"
                onClick={() => setHistoryDrawerOpen(false)}
                style={{ padding: '1px 6px', fontSize: 12, lineHeight: 1.2 }}
              >
                &times;
              </button>
            </div>

            <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--fluent-divider, #333333)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                type="text"
                className="sql-select"
                style={{ width: '100%' }}
                placeholder="Search SQL..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                data-testid="input-history-search"
              />
              {historyDrawerTab === 'snippets' && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    type="text"
                    className="sql-select"
                    style={{ flex: 1 }}
                    placeholder="Snippet name..."
                    value={newSnippetName}
                    onChange={(e) => setNewSnippetName(e.target.value)}
                    data-testid="input-snippet-name"
                  />
                  <button
                    type="button"
                    className="sql-btn primary"
                    style={{ padding: '3px 8px' }}
                    disabled={!sql.trim() || !newSnippetName.trim()}
                    data-testid="btn-save-snippet"
                    onClick={() => {
                      const entry = {
                        id: `snp_${Date.now()}`,
                        name: newSnippetName.trim(),
                        sql: sql.trim(),
                        ts: Date.now(),
                      };
                      setSavedSnippets(
                        updateStoredList<(typeof savedSnippets)[number]>(SNIPPETS_KEY, (list) => [entry, ...list])
                      );
                      setNewSnippetName('');
                    }}
                  >
                    <BookmarkPlus size={12} /> Save
                  </button>
                </div>
              )}
            </div>

            <div className="sql-autocomplete-list" style={{ padding: 6, gap: 6 }}>
              {historyDrawerTab === 'history' ? (
                queryHistory
                  .filter((h) => !historySearch.trim() || h.sql.toLowerCase().includes(historySearch.trim().toLowerCase()))
                  .map((h) => (
                    <div
                      key={h.id}
                      style={{
                        padding: 6,
                        borderRadius: 4,
                        border: '1px solid var(--fluent-divider, #333333)',
                        background: 'var(--fluent-bg-canvas, #1e1e1e)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--fluent-text-secondary, #999)' }}>
                        {h.database ? `${h.database} · ` : ''}
                        {new Date(h.ts).toLocaleTimeString()}
                      </div>
                      <pre style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 60, overflow: 'hidden' }}>
                        {h.sql}
                      </pre>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="sql-btn"
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          onClick={() => {
                            handleSqlChange(h.sql);
                            if (h.masked) {
                              workspaceCtx?.updateStatusBar({
                                statusMessage: 'The password was not kept in history. Type the password again in place of ***.',
                              });
                            }
                          }}
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          className="sql-btn primary"
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          disabled={isRunning || h.masked}
                          title={h.masked ? 'The password was not kept in history. Load this and type the password again.' : undefined}
                          onClick={() => {
                            handleSqlChange(h.sql);
                            attemptExecute(h.sql);
                          }}
                        >
                          Run
                        </button>
                      </div>
                    </div>
                  ))
              ) : (
                savedSnippets
                  .filter(
                    (s) =>
                      !historySearch.trim() ||
                      s.name.toLowerCase().includes(historySearch.trim().toLowerCase()) ||
                      s.sql.toLowerCase().includes(historySearch.trim().toLowerCase())
                  )
                  .map((s) => (
                    <div
                      key={s.id}
                      style={{
                        padding: 6,
                        borderRadius: 4,
                        border: '1px solid var(--fluent-divider, #333333)',
                        background: 'var(--fluent-bg-canvas, #1e1e1e)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12 }}>{s.name}</strong>
                        <button
                          type="button"
                          className="sql-btn"
                          style={{ padding: '1px 5px' }}
                          title="Delete snippet"
                          onClick={() => {
                            setSavedSnippets(
                              updateStoredList<(typeof savedSnippets)[number]>(SNIPPETS_KEY, (list) =>
                                list.filter((item) => item.id !== s.id)
                              )
                            );
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                      <pre style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 60, overflow: 'hidden' }}>
                        {s.sql}
                      </pre>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="sql-btn"
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          onClick={() => handleSqlChange(s.sql)}
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          className="sql-btn primary"
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          disabled={isRunning}
                          onClick={() => {
                            handleSqlChange(s.sql);
                            attemptExecute(s.sql);
                          }}
                        >
                          Run
                        </button>
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Resizable Divider */}
      <div
        className={`cs-resize-handle-horizontal ${isResizingResult ? 'active' : ''}`}
        data-testid="query-result-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize Query Result Panel"
        onMouseDown={(e) => {
          e.preventDefault();
          resizeStartRef.current = { startY: e.clientY, startHeight: resultPaneHeight };
          setIsResizingResult(true);
        }}
      />

      {/* Virtualized Query Result & Export Pane */}
      <div
        className="query-result-resizable"
        style={{ height: `${resultPaneHeight}px` }}
        data-testid="query-result-container"
      >
        <QueryResultPane
          response={response}
          explainPlan={explainPlan}
          explainSource={explainSource}
          isRunning={isRunning}
          dialect={resultSource?.dialect ?? activeDialect}
          // the file and table an export is named after: "Query @ accesslevel" -> "accesslevel", "report.sql" -> "report"
          tableName={tab.title.replace(/^Query @ /, '').replace(/\.sql$/i, '')}
          sessionId={resultSource?.sessionId}
          editorId={tab.id}
          database={resultSource?.database}
          onStatusMessage={(msg) => workspaceCtx?.updateStatusBar({ statusMessage: msg })}
          onFixWithAi={aiEnabled && (resultSource?.dialect ?? activeDialect) !== 'mongodb' ? handleFixWithAi : undefined}
          autoCount={autoCount}
          onRowsCounted={(index, total) =>
            setCountedTotals((prev) => ({
              response,
              totals: { ...(prev.response === response ? prev.totals : {}), [index]: total },
            }))
          }
        />
      </div>
      </div>

      {aiPanelMounted && (
        <AiAssistantPanel
          hidden={!aiPanelVisible}
          sessionId={sessionId}
          database={database || undefined}
          dialect={activeDialect}
          environment={effectiveEnvironment}
          tables={discoveredTables}
          getEditorSql={getEditorSql}
          getTargetSql={resolveTargetSql}
          getExplainNodes={getExplainNodes}
          onApply={applyAiSql}
          onOpenSettings={() => window.dispatchEvent(new CustomEvent('unwalldb:open-ai-settings'))}
          onClose={() => setAiEnabled(false)}
          fixRequest={aiFixRequest}
        />
      )}
      </div>

      {pendingOpen && (
        <ConfirmDialog
          title="Unsaved changes"
          confirmLabel="Replace"
          onConfirm={() => {
            setPendingOpen(null);
            replaceWithFile(pendingOpen);
          }}
          onCancel={() => setPendingOpen(null)}
        >
          Replace the unsaved text with {pendingOpen.filePath || 'the opened file'}?
        </ConfirmDialog>
      )}

      {pendingSwitch && (
        <ConfirmDialog
          title="Open Transaction"
          confirmLabel="Switch anyway"
          onConfirm={() => {
            setPendingSwitch(null);
            pendingSwitch.confirm();
          }}
          onCancel={() => setPendingSwitch(null)}
        >
          {pendingSwitch.text}
        </ConfirmDialog>
      )}

      {/* Pre-flight check: before a risky Run, or from the Pre-flight button */}
      {pendingGuardrail && (
        <AiPreflightModal
          key={pendingGuardrail.key}
          result={pendingGuardrail.result}
          environment={effectiveEnvironment}
          ai={
            aiEnabled && activeDialect !== 'mongodb' && sessionId
              ? {
                  sessionId,
                  database: database || undefined,
                  selectedTables: tablesInSql(pendingGuardrail.sql, activeDialect),
                }
              : null
          }
          manual={pendingGuardrail.manual}
          cancelRef={cancelGuardrailRef}
          onCancel={handleCancelGuardrail}
          onInsertBackup={(script) => {
            setPendingGuardrail(null);
            handleInsertBackup(script);
          }}
          onProceed={handleConfirmGuardrail}
        />
      )}
    </div>
  );
};
