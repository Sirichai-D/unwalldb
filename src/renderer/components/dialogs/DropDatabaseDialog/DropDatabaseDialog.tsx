import React, { useState, useMemo, useEffect } from 'react';
import type { DatabaseDialect } from '@shared/types/database';
import type { EnvironmentType } from '@shared/types/workspace';
import { useWorkspace } from '../../../contexts/WorkspaceContext';
import './DropDatabaseDialog.css';

export interface DropDatabaseDialogProps {
  isOpen: boolean;
  databaseName: string;
  connectionId?: string;
  connectionName?: string;
  dialect?: DatabaseDialect;
  environment?: EnvironmentType | 'development' | 'production' | 'staging';
  sessionId?: string;
  onClose: () => void;
  onSuccess?: (droppedDb: string) => void;
}

export const DropDatabaseDialog: React.FC<DropDatabaseDialogProps> = ({
  isOpen,
  databaseName,
  connectionId,
  connectionName: _connectionName,
  dialect: _dialect,
  environment = 'dev',
  sessionId,
  onClose,
  onSuccess,
}) => {
  const [confirmText, setConfirmText] = useState('');
  const [forceDrop, setForceDrop] = useState(false);
  const [closeTabsOnDrop, setCloseTabsOnDrop] = useState(true);
  const [isDropping, setIsDropping] = useState(false);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);

  // Optional workspace context integration
  let workspaceContext: ReturnType<typeof useWorkspace> | null = null;
  try {
    workspaceContext = useWorkspace();
  } catch {
    workspaceContext = null;
  }

  const conflictingTabs = useMemo(() => {
    if (!workspaceContext?.tabs) return [];
    return workspaceContext.tabs.filter(
      (t) =>
        t.database === databaseName &&
        (!connectionId || !t.connectionId || t.connectionId === connectionId)
    );
  }, [workspaceContext?.tabs, databaseName, connectionId]);

  // Escape key dismissal handling
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDropping) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isDropping, onClose]);

  // Confirmation input and state reset across open/close cycles
  useEffect(() => {
    if (isOpen) {
      setConfirmText('');
      setForceDrop(false);
      setCloseTabsOnDrop(true);
      setErrorAlert(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const isExactMatch = confirmText.trim() === databaseName;
  const isProd = environment === 'production' || environment === 'prod';
  const isStaging = environment === 'staging';

  const handleDrop = async () => {
    if (!isExactMatch || isDropping) return;

    setIsDropping(true);
    setErrorAlert(null);

    try {
      if (window.unwalldbApi?.database) {
        const result = await window.unwalldbApi.database.dropDatabase(
          sessionId || '',
          databaseName,
          forceDrop
        );

        if (result.success) {
          // Close conflicting tabs if option checked
          if (closeTabsOnDrop && workspaceContext && conflictingTabs.length > 0) {
            conflictingTabs.forEach((t) => {
              workspaceContext?.closeTab(t.id, true);
            });
          }
          onSuccess?.(databaseName);
          onClose();
        } else {
          // Translate error code for actionable guidance
          const code = String(result.errorCode || '');
          const msg = result.error || '';
          if (code === '55006' || msg.includes('being accessed by other users') || msg.includes('55006')) {
            setErrorAlert(
              "PostgreSQL error 55006: Database is being accessed by other sessions. Enable 'Force Drop' to terminate connections and drop."
            );
          } else if (code === '1008' || msg.includes('does not exist') || msg.includes("doesn't exist")) {
            setErrorAlert('Database no longer exists on server.');
          } else if (code === 'PROTECTED_SYSTEM_DATABASE' || msg.includes('protected system database')) {
            setErrorAlert('Cannot drop reserved system database.');
          } else {
            setErrorAlert(result.error || 'Failed to drop database');
          }
        }
      } else {
        setErrorAlert('Database API bridge is not available in this environment.');
      }
    } catch (err: any) {
      setErrorAlert(err.message || 'Unexpected error dropping database');
    } finally {
      setIsDropping(false);
    }
  };

  return (
    <div
      className="drop-db-overlay"
      data-testid="drop-db-dialog-overlay"
    >
      <div
        className="drop-db-dialog"
        role="dialog"
        aria-modal="true"
        data-testid="drop-db-dialog"
      >
        <header className="drop-db-header">
          <h3 className="drop-db-title" data-testid="drop-db-dialog-title">
            Drop Database
          </h3>
          <button
            type="button"
            className="dialog-close-btn"
            onClick={onClose}
            disabled={isDropping}
            aria-label="Close dialog"
            data-testid="drop-db-close-btn"
          >
            ✕
          </button>
        </header>

        <div className="drop-db-body">
          {/* Environment Risk Banner */}
          {isProd && (
            <div
              className="drop-risk-banner critical-prod"
              data-testid="drop-db-env-banner"
            >
              CRITICAL WARNING: You are attempting to drop a database in PRODUCTION environment!
              All tables, data, views, and schemas will be IRREVERSIBLY DESTROYED. This operation cannot be rolled back.
            </div>
          )}

          {isStaging && (
            <div
              className="drop-risk-banner warning-staging"
              data-testid="drop-db-env-banner"
            >
              WARNING: STAGING ENVIRONMENT — Ensure no active testing services depend on this database.
            </div>
          )}

          {!isProd && !isStaging && (
            <div className="drop-risk-banner info-dev" data-testid="drop-db-env-banner">
              Caution: All data in this database will be permanently removed.
            </div>
          )}

          {/* Active Tab Collision Alert */}
          {conflictingTabs.length > 0 && (
            <div
              className="drop-active-tabs-warning"
              data-testid="drop-db-active-tabs-warning"
            >
              ⚠️ Warning: {conflictingTabs.length} open tab(s) belong to this database ({conflictingTabs.map((t) => t.title).join(', ')}). Dropping will invalidate these active query sessions.
            </div>
          )}

          {/* Target Name and Double-Confirmation */}
          <div className="drop-target-prompt">
            Please type <code className="drop-target-name" data-testid="drop-db-target-name">{databaseName}</code> to confirm deletion:
          </div>

          <div className="drop-confirm-group">
            <input
              type="text"
              className="drop-confirm-input"
              value={confirmText}
              onChange={(e) => {
                setConfirmText(e.target.value);
                setErrorAlert(null);
              }}
              placeholder="Type database name to confirm..."
              data-testid="drop-db-confirm-input"
              autoFocus
            />
            {confirmText.length > 0 && !isExactMatch && (
              <span className="drop-mismatch-msg" data-testid="drop-db-mismatch-msg">
                Database name mismatch
              </span>
            )}
            {isExactMatch && (
              <span className="drop-match-msg">
                Database name confirmed ✓
              </span>
            )}
          </div>

          <div className="drop-options">
            {conflictingTabs.length > 0 && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={closeTabsOnDrop}
                  onChange={(e) => setCloseTabsOnDrop(e.target.checked)}
                  data-testid="drop-db-close-tabs-checkbox"
                />
                Automatically close open conflicting tabs upon drop
              </label>
            )}

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={forceDrop}
                onChange={(e) => setForceDrop(e.target.checked)}
                data-testid="drop-db-force-checkbox"
              />
              Force Drop (terminate active client connections if blocked)
            </label>
          </div>

          {errorAlert && (
            <div className="drop-error-alert" data-testid="drop-db-error-alert">
              {errorAlert}
            </div>
          )}
        </div>

        <footer className="drop-db-footer">
          <button
            type="button"
            className="btn-secondary"
            onClick={onClose}
            data-testid="drop-db-cancel-btn"
          >
            Cancel
          </button>
          <button
            type="button"
            className="fluent-btn-danger"
            disabled={!isExactMatch || isDropping}
            onClick={handleDrop}
            data-testid="drop-db-execute-btn"
          >
            {isDropping ? 'Dropping...' : 'Drop Database'}
          </button>
        </footer>
      </div>
    </div>
  );
};
