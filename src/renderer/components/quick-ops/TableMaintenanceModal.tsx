import React, { useState, useEffect, useRef } from 'react';
import type { DatabaseDialect } from '@shared/types/connection';
import {
  DIALECT_MAINTENANCE_CAPABILITIES,
  type TableMaintenanceOperation,
  type TableMaintenanceRow,
} from '@shared/types/quick-ops';
import './quick-ops.css';

export interface TableMaintenanceModalProps {
  isOpen: boolean;
  sessionId: string;
  database: string;
  table: string;
  dialect: DatabaseDialect;
  onClose: () => void;
  onSuccess?: (operation: string, resultRows: TableMaintenanceRow[]) => void;
}

const OPERATIONS: TableMaintenanceOperation[] = [
  'ANALYZE',
  'CHECK',
  'OPTIMIZE',
  'REPAIR',
  'VACUUM',
];

export const TableMaintenanceModal: React.FC<TableMaintenanceModalProps> = ({
  isOpen,
  sessionId,
  database,
  table,
  dialect,
  onClose,
  onSuccess,
}) => {
  const capabilities =
    DIALECT_MAINTENANCE_CAPABILITIES[dialect] || DIALECT_MAINTENANCE_CAPABILITIES.sqlite;

  const defaultOp: TableMaintenanceOperation =
    OPERATIONS.find((op) => capabilities[op]?.supported) || 'ANALYZE';

  const [selectedOp, setSelectedOp] = useState<TableMaintenanceOperation>(defaultOp);
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(false);
  const [results, setResults] = useState<TableMaintenanceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reset state on open or dialect change
  useEffect(() => {
    if (isOpen) {
      const initialOp = OPERATIONS.find((op) => capabilities[op]?.supported) || 'ANALYZE';
      setSelectedOp(initialOp);
      setIsRunning(false);
      isRunningRef.current = false;
      setResults(null);
      setError(null);
    }
  }, [isOpen, dialect, capabilities]);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRunning) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isRunning, onClose]);

  if (!isOpen) return null;

  const handleRun = async () => {
    if (isRunning || isRunningRef.current) return;

    const opMeta = capabilities[selectedOp];
    if (!opMeta?.supported) {
      setError(`Operation '${selectedOp}' is not supported by ${dialect.toUpperCase()}.`);
      return;
    }

    isRunningRef.current = true;
    setIsRunning(true);
    setError(null);
    setResults(null);

    try {
      if (!window.unwalldbApi?.quickOps) {
        throw new Error('QuickOps API is not available in environment.');
      }

      const res = await window.unwalldbApi.quickOps.maintainTable({
        sessionId,
        database,
        table,
        operation: selectedOp,
      });

      if (!res.success && res.error) {
        throw new Error(res.error);
      }

      const rows = res.resultRows || [];
      setResults(rows);
      onSuccess?.(selectedOp, rows);
    } catch (err: any) {
      setError(err.message || 'An error occurred during table maintenance.');
      setResults(null);
    } finally {
      isRunningRef.current = false;
      setIsRunning(false);
    }
  };

  return (
    <div
      className="quick-ops-overlay"
      data-testid="table-maintenance-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="table-maintenance-title"
    >
      <div className="quick-ops-dialog wide">
        <header className="quick-ops-header">
          <div className="quick-ops-title-group">
            <h2 className="quick-ops-title" id="table-maintenance-title">
              Table Maintenance
            </h2>
            <span className="quick-ops-badge">{table}</span>
            <span className="quick-ops-badge">{dialect}</span>
          </div>
          <button
            type="button"
            className="quick-ops-close-btn"
            onClick={onClose}
            disabled={isRunning}
            aria-label="Close"
            data-testid="maintenance-close-btn"
          >
            ✕
          </button>
        </header>

        <div className="quick-ops-body">
          {error && (
            <div
              className="quick-ops-alert-banner"
              data-testid="maintenance-error-alert"
              role="alert"
            >
              {error}
            </div>
          )}

          <div className="quick-ops-field">
            <span className="quick-ops-label">Select Maintenance Operation</span>
            <div className="quick-ops-ops-list">
              {OPERATIONS.map((op) => {
                const info = capabilities[op];
                const supported = Boolean(info?.supported);
                const isSelected = selectedOp === op;

                return (
                  <label
                    key={op}
                    className={`quick-ops-op-item ${isSelected ? 'selected' : ''} ${
                      !supported ? 'disabled' : ''
                    }`}
                    data-testid={`maintenance-op-item-${op.toLowerCase()}`}
                  >
                    <div className="quick-ops-op-left">
                      <input
                        type="radio"
                        name="maintenance-op"
                        value={op}
                        checked={isSelected}
                        onChange={() => {
                          if (supported) {
                            setSelectedOp(op);
                            setResults(null);
                            setError(null);
                          }
                        }}
                        disabled={!supported || isRunning}
                        data-testid={`maintenance-op-radio-${op.toLowerCase()}`}
                      />
                      <div>
                        <div className="quick-ops-op-name">{op} TABLE</div>
                        <div className="quick-ops-op-desc">
                          {info?.description || op}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`quick-ops-status-badge ${
                        supported ? 'supported' : 'unsupported'
                      }`}
                      data-testid={`maintenance-status-badge-${op.toLowerCase()}`}
                    >
                      {supported ? 'Supported' : info?.hint || 'Not Supported'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Results table */}
          {results && results.length > 0 && (
            <div className="quick-ops-field">
              <span className="quick-ops-label">Execution Results</span>
              <div className="quick-ops-results-container">
                <table
                  className="quick-ops-results-table"
                  data-testid="maintenance-results-table"
                >
                  <thead>
                    <tr>
                      <th>Table</th>
                      <th>Op</th>
                      <th>Type</th>
                      <th>Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((row, index) => {
                      const msgType = (row.Msg_type || row.status || 'status').toLowerCase();
                      const isOk = msgType === 'status' || row.status === 'OK';
                      const isErr = msgType === 'error' || row.status === 'ERROR';
                      const tagClass = isOk
                        ? 'status-ok'
                        : isErr
                        ? 'status-error'
                        : 'status-warning';

                      return (
                        <tr key={index} data-testid={`maintenance-result-row-${index}`}>
                          <td>{row.Table || `${database ? database + '.' : ''}${table}`}</td>
                          <td>{row.Op || row.op || selectedOp.toLowerCase()}</td>
                          <td>
                            <span className={`quick-ops-tag ${tagClass}`}>
                              {row.Msg_type || row.status || 'INFO'}
                            </span>
                          </td>
                          <td>{row.Msg_text || row.message || 'OK'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <footer className="quick-ops-footer">
          {results && results.length > 0 && (
            <button
              type="button"
              className="fluent-btn-secondary"
              onClick={() => {
                const text = results
                  .map(
                    (r) =>
                      `${r.Table || table} | ${r.Op || r.op || selectedOp} | ${r.Msg_type || r.status || 'INFO'} | ${r.Msg_text || r.message || 'OK'}`
                  )
                  .join('\n');
                void navigator.clipboard?.writeText?.(text);
              }}
              data-testid="maintenance-copy-btn"
            >
              Copy Details
            </button>
          )}
          <button
            type="button"
            className="fluent-btn-secondary"
            onClick={onClose}
            disabled={isRunning}
            data-testid="maintenance-cancel-btn"
          >
            {results ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            className="fluent-btn-primary"
            onClick={handleRun}
            disabled={isRunning || !capabilities[selectedOp]?.supported}
            data-testid="run-maintenance-btn"
          >
            {isRunning ? `Running ${selectedOp}...` : 'Run Maintenance'}
          </button>
        </footer>
      </div>
    </div>
  );
};
