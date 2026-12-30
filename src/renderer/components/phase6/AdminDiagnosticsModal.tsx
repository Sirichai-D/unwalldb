import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  Activity,
  Search,
  Archive,
  Shield,
  ScrollText,
  RefreshCw,
  Trash2,
  FolderOpen,
  ExternalLink,
} from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type {
  ServerMonitorSnapshot,
  ServerProcessItem,
  FindInDatabaseResult,
  SnapshotBackupResult,
  SnapshotRestoreResult,
  PrivilegeChangeResult,
  HistoryLogReadResult,
} from '../../../shared/types/phase6';
import { DialogShell } from '../common';
import './phase6.css';

export interface AdminDiagnosticsModalProps {
  isOpen: boolean;
  sessionId: string;
  database: string;
  dialect: DatabaseDialect;
  initialTab?: 'monitor' | 'find' | 'backup' | 'privileges' | 'history';
  onOpenObject?: (tableName: string) => void;
  onClose: () => void;
  /** Only the panel of initialTab (Find, Monitor or History), without the dialog, for a workspace tab */
  embedded?: boolean;
  /** False once the session has ended: results stay, but nothing can be asked of the server */
  connected?: boolean;
  /** Its workspace tab is in front. Monitor and History load each time it comes there, and never behind another tab. */
  isActive?: boolean;
}

type AdminTab = 'monitor' | 'find' | 'backup' | 'privileges' | 'history';

const PRIVILEGE_OPTIONS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'ALL',
] as const;

/** What the last search matched on; null when it was a regex search (no highlighting). */
type Highlight = { text: string; caseSensitive: boolean } | null;

function isBinary(value: object): boolean {
  if (ArrayBuffer.isView(value)) return true;
  if (Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([k, v]) => /^\d+$/.test(k) && typeof v === 'number');
}

function renderCell(value: unknown, highlight: Highlight) {
  if (value === null || value === undefined) return <td><span className="p6-find-null">NULL</span></td>;

  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value !== 'object') {
    text = String(value);
  } else if (isBinary(value)) {
    const bytes = ArrayBuffer.isView(value) ? value.byteLength : Object.keys(value).length;
    return <td>(binary, {bytes} bytes)</td>;
  } else {
    text = JSON.stringify(value);
  }

  // Splitting on a capture group puts the matches at the odd indexes.
  const parts = highlight
    ? text.split(
        new RegExp(
          `(${highlight.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`,
          highlight.caseSensitive ? 'g' : 'gi'
        )
      )
    : [text];

  return (
    <td>
      <div className="p6-find-cell" title={text}>
        {parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part))}
      </div>
    </td>
  );
}

const FindSampleTable = React.memo(function FindSampleTable({
  rows,
  highlight,
}: {
  rows: Record<string, unknown>[];
  highlight: Highlight;
}) {
  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  return (
    <div className="p6-table-wrap">
      <table className="p6-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((col) => (
                <React.Fragment key={col}>{renderCell(row[col], highlight)}</React.Fragment>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

export const AdminDiagnosticsModal: React.FC<AdminDiagnosticsModalProps> = ({
  isOpen,
  sessionId,
  database,
  dialect,
  initialTab = 'monitor',
  onOpenObject,
  onClose,
  embedded = false,
  connected = true,
  isActive = true,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 1. Server Monitor state
  const [monitorSnapshot, setMonitorSnapshot] = useState<ServerMonitorSnapshot | null>(null);
  const [varFilter, setVarFilter] = useState('');
  const [killStatus, setKillStatus] = useState<string | null>(null);
  const [pendingKillProc, setPendingKillProc] = useState<ServerProcessItem | null>(null);
  // the session shown now; a reply from an earlier one is dropped
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const monitorLoadingRef = useRef<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setErrorMsg(null);
      setPendingKillProc(null);
    }
  }, [isOpen, initialTab]);

  // 2. Find in Database state
  const [findQuery, setFindQuery] = useState('');
  const [findIsRegex, setFindIsRegex] = useState(false);
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findResult, setFindResult] = useState<FindInDatabaseResult | null>(null);
  const [findHighlight, setFindHighlight] = useState<Highlight>(null);

  // 3. Backup & Restore state
  const [backupComment, setBackupComment] = useState('');
  const [backupFilePath, setBackupFilePath] = useState('');
  const [restoreFilePath, setRestoreFilePath] = useState('');
  const [restoreDropExisting, setRestoreDropExisting] = useState(false);
  const [backupResult, setBackupResult] = useState<SnapshotBackupResult | null>(null);
  const [restoreResult, setRestoreResult] = useState<SnapshotRestoreResult | null>(null);

  // 4. Security & Privileges state
  const [privAction, setPrivAction] = useState<'grant' | 'revoke' | 'create_user'>('grant');
  const [privUsername, setPrivUsername] = useState('');
  const [privHost, setPrivHost] = useState('%');
  const [privPassword, setPrivPassword] = useState('');
  const [privDatabase, setPrivDatabase] = useState(database || '*');
  const [privTable, setPrivTable] = useState('*');
  const [selectedPrivs, setSelectedPrivs] = useState<string[]>(['SELECT']);
  const [applyImmediately, setApplyImmediately] = useState(false);
  const [privResult, setPrivResult] = useState<PrivilegeChangeResult | null>(null);

  // 5. History Log state
  const [historyResult, setHistoryResult] = useState<HistoryLogReadResult | null>(null);
  const [logFilter, setLogFilter] = useState('');

  const filteredVariables = useMemo(() => {
    if (!monitorSnapshot) return [];
    const q = varFilter.trim().toLowerCase();
    if (!q) return monitorSnapshot.variables;
    return monitorSnapshot.variables.filter(
      (v) => v.name.toLowerCase().includes(q) || v.value.toLowerCase().includes(q)
    );
  }, [monitorSnapshot, varFilter]);

  const filteredStatusMetrics = useMemo(() => {
    if (!monitorSnapshot) return [];
    const q = varFilter.trim().toLowerCase();
    if (!q) return monitorSnapshot.statusMetrics;
    return monitorSnapshot.statusMetrics.filter(
      (v) => v.name.toLowerCase().includes(q) || v.value.toLowerCase().includes(q)
    );
  }, [monitorSnapshot, varFilter]);

  const filteredLogEntries = useMemo(() => {
    const entries = historyResult?.entries ?? [];
    const q = logFilter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((line) => line.toLowerCase().includes(q));
  }, [historyResult, logFilter]);

  const handleRefreshMonitor = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.getServerMonitor || monitorLoadingRef.current === sessionId) return;
    monitorLoadingRef.current = sessionId;
    setIsBusy(true);
    setErrorMsg(null);
    setKillStatus(null);
    try {
      const res = await window.unwalldbApi.phase6.getServerMonitor(
        sessionId,
        database || undefined
      );
      if (sessionIdRef.current !== sessionId) return;
      setMonitorSnapshot(res);
      if (!res.success && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      if (sessionIdRef.current === sessionId) setErrorMsg(err?.message || String(err));
    } finally {
      if (monitorLoadingRef.current === sessionId) monitorLoadingRef.current = null;
      if (sessionIdRef.current === sessionId) setIsBusy(false);
    }
  }, [sessionId, database]);

  const handleKillProcess = useCallback(
    async (processId: string | number) => {
      if (!window.unwalldbApi?.phase6?.killProcess) return;
      setIsBusy(true);
      setErrorMsg(null);
      try {
        const res = await window.unwalldbApi.phase6.killProcess(sessionId, processId);
        if (sessionIdRef.current !== sessionId) return;
        if (res.success) {
          setKillStatus(res.message || `Killed process ${processId}`);
        } else {
          setErrorMsg(res.error || `Failed to kill process ${processId}`);
        }
      } catch (err: any) {
        if (sessionIdRef.current === sessionId) setErrorMsg(err?.message || String(err));
      } finally {
        if (sessionIdRef.current === sessionId) setIsBusy(false);
      }
    },
    [sessionId]
  );

  const regexValidationError = useMemo(() => {
    if (!findIsRegex || !findQuery.trim()) return null;
    try {
      new RegExp(findQuery);
      return null;
    } catch (err: any) {
      return `Invalid regex: ${err?.message || 'Syntax error'}`;
    }
  }, [findIsRegex, findQuery]);

  const handleFindInDb = useCallback(async () => {
    if (!findQuery.trim() || regexValidationError || !window.unwalldbApi?.phase6?.findInDatabase) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const res = await window.unwalldbApi.phase6.findInDatabase({
        sessionId,
        database,
        query: findQuery,
        isRegex: findIsRegex,
        caseSensitive: findCaseSensitive,
      });
      setFindResult(res);
      setFindHighlight(findIsRegex ? null : { text: findQuery, caseSensitive: findCaseSensitive });
      if (!res.success && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, [sessionId, database, findQuery, findIsRegex, findCaseSensitive]);

  const handleCreateBackup = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.createBackup) return;
    setIsBusy(true);
    setErrorMsg(null);
    setRestoreResult(null);
    try {
      const res = await window.unwalldbApi.phase6.createBackup({
        sessionId,
        database,
        comment: backupComment || undefined,
        filePath: backupFilePath || undefined,
      });
      setBackupResult(res);
      if (!res.success && !res.cancelled && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, [sessionId, database, backupComment, backupFilePath]);

  const handleRestoreBackup = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.restoreBackup) return;
    const warning =
      (restoreDropExisting ? '\n\nExisting tables with the same names will be deleted.' : '') +
      '\n\nBackups hold tables, data, indexes and triggers only, not views, routines, events or grants. Older backup files may hold no triggers.';
    if (!window.confirm(`Restore snapshot into database "${database || 'default'}"?${warning}`)) return;
    setIsBusy(true);
    setErrorMsg(null);
    setBackupResult(null);
    try {
      const res = await window.unwalldbApi.phase6.restoreBackup({
        sessionId,
        database,
        filePath: restoreFilePath,
        dropExisting: restoreDropExisting,
        useTransaction: true,
      });
      setRestoreResult(res);
      if (!res.success && !res.cancelled && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, [sessionId, database, restoreFilePath, restoreDropExisting]);

  const togglePrivilege = useCallback((priv: string) => {
    setSelectedPrivs((prev) =>
      prev.includes(priv) ? prev.filter((p) => p !== priv) : [...prev, priv]
    );
  }, []);

  const handleManagePrivilege = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.managePrivilege) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const res = await window.unwalldbApi.phase6.managePrivilege({
        sessionId,
        action: privAction,
        username: privUsername,
        host: privHost || undefined,
        password: privPassword || undefined,
        database: privDatabase || undefined,
        table: privTable || undefined,
        privileges: selectedPrivs,
        applyImmediately,
      });
      setPrivResult(res);
      if (!res.success && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, [
    sessionId,
    privAction,
    privUsername,
    privHost,
    privPassword,
    privDatabase,
    privTable,
    selectedPrivs,
    applyImmediately,
  ]);

  const handleRefreshHistoryLog = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.getHistoryLogs) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const res = await window.unwalldbApi.phase6.getHistoryLogs();
      setHistoryResult(res);
      if (!res.success && res.error) setErrorMsg(res.error);
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleClearHistoryLog = useCallback(async () => {
    if (!window.unwalldbApi?.phase6?.clearHistoryLogs) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const res = await window.unwalldbApi.phase6.clearHistoryLogs();
      if (res.success) {
        setHistoryResult((prev) => ({
          success: true,
          logFilePath: prev?.logFilePath || '',
          entries: [],
        }));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
  }, []);

  const inTab = embedded ? initialTab : null;
  // A new session: the old one's processes must not be there to terminate, not even for one paint
  useLayoutEffect(() => {
    if (inTab !== 'monitor') return;
    setMonitorSnapshot(null);
    setPendingKillProc(null);
    setKillStatus(null);
    setErrorMsg(null);
    setIsBusy(false);
  }, [inTab, sessionId]);
  useEffect(() => {
    if (!isActive) setPendingKillProc(null);
    else if (inTab === 'monitor' && connected) void handleRefreshMonitor();
    else if (inTab === 'history') void handleRefreshHistoryLog();
  }, [inTab, isActive, connected, handleRefreshMonitor, handleRefreshHistoryLog]);

  const handlePickBackupSave = async () => {
    if (isBusy || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: 'Save Snapshot Backup',
      defaultPath: `${database || 'database'}_snapshot.dbbak`,
      filters: [
        { name: 'UnwallDB Snapshot (*.dbbak)', extensions: ['dbbak'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) setBackupFilePath(picked.filePath);
  };

  const handlePickRestoreOpen = async () => {
    if (isBusy || !window.unwalldbApi?.dialog?.pickOpenFile) return;
    const picked = await window.unwalldbApi.dialog.pickOpenFile({
      title: 'Select Snapshot Backup to Restore',
      filters: [
        { name: 'UnwallDB Snapshot (*.dbbak)', extensions: ['dbbak'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) setRestoreFilePath(picked.filePath);
  };

  const errorBanner = errorMsg && (
    <div className="p6-result-banner error" data-testid="admin-error-banner">
      {errorMsg}
    </div>
  );

  const findPanel = (
    <div className="p6-section" data-testid="panel-find-in-db">
      <div className="p6-toolbar">
        <input
          type="text"
          className="p6-input"
          data-testid="input-find-in-db"
          placeholder="Search value across tables..."
          value={findQuery}
          onChange={(e) => setFindQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isBusy && connected) void handleFindInDb();
          }}
        />
        <label className="p6-checkbox-label">
          <input
            type="checkbox"
            data-testid="checkbox-find-regex"
            checked={findIsRegex}
            onChange={(e) => setFindIsRegex(e.target.checked)}
          />
          Regex
        </label>
        <label className="p6-checkbox-label">
          <input
            type="checkbox"
            data-testid="checkbox-find-case"
            checked={findCaseSensitive}
            onChange={(e) => setFindCaseSensitive(e.target.checked)}
          />
          Case Sensitive
        </label>
        <button
          type="button"
          className="p6-btn p6-btn-primary"
          data-testid="btn-find-in-db"
          disabled={!connected || isBusy || !findQuery.trim() || Boolean(regexValidationError)}
          onClick={handleFindInDb}
        >
          <Search size={13} />
          Find
        </button>
      </div>

      {regexValidationError && (
        <div className="p6-result-banner error" data-testid="find-regex-error">
          {regexValidationError}
        </div>
      )}

      {findResult && (
        <div data-testid="find-results-container">
          <div className="p6-result-banner info" data-testid="find-summary">
            Found <strong>{findResult.totalMatches}</strong> match(es) across{' '}
            <strong>{findResult.tableMatches.length}</strong> table(s) in{' '}
            {findResult.executionTimeMs.toFixed(1)} ms
          </div>
          {findResult.tableMatches.map((tm) => (
            <div key={tm.tableName} className="p6-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <strong>{tm.tableName}</strong> ({tm.matchCount} match(es)) &mdash; Columns:{' '}
                  {tm.matchedColumns.join(', ')}
                </div>
                {onOpenObject && (
                  <button
                    type="button"
                    className="p6-btn"
                    data-testid={`btn-open-found-${tm.tableName}`}
                    disabled={!connected}
                    onClick={() => onOpenObject(tm.tableName)}
                  >
                    <ExternalLink size={12} /> Open Object
                  </button>
                )}
              </div>
              {tm.sampleRows.length > 0 && (
                <FindSampleTable rows={tm.sampleRows} highlight={findHighlight} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const monitorPanel = (
    <div className="p6-section" data-testid="panel-server-monitor">
      <div className="p6-toolbar">
        <button
          type="button"
          className="p6-btn p6-btn-primary"
          data-testid="btn-refresh-monitor"
          disabled={!connected || isBusy}
          onClick={handleRefreshMonitor}
        >
          <RefreshCw size={13} />
          Refresh Monitor
        </button>
        <input
          type="text"
          className="p6-input"
          data-testid="input-filter-variables"
          placeholder="Filter variables & status..."
          value={varFilter}
          onChange={(e) => setVarFilter(e.target.value)}
        />
      </div>

      {killStatus && (
        <div className="p6-result-banner success" data-testid="monitor-kill-status">
          {killStatus}
        </div>
      )}

      {monitorSnapshot && (
        <>
          <h4>Active Processes ({monitorSnapshot.processes.length})</h4>
          <div className="p6-table-wrap">
            <table className="p6-table" data-testid="monitor-processes-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>User</th>
                  <th>Host</th>
                  <th>Database</th>
                  <th>Command</th>
                  <th>Time (s)</th>
                  <th>State / Query</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {monitorSnapshot.processes.map((proc) => (
                  <tr key={String(proc.id)}>
                    <td>{proc.id}</td>
                    <td>{proc.user}</td>
                    <td>{proc.host || '-'}</td>
                    <td>{proc.database || '-'}</td>
                    <td>{proc.command}</td>
                    <td>{proc.timeSec}</td>
                    <td>{proc.query || proc.state || '-'}</td>
                    <td>
                      <button
                        type="button"
                        className="p6-btn p6-btn-danger"
                        data-testid={`btn-request-kill-${proc.id}`}
                        disabled={!connected || isBusy}
                        onClick={() => setPendingKillProc(proc)}
                      >
                        Terminate Process
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pendingKillProc && (
            <div className="p6-result-banner error" data-testid="kill-confirm-banner">
              <div style={{ marginBottom: 6 }}>
                Confirm terminating process <strong>#{pendingKillProc.id}</strong> (User:{' '}
                {pendingKillProc.user}, DB: {pendingKillProc.database || '-'}, Query:{' '}
                {pendingKillProc.query || pendingKillProc.state || '-'})?
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="p6-btn p6-btn-danger"
                  data-testid={`btn-kill-process-${pendingKillProc.id}`}
                  disabled={!connected || isBusy}
                  onClick={() => {
                    const pid = pendingKillProc.id;
                    setPendingKillProc(null);
                    void handleKillProcess(pid);
                  }}
                >
                  Confirm Terminate
                </button>
                <button
                  type="button"
                  className="p6-btn"
                  onClick={() => setPendingKillProc(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="p6-split-grid">
            <div>
              <h4>Server Variables ({filteredVariables.length})</h4>
              <div className="p6-table-wrap">
                <table className="p6-table" data-testid="monitor-variables-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVariables.map((v) => (
                      <tr key={v.name}>
                        <td>{v.name}</td>
                        <td>{v.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4>Status Metrics ({filteredStatusMetrics.length})</h4>
              <div className="p6-table-wrap">
                <table className="p6-table" data-testid="monitor-status-table">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStatusMetrics.map((m) => (
                      <tr key={m.name}>
                        <td>{m.name}</td>
                        <td>{m.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );

  const historyPanel = (
    <div className="p6-section" data-testid="panel-history-log">
      <div className="p6-toolbar">
        <button
          type="button"
          className="p6-btn p6-btn-primary"
          data-testid="btn-refresh-history-log"
          disabled={isBusy}
          onClick={handleRefreshHistoryLog}
        >
          <RefreshCw size={13} />
          Refresh Logs
        </button>
        <button
          type="button"
          className="p6-btn p6-btn-danger"
          data-testid="btn-clear-history-log"
          disabled={isBusy}
          onClick={handleClearHistoryLog}
        >
          <Trash2 size={13} />
          Clear Logs
        </button>
        <input
          type="text"
          className="p6-input"
          data-testid="input-filter-history-log"
          placeholder="Filter log entries..."
          value={logFilter}
          onChange={(e) => setLogFilter(e.target.value)}
        />
      </div>

      <pre className="p6-code-preview" data-testid="history-log-entries">
        {filteredLogEntries.length > 0
          ? filteredLogEntries.join('\n')
          : 'No history log entries.'}
      </pre>
    </div>
  );

  if (embedded) {
    return (
      <div className="p6-embedded">
        {!connected && (
          <div className="p6-result-banner info" role="status" data-testid={`${initialTab}-not-connected`}>
            {initialTab === 'monitor'
              ? 'Not connected. This is the last list; connect again to load a new one.'
              : 'Not connected. Connect again to search or to open a table.'}
          </div>
        )}
        {errorBanner}
        {initialTab === 'monitor' ? monitorPanel : initialTab === 'history' ? historyPanel : findPanel}
      </div>
    );
  }

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Shield size={16} />
          Admin Diagnostics &amp; Tools
          <span className="p6-badge">{dialect.toUpperCase()}</span>
        </span>
      }
      titleId="admin-diagnostics-title"
      size="lg"
      targetSummary={`Database: ${database || 'default'} (${dialect})`}
      isBusy={isBusy}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isBusy) onClose();
      }}
      dataTestId="admin-diagnostics-modal"
      closeButtonTestId="btn-close-admin-diagnostics"
      footer={
        <button type="button" className="p6-btn" onClick={onClose} disabled={isBusy}>
          Close
        </button>
      }
    >

        <div className="p6-tabs-bar">
          <button
            type="button"
            className={`p6-tab-btn ${activeTab === 'monitor' ? 'active' : ''}`}
            data-testid="tab-server-monitor"
            onClick={() => setActiveTab('monitor')}
          >
            <Activity size={13} />
            Server Monitor
          </button>
          <button
            type="button"
            className={`p6-tab-btn ${activeTab === 'find' ? 'active' : ''}`}
            data-testid="tab-find-in-db"
            onClick={() => setActiveTab('find')}
          >
            <Search size={13} />
            Find in Database
          </button>
          <button
            type="button"
            className={`p6-tab-btn ${activeTab === 'backup' ? 'active' : ''}`}
            data-testid="tab-backup-restore"
            onClick={() => setActiveTab('backup')}
          >
            <Archive size={13} />
            Backup &amp; Restore
          </button>
          <button
            type="button"
            className={`p6-tab-btn ${activeTab === 'privileges' ? 'active' : ''}`}
            data-testid="tab-privileges"
            onClick={() => setActiveTab('privileges')}
          >
            <Shield size={13} />
            Security &amp; Privileges
          </button>
          <button
            type="button"
            className={`p6-tab-btn ${activeTab === 'history' ? 'active' : ''}`}
            data-testid="tab-history-log"
            onClick={() => setActiveTab('history')}
          >
            <ScrollText size={13} />
            History Log
          </button>
        </div>

        <div className="p6-modal-body">
          {errorBanner}

          {/* Tab 1: Server Monitor */}
          {activeTab === 'monitor' && monitorPanel}

          {/* Tab 2: Find in Database */}
          {activeTab === 'find' && findPanel}

          {/* Tab 3: Backup & Restore */}
          {activeTab === 'backup' && (
            <div className="p6-section" data-testid="panel-backup-restore">
              <div className="p6-section-box" data-testid="box-backup">
                <div className="p6-section-header">Back Up</div>
                <div className="p6-form-grid">
                  <label>
                    Comment
                    <input
                      type="text"
                      className="p6-input"
                      data-testid="input-backup-comment"
                      placeholder="Optional backup note..."
                      value={backupComment}
                      onChange={(e) => setBackupComment(e.target.value)}
                    />
                  </label>
                  <label>
                    Snapshot File Path (optional)
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        className="p6-input"
                        style={{ flex: 1 }}
                        data-testid="input-backup-filepath"
                        placeholder="Leave empty for save dialog"
                        value={backupFilePath}
                        onChange={(e) => setBackupFilePath(e.target.value)}
                      />
                      <button
                        type="button"
                        className="p6-btn"
                        data-testid="btn-pick-backup-file"
                        onClick={() => void handlePickBackupSave()}
                        disabled={isBusy}
                      >
                        <FolderOpen size={13} /> Save As
                      </button>
                    </div>
                  </label>
                  <div style={{ fontSize: 13, color: 'var(--fluent-text-secondary, #a0a0a0)' }}>
                    Snapshot Coverage: Exports table DDL and rows as a compressed JSON archive (.dbbak) for this database (not a full-server physical backup).
                  </div>
                </div>
                <div className="p6-toolbar">
                  <button
                    type="button"
                    className="p6-btn p6-btn-primary"
                    data-testid="btn-create-backup"
                    disabled={isBusy}
                    onClick={handleCreateBackup}
                  >
                    Create Snapshot Backup
                  </button>
                </div>
                {backupResult && (
                  <div className={`p6-result-banner ${backupResult.success ? 'success' : 'error'}`} data-testid="backup-restore-summary">
                    Backup {backupResult.success ? 'completed' : 'failed'}:{' '}
                    {backupResult.tableCount} table(s), {backupResult.totalRows} row(s),{' '}
                    {backupResult.bytesWritten} bytes
                    {backupResult.filePath ? ` (${backupResult.filePath})` : ''}
                  </div>
                )}
              </div>

              <div className="p6-section-box" data-testid="box-restore">
                <div className="p6-section-header">Restore</div>
                <div className="p6-form-grid">
                  <label>
                    Snapshot File to Restore
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        className="p6-input"
                        style={{ flex: 1 }}
                        data-testid="input-restore-filepath"
                        placeholder="Pick a snapshot file"
                        value={restoreFilePath}
                        onChange={(e) => setRestoreFilePath(e.target.value)}
                      />
                      <button
                        type="button"
                        className="p6-btn"
                        data-testid="btn-pick-restore-file"
                        onClick={() => void handlePickRestoreOpen()}
                        disabled={isBusy}
                      >
                        <FolderOpen size={13} /> Open
                      </button>
                    </div>
                  </label>
                </div>
                <div className="p6-toolbar">
                  <label className="p6-checkbox-label">
                    <input
                      type="checkbox"
                      data-testid="checkbox-restore-drop"
                      checked={restoreDropExisting}
                      onChange={(e) => setRestoreDropExisting(e.target.checked)}
                    />
                    Drop existing tables before restore
                  </label>
                  <button
                    type="button"
                    className="p6-btn p6-btn-danger"
                    data-testid="btn-restore-backup"
                    disabled={isBusy || !restoreFilePath.trim()}
                    onClick={handleRestoreBackup}
                  >
                    Restore Snapshot
                  </button>
                </div>
                {restoreResult && (
                  <div className={`p6-result-banner ${restoreResult.success ? 'success' : 'error'}`} data-testid="backup-restore-summary">
                    Restore {restoreResult.success ? 'completed' : 'failed'}:{' '}
                    {restoreResult.restoredTables} table(s), {restoreResult.restoredRows} row(s)
                    {restoreResult.filePath ? ` (${restoreResult.filePath})` : ''}
                    {restoreResult.note ? <div>{restoreResult.note}</div> : null}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 4: Security & Privileges */}
          {activeTab === 'privileges' && (
            <div className="p6-section" data-testid="panel-privileges">
              <div className="p6-form-grid">
                <label>
                  Action
                  <select
                    className="p6-input"
                    data-testid="select-priv-action"
                    value={privAction}
                    onChange={(e) =>
                      setPrivAction(e.target.value as 'grant' | 'revoke' | 'create_user')
                    }
                  >
                    <option value="grant">GRANT</option>
                    <option value="revoke">REVOKE</option>
                    <option value="create_user">CREATE USER</option>
                  </select>
                </label>
                <label>
                  Username
                  <input
                    type="text"
                    className="p6-input"
                    data-testid="input-priv-username"
                    placeholder="e.g. analyst"
                    value={privUsername}
                    onChange={(e) => setPrivUsername(e.target.value)}
                  />
                </label>
                <label>
                  Host
                  <input
                    type="text"
                    className="p6-input"
                    data-testid="input-priv-host"
                    value={privHost}
                    onChange={(e) => setPrivHost(e.target.value)}
                  />
                </label>
                <label>
                  Password
                  <input
                    type="password"
                    className="p6-input"
                    data-testid="input-priv-password"
                    value={privPassword}
                    onChange={(e) => setPrivPassword(e.target.value)}
                  />
                </label>
                <label>
                  Database
                  <input
                    type="text"
                    className="p6-input"
                    data-testid="input-priv-database"
                    value={privDatabase}
                    onChange={(e) => setPrivDatabase(e.target.value)}
                  />
                </label>
                <label>
                  Table
                  <input
                    type="text"
                    className="p6-input"
                    data-testid="input-priv-table"
                    value={privTable}
                    onChange={(e) => setPrivTable(e.target.value)}
                  />
                </label>
              </div>

              <div className="p6-checkbox-group">
                {PRIVILEGE_OPTIONS.map((priv) => (
                  <label key={priv} className="p6-checkbox-label">
                    <input
                      type="checkbox"
                      data-testid={`checkbox-priv-${priv}`}
                      checked={selectedPrivs.includes(priv)}
                      onChange={() => togglePrivilege(priv)}
                    />
                    {priv}
                  </label>
                ))}
              </div>

              <div className="p6-toolbar">
                <label className="p6-checkbox-label">
                  <input
                    type="checkbox"
                    data-testid="checkbox-priv-apply"
                    checked={applyImmediately}
                    onChange={(e) => setApplyImmediately(e.target.checked)}
                  />
                  Apply Immediately
                </label>
                <button
                  type="button"
                  className="p6-btn p6-btn-primary"
                  data-testid="btn-apply-privilege"
                  disabled={isBusy || !privUsername.trim()}
                  onClick={handleManagePrivilege}
                >
                  Generate / Apply
                </button>
              </div>

              {privResult && (
                <pre className="p6-code-preview" data-testid="priv-sql-preview">
                  {privResult.sql}
                </pre>
              )}
            </div>
          )}

          {/* Tab 5: History Log */}
          {activeTab === 'history' && historyPanel}
        </div>
    </DialogShell>
  );
};
