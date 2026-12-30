import React, { useState, useEffect, useRef } from 'react';
import type { DatabaseDialect } from '@shared/types/connection';
import type { EnvironmentType } from '@shared/types/workspace';
import './quick-ops.css';

export interface TruncateTableModalProps {
  isOpen: boolean;
  sessionId: string;
  database: string;
  table: string;
  environment?: EnvironmentType | 'development' | 'production' | 'staging';
  dialect?: DatabaseDialect;
  onClose: () => void;
  onSuccess?: (table: string, sqlExecuted: string) => void;
}

export const TruncateTableModal: React.FC<TruncateTableModalProps> = ({
  isOpen,
  sessionId,
  database,
  table,
  environment = 'dev',
  dialect: _dialect,
  onClose,
  onSuccess,
}) => {
  const [confirmText, setConfirmText] = useState('');
  const [bypassForeignKeyChecks, setBypassForeignKeyChecks] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const isProd = environment === 'production' || environment === 'prod';
  const isStaging = environment === 'staging';

  // Reset state on open
  useEffect(() => {
    if (isOpen) {
      setConfirmText('');
      setBypassForeignKeyChecks(false);
      setIsSubmitting(false);
      isSubmittingRef.current = false;
      setError(null);
    }
  }, [isOpen]);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const isExactMatch = confirmText.trim() === table;
  const isExecutionAllowed = isExactMatch && !isSubmitting;

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isExecutionAllowed || isSubmittingRef.current) return;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setError(null);

    try {
      if (!window.unwalldbApi?.quickOps) {
        throw new Error('QuickOps API is not available in environment.');
      }

      const res = await window.unwalldbApi.quickOps.truncateTable({
        sessionId,
        database,
        table,
        bypassForeignKeyChecks,
      });

      if (!res.success) {
        throw new Error(res.error || 'Failed to truncate table.');
      }

      onSuccess?.(table, res.sqlExecuted);
      onClose();
    } catch (err: any) {
      setError(err.message || 'An error occurred while truncating the table.');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="quick-ops-overlay"
      data-testid="truncate-table-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="truncate-table-title"
    >
      <div className="quick-ops-dialog">
        <header className="quick-ops-header">
          <div className="quick-ops-title-group">
            <h2 className="quick-ops-title" id="truncate-table-title">
              Empty Table (Truncate)
            </h2>
            <span className="quick-ops-badge">{table}</span>
          </div>
          <button
            type="button"
            className="quick-ops-close-btn"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close"
            data-testid="truncate-close-btn"
          >
            ✕
          </button>
        </header>

        <form onSubmit={handleSubmit}>
          <div className="quick-ops-body">
            {/* Risk banner */}
            {isProd && (
              <div
                className="quick-ops-risk-banner critical-prod"
                data-testid="truncate-env-banner"
              >
                CRITICAL WARNING: You are attempting to truncate table &apos;{table}&apos; in PRODUCTION! All records will be IRREVERSIBLY DESTROYED. This operation cannot be rolled back.
              </div>
            )}

            {isStaging && (
              <div
                className="quick-ops-risk-banner warning-staging"
                data-testid="truncate-env-banner"
              >
                WARNING: STAGING ENVIRONMENT — Ensure no active automated tests depend on this table.
              </div>
            )}

            {!isProd && !isStaging && (
              <div
                className="quick-ops-risk-banner info-dev"
                data-testid="truncate-env-banner"
              >
                Caution: All rows in this table will be wiped immediately.
              </div>
            )}

            {error && (
              <div
                className="quick-ops-alert-banner"
                data-testid="truncate-error-alert"
                role="alert"
              >
                {error}
              </div>
            )}

            {/* Type-to-confirm in every environment */}
            <div className="quick-ops-field">
              <label className="quick-ops-label">
                Please type{' '}
                <code
                  className="drop-target-name"
                  data-testid="truncate-target-name"
                >
                  {table}
                </code>{' '}
                to empty this table:
              </label>
              <input
                type="text"
                className={`quick-ops-input ${
                  confirmText.length > 0 && !isExactMatch ? 'has-error' : ''
                }`}
                value={confirmText}
                onChange={(e) => {
                  setConfirmText(e.target.value);
                  setError(null);
                }}
                placeholder="Type table name to confirm..."
                data-testid="truncate-confirm-input"
                autoFocus
                disabled={isSubmitting}
              />
              {confirmText.length > 0 && !isExactMatch && (
                <span
                  className="quick-ops-error-msg"
                  data-testid="truncate-mismatch-msg"
                >
                  Table name mismatch
                </span>
              )}
              {isExactMatch && (
                <span
                  className="quick-ops-match-msg"
                  data-testid="truncate-match-msg"
                >
                  Table name confirmed ✓
                </span>
              )}
            </div>

            {/* Foreign Key Bypass Toggle */}
            <div className="quick-ops-field">
              <label className="quick-ops-checkbox-label">
                <input
                  type="checkbox"
                  checked={bypassForeignKeyChecks}
                  onChange={(e) => setBypassForeignKeyChecks(e.target.checked)}
                  disabled={isSubmitting}
                  data-testid="truncate-bypass-fk-checkbox"
                />
                <span>Bypass Foreign Key Checks (CASCADE / temporary constraint suspension)</span>
              </label>
              <div className="quick-ops-checkbox-desc">
                Warning: Truncating without FK validation may result in orphaned foreign key references in child tables.
              </div>
            </div>
          </div>

          <footer className="quick-ops-footer">
            <button
              type="button"
              className="fluent-btn-secondary"
              onClick={onClose}
              disabled={isSubmitting}
              data-testid="truncate-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="fluent-btn-danger"
              disabled={!isExecutionAllowed}
              data-testid="truncate-submit-btn"
            >
              {isSubmitting ? 'Truncating...' : 'Truncate Table'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
};
