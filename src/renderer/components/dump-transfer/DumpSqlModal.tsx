import React, { useState, useEffect, useRef, useMemo } from 'react';
import { FolderOpen, ExternalLink, Square, Search, Upload } from 'lucide-react';
import type { DumpMode, SqlDumpResult } from '../../../shared/types/dump-transfer';
import { useConnection, type ConnectionContextValue } from '../../contexts/ConnectionContext';
import { DialogShell } from '../common';
import './dump-transfer.css';

export interface DumpSqlModalProps {
  isOpen: boolean;
  sessionId: string;
  database?: string;
  availableTables?: string[];
  initialMode?: DumpMode;
  onClose: () => void;
  onSuccess?: (result: SqlDumpResult) => void;
}

function useOptionalConnection(): ConnectionContextValue | null {
  try {
    return useConnection();
  } catch {
    return null;
  }
}

export const DumpSqlModal: React.FC<DumpSqlModalProps> = ({
  isOpen,
  sessionId,
  database = '',
  availableTables,
  initialMode,
  onClose,
  onSuccess,
}) => {
  const connectionCtx = useOptionalConnection();
  const [view, setView] = useState<'settings' | 'progress'>('settings');
  const [mode, setMode] = useState<DumpMode>(initialMode || 'structure_and_data');
  const [discoveredTables, setDiscoveredTables] = useState<string[]>([]);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [objectSearch, setObjectSearch] = useState<string>('');
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [filePath, setFilePath] = useState<string>('');
  const [includeDropTable, setIncludeDropTable] = useState<boolean>(false);
  const [disableForeignKeyChecks, setDisableForeignKeyChecks] = useState<boolean>(false);
  const [batchSize, setBatchSize] = useState<number>(500);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const [result, setResult] = useState<SqlDumpResult | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setView('settings');
      setMode(initialMode || 'structure_and_data');
      const initialList = availableTables && availableTables.length > 0 ? availableTables : [];
      setDiscoveredTables(initialList);
      setSelectedTables(initialList);
      setObjectSearch('');
      setIsSearchOpen(false);
      setIncludeDropTable(false);
      setDisableForeignKeyChecks(false);
      setResult(null);
      setControlMessage(null);
      setIsRunning(false);
      activeJobIdRef.current = null;
    }
  }, [isOpen, availableTables, initialMode]);

  useEffect(() => {
    if (!isOpen || !sessionId || !database) return;
    if (availableTables && availableTables.length > 0) return;

    let cancelled = false;
    const loadObjects = async () => {
      if (window.unwalldbApi?.table?.listObjects) {
        try {
          const objs = await window.unwalldbApi.table.listObjects(sessionId, database);
          if (cancelled) return;
          const names = objs
            .filter((o) => o.kind === 'table' || o.kind === 'view' || o.kind === 'collection')
            .map((o) => o.name);
          setDiscoveredTables(names);
          setSelectedTables((prev) => (prev.length > 0 ? prev : names));
          return;
        } catch {
          // Fallback to query if needed
        }
      }

      if (!window.unwalldbApi?.query?.execute) return;
      const sql =
        database === 'main'
          ? `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`
          : `SHOW FULL TABLES FROM \`${database.replace(/`/g, '``')}\`;`;
      try {
        const res = await window.unwalldbApi.query.execute({ sessionId, database, sql });
        if (cancelled || !res.success || !res.results?.[0]?.rows) return;
        const names = res.results[0].rows
          .map((row: Record<string, any>) => {
            const val = row.name ?? row.table_name ?? Object.values(row)[0];
            return val !== undefined && val !== null ? String(val) : '';
          })
          .filter(Boolean);
        setDiscoveredTables(names);
        setSelectedTables((prev) => (prev.length > 0 ? prev : names));
      } catch {
        // Ignore discovery errors
      }
    };

    void loadObjects();
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database, availableTables]);

  const filteredTables = useMemo(() => {
    const q = objectSearch.trim().toLowerCase();
    if (!q) return discoveredTables;
    return discoveredTables.filter((t) => t.toLowerCase().includes(q));
  }, [discoveredTables, objectSearch]);

  const handleToggleTable = (tableName: string) => {
    if (isRunning) return;
    setSelectedTables((prev) =>
      prev.includes(tableName) ? prev.filter((t) => t !== tableName) : [...prev, tableName]
    );
  };

  const handleBrowseSave = async () => {
    if (isRunning || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: 'Save SQL Dump File',
      defaultPath: `${database || 'database'}_dump.sql`,
      filters: [
        { name: 'SQL Files (*.sql)', extensions: ['sql'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setFilePath(picked.filePath);
    }
  };

  const handleRevealFile = async () => {
    const target = result?.filePath || filePath.trim();
    if (!target || !window.unwalldbApi?.dialog?.revealFile) return;
    await window.unwalldbApi.dialog.revealFile(target);
  };

  // An empty selection must never reach the service: it would dump every table
  const startBlocker = !sessionId
    ? 'No connection.'
    : selectedTables.length === 0
      ? 'Select at least one table.'
      : null;

  const handleStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isRunning || startBlocker !== null || !window.unwalldbApi?.dumpTransfer?.dumpSql) {
      return;
    }

    const jobId = `dump_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    activeJobIdRef.current = jobId;
    setIsRunning(true);
    setControlMessage(null);
    setResult(null);
    setView('progress');

    try {
      const res = await window.unwalldbApi.dumpTransfer.dumpSql({
        jobId,
        sessionId,
        database: database || undefined,
        tables: selectedTables,
        mode,
        filePath: filePath.trim() || undefined,
        includeDropTable,
        disableForeignKeyChecks,
        batchSize: Math.max(1, Number(batchSize) || 500),
      });
      setResult(res);
      if (res.success) {
        onSuccess?.(res);
      }
    } catch (err: any) {
      setResult({
        jobId,
        success: false,
        tableCount: 0,
        rowCount: 0,
        elapsedMs: 0,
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
    if (ctrl.applied) {
      setControlMessage('Cancellation requested...');
    } else {
      setControlMessage(`Export job status: ${ctrl.status}`);
    }
  };

  const session = connectionCtx?.activeSessions?.get(sessionId);
  const profile = session ? connectionCtx?.profiles.find((p) => p.id === session.profileId) : undefined;
  const connectionLabel = profile?.name || sessionId || 'No connection';

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Upload size={16} />
          Export SQL File (Dump)
        </span>
      }
      titleId="dump-modal-title"
      size="lg"
      targetSummary={database ? `Database: ${database}` : 'Active Connection'}
      isBusy={isRunning}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isRunning) onClose();
      }}
      dataTestId="dump-sql-modal"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
          <div>
            {view === 'progress' && !isRunning && (
              <button
                type="button"
                className="dt-btn"
                onClick={() => setView('settings')}
                data-testid="dump-back-btn"
              >
                Back to Settings
              </button>
            )}
            {view === 'settings' && startBlocker && (
              <span className="dt-hint" data-testid="dump-start-blocker">
                {startBlocker}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="dt-btn" onClick={onClose} disabled={isRunning}>
              Close
            </button>
            <button
              type="button"
              className="dt-btn dt-btn-primary"
              data-testid="dump-start-btn"
              onClick={() => void handleStart()}
              disabled={isRunning || startBlocker !== null}
              style={view === 'settings' ? undefined : { display: 'none' }}
            >
              {isRunning ? 'Exporting...' : `Dump ${selectedTables.length || ''} Table(s)`}
            </button>
          </div>
        </div>
      }
    >
      {/* Settings: everything on one page */}
      <div className="dt-step-panel dt-form-grid" data-active={view === 'settings'}>
        <div className="dt-route-summary" data-testid="dump-source-summary">
          Dumping from <strong>{connectionLabel}</strong> / <strong>{database || 'default'}</strong>
        </div>

        <div className="dt-side-by-side">
          <div className="dt-mapping-box" data-testid="dump-tables-box">
            <div className="dt-mapping-header">
              <span>
                Tables ({selectedTables.length} of {discoveredTables.length} selected)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {isSearchOpen || objectSearch ? (
                  <input
                    type="text"
                    className="dt-input dt-search-input"
                    aria-label="Filter tables"
                    placeholder="Filter tables..."
                    autoFocus
                    value={objectSearch}
                    disabled={isRunning}
                    onChange={(e) => setObjectSearch(e.target.value)}
                    onBlur={() => setIsSearchOpen(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setObjectSearch('');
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
                    data-testid="dump-table-search-btn"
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
                  data-testid="dump-select-all-btn"
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={isRunning || selectedTables.length === 0}
                  onClick={() => setSelectedTables([])}
                  data-testid="dump-clear-btn"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="dt-mapping-list dt-mapping-list-tall">
              {filteredTables.length === 0 ? (
                <div className="dt-hint" style={{ padding: 8 }}>
                  {discoveredTables.length === 0
                    ? 'No objects discovered in this database.'
                    : 'No table matches the filter.'}
                </div>
              ) : (
                filteredTables.map((tbl) => (
                  <label key={tbl} className="dt-mapping-row">
                    <input
                      type="checkbox"
                      checked={selectedTables.includes(tbl)}
                      disabled={isRunning}
                      onChange={() => handleToggleTable(tbl)}
                    />
                    <span>{tbl}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="dt-route-card">
            <div className="dt-field">
              <label htmlFor="dump-mode-select">Export Scope</label>
              <select
                id="dump-mode-select"
                className="dt-select"
                data-testid="dump-mode-select"
                value={mode}
                disabled={isRunning}
                onChange={(e) => setMode(e.target.value as DumpMode)}
              >
                <option value="structure_and_data">Structure and Data</option>
                <option value="structure_only">Structure Only</option>
              </select>
            </div>

            <div className="dt-field">
              <label htmlFor="dump-filepath-input">Destination .sql File Path</label>
              <div className="dt-input-row">
                <input
                  id="dump-filepath-input"
                  type="text"
                  className="dt-input"
                  data-testid="dump-filepath-input"
                  placeholder={`Choose when you start, e.g. ${database || 'database'}_dump.sql`}
                  value={filePath}
                  disabled={isRunning}
                  onChange={(e) => setFilePath(e.target.value)}
                />
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => void handleBrowseSave()}
                  disabled={isRunning}
                  data-testid="dump-browse-btn"
                >
                  <FolderOpen size={14} /> Browse
                </button>
              </div>
            </div>
          </div>
        </div>

        <details className="dt-advanced" data-testid="dump-advanced">
          <summary>Advanced Options</summary>
          <div className="dt-form-grid" style={{ marginTop: 8 }}>
            <div className="dt-field">
              <label htmlFor="dump-batch-size">INSERT Batch Size</label>
              <input
                id="dump-batch-size"
                type="number"
                min={1}
                className="dt-input"
                data-testid="dump-batch-size-input"
                value={batchSize}
                disabled={isRunning}
                onChange={(e) => setBatchSize(Number(e.target.value) || 500)}
              />
            </div>

            <label className="dt-checkbox-row">
              <input
                type="checkbox"
                data-testid="dump-drop-checkbox"
                checked={includeDropTable}
                disabled={isRunning}
                onChange={(e) => setIncludeDropTable(e.target.checked)}
              />
              Include DROP TABLE IF EXISTS statements
            </label>
            <div className="dt-hint">
              Note: Including DROP TABLE only adds drop statements to the generated .sql file; it does not modify your source database now.
            </div>

            <label className="dt-checkbox-row">
              <input
                type="checkbox"
                data-testid="dump-fk-checkbox"
                checked={disableForeignKeyChecks}
                disabled={isRunning}
                onChange={(e) => setDisableForeignKeyChecks(e.target.checked)}
              />
              Wrap script with foreign key checks disabled
            </label>
          </div>
        </details>
      </div>

      {/* Progress & Result */}
      <div className="dt-step-panel dt-form-grid" data-active={view === 'progress'}>
        {isRunning && (
          <div className="dt-review-card">
            <div>Exporting {selectedTables.length} object(s) to SQL...</div>
            {controlMessage && <div className="dt-hint">{controlMessage}</div>}
            <div>
              <button
                type="button"
                className="dt-btn"
                onClick={() => void handleCancelJob()}
                data-testid="dump-cancel-job-btn"
              >
                <Square size={14} /> Stop Export
              </button>
            </div>
          </div>
        )}

        {result && (
          <div
            className={`dt-result-banner ${result.success ? 'success' : 'error'}`}
            data-testid="dump-result-banner"
          >
            {result.success ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div>
                  Dumped {result.tableCount} table(s), {result.rowCount} row(s) to{' '}
                  {result.filePath || 'file'} ({result.elapsedMs} ms)
                </div>
                {result.filePath && Boolean(window.unwalldbApi?.dialog) && (
                  <div>
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => void handleRevealFile()}
                      data-testid="dump-reveal-btn"
                    >
                      <ExternalLink size={14} /> Reveal File
                    </button>
                  </div>
                )}
              </div>
            ) : result.cancelled ? (
              'Export cancelled.'
            ) : (
              `Export failed: ${result.error || 'Unknown error'}`
            )}
          </div>
        )}
      </div>
    </DialogShell>
  );
};
