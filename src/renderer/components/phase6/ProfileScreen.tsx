import { useState, useEffect } from 'react';
import { BarChart3 } from 'lucide-react';
import type { ColumnProfileResult } from '../../../shared/types/phase6';
import { StatusBanner, SessionPicker, useOptionalConnection, type BannerState } from './screen-shared';

/** Column Profiling: its state, and what its tab shows */
export function useProfileScreen({ isOpen, sessionId: openedSessionId, database: openedDatabase, initialTab, active }: {
  isOpen: boolean;
  /** Its tab is shown: only then does it load databases, tables and columns */
  active: boolean;
  sessionId: string;
  database: string;
  /** Changing it starts the window afresh, as opening does */
  initialTab: string;
}) {
  const connectionCtx = useOptionalConnection();
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<BannerState | null>(null);
  // Column Profiling state: it starts on the connection and database it was opened for
  const [sessionId, setSessionId] = useState<string>(openedSessionId);
  const [database, setDatabase] = useState<string>(openedDatabase);
  const [availableDbs, setAvailableDbs] = useState<string[]>([]);
  const [availableTables, setAvailableTables] = useState<string[]>([]);
  const [profileTable, setProfileTable] = useState<string>('');
  const [profileColumnName, setProfileColumnName] = useState<string>('');
  const [profileResult, setProfileResult] = useState<ColumnProfileResult | null>(null);
  const [availableColumns, setAvailableColumns] = useState<string[]>([]);

  useEffect(() => {
    if (isOpen) {
      setBanner(null);
      setIsBusy(false);
      setSessionId(openedSessionId);
      setDatabase(openedDatabase);
    }
  }, [isOpen, openedSessionId, openedDatabase, initialTab]);

  useEffect(() => {
    setAvailableDbs([]);
    if (!isOpen || !active || !sessionId || !window.unwalldbApi?.connection?.listDatabases) return;
    let cancelled = false;
    void window.unwalldbApi.connection
      .listDatabases(sessionId)
      .then((dbs) => {
        if (cancelled) return;
        setAvailableDbs(dbs);
        setDatabase((prev) => (dbs.includes(prev) ? prev : dbs.length === 1 ? dbs[0] : ''));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, active, sessionId]);

  useEffect(() => {
    setAvailableTables([]);
    if (!isOpen || !active || !sessionId || !database || !window.unwalldbApi?.table?.listObjects) return;
    let cancelled = false;
    void window.unwalldbApi.table
      .listObjects(sessionId, database)
      .then((objs) => {
        if (cancelled) return;
        const names = objs.filter((o) => o.kind === 'table' || o.kind === 'collection').map((o) => o.name);
        setAvailableTables(names);
        setProfileTable((prev) => (names.includes(prev) ? prev : names[0] ?? ''));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, active, sessionId, database]);

  useEffect(() => {
    if (!isOpen || !active || !sessionId || !profileTable.trim() || !window.unwalldbApi?.designer?.getTableSchema) {
      setAvailableColumns([]);
      return;
    }
    let cancelled = false;
    void window.unwalldbApi.designer
      .getTableSchema(sessionId, database || '', profileTable.trim())
      .then((schema) => {
        if (cancelled || !schema?.columns) return;
        const cols = schema.columns.map((c) => c.name);
        setAvailableColumns(cols);
        if (cols.length > 0) {
          setProfileColumnName((prev) => (cols.includes(prev) ? prev : cols[0]));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, active, sessionId, database, profileTable]);

  const phase6Api = window.unwalldbApi?.phase6;

  // Column Profiling handlers
  const handleProfileColumn = async () => {
    if (!phase6Api?.profileColumn || isBusy) return;
    setIsBusy(true);
    setBanner(null);
    try {
      const res = await phase6Api.profileColumn({
        sessionId,
        database,
        table: profileTable.trim(),
        column: profileColumnName.trim(),
        topN: 10,
      });
      setProfileResult(res);
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Column profiling failed.' });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const view = (
    <>
          <div className="p6-form-grid">
            <div className="p6-two-col">
              <SessionPicker
                label="Connection"
                value={sessionId}
                connectionCtx={connectionCtx}
                disabled={isBusy}
                onChange={(sid) => {
                  setSessionId(sid);
                  setDatabase('');
                  setProfileResult(null);
                }}
              />
              <div className="p6-field">
                <label htmlFor="p6-profile-db">Database</label>
                <select
                  id="p6-profile-db"
                  className="p6-input"
                  value={database}
                  disabled={isBusy}
                  onChange={(e) => {
                    setDatabase(e.target.value);
                    setProfileResult(null);
                  }}
                  data-testid="select-profile-db"
                >
                  {!availableDbs.includes(database) && <option value={database}>{database || 'Select database…'}</option>}
                  {availableDbs.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {/* lists, not datalists: Chromium's datalist pop-up does not scroll */}
            <div className="p6-two-col">
              <div className="p6-field">
                <label htmlFor="p6-profile-table">Table</label>
                <select
                  id="p6-profile-table"
                  className="p6-input"
                  value={profileTable}
                  disabled={isBusy}
                  onChange={(e) => {
                    setProfileTable(e.target.value);
                    setProfileResult(null);
                  }}
                  data-testid="input-profile-table"
                >
                  {!availableTables.includes(profileTable) && <option value={profileTable}>{profileTable || 'Select table…'}</option>}
                  {availableTables.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="p6-field">
                <label htmlFor="p6-profile-column">Column</label>
                <select
                  id="p6-profile-column"
                  className="p6-input"
                  value={profileColumnName}
                  disabled={isBusy}
                  onChange={(e) => setProfileColumnName(e.target.value)}
                  data-testid="input-profile-column"
                >
                  {!availableColumns.includes(profileColumnName) && (
                    <option value={profileColumnName}>{profileColumnName || 'Select column…'}</option>
                  )}
                  {availableColumns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="p6-actions-row">
              <button
                type="button"
                className="p6-btn p6-btn-primary"
                disabled={isBusy}
                onClick={handleProfileColumn}
                data-testid="btn-profile-column"
              >
                <BarChart3 size={13} /> Profile Column
              </button>
            </div>

            {profileResult && profileResult.success && (
              <>
                <div className="p6-stat-grid">
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Total Rows</span>
                    <span className="p6-kpi-value">{profileResult.totalRows}</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Null %</span>
                    <span className="p6-kpi-value">{profileResult.nullPercentage.toFixed(1)}%</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Unique %</span>
                    <span className="p6-kpi-value">{profileResult.uniquePercentage.toFixed(1)}%</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Duplicate Count</span>
                    <span className="p6-kpi-value">{profileResult.duplicateCount}</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Min</span>
                    <span className="p6-kpi-value">{String(profileResult.min ?? '—')}</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Max</span>
                    <span className="p6-kpi-value">{String(profileResult.max ?? '—')}</span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Sum</span>
                    <span className="p6-kpi-value">
                      {profileResult.sum !== undefined ? profileResult.sum : '—'}
                    </span>
                  </div>
                  <div className="p6-kpi-card">
                    <span className="p6-kpi-label">Avg</span>
                    <span className="p6-kpi-value">
                      {profileResult.avg !== undefined ? profileResult.avg.toFixed(2) : '—'}
                    </span>
                  </div>
                </div>

                <div className="p6-section-box">
                  <div className="p6-section-header">
                    <span>Top Values Histogram</span>
                  </div>
                  <div className="p6-histogram">
                    {profileResult.topValues.map((tv, idx) => (
                      <div key={idx} className="p6-hist-row">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {tv.value}
                        </span>
                        <div className="p6-hist-bar-track">
                          <div
                            className="p6-hist-bar-fill"
                            style={{ width: `${Math.min(100, Math.max(0, tv.percentage))}%` }}
                          />
                        </div>
                        <span>
                          {tv.count} ({tv.percentage.toFixed(1)}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
      <StatusBanner banner={banner} onClose={() => setBanner(null)} />
    </>
  );

  return { view, isBusy };
}
