import React, { useEffect, useSyncExternalStore } from 'react';
import { Database, Clock, Server, Loader2 } from 'lucide-react';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import type { DatabaseDialect, EnvironmentType } from '@shared/types/workspace';
import type { ConnectionStatus } from '@shared/types/connection';
import { runningExports } from '../query/running-exports';
import './StatusBar.css';

export interface StatusBarConnection {
  dialect: DatabaseDialect | null;
  connectionName: string | null;
  environment: EnvironmentType;
  status: ConnectionStatus;
  /** Why it is in that status, such as the error */
  detail?: string;
}

const STATUS_TEXT: Record<ConnectionStatus, string | null> = {
  CONNECTED: null,
  CONNECTING: 'Connecting…',
  DISCONNECTING: 'Disconnecting…',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Connection error',
};

export interface StatusBarProps {
  /** The active tab's connection, null if it has none; left out, the one last written to the workspace status */
  connection?: StatusBarConnection | null;
  version?: string;
  onAboutClick?: () => void;
  /** A newer release the user has not hidden */
  updateVersion?: string;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  connection,
  version,
  onAboutClick,
  updateVersion,
  onUpdateClick,
  onUpdateDismiss,
}) => {
  const { statusBarState } = useWorkspace();
  const exportIds = useSyncExternalStore(runningExports.subscribe, runningExports.get);
  const exportRows = useSyncExternalStore(runningExports.subscribe, runningExports.getProgress);
  // Subscribed here, not in the result pane: the Status Bar outlives the query tabs
  useEffect(
    () =>
      window.unwalldbApi?.export?.onQueryExportProgress?.((p) =>
        runningExports.setProgress(p.queryId, p.rowCount)
      ),
    []
  );
  const {
    rowCount,
    totalRowCount,
    totalIsLowerBound,
    selectedRowCount,
    latencyMs,
    statusMessage,
    isQueryRunning,
    jobProgress,
  } = statusBarState;
  const { dialect, connectionName, environment } = connection ?? statusBarState;
  const stateText = connection ? STATUS_TEXT[connection.status] : null;

  const getDialectLabel = (d: DatabaseDialect | null): string => {
    switch (d) {
      case 'mysql':
        return 'MySQL';
      case 'postgres':
        return 'PostgreSQL';
      case 'sqlite':
        return 'SQLite';
      case 'mongodb':
        return 'MongoDB';
      default:
        return 'Disconnected';
    }
  };

  const getDialectColor = (d: DatabaseDialect | null): string => {
    switch (d) {
      case 'mysql':
        return 'var(--dialect-color-mysql)';
      case 'postgres':
        return 'var(--dialect-color-postgres)';
      case 'sqlite':
        return 'var(--dialect-color-sqlite)';
      case 'mongodb':
        return 'var(--dialect-color-mongodb)';
      default:
        return 'var(--dialect-color-none)';
    }
  };

  const getEnvColor = (env: EnvironmentType): string => {
    switch (env) {
      case 'prod':
        return '#d13438';
      case 'staging':
        return '#d83b01';
      case 'dev':
      default:
        return '#107c41';
    }
  };

  const dialectLabel = connection === null ? 'No connection' : getDialectLabel(dialect);

  const formattedRows = rowCount.toLocaleString();
  const rowBaseText =
    totalRowCount !== undefined
      ? `Rows: ${formattedRows}/${totalRowCount.toLocaleString()}${totalIsLowerBound ? '+' : ''}`
      : `Rows: ${formattedRows}`;
  const rowStatsText =
    selectedRowCount > 0
      ? `${rowBaseText} / ${selectedRowCount.toLocaleString()} selected`
      : rowBaseText;

  return (
    <footer
      className="fluent-status-bar"
      data-testid="status-bar"
      role="status"
      aria-label="Application Status"
    >
      <div className="status-bar-left">
        {/* Dialect Badge */}
        <div
          className="status-item status-dialect-badge"
          data-testid="status-dialect-badge"
          title={connection === null ? dialectLabel : `Active Dialect: ${dialectLabel}`}
        >
          <Database size={12} style={{ color: getDialectColor(connection === null ? null : dialect) }} />
          <span>{dialectLabel}</span>
        </div>

        {/* Connection Name & Environment */}
        {connection !== null && connectionName && (
          <div
            className="status-item status-connection"
            data-testid="status-connection-name"
            title={`Connection: ${connectionName} (${environment})`}
          >
            <Server size={12} />
            <span
              className="status-env-dot"
              data-testid="status-env-badge"
              style={{ backgroundColor: getEnvColor(environment) }}
              title={`Environment: ${environment}`}
            />
            <span>{connectionName}</span>
          </div>
        )}

        {stateText && (
          <div
            className={`status-item${connection?.status === 'ERROR' ? ' status-connection-error' : ''}`}
            data-testid="status-connection-state"
            title={connection?.detail || stateText}
          >
            {stateText}
          </div>
        )}

        {/* Status Message + Query Running Indicator */}
        <div
          className="status-item status-message"
          data-testid="status-message"
        >
          {isQueryRunning && (
            <Loader2
              size={12}
              className="status-spinner"
              data-testid="status-query-spinner"
              aria-label="Running query"
            />
          )}
          <span>{statusMessage}</span>
        </div>

        {/* Running exports stay cancellable after their query tab is closed or switched away */}
        {exportIds.map((id, index) => (
          // aria-live off: the footer is a live region and the ticking count would be announced repeatedly
          <div className="status-item status-export-pill" key={id} aria-live="off">
            <Loader2 size={12} className="status-spinner" />
            <span>
              Exporting{exportIds.length > 1 ? ` #${index + 1}` : ''}…
              {exportRows[id] !== undefined ? ` ${exportRows[id].toLocaleString()} rows` : ''}
            </span>
            <button
              type="button"
              className="status-pagination-select"
              data-testid="status-export-cancel-btn"
              onClick={() => window.unwalldbApi?.query?.cancel(id)}
            >
              Cancel export
            </button>
          </div>
        ))}

        {/* Background Job Progress (%) */}
        {jobProgress && (
          <div
            className="status-item status-job-progress"
            data-testid="status-job-progress"
            title={`${jobProgress.label} (${jobProgress.percent}%)`}
          >
            <span className="status-job-label">{jobProgress.label}</span>
            <div className="status-job-bar-track">
              <div
                className="status-job-bar-fill"
                style={{ width: `${Math.max(0, Math.min(100, jobProgress.percent))}%` }}
              />
            </div>
            <span className="status-job-percent">{Math.round(jobProgress.percent)}%</span>
          </div>
        )}
      </div>

      <div className="status-bar-right">
        {/* Latency Timer */}
        <div
          className="status-item status-latency"
          data-testid="status-latency"
          title="Query Latency"
        >
          <Clock size={12} />
          <span>{latencyMs !== null ? `${latencyMs} ms` : '-- ms'}</span>
        </div>

        {/* Row Statistics */}
        <div
          className="status-item status-row-stats"
          data-testid="status-row-stats"
          title="Row Statistics"
        >
          <span>{rowStatsText}</span>
        </div>

        {updateVersion && (
          <div className="status-item" data-testid="status-update">
            <button
              type="button"
              className="status-version-btn status-update-link"
              data-testid="status-update-btn"
              title="Open the download page"
              onClick={onUpdateClick}
            >
              Update available: v{updateVersion}
            </button>
            <button
              type="button"
              className="status-version-btn"
              data-testid="status-update-dismiss-btn"
              aria-label={`Hide the notice for v${updateVersion}`}
              title="Hide this version"
              onClick={onUpdateDismiss}
            >
              ×
            </button>
          </div>
        )}

        {version && (
          <button
            type="button"
            className="status-version-btn"
            data-testid="status-version-btn"
            title="About UnwallDB"
            onClick={onAboutClick}
          >
            v{version}
          </button>
        )}
      </div>
    </footer>
  );
};
