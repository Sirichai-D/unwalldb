import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ArrowRightLeft, FolderOpen, Square, Save, ExternalLink, Search } from 'lucide-react';
import type {
  DataTransferProgress,
  DataTransferResult,
  ObjectNameCaseMode,
} from '../../../shared/types/dump-transfer';
import { useConnection, type ConnectionContextValue } from '../../contexts/ConnectionContext';
import { DialogShell } from '../common';
import './dump-transfer.css';

export interface DataTransferWizardProps {
  isOpen: boolean;
  sourceSessionId: string;
  sourceDatabase?: string;
  availableTables?: string[];
  onClose: () => void;
  onSuccess?: (result: DataTransferResult) => void;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLogFileTimestamp(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function formatFullDateTime(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function appendLogTimestamp(filePath: string, d: Date = new Date()): string {
  const stamp = formatLogFileTimestamp(d);
  if (/_\d{4}-\d{2}-\d{2}_\d{6}(\.[^.]+)?$/i.test(filePath)) {
    return filePath;
  }
  const match = filePath.match(/^(.*?)(\.[^.\\/]+)$/);
  if (match) {
    return `${match[1]}_${stamp}${match[2]}`;
  }
  return `${filePath}_${stamp}.log`;
}

function useOptionalConnection(): ConnectionContextValue | null {
  try {
    return useConnection();
  } catch {
    return null;
  }
}

async function discoverTables(
  sessionId: string,
  database: string,
  dialect?: string
): Promise<string[]> {
  if (!sessionId) return [];
  if (window.unwalldbApi?.table?.listObjects && database) {
    try {
      const objs = await window.unwalldbApi.table.listObjects(sessionId, database);
      return objs
        .filter((o) => o.kind === 'table' || o.kind === 'collection')
        .map((o) => o.name);
    } catch {
      // Fallback below
    }
  }
  if (!window.unwalldbApi?.query?.execute) return [];
  let sql = '';
  if (dialect === 'sqlite') {
    sql = `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`;
  } else if (dialect === 'postgres') {
    sql = `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;`;
  } else if (database) {
    sql = `SHOW FULL TABLES FROM \`${database.replace(/`/g, '``')}\`;`;
  } else {
    sql = `SHOW FULL TABLES;`;
  }

  try {
    const res = await window.unwalldbApi.query.execute({
      sessionId,
      database: database || undefined,
      sql,
    });
    const firstSet = res.results?.[0];
    if (res.success && firstSet && Array.isArray(firstSet.rows)) {
      return firstSet.rows
        .map((row: Record<string, any>) => {
          const val = row.name ?? row.table_name ?? Object.values(row)[0];
          return val !== undefined && val !== null ? String(val) : '';
        })
        .filter(Boolean);
    }
  } catch {
    // Ignore discovery errors
  }
  return [];
}

export const DataTransferWizard: React.FC<DataTransferWizardProps> = ({
  isOpen,
  sourceSessionId,
  sourceDatabase = '',
  availableTables,
  onClose,
  onSuccess,
}) => {
  const connectionCtx = useOptionalConnection();
  const [view, setView] = useState<'settings' | 'progress'>('settings');

  const [activeSourceSessionId, setActiveSourceSessionId] = useState<string>(sourceSessionId);
  const [activeSourceDatabase, setActiveSourceDatabase] = useState<string>(sourceDatabase);
  const [sourceDatabases, setSourceDatabases] = useState<string[]>([]);
  const [discoveredTables, setDiscoveredTables] = useState<string[]>([]);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableSearch, setTableSearch] = useState<string>('');
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);

  const [targetType, setTargetType] = useState<'connection' | 'file'>('connection');
  const [targetSessionId, setTargetSessionId] = useState<string>('');
  const [targetDatabase, setTargetDatabase] = useState<string>('');
  const [targetDatabases, setTargetDatabases] = useState<string[]>([]);
  // The connection that targetDatabases was listed from
  const targetDatabasesForRef = useRef<string>('');
  const [targetFilePath, setTargetFilePath] = useState<string>('');
  // Tables already in the destination database; null while unknown or loading
  const [targetTables, setTargetTables] = useState<string[] | null>(null);
  // Set only by the user, from the "already exists" warning
  const [replaceExisting, setReplaceExisting] = useState<boolean>(false);

  const [dropTargetTable, setDropTargetTable] = useState<boolean>(false);
  const [createTables, setCreateTables] = useState<boolean>(true);
  const [copyRecords, setCopyRecords] = useState<boolean>(true);
  const [useExtendedInsert, setUseExtendedInsert] = useState<boolean>(true);
  const [completeInsert, setCompleteInsert] = useState<boolean>(true);
  const [useTransaction, setUseTransaction] = useState<boolean>(true);
  // null until the user clicks the box: it then follows whether tables are dropped
  const [allOrNothingChoice, setAllOrNothingChoice] = useState<boolean | null>(null);
  const [maxStatementSizeKb, setMaxStatementSizeKb] = useState<number>(512);
  const [convertObjectNameCase, setConvertObjectNameCase] = useState<ObjectNameCaseMode>('keep');
  const [saveLogToFile, setSaveLogToFile] = useState<boolean>(false);
  const [logFilePath, setLogFilePath] = useState<string>('');
  const [progressState, setProgressState] = useState<DataTransferProgress | null>(null);
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [elapsedLiveMs, setElapsedLiveMs] = useState<number>(0);
  const [logSavedMessage, setLogSavedMessage] = useState<string | null>(null);
  const [savedLogPath, setSavedLogPath] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const [result, setResult] = useState<DataTransferResult | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const startTimeRef = useRef<number>(0);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const connectionOptions = useMemo(() => {
    if (!connectionCtx) return [];
    const activeList = Array.from(connectionCtx.activeSessions.values()).map((sess) => {
      const prof = connectionCtx.profiles.find((p) => p.id === sess.profileId);
      return {
        value: sess.sessionId,
        label: `${prof?.name || sess.sessionId} (${sess.serverInfo?.dialect || prof?.dialect || 'db'}) — Connected`,
        profileId: sess.profileId,
        dialect: prof?.dialect,
        isConnected: true,
      };
    });
    const connectedProfileIds = new Set(activeList.map((a) => a.profileId));
    const offlineList = connectionCtx.profiles
      .filter((p) => !connectedProfileIds.has(p.id))
      .map((p) => ({
        value: `connect:${p.id}`,
        label: `${p.name} (${p.dialect}) — Connect`,
        profileId: p.id,
        dialect: p.dialect,
        isConnected: false,
      }));
    return [...activeList, ...offlineList];
  }, [connectionCtx]);

  const loadDatabasesForSession = useCallback(
    async (sid: string, setter: React.Dispatch<React.SetStateAction<string[]>>) => {
      if (!sid || !connectionCtx?.listDatabases) {
        setter([]);
        return;
      }
      try {
        const dbs = await connectionCtx.listDatabases(sid);
        setter(dbs);
      } catch {
        setter([]);
      }
    },
    [connectionCtx]
  );

  useEffect(() => {
    if (isOpen) {
      setView('settings');
      setActiveSourceSessionId(sourceSessionId);
      setActiveSourceDatabase(sourceDatabase);
      setDropTargetTable(false);
      setReplaceExisting(false);
      setSaveLogToFile(false);
      setLogFilePath('');
      setProgressState(null);
      setLiveLogs([]);
      setElapsedLiveMs(0);
      setLogSavedMessage(null);
      setSavedLogPath(null);
      setControlMessage(null);
      setResult(null);
      setIsRunning(false);
      activeJobIdRef.current = null;
      if (availableTables && availableTables.length > 0) {
        setDiscoveredTables(availableTables);
        setSelectedTables(availableTables);
      } else {
        setDiscoveredTables([]);
        setSelectedTables([]);
      }
    }
  }, [isOpen, sourceSessionId, sourceDatabase, availableTables]);

  useEffect(() => {
    if (!isOpen || !activeSourceSessionId) return;
    void loadDatabasesForSession(activeSourceSessionId, setSourceDatabases);
  }, [isOpen, activeSourceSessionId, loadDatabasesForSession]);

  useEffect(() => {
    if (!isOpen || !targetSessionId || targetType !== 'connection') {
      setTargetDatabases([]);
      return;
    }
    // Forget the previous server's list at once, and ignore its answer if it arrives late
    setTargetDatabases([]);
    let cancelled = false;
    void loadDatabasesForSession(targetSessionId, (dbs) => {
      if (cancelled) return;
      targetDatabasesForRef.current = targetSessionId;
      setTargetDatabases(dbs);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, targetSessionId, targetType, loadDatabasesForSession]);

  // Pick the destination database when it can be guessed: same name as the source, else the profile's default
  useEffect(() => {
    if (targetDatabase || targetDatabases.length === 0 || targetDatabasesForRef.current !== targetSessionId) return;
    const sess = connectionCtx?.activeSessions?.get(targetSessionId);
    const prof = sess ? connectionCtx?.profiles.find((p) => p.id === sess.profileId) : undefined;
    const candidates = [
      targetSessionId !== activeSourceSessionId ? activeSourceDatabase : '',
      prof?.database || '',
      targetDatabases.length === 1 ? targetDatabases[0] : '',
    ];
    const pick = candidates.find((c) => c && targetDatabases.includes(c));
    if (pick) setTargetDatabase(pick);
  }, [targetDatabases, targetDatabase, targetSessionId, activeSourceSessionId, activeSourceDatabase, connectionCtx]);

  // Learn which tables already exist in the destination, so a name clash is asked about before starting
  useEffect(() => {
    setReplaceExisting(false);
    if (!isOpen || view !== 'settings' || targetType !== 'connection' || !targetSessionId || !targetDatabase.trim()) {
      setTargetTables(null);
      return;
    }
    setTargetTables(null);
    const sess = connectionCtx?.activeSessions?.get(targetSessionId);
    const prof = sess ? connectionCtx?.profiles.find((p) => p.id === sess.profileId) : undefined;
    let cancelled = false;
    void discoverTables(targetSessionId, targetDatabase.trim(), prof?.dialect).then((tables) => {
      if (!cancelled) setTargetTables(tables);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, view, targetType, targetSessionId, targetDatabase, connectionCtx]);

  useEffect(() => {
    if (!isOpen || !activeSourceSessionId) return;
    // The tables handed in belong to the source the wizard was opened on, not to one picked later
    const isOpeningSource = activeSourceSessionId === sourceSessionId && activeSourceDatabase === sourceDatabase;
    if (isOpeningSource && availableTables && availableTables.length > 0) {
      setDiscoveredTables(availableTables);
      setSelectedTables(availableTables);
      return;
    }
    const sess = connectionCtx?.activeSessions?.get(activeSourceSessionId);
    const prof = sess ? connectionCtx?.profiles.find((p) => p.id === sess.profileId) : undefined;
    let cancelled = false;
    void discoverTables(activeSourceSessionId, activeSourceDatabase, prof?.dialect).then(
      (tables) => {
        if (cancelled) return;
        setDiscoveredTables(tables);
        // A new source starts with all of its tables selected, never with another database's
        setSelectedTables(tables);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeSourceSessionId, activeSourceDatabase, sourceSessionId, sourceDatabase, availableTables, connectionCtx]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.dumpTransfer?.onTransferProgress) return;
    const unsubscribe = window.unwalldbApi.dumpTransfer.onTransferProgress((progress) => {
      if (!activeJobIdRef.current || progress.jobId !== activeJobIdRef.current) return;
      setProgressState(progress);
      if (progress.logLine) {
        setLiveLogs((prev) => {
          if (prev.length > 0 && prev[prev.length - 1] === progress.logLine) return prev;
          return [...prev, progress.logLine!];
        });
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => {
      setElapsedLiveMs(Date.now() - startTimeRef.current);
    }, 250);
    return () => clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [liveLogs]);

  const handleSourceConnectionChange = async (val: string) => {
    setResult(null);
    if (val.startsWith('connect:') && connectionCtx?.connect) {
      const profileId = val.slice('connect:'.length);
      setIsConnecting(true);
      try {
        const res = await connectionCtx.connect(profileId);
        setActiveSourceSessionId(res.sessionId);
        const prof = connectionCtx.profiles.find((p) => p.id === profileId);
        if (prof?.database) setActiveSourceDatabase(prof.database);
      } finally {
        setIsConnecting(false);
      }
    } else {
      setActiveSourceSessionId(val);
    }
  };

  const handleTargetConnectionChange = async (val: string) => {
    setResult(null);
    if (val.startsWith('connect:') && connectionCtx?.connect) {
      const profileId = val.slice('connect:'.length);
      setIsConnecting(true);
      try {
        const res = await connectionCtx.connect(profileId);
        setTargetDatabase('');
        setTargetSessionId(res.sessionId);
      } finally {
        setIsConnecting(false);
      }
    } else {
      setTargetDatabase('');
      setTargetSessionId(val);
    }
  };

  const handleBrowseSaveFile = async () => {
    if (isRunning || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: 'Save Transfer SQL Script',
      defaultPath: `${activeSourceDatabase || 'transfer'}_migration.sql`,
      filters: [
        { name: 'SQL Files (*.sql)', extensions: ['sql'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setTargetFilePath(picked.filePath);
    }
  };

  const handleBrowseLogFile = async () => {
    if (isRunning || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: 'Save Operation Log',
      defaultPath: `${activeSourceDatabase || 'transfer'}_operation_${formatLogFileTimestamp()}.log`,
      filters: [
        { name: 'Log Files (*.log, *.txt)', extensions: ['log', 'txt'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setLogFilePath(picked.filePath);
    }
  };

  const handleSaveLogAs = async () => {
    const displayedLogs =
      result?.logs && result.logs.length > 0 ? result.logs : liveLogs;
    if (displayedLogs.length === 0 || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const now = new Date();
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: 'Save Operation Log',
      defaultPath: `data-transfer_${formatLogFileTimestamp(now)}.log`,
      filters: [
        { name: 'Log Files (*.log, *.txt)', extensions: ['log', 'txt'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePath) return;
    const datedPath = appendLogTimestamp(picked.filePath, now);
    const logText = `${displayedLogs.join('\n')}\n\nSaved at: ${formatFullDateTime(now)}\n`;
    if (window.unwalldbApi?.query?.saveSqlFile) {
      const saveRes = await window.unwalldbApi.query.saveSqlFile({
        filePath: datedPath,
        content: logText,
      });
      if (saveRes.success) {
        setSavedLogPath(saveRes.filePath || datedPath);
        setLogSavedMessage(`Log saved to ${saveRes.filePath || datedPath}`);
      } else {
        setLogSavedMessage(`Failed to save log: ${saveRes.error || 'Unknown error'}`);
      }
    }
  };

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return discoveredTables;
    return discoveredTables.filter((t) => t.toLowerCase().includes(q));
  }, [discoveredTables, tableSearch]);

  const toggleTable = (tableName: string) => {
    if (isRunning) return;
    setSelectedTables((prev) =>
      prev.includes(tableName) ? prev.filter((t) => t !== tableName) : [...prev, tableName]
    );
  };

  const getConnectionLabel = (sid: string): string => {
    const opt = connectionOptions.find((o) => o.value === sid);
    if (opt) return opt.label.replace(/ — (Connected|Connect)$/, '');
    return sid || 'Current Session';
  };

  const isSelfTransferCollision =
    targetType === 'connection' &&
    Boolean(activeSourceSessionId) &&
    targetSessionId.trim() === activeSourceSessionId.trim() &&
    (targetDatabase.trim() || '') === (activeSourceDatabase.trim() || '');

  // Selected tables whose names are already taken in the destination (compared case-insensitively)
  const existingConflicts = useMemo(() => {
    if (targetType !== 'connection' || !createTables || !targetTables) return [];
    const existing = new Set(targetTables.map((t) => t.toLowerCase()));
    return selectedTables.filter((t) => existing.has(t.toLowerCase()));
  }, [targetType, createTables, targetTables, selectedTables]);

  // Name each selected table will get in the destination
  const convertTableName = (name: string): string =>
    convertObjectNameCase === 'lower'
      ? name.toLowerCase()
      : convertObjectNameCase === 'upper'
        ? name.toUpperCase()
        : name;
  const targetTableSet = useMemo(
    () => new Set((targetTables ?? []).map((t) => t.toLowerCase())),
    [targetTables]
  );
  // Tables already in the destination that this transfer leaves alone
  const untouchedTargetTables = useMemo(() => {
    if (targetType !== 'connection' || !targetTables) return [];
    const selected = new Set(selectedTables.map((t) => t.toLowerCase()));
    return targetTables.filter((t) => !selected.has(t.toLowerCase()));
  }, [targetType, targetTables, selectedTables]);

  const isCheckingTarget =
    targetType === 'connection' && Boolean(targetSessionId) && Boolean(targetDatabase.trim()) && targetTables === null;
  const noTablesSelected = discoveredTables.length > 0 && selectedTables.length === 0;
  const unresolvedConflicts = existingConflicts.length > 0 && !replaceExisting;

  const startBlocker = !activeSourceSessionId
    ? 'Choose a source connection.'
    : isSelfTransferCollision
      ? 'Source and destination are the same.'
      : noTablesSelected
        ? 'Select at least one table.'
        : targetType === 'file'
          ? null
          : !targetSessionId.trim()
            ? 'Choose a destination connection.'
            : !targetDatabase.trim()
              ? 'Choose a destination database.'
              : isCheckingTarget
                ? 'Checking the destination tables...'
                : unresolvedConflicts
                  ? 'Choose what to do with the tables that already exist.'
                  : null;

  const canStart = !isRunning && !isConnecting && startBlocker === null;
  // Drop is sent only when the user chose to replace tables that exist (connection) or asked for it (file)
  const effectiveDrop =
    targetType === 'file' ? dropTargetTable : replaceExisting && existingConflicts.length > 0;
  const canBeAtomic =
    targetType === 'connection' && connectionOptions.find((c) => c.value === targetSessionId)?.dialect === 'postgres';
  const allOrNothing = canBeAtomic && (allOrNothingChoice ?? effectiveDrop);

  const handleStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!canStart || !window.unwalldbApi?.dumpTransfer?.transferData) return;

    const jobId = `xfer_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    activeJobIdRef.current = jobId;
    startTimeRef.current = Date.now();
    const initialTotalTables =
      selectedTables.length > 0 ? selectedTables.length : discoveredTables.length;

    setIsRunning(true);
    setControlMessage(null);
    setResult(null);
    setLogSavedMessage(null);
    setSavedLogPath(null);
    setElapsedLiveMs(0);
    setProgressState({
      jobId,
      phase: 'starting',
      percent: 0,
      processedTables: 0,
      totalTables: initialTotalTables,
      transferredRows: 0,
      elapsedMs: 0,
    });
    setLiveLogs([`[${new Date().toLocaleTimeString()}] Initializing Data Transfer...`]);
    setView('progress');

    try {
      const res = await window.unwalldbApi.dumpTransfer.transferData({
        jobId,
        sourceSessionId: activeSourceSessionId,
        sourceDatabase: activeSourceDatabase || undefined,
        tables: selectedTables.length > 0 ? selectedTables : undefined,
        targetType,
        targetSessionId: targetType === 'connection' ? targetSessionId.trim() : undefined,
        targetDatabase:
          targetType === 'connection' && targetDatabase.trim()
            ? targetDatabase.trim()
            : undefined,
        targetFilePath:
          targetType === 'file' && targetFilePath.trim() ? targetFilePath.trim() : undefined,
        dropTargetTable: effectiveDrop,
        createTables,
        copyRecords,
        useExtendedInsert,
        completeInsert,
        useTransaction,
        allOrNothing,
        maxStatementSizeKb: Math.max(1, Number(maxStatementSizeKb) || 512),
        convertObjectNameCase,
        logFilePath: saveLogToFile && logFilePath.trim() ? logFilePath.trim() : undefined,
      });
      setResult(res);
      if (Array.isArray(res.logs) && res.logs.length > 0) {
        setLiveLogs(res.logs);
      }
      if (res.logFilePath) {
        setSavedLogPath(res.logFilePath);
      }
      if (res.success) {
        onSuccess?.(res);
      }
    } catch (err: any) {
      setResult({
        success: false,
        tablesTransferred: 0,
        rowsTransferred: 0,
        elapsedMs: 0,
        errors: [err?.message || String(err)],
        error: err?.message || String(err),
      });
    } finally {
      activeJobIdRef.current = null;
      setIsRunning(false);
    }
  };

  const handleCancelJob = async () => {
    const jobId = activeJobIdRef.current;
    if (!jobId || !window.unwalldbApi?.dumpTransfer?.controlJob) return;
    const ctrl = await window.unwalldbApi.dumpTransfer.controlJob(jobId, 'cancel');
    setControlMessage(
      ctrl.applied
        ? 'Cancellation requested. Already-committed tables or files remain untouched.'
        : `Transfer job status: ${ctrl.status}`
    );
  };

  const sourceLabel = `${getConnectionLabel(activeSourceSessionId)} / ${activeSourceDatabase || 'default'}`;
  const targetLabel =
    targetType === 'file'
      ? targetFilePath.trim() || 'SQL File (.sql)'
      : !targetSessionId
        ? '(choose a destination)'
        : `${getConnectionLabel(targetSessionId)} / ${targetDatabase.trim() || '(choose a database)'}`;

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <ArrowRightLeft size={16} />
          Transfer Data Wizard
        </span>
      }
      titleId="transfer-wizard-title"
      size="lg"
      targetSummary={`${sourceLabel} -> ${targetLabel}`}
      isBusy={isRunning || isConnecting}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isRunning && !isConnecting) onClose();
      }}
      dataTestId="data-transfer-wizard"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
          <div>
            {view === 'progress' && !isRunning && (
              <button
                type="button"
                className="dt-btn"
                onClick={() => setView('settings')}
                data-testid="transfer-back-btn"
              >
                Back to Settings
              </button>
            )}
            {view === 'settings' && startBlocker && (
              <span className="dt-hint" data-testid="transfer-start-blocker">
                {startBlocker}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="dt-btn" onClick={onClose} disabled={isRunning || isConnecting}>
              Close
            </button>
            <button
              type="button"
              className={`dt-btn ${effectiveDrop ? 'dt-btn-danger' : 'dt-btn-primary'}`}
              data-testid="transfer-start-btn"
              onClick={() => void handleStart()}
              disabled={!canStart}
              style={view === 'settings' ? undefined : { display: 'none' }}
            >
              {isRunning
                ? 'Transferring...'
                : targetType === 'connection' && effectiveDrop
                  ? `Replace ${existingConflicts.length} Table(s) & Start`
                  : 'Start Transfer'}
            </button>
          </div>
        </div>
      }
    >
      {/* Settings: everything on one page */}
      <div className="dt-step-panel dt-form-grid" data-active={view === 'settings'}>
        <div className="dt-route-summary" data-testid="transfer-route-summary">
          Transferring {selectedTables.length > 0 ? selectedTables.length : 'all'} table(s) from{' '}
          <strong>{sourceLabel}</strong> to <strong>{targetLabel}</strong>
        </div>

        <div className="dt-side-by-side">
          <div className="dt-route-card">
            <span className="dt-route-card-title">From</span>
            <div className="dt-field">
              <label htmlFor="transfer-source-session">Source Connection</label>
              {connectionOptions.length > 0 ? (
                <select
                  id="transfer-source-session"
                  className="dt-select"
                  data-testid="transfer-source-session-select"
                  value={activeSourceSessionId}
                  disabled={isConnecting || isRunning}
                  onChange={(e) => void handleSourceConnectionChange(e.target.value)}
                >
                  {!activeSourceSessionId && <option value="">-- Select Source Connection --</option>}
                  {connectionOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="transfer-source-session"
                  type="text"
                  className="dt-input"
                  value={activeSourceSessionId}
                  onChange={(e) => setActiveSourceSessionId(e.target.value)}
                />
              )}
            </div>
            <div className="dt-field">
              <label htmlFor="transfer-source-db">Source Database</label>
              {sourceDatabases.length > 0 ? (
                <select
                  id="transfer-source-db"
                  className="dt-select"
                  data-testid="transfer-source-db-select"
                  value={activeSourceDatabase}
                  disabled={isRunning}
                  onChange={(e) => setActiveSourceDatabase(e.target.value)}
                >
                  <option value="">-- Select Source Database --</option>
                  {sourceDatabases.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="transfer-source-db"
                  type="text"
                  className="dt-input"
                  value={activeSourceDatabase}
                  onChange={(e) => setActiveSourceDatabase(e.target.value)}
                />
              )}
            </div>
          </div>

          <div className="dt-route-card">
            <span className="dt-route-card-title">To</span>
            <div className="dt-field">
              <label htmlFor="transfer-target-type">Transfer Into</label>
              <select
                id="transfer-target-type"
                className="dt-select"
                data-testid="transfer-target-type-select"
                value={targetType}
                disabled={isRunning}
                onChange={(e) => setTargetType(e.target.value as 'connection' | 'file')}
              >
                <option value="connection">Another database (copy now)</option>
                <option value="file">A .sql script file (run it later)</option>
              </select>
            </div>

            {targetType === 'connection' ? (
              <>
                <div className="dt-field">
                  <label htmlFor="transfer-target-session">Destination Connection</label>
                  {connectionOptions.length > 0 ? (
                    <select
                      id="transfer-target-session"
                      className="dt-select"
                      data-testid="transfer-target-session-select"
                      value={targetSessionId}
                      disabled={isConnecting || isRunning}
                      onChange={(e) => void handleTargetConnectionChange(e.target.value)}
                    >
                      <option value="">-- Select Destination Connection --</option>
                      {connectionOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="transfer-target-session"
                      type="text"
                      className="dt-input"
                      data-testid="transfer-target-session-input"
                      placeholder="Target session ID"
                      value={targetSessionId}
                      onChange={(e) => setTargetSessionId(e.target.value)}
                    />
                  )}
                </div>
                <div className="dt-field">
                  <label htmlFor="transfer-target-db">Destination Database</label>
                  {targetDatabases.length > 0 ? (
                    <select
                      id="transfer-target-db"
                      className="dt-select"
                      data-testid="transfer-target-db-select"
                      value={targetDatabase}
                      disabled={isRunning}
                      onChange={(e) => setTargetDatabase(e.target.value)}
                    >
                      <option value="">-- Select Destination Database --</option>
                      {targetDatabases.map((db) => (
                        <option key={db} value={db}>
                          {db}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="transfer-target-db"
                      type="text"
                      className="dt-input"
                      data-testid="transfer-target-db-input"
                      placeholder="target_db"
                      value={targetDatabase}
                      onChange={(e) => setTargetDatabase(e.target.value)}
                    />
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="dt-field">
                  <label htmlFor="transfer-target-filepath">File</label>
                  <div className="dt-input-row">
                    <input
                      id="transfer-target-filepath"
                      type="text"
                      className="dt-input"
                      data-testid="transfer-target-filepath-input"
                      placeholder="D:\exports\migration.sql"
                      value={targetFilePath}
                      disabled={isRunning}
                      onChange={(e) => setTargetFilePath(e.target.value)}
                    />
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => void handleBrowseSaveFile()}
                      disabled={isRunning}
                      data-testid="transfer-browse-btn"
                    >
                      <FolderOpen size={14} /> Browse
                    </button>
                  </div>
                </div>
                <label className="dt-checkbox-row">
                  <input
                    type="checkbox"
                    data-testid="transfer-drop-checkbox"
                    checked={dropTargetTable}
                    disabled={isRunning}
                    onChange={(e) => setDropTargetTable(e.target.checked)}
                  />
                  Add DROP TABLE before each CREATE TABLE
                </label>
              </>
            )}
          </div>
        </div>

        {isSelfTransferCollision && (
          <div className="dt-result-banner error" data-testid="transfer-collision-warning">
            Source and destination refer to the same connection and database. Choose a different destination database, connection, or SQL file.
          </div>
        )}

        {existingConflicts.length > 0 && (
          <div className="dt-result-banner error" role="alert" data-testid="transfer-existing-warning">
            {replaceExisting ? (
              <>
                {existingConflicts.length} table(s) will be dropped and recreated in{' '}
                <strong>{targetDatabase}</strong>; their current data will be lost.{' '}
                {selectedTables.length - existingConflicts.length} new table(s).{' '}
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => setReplaceExisting(false)}
                  data-testid="transfer-existing-undo-btn"
                >
                  Undo
                </button>
              </>
            ) : (
              <>
                {existingConflicts.length} table(s) already exist in <strong>{targetDatabase}</strong>,{' '}
                {selectedTables.length - existingConflicts.length} new table(s). What should happen to the existing
                ones?
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() =>
                      setSelectedTables((prev) => prev.filter((t) => !existingConflicts.includes(t)))
                    }
                    data-testid="transfer-existing-skip-btn"
                  >
                    Skip them (keep their data)
                  </button>
                  <button
                    type="button"
                    className="dt-btn dt-btn-danger"
                    onClick={() => setReplaceExisting(true)}
                    data-testid="transfer-existing-replace-btn"
                  >
                    Replace them (delete their data)
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {allOrNothing && (
          <div className="dt-hint" data-testid="transfer-lock-warning">
            {effectiveDrop
              ? "The destination tables stay locked until the transfer finishes: other sessions, including this app's tabs, cannot read or write them. Untick to unlock table by table; a failure can then lose the old data."
              : 'Rows appear only when the whole transfer finishes; a failure adds none.'}
          </div>
        )}

        <div className="dt-side-by-side">
          <div className="dt-mapping-box" data-testid="transfer-source-tables">
            <div className="dt-mapping-header">
              <span>
                Source Tables ({selectedTables.length} of {discoveredTables.length} selected)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {isSearchOpen || tableSearch ? (
                  <input
                    id="transfer-table-search"
                    type="text"
                    className="dt-input dt-search-input"
                    aria-label="Filter source tables"
                    placeholder="Filter tables..."
                    autoFocus
                    value={tableSearch}
                    disabled={isRunning}
                    onChange={(e) => setTableSearch(e.target.value)}
                    onBlur={() => setIsSearchOpen(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setTableSearch('');
                        setIsSearchOpen(false);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="dt-icon-btn"
                    title="Filter tables"
                    aria-label="Filter tables"
                    data-testid="transfer-table-search-btn"
                    disabled={isRunning || discoveredTables.length === 0}
                    onClick={() => setIsSearchOpen(true)}
                  >
                    <Search size={16} strokeWidth={2.25} />
                  </button>
                )}
                <button
                  type="button"
                  className="dt-btn"
                  disabled={isRunning || discoveredTables.length === 0}
                  onClick={() => setSelectedTables([...discoveredTables])}
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={isRunning || selectedTables.length === 0}
                  onClick={() => setSelectedTables([])}
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="dt-mapping-list">
              {filteredTables.length === 0 ? (
                <div className="dt-hint" style={{ padding: 8 }}>
                  No tables found. Every table in the source database will be transferred.
                </div>
              ) : (
                filteredTables.map((tbl) => (
                  <label key={tbl} className="dt-mapping-row">
                    <input
                      type="checkbox"
                      checked={selectedTables.includes(tbl)}
                      disabled={isRunning}
                      onChange={() => toggleTable(tbl)}
                    />
                    <span>{tbl}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="dt-mapping-box" data-testid="transfer-target-tables">
            <div className="dt-mapping-header">
              <span>
                {targetType === 'file'
                  ? 'Tables in the .sql File'
                  : `Destination Tables${targetDatabase.trim() ? ` in ${targetDatabase.trim()}` : ''}`}
              </span>
            </div>
            <div className="dt-mapping-list dt-mapping-list-tall">
              {targetType === 'connection' && (!targetSessionId || !targetDatabase.trim()) ? (
                <div className="dt-hint" style={{ padding: 8 }}>
                  Choose a destination connection and database to see its tables.
                </div>
              ) : isCheckingTarget ? (
                <div className="dt-hint" style={{ padding: 8 }}>
                  Checking the destination tables...
                </div>
              ) : (
                <>
                  {selectedTables.map((tbl) => {
                    const name = convertTableName(tbl);
                    const exists = targetType === 'connection' && targetTableSet.has(name.toLowerCase());
                    const tag =
                      targetType === 'file'
                        ? null
                        : !createTables
                          ? exists
                            ? { text: 'add rows', kind: 'info' }
                            : { text: 'not found', kind: 'danger' }
                          : exists
                            ? replaceExisting
                              ? { text: 'replace', kind: 'danger' }
                              : { text: 'exists', kind: 'danger' }
                            : { text: 'new', kind: 'ok' };
                    return (
                      <div key={tbl} className="dt-mapping-row" data-testid={`transfer-target-row-${tbl}`}>
                        <span>{name}</span>
                        {tag && <span className={`dt-tag ${tag.kind}`}>{tag.text}</span>}
                      </div>
                    );
                  })}
                  {untouchedTargetTables.map((tbl) => (
                    <div key={`untouched-${tbl}`} className="dt-mapping-row dt-mapping-row-muted">
                      <span>{tbl}</span>
                      <span className="dt-tag">not touched</span>
                    </div>
                  ))}
                  {selectedTables.length === 0 && untouchedTargetTables.length === 0 && (
                    <div className="dt-hint" style={{ padding: 8 }}>
                      {targetType === 'file' ? 'Select tables on the left.' : 'This database has no tables yet.'}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <details className="dt-advanced" data-testid="transfer-advanced">
          <summary>Advanced Options</summary>
          <div className="dt-form-grid" style={{ marginTop: 8 }}>
            <div className="dt-two-col">
              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  checked={createTables}
                  disabled={isRunning}
                  onChange={(e) => setCreateTables(e.target.checked)}
                />
                Create Tables (untick to add rows to tables that already exist)
              </label>

              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  checked={copyRecords}
                  disabled={isRunning}
                  onChange={(e) => setCopyRecords(e.target.checked)}
                />
                Copy Records
              </label>

              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  checked={useExtendedInsert}
                  disabled={isRunning}
                  onChange={(e) => setUseExtendedInsert(e.target.checked)}
                />
                Use Extended Inserts
              </label>

              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  checked={completeInsert}
                  disabled={isRunning}
                  onChange={(e) => setCompleteInsert(e.target.checked)}
                />
                Include Column Names
              </label>

              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  checked={useTransaction && !allOrNothing}
                  disabled={isRunning || allOrNothing}
                  onChange={(e) => setUseTransaction(e.target.checked)}
                />
                Wrap in Transaction
              </label>

              {canBeAtomic && (
                <label className="dt-checkbox-row">
                  <input
                    type="checkbox"
                    data-testid="transfer-all-or-nothing-checkbox"
                    checked={allOrNothing}
                    disabled={isRunning}
                    onChange={(e) => setAllOrNothingChoice(e.target.checked)}
                  />
                  All or nothing (undo everything if it fails)
                </label>
              )}
            </div>

            <div className="dt-two-col">
              <div className="dt-field">
                <label htmlFor="transfer-case-select">Convert Object Case</label>
                <select
                  id="transfer-case-select"
                  className="dt-select"
                  data-testid="transfer-case-select"
                  value={convertObjectNameCase}
                  disabled={isRunning}
                  onChange={(e) => setConvertObjectNameCase(e.target.value as ObjectNameCaseMode)}
                >
                  <option value="keep">Keep Original Case</option>
                  <option value="lower">Lowercase (snake_case)</option>
                  <option value="upper">UPPERCASE</option>
                </select>
              </div>

              <div className="dt-field">
                <label htmlFor="transfer-max-size">Max Statement Size (KB)</label>
                <input
                  id="transfer-max-size"
                  type="number"
                  min={1}
                  className="dt-input"
                  data-testid="transfer-max-size-input"
                  value={maxStatementSizeKb}
                  disabled={isRunning}
                  onChange={(e) => setMaxStatementSizeKb(Number(e.target.value) || 512)}
                />
              </div>
            </div>

            <div className="dt-field">
              <label className="dt-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="transfer-save-log-checkbox"
                  checked={saveLogToFile}
                  disabled={isRunning}
                  onChange={(e) => setSaveLogToFile(e.target.checked)}
                />
                Save Operation Log to File
              </label>
              {saveLogToFile && (
                <div className="dt-input-row" style={{ marginTop: 6 }}>
                  <input
                    type="text"
                    className="dt-input"
                    data-testid="transfer-log-filepath-input"
                    placeholder="D:\logs\transfer.log"
                    value={logFilePath}
                    disabled={isRunning}
                    onChange={(e) => setLogFilePath(e.target.value)}
                  />
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => void handleBrowseLogFile()}
                    disabled={isRunning}
                    data-testid="transfer-log-browse-btn"
                  >
                    <FolderOpen size={14} /> Browse
                  </button>
                </div>
              )}
            </div>
          </div>
        </details>
      </div>

      {/* Progress & Result */}
      <div className="dt-step-panel dt-form-grid" data-active={view === 'progress'}>
        {(() => {
          const displayedLogs =
            result?.logs && result.logs.length > 0 ? result.logs : liveLogs;
          const displayPercent = result
            ? result.success
              ? 100
              : Math.min(99, progressState?.percent ?? 0)
            : progressState?.percent ?? 0;
          const processedTables = result
            ? result.tablesTransferred
            : progressState?.processedTables ?? 0;
          const totalTables =
            progressState?.totalTables ||
            (selectedTables.length > 0 ? selectedTables.length : discoveredTables.length);
          const transferredRows = result
            ? result.rowsTransferred
            : progressState?.transferredRows ?? 0;
          const currentTable = progressState?.currentTable;
          const elapsedMs = result ? result.elapsedMs : Math.max(elapsedLiveMs, progressState?.elapsedMs ?? 0);
          const elapsedFormatted =
            elapsedMs >= 1000 ? `${(elapsedMs / 1000).toFixed(1)} s` : `${elapsedMs} ms`;
          const fillStatus = result ? (result.success ? 'success' : 'error') : 'running';
          const statusTitle = isRunning
            ? `Transferring: ${currentTable || '...'}`
            : result?.cancelled
              ? 'Transfer Cancelled'
              : result?.success
                ? 'Transfer Completed'
                : result
                  ? 'Transfer Failed'
                  : 'Ready';

          return (
            <div className="dt-progress-panel">
              <div className="dt-progress-header">
                <span className="dt-progress-title">{statusTitle}</span>
                <span className="dt-progress-percent" data-testid="transfer-progress-percent">
                  {displayPercent}%
                </span>
              </div>

              <div
                className="dt-progress-track"
                data-testid="transfer-progress-bar"
                role="progressbar"
                aria-valuenow={displayPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`dt-progress-fill ${fillStatus}`}
                  style={{ width: `${displayPercent}%` }}
                />
              </div>

              <div className="dt-stats-grid">
                <div className="dt-stat-card">
                  <span className="dt-stat-label">Tables</span>
                  <span className="dt-stat-value">
                    {processedTables} / {totalTables || '?'}
                  </span>
                </div>
                <div className="dt-stat-card">
                  <span className="dt-stat-label">Rows Transferred</span>
                  <span className="dt-stat-value">{transferredRows.toLocaleString()}</span>
                </div>
                <div className="dt-stat-card">
                  <span className="dt-stat-label">Current Table</span>
                  <span className="dt-stat-value" title={currentTable || ''}>
                    {currentTable
                      ? progressState?.currentTableRows !== undefined &&
                        progressState?.currentTableTotalRows !== undefined
                        ? `${currentTable} (${progressState.currentTableRows}/${progressState.currentTableTotalRows})`
                        : currentTable
                      : '—'}
                  </span>
                </div>
                <div className="dt-stat-card">
                  <span className="dt-stat-label">Elapsed</span>
                  <span className="dt-stat-value">{elapsedFormatted}</span>
                </div>
              </div>

              {isRunning && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => void handleCancelJob()}
                    data-testid="transfer-cancel-job-btn"
                  >
                    <Square size={14} /> Cancel Transfer
                  </button>
                  {controlMessage && <span className="dt-hint">{controlMessage}</span>}
                </div>
              )}

              <div className="dt-log-section">
                <div className="dt-log-header">
                  <span>Operation Log</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {savedLogPath && window.unwalldbApi?.dialog?.revealFile && (
                      <button
                        type="button"
                        className="dt-btn"
                        style={{ padding: '3px 8px', fontSize: 12 }}
                        onClick={() => void window.unwalldbApi.dialog?.revealFile(savedLogPath)}
                      >
                        <ExternalLink size={12} /> Reveal
                      </button>
                    )}
                    <button
                      type="button"
                      className="dt-btn"
                      style={{ padding: '3px 10px', fontSize: 12 }}
                      disabled={displayedLogs.length === 0}
                      onClick={() => void handleSaveLogAs()}
                      data-testid="transfer-save-log-btn"
                    >
                      <Save size={12} /> Save Log...
                    </button>
                  </div>
                </div>
                {result?.logFilePath && (
                  <div className="dt-hint">Auto-saved log: {result.logFilePath}</div>
                )}
                {logSavedMessage && <div className="dt-hint">{logSavedMessage}</div>}
                <div className="dt-log-console" data-testid="transfer-log-console">
                  {displayedLogs.length === 0 ? (
                    <span className="dt-hint">Waiting for log output...</span>
                  ) : (
                    displayedLogs.map((line, i) => (
                      <div key={i} className="dt-log-line">
                        {line}
                      </div>
                    ))
                  )}
                  <div ref={logEndRef} />
                </div>
              </div>

              {result && (
                <div
                  className={`dt-result-banner ${result.success ? 'success' : 'error'}`}
                  data-testid="transfer-result-banner"
                >
                  {result.success
                    ? `Transferred ${result.tablesTransferred} table(s), ${result.rowsTransferred} row(s)${result.targetFilePath ? ` to ${result.targetFilePath}` : ''} (${result.elapsedMs} ms)`
                    : `Transfer failed (${result.tablesTransferred} table(s), ${result.rowsTransferred} row(s) transferred): ${result.error || result.errors.join('; ')}`}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </DialogShell>
  );
};
