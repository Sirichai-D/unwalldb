import { useState, useEffect } from 'react';
import { GitCompare, Play } from 'lucide-react';
import type { DataCompareResult } from '../../../shared/types/phase6';
import { ConfirmDialog, useSessionLabel } from '../common';
import { StatusBanner, SessionPicker, type BannerState, useOptionalConnection, type SyncScreen } from './screen-shared';

/** Data Sync: its state, and what its tab shows */
export function useDataSyncScreen({ isOpen, sessionId, database, initialTab, executing, setExecuting }: {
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
  // Data Sync state
  const [dataSourceSessionId, setDataSourceSessionId] = useState<string>(sessionId);
  const [dataTargetSessionId, setDataTargetSessionId] = useState<string>(sessionId);
  // the sync is written as SQL statements
  const hasMongoSide = dialectOf(dataSourceSessionId) === 'mongodb' || dialectOf(dataTargetSessionId) === 'mongodb';
  const [dataSourceDb, setDataSourceDb] = useState<string>(database);
  const [dataTargetDb, setDataTargetDb] = useState<string>(database);
  const [dataTableName, setDataTableName] = useState<string>('');
  const [dataResult, setDataResult] = useState<DataCompareResult | null>(null);
  const [confirmExec, setConfirmExec] = useState<boolean>(false);
  const [syncProgressPercent, setSyncProgressPercent] = useState<number>(0);
  const [syncProgressMsg, setSyncProgressMsg] = useState<string>('');
  const sessionLabel = useSessionLabel();
  const [sourceDbs, setSourceDbs] = useState<string[]>([]);
  const [targetDbs, setTargetDbs] = useState<string[]>([]);
  // one table name is compared on both sides
  const [sourceTables, setSourceTables] = useState<string[]>([]);

  useEffect(() => {
    setSourceDbs([]);
    if (!isOpen || !dataSourceSessionId || !window.unwalldbApi?.connection?.listDatabases) return;
    let cancelled = false;
    void window.unwalldbApi.connection
      .listDatabases(dataSourceSessionId)
      .then((dbs) => {
        if (cancelled) return;
        setSourceDbs(dbs);
        if (dbs.length === 1) setDataSourceDb((prev) => prev || dbs[0]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, dataSourceSessionId]);

  useEffect(() => {
    setTargetDbs([]);
    if (!isOpen || !dataTargetSessionId || !window.unwalldbApi?.connection?.listDatabases) return;
    let cancelled = false;
    void window.unwalldbApi.connection
      .listDatabases(dataTargetSessionId)
      .then((dbs) => {
        if (cancelled) return;
        setTargetDbs(dbs);
        if (dbs.length === 1) setDataTargetDb((prev) => prev || dbs[0]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, dataTargetSessionId]);

  useEffect(() => {
    if (isOpen) {
      setDataSourceSessionId(sessionId);
      setDataTargetSessionId(sessionId);
      setDataSourceDb(database);
      setDataTargetDb(database);
      setDataResult(null);
      setBanner(null);
      setIsBusy(false);
    }
  }, [isOpen, sessionId, database, initialTab]);

  useEffect(() => {
    setSourceTables([]);
    setDataTableName('');
    if (!isOpen || !dataSourceSessionId || !dataSourceDb || !window.unwalldbApi?.table?.listObjects) return;
    let cancelled = false;
    void window.unwalldbApi.table
      .listObjects(dataSourceSessionId, dataSourceDb)
      .then((objs) => {
        if (cancelled) return;
        const names = objs
          .filter((o) => o.kind === 'table' || o.kind === 'collection')
          .map((o) => o.name);
        setSourceTables(names);
        setDataTableName(names[0] ?? '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, dataSourceSessionId, dataSourceDb]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.onJobProgress) return;
    return window.unwalldbApi.onJobProgress((ev) => {
      // the other sync screen reports on the same channel
      if (ev.kind === 'sync' && !['sync-structure', 'exec-structure-sync'].includes(ev.jobId)) {
        setSyncProgressPercent(ev.percent);
        if (ev.message) setSyncProgressMsg(ev.message);
      }
    });
  }, [isOpen]);

  const phase6Api = window.unwalldbApi?.phase6;

  // Data Sync handlers
  const handleCompareData = async () => {
    if (!phase6Api?.compareData || isBusy) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await phase6Api.compareData({
        sourceSessionId: dataSourceSessionId.trim(),
        sourceDatabase: dataSourceDb.trim(),
        targetSessionId: dataTargetSessionId.trim(),
        targetDatabase: dataTargetDb.trim(),
        tableName: dataTableName.trim(),
      });
      setDataResult(res);
      setBanner(
        res.success
          ? {
              type: 'success',
              message: `Data diff for "${res.tableName}": ${res.insertCount} insert, ${res.updateCount} update, ${res.deleteCount} delete, ${res.identicalCount} identical.`,
            }
          : { type: 'error', message: res.error || 'Data comparison failed.' }
      );
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleExecDataSync = async () => {
    setConfirmExec(false);
    if (!phase6Api?.executeDataSync || !dataResult || isBusy || executing) return;
    setIsBusy(true);
    setExecuting('Data Sync');
    setSyncProgressPercent(0);
    setSyncProgressMsg('Applying data sync...');
    setBanner(null);
    try {
      const res = await phase6Api.executeDataSync({
        targetSessionId: dataTargetSessionId.trim(),
        targetDatabase: dataTargetDb.trim(),
        tableName: dataResult.tableName,
        sqlStatements: dataResult.syncSqlStatements,
        utcSession: dataResult.utcSession,
        useTransaction: true,
      });
      setBanner(
        res.success
          ? {
              type: 'success',
              message: `Applied ${res.appliedStatements} statement(s) (${res.affectedRows} row(s)) in ${res.executionTimeMs}ms.`,
            }
          : {
              type: 'error',
              message: res.error || res.errors.join('; ') || 'Data sync failed.',
            }
      );
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
      setExecuting(null);
    }
  };

  const confirm = confirmExec && dataResult ? (
    <ConfirmDialog
      title="Execute Data Sync"
      confirmLabel="Execute"
      onCancel={() => setConfirmExec(false)}
      onConfirm={() => void handleExecDataSync()}
    >
      <p>
        Apply to <strong>{dataTargetDb}.{dataResult.tableName}</strong> of <strong>{sessionLabel(dataTargetSessionId)}</strong>:{' '}
        {dataResult.insertCount} insert, {dataResult.updateCount} update, {dataResult.deleteCount} delete.
      </p>
      {dataResult.truncated && (
        <p>
          The diff list was truncated. Only the first {dataResult.syncSqlStatements.length.toLocaleString()} statement(s)
          will be applied; run Compare again afterwards to sync the remaining rows.
        </p>
      )}
    </ConfirmDialog>
  ) : null;

  const view = (
    <>
          <div className="p6-form-grid">
            {/* the result is applied to the picked target: any other choice drops it, and none is made while it is coming */}
            <div className="p6-two-col">
              <SessionPicker
                label="Source Connection"
                value={dataSourceSessionId}
                connectionCtx={connectionCtx}
                disabled={isBusy}
                onChange={(sid) => {
                  setDataSourceSessionId(sid);
                  setDataSourceDb('');
                  setDataResult(null);
                }}
              />
              <SessionPicker
                label="Target Connection"
                value={dataTargetSessionId}
                connectionCtx={connectionCtx}
                disabled={isBusy}
                onChange={(sid) => {
                  setDataTargetSessionId(sid);
                  setDataTargetDb('');
                  setDataResult(null);
                }}
              />
            </div>
            <div className="p6-three-col">
              <div className="p6-field">
                <label>Source Database</label>
                <select
                  className="p6-select"
                  data-testid="select-data-source-db"
                  value={dataSourceDb}
                  disabled={isBusy}
                  onChange={(e) => {
                    setDataSourceDb(e.target.value);
                    setDataResult(null);
                  }}
                >
                  {!dataSourceDb && <option value="">-- Select database --</option>}
                  {!sourceDbs.includes(dataSourceDb) && dataSourceDb && (
                    <option value={dataSourceDb}>{dataSourceDb}</option>
                  )}
                  {sourceDbs.map((db) => (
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
                  data-testid="select-data-target-db"
                  value={dataTargetDb}
                  disabled={isBusy}
                  onChange={(e) => {
                    setDataTargetDb(e.target.value);
                    setDataResult(null);
                  }}
                >
                  {!dataTargetDb && <option value="">-- Select database --</option>}
                  {!targetDbs.includes(dataTargetDb) && dataTargetDb && (
                    <option value={dataTargetDb}>{dataTargetDb}</option>
                  )}
                  {targetDbs.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              </div>
              <div className="p6-field">
                <label>Table Name</label>
                <select
                  className="p6-select"
                  data-testid="select-data-table"
                  value={dataTableName}
                  disabled={isBusy}
                  onChange={(e) => {
                    setDataTableName(e.target.value);
                    setDataResult(null);
                  }}
                >
                  {sourceTables.length === 0 && <option value="">-- No tables --</option>}
                  {!sourceTables.includes(dataTableName) && dataTableName && (
                    <option value={dataTableName}>{dataTableName}</option>
                  )}
                  {sourceTables.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {isBusy && (
              <div className="p6-card" data-testid="sync-compare-progress" style={{ padding: '8px 12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                  <span>{syncProgressMsg || 'Comparing data...'}</span>
                  <strong>{syncProgressPercent}%</strong>
                </div>
                <div style={{ width: '100%', height: 6, background: 'var(--fluent-border-strong)', borderRadius: 3, overflow: 'hidden' }}>
                  <div style={{ width: `${syncProgressPercent}%`, height: '100%', background: 'var(--fluent-accent-primary, #0078d4)', transition: 'width 0.15s ease' }} />
                </div>
              </div>
            )}

            {hasMongoSide && (
              <div className="p6-result-banner error" role="alert" data-testid="data-sync-mongo-warning">
                Data Sync does not support MongoDB connections. Pick a MySQL, PostgreSQL or SQLite connection on both sides.
              </div>
            )}

            <div className="p6-actions-row">
              <button
                type="button"
                className={`p6-btn ${!dataResult ? 'p6-btn-primary' : ''}`}
                disabled={isBusy || hasMongoSide || !dataSourceDb || !dataTargetDb}
                onClick={handleCompareData}
                data-testid="btn-compare-data"
              >
                <GitCompare size={13} /> Compare Data
              </button>
              <button
                type="button"
                className={`p6-btn ${dataResult ? 'p6-btn-primary' : ''}`}
                disabled={isBusy || hasMongoSide || !dataResult || dataResult.syncSqlStatements.length === 0 || executing !== null}
                title={executing && executing !== 'Data Sync' ? `${executing} is executing` : undefined}
                onClick={() => setConfirmExec(true)}
                data-testid="btn-exec-data-sync"
              >
                <Play size={13} /> Apply Sync
              </button>
            </div>

            {dataResult && (
              <>
                <div className="p6-actions-row">
                  <span className="p6-badge p6-badge-insert">Insert: {dataResult.insertCount}</span>
                  <span className="p6-badge p6-badge-update">Update: {dataResult.updateCount}</span>
                  <span className="p6-badge p6-badge-delete">Delete: {dataResult.deleteCount}</span>
                  <span className="p6-badge p6-badge-identical">
                    Identical: {dataResult.identicalCount}
                  </span>
                </div>
                {dataResult.warnings?.map((warning) => (
                  <div key={warning} className="p6-result-banner error" data-testid="data-sync-warning">
                    {warning}
                  </div>
                ))}
                {dataResult.truncated && (
                  <div className="p6-result-banner error" data-testid="data-sync-truncated-warning">
                    Diff list truncated: only the first {dataResult.syncSqlStatements.length.toLocaleString()} statement(s)
                    will be applied. Run Compare again after syncing to apply the remaining rows.
                  </div>
                )}

                <div className="p6-table-wrap">
                  <table className="p6-table">
                    <thead>
                      <tr>
                        <th>PK</th>
                        <th>Action</th>
                        <th>Cell Diffs / SQL Preview</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dataResult.rowDiffs.slice(0, 200).map((diff, idx) => (
                        <tr key={idx}>
                          <td>{JSON.stringify(diff.pk)}</td>
                          <td>
                            <span className={`p6-badge p6-badge-${diff.action}`}>
                              {diff.action}
                            </span>
                          </td>
                          <td>
                            {diff.cellDiffs && diff.cellDiffs.length > 0
                              ? diff.cellDiffs
                                  .map(
                                    (c) =>
                                      `${c.column}: ${JSON.stringify(c.targetValue)} → ${JSON.stringify(c.sourceValue)}`
                                  )
                                  .join('; ')
                              : diff.sqlPreview}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
      <StatusBanner banner={banner} onClose={() => setBanner(null)} />
    </>
  );

  return { view, isBusy, confirm };
}
