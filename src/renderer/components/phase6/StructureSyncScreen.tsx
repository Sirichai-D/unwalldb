import { useState, useEffect } from 'react';
import { GitCompare, Play } from 'lucide-react';
import type { StructureCompareResult } from '../../../shared/types/phase6';
import { ConfirmDialog, useSessionLabel } from '../common';
import { StatusBanner, SessionPicker, type BannerState, useOptionalConnection, type SyncScreen } from './screen-shared';
// DROP NOT NULL / DROP DEFAULT remove no data; quoted names and comments are not keywords
const isDropStatement = (ddl: string) =>
  /\bDROP\b/i.test(
    ddl
      .replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`/g, ' x ')
      .replace(/--.*$/gm, '')
      .replace(/\bDROP\s+(NOT\s+NULL|DEFAULT)\b/gi, '')
  );

/** The two halves of a primary key change: adding the new key fails unless the old one is dropped */
const primaryKeyChangeOf = (ddl: string) =>
  /^ALTER TABLE (.+?) (?:DROP PRIMARY KEY|ADD PRIMARY KEY|DROP CONSTRAINT IF EXISTS .*_pkey"?;|ADD CONSTRAINT .+? PRIMARY KEY)/.exec(
    ddl
  )?.[1];

const statementsPairedWith = (statements: string[], idx: number) => {
  const key = primaryKeyChangeOf(statements[idx]);
  if (!key) return [idx];
  return statements.flatMap((s, i) => (primaryKeyChangeOf(s) === key ? [i] : []));
};

/** Structure Sync: its state, and what its tab shows */
export function useStructureSyncScreen({ isOpen, sessionId, database, initialTab, executing, setExecuting }: {
  isOpen: boolean;
  sessionId: string;
  database: string;
  /** Changing it starts the window afresh, as opening does */
  initialTab: string;
  /** The screen writing to a database right now: only one may */
  executing: SyncScreen | null;
  setExecuting: (screen: SyncScreen | null) => void;
}) {
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const connectionCtx = useOptionalConnection();
  const dialectOf = (sid: string) => {
    const info = connectionCtx?.activeSessions.get(sid);
    return info ? connectionCtx?.profiles.find((p) => p.id === info.profileId)?.dialect : undefined;
  };
  // Structure Sync state
  const [structSourceSessionId, setStructSourceSessionId] = useState<string>(sessionId);
  const [structSourceDb, setStructSourceDb] = useState<string>(database);
  const [structTargetSessionId, setStructTargetSessionId] = useState<string>(sessionId);
  // DDL is generated per dialect: comparing MySQL with PostgreSQL yields ALTERs for columns that already match
  const structSourceDialect = dialectOf(structSourceSessionId);
  const structTargetDialect = dialectOf(structTargetSessionId);
  const crossDialectStruct = Boolean(structSourceDialect && structTargetDialect && structSourceDialect !== structTargetDialect);
  const [structTargetDb, setStructTargetDb] = useState<string>(database);
  const [structSourceDbs, setStructSourceDbs] = useState<string[]>([]);
  const [structTargetDbs, setStructTargetDbs] = useState<string[]>([]);
  const [structTables, setStructTables] = useState<string[]>([]);
  const [selectedStructTables, setSelectedStructTables] = useState<string[]>([]);
  const [includeDropTargetOnly, setIncludeDropTargetOnly] = useState<boolean>(false);
  const [structResult, setStructResult] = useState<StructureCompareResult | null>(null);
  const [selectedDdlIndices, setSelectedDdlIndices] = useState<Set<number>>(new Set());
  const [confirmExec, setConfirmExec] = useState<boolean>(false);
  const sessionLabel = useSessionLabel();
  const [syncProgressPercent, setSyncProgressPercent] = useState<number>(0);
  const [syncProgressMsg, setSyncProgressMsg] = useState<string>('');

  useEffect(() => {
    if (isOpen) {
      setStructSourceSessionId(sessionId);
      setStructTargetSessionId(sessionId);
      setStructSourceDb(database);
      setStructTargetDb(database);
      setIncludeDropTargetOnly(false);
      setBanner(null);
      setIsBusy(false);
    }
  }, [isOpen, sessionId, database, initialTab]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.onJobProgress) return;
    return window.unwalldbApi.onJobProgress((ev) => {
      // the other sync screen reports on the same channel
      if (ev.kind === 'sync' && !['sync-data', 'exec-data-sync'].includes(ev.jobId)) {
        setSyncProgressPercent(ev.percent);
        if (ev.message) setSyncProgressMsg(ev.message);
      }
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !structSourceSessionId || !window.unwalldbApi?.connection?.listDatabases) return;
    let cancelled = false;
    void window.unwalldbApi.connection
      .listDatabases(structSourceSessionId)
      .then((dbs) => {
        if (!cancelled) setStructSourceDbs(dbs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, structSourceSessionId]);

  useEffect(() => {
    if (!isOpen || !structTargetSessionId || !window.unwalldbApi?.connection?.listDatabases) return;
    let cancelled = false;
    void window.unwalldbApi.connection
      .listDatabases(structTargetSessionId)
      .then((dbs) => {
        if (!cancelled) setStructTargetDbs(dbs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, structTargetSessionId]);

  useEffect(() => {
    if (!isOpen || !structSourceSessionId || !structSourceDb || !window.unwalldbApi?.table?.listObjects) {
      setStructTables([]);
      return;
    }
    let cancelled = false;
    void window.unwalldbApi.table
      .listObjects(structSourceSessionId, structSourceDb)
      .then((objs) => {
        if (cancelled) return;
        const names = objs
          .filter((o) => o.kind === 'table' || o.kind === 'collection')
          .map((o) => o.name);
        setStructTables(names);
        setSelectedStructTables(names);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, structSourceSessionId, structSourceDb]);

  const phase6Api = window.unwalldbApi?.phase6;

  // Structure Sync handlers
  const handleCompareStructure = async () => {
    if (!phase6Api?.compareStructure || isBusy) return;
    setIsBusy(true);
    setSyncProgressPercent(0);
    setSyncProgressMsg('Comparing structure...');
    setBanner(null);
    try {
      const res = await phase6Api.compareStructure({
        sourceSessionId: structSourceSessionId.trim(),
        sourceDatabase: structSourceDb.trim(),
        targetSessionId: structTargetSessionId.trim(),
        targetDatabase: structTargetDb.trim(),
        includeDropTargetOnly,
        tables: selectedStructTables.length > 0 ? selectedStructTables : undefined,
      });
      setStructResult(res);
      // DROPs are opt-in, along with whatever cannot run without them
      const all = res.totalDdlStatements;
      setSelectedDdlIndices(
        new Set(all.map((_, idx) => idx).filter((idx) => !statementsPairedWith(all, idx).some((i) => isDropStatement(all[i]))))
      );
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Structure comparison failed.' });
      } else {
        setBanner({
          type: 'success',
          message: `Compared ${res.items.length} table(s) in ${res.executionTimeMs}ms (${res.totalDdlStatements.length} DDL statement(s)).`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleDdl = (idx: number) => {
    const paired = statementsPairedWith(structResult?.totalDdlStatements ?? [], idx);
    setSelectedDdlIndices((prev) => {
      const next = new Set(prev);
      const select = !next.has(idx);
      for (const i of paired) {
        if (select) next.add(i);
        else next.delete(i);
      }
      return next;
    });
  };

  const selectedStatements = () =>
    (structResult?.totalDdlStatements ?? []).filter((_, idx) => selectedDdlIndices.has(idx));

  const handleExecStructureSync = async () => {
    setConfirmExec(false);
    if (!phase6Api?.executeStructureSync || !structResult || isBusy || executing) return;
    const statements = selectedStatements();
    setIsBusy(true);
    setExecuting('Structure Sync');
    setSyncProgressPercent(0);
    setSyncProgressMsg('Executing structure sync...');
    setBanner(null);
    try {
      const res = await phase6Api.executeStructureSync({
        targetSessionId: structTargetSessionId.trim(),
        targetDatabase: structTargetDb.trim(),
        ddlStatements: statements,
      });
      setBanner(
        res.success
          ? {
              type: 'success',
              message: `Executed ${res.executedStatements} DDL statement(s) in ${res.executionTimeMs}ms.`,
            }
          : {
              type: 'error',
              message: res.error || res.errors.join('; ') || 'Structure sync failed.',
            }
      );
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
      setExecuting(null);
    }
  };

  const dropCount = selectedStatements().filter(isDropStatement).length;
  const confirm = confirmExec ? (
    <ConfirmDialog
      title="Execute Structure Sync"
      confirmLabel="Execute"
      onCancel={() => setConfirmExec(false)}
      onConfirm={() => void handleExecStructureSync()}
    >
      <p>
        Run {selectedStatements().length} statement(s) on database <strong>{structTargetDb}</strong> of{' '}
        <strong>{sessionLabel(structTargetSessionId)}</strong>.
      </p>
      <p>
        {dropCount === 0
          ? 'None of them is a DROP.'
          : `${dropCount} DROP statement(s) are selected. What they remove cannot be recovered.`}
      </p>
    </ConfirmDialog>
  ) : null;

  const view = (
    <>
          <div className="p6-form-grid">
            <div className="p6-two-col">
              <SessionPicker
                label="Source Connection"
                value={structSourceSessionId}
                connectionCtx={connectionCtx}
                onChange={(sid) => {
                  setStructSourceSessionId(sid);
                  setStructResult(null);
                }}
              />
              <SessionPicker
                label="Target Connection"
                value={structTargetSessionId}
                connectionCtx={connectionCtx}
                onChange={(sid) => {
                  setStructTargetSessionId(sid);
                  setStructResult(null);
                }}
              />
            </div>
            <div className="p6-two-col">
              <div className="p6-field">
                <label>Source Database</label>
                <select
                  className="p6-select"
                  data-testid="select-struct-source-db"
                  value={structSourceDb}
                  onChange={(e) => {
                    setStructSourceDb(e.target.value);
                    setStructResult(null);
                  }}
                >
                  {!structSourceDbs.includes(structSourceDb) && structSourceDb && (
                    <option value={structSourceDb}>{structSourceDb}</option>
                  )}
                  {structSourceDbs.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              </div>
              <div className="p6-field">
                <label>Target Database</label>
                <select
                  className="p6-select"
                  data-testid="select-struct-target-db"
                  value={structTargetDb}
                  onChange={(e) => {
                    setStructTargetDb(e.target.value);
                    setStructResult(null);
                  }}
                >
                  {!structTargetDbs.includes(structTargetDb) && structTargetDb && (
                    <option value={structTargetDb}>{structTargetDb}</option>
                  )}
                  {structTargetDbs.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {structTables.length > 0 && (
              <div className="p6-section-box" data-testid="struct-table-selector">
                <div className="p6-section-header">
                  <span>
                    Tables to Compare ({selectedStructTables.length}/{structTables.length})
                  </span>
                  <div style={{ display: 'inline-flex', gap: 6 }}>
                    <button
                      type="button"
                      className="p6-btn p6-btn-sm"
                      disabled={isBusy}
                      onClick={() => setSelectedStructTables([...structTables])}
                      data-testid="btn-struct-select-all"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="p6-btn p6-btn-sm"
                      disabled={isBusy}
                      onClick={() => setSelectedStructTables([])}
                      data-testid="btn-struct-clear-all"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
                    gap: '6px 12px',
                    maxHeight: 130,
                    overflowY: 'auto',
                    paddingTop: 6,
                  }}
                >
                  {structTables.map((tbl) => (
                    <label key={tbl} className="p6-checkbox-row" title={tbl}>
                      <input
                        type="checkbox"
                        checked={selectedStructTables.includes(tbl)}
                        disabled={isBusy}
                        onChange={() =>
                          setSelectedStructTables((prev) =>
                            prev.includes(tbl) ? prev.filter((t) => t !== tbl) : [...prev, tbl]
                          )
                        }
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tbl}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {isBusy && (
              <div className="p6-card" data-testid="sync-compare-progress" style={{ padding: '8px 12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                  <span>{syncProgressMsg || 'Comparing...'}</span>
                  <strong>{syncProgressPercent}%</strong>
                </div>
                <div style={{ width: '100%', height: 6, background: 'var(--fluent-border-strong)', borderRadius: 3, overflow: 'hidden' }}>
                  <div style={{ width: `${syncProgressPercent}%`, height: '100%', background: 'var(--fluent-accent-primary, #0078d4)', transition: 'width 0.15s ease' }} />
                </div>
              </div>
            )}

            <div className="p6-actions-row" style={{ justifyContent: 'space-between' }}>
              <label className="p6-checkbox-row">
                <input
                  type="checkbox"
                  checked={includeDropTargetOnly}
                  onChange={(e) => setIncludeDropTargetOnly(e.target.checked)}
                />
                Include DROP TABLE for target-only tables
              </label>
              {crossDialectStruct && (
                <div className="p6-error" role="alert" data-testid="struct-cross-dialect-warning">
                  Structure Sync compares connections of the same database type. Use Transfer Data to copy tables
                  between {structSourceDialect} and {structTargetDialect}.
                </div>
              )}
              <div className="p6-actions-row">
                <button
                  type="button"
                  className={`p6-btn ${!structResult ? 'p6-btn-primary' : ''}`}
                  disabled={isBusy || crossDialectStruct}
                  onClick={handleCompareStructure}
                  data-testid="btn-compare-structure"
                >
                  <GitCompare size={13} /> Compare Structure
                </button>
                <button
                  type="button"
                  className={`p6-btn ${structResult ? 'p6-btn-primary' : ''}`}
                  disabled={isBusy || crossDialectStruct || !structResult || selectedDdlIndices.size === 0 || executing !== null}
                  title={executing && executing !== 'Structure Sync' ? `${executing} is executing` : undefined}
                  onClick={() => setConfirmExec(true)}
                  data-testid="btn-exec-structure-sync"
                >
                  <Play size={13} /> Execute Sync
                </button>
              </div>
            </div>

            {structResult && (
              <>
                <div className="p6-table-wrap">
                  <table className="p6-table">
                    <thead>
                      <tr>
                        <th>Table</th>
                        <th>Status</th>
                        <th>Summary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {structResult.items.map((item) => (
                        <tr key={item.tableName}>
                          <td>{item.tableName}</td>
                          <td>
                            <span className={`p6-badge p6-badge-${item.status}`}>
                              {item.status}
                            </span>
                          </td>
                          <td>{item.summary}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {structResult.totalDdlStatements.length > 0 && (
                  <div className="p6-section-box">
                    <div className="p6-section-header">
                      <span>Selectable DDL Statements ({selectedDdlIndices.size}/{structResult.totalDdlStatements.length})</span>
                    </div>
                    {structResult.totalDdlStatements.map((ddl, idx) => (
                      <label key={idx} className="p6-checkbox-row" style={{ alignItems: 'flex-start' }}>
                        <input
                          type="checkbox"
                          checked={selectedDdlIndices.has(idx)}
                          onChange={() => handleToggleDdl(idx)}
                          data-testid={`ddl-check-${idx}`}
                        />
                        <pre className="p6-pre-box" style={{ flex: 1 }}>{ddl}</pre>
                      </label>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
      <StatusBanner banner={banner} onClose={() => setBanner(null)} />
    </>
  );

  return { view, isBusy, confirm };
}
