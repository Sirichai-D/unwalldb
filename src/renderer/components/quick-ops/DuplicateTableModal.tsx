import React, { useState, useEffect, useRef } from 'react';
import type { DatabaseDialect } from '@shared/types/connection';
import type { DuplicateTableMode } from '@shared/types/quick-ops';
import './quick-ops.css';

export interface DuplicateTableModalProps {
  isOpen: boolean;
  sourceSessionId: string;
  sourceDatabase: string;
  sourceTable: string;
  dialect?: DatabaseDialect;
  onClose: () => void;
  onSuccess?: (targetTable: string, sqlExecuted: string) => void;
}

export const DuplicateTableModal: React.FC<DuplicateTableModalProps> = ({
  isOpen,
  sourceSessionId,
  sourceDatabase,
  sourceTable,
  dialect: _dialect,
  onClose,
  onSuccess,
}) => {
  const [targetTable, setTargetTable] = useState('');
  const [mode, setMode] = useState<DuplicateTableMode>('structure_only');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize target name when opened
  useEffect(() => {
    if (isOpen) {
      setTargetTable(`${sourceTable}_copy`);
      setMode('structure_only');
      setIsSubmitting(false);
      isSubmittingRef.current = false;
      setError(null);
    }
  }, [isOpen, sourceTable]);

  // Escape key listener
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

  const trimmedTarget = targetTable.trim();
  let validationError: string | null = null;
  if (!trimmedTarget) {
    validationError = 'Target table name cannot be empty.';
  } else if (trimmedTarget.toLowerCase() === sourceTable.toLowerCase()) {
    validationError = 'Target table name must differ from source table name.';
  } else if (!/^[a-zA-Z0-9_]+$/.test(trimmedTarget)) {
    validationError = 'Invalid table name identifier. Only letters, numbers, and underscores are allowed.';
  }

  const isValid = !validationError;

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isValid || isSubmitting || isSubmittingRef.current) return;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setError(null);

    try {
      if (!window.unwalldbApi?.quickOps) {
        throw new Error('QuickOps API is not available in environment.');
      }

      const res = await window.unwalldbApi.quickOps.duplicateTable({
        sourceSessionId,
        sourceDatabase,
        sourceTable,
        targetTable: trimmedTarget,
        mode,
      });

      if (!res.success) {
        throw new Error(res.error || 'Failed to duplicate table.');
      }

      onSuccess?.(trimmedTarget, res.sqlExecuted);
      onClose();
    } catch (err: any) {
      setError(err.message || 'An error occurred while duplicating the table.');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="quick-ops-overlay"
      data-testid="duplicate-table-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicate-table-title"
    >
      <div className="quick-ops-dialog">
        <header className="quick-ops-header">
          <div className="quick-ops-title-group">
            <h2 className="quick-ops-title" id="duplicate-table-title">
              Duplicate Table
            </h2>
            <span className="quick-ops-badge">{sourceTable}</span>
          </div>
          <button
            type="button"
            className="quick-ops-close-btn"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close"
            data-testid="duplicate-close-btn"
          >
            ✕
          </button>
        </header>

        <form onSubmit={handleSubmit}>
          <div className="quick-ops-body">
            {error && (
              <div
                className="quick-ops-alert-banner"
                data-testid="duplicate-error-alert"
                role="alert"
              >
                {error}
              </div>
            )}

            <div className="quick-ops-field">
              <label htmlFor="target-table-name" className="quick-ops-label">
                Target Table Name
              </label>
              <input
                id="target-table-name"
                type="text"
                className={`quick-ops-input ${validationError ? 'has-error' : ''}`}
                value={targetTable}
                onChange={(e) => {
                  setTargetTable(e.target.value);
                  setError(null);
                }}
                disabled={isSubmitting}
                autoFocus
                placeholder="Enter new table name..."
                data-testid="duplicate-target-table-input"
              />
              {validationError && (
                <span
                  className="quick-ops-error-msg"
                  data-testid="duplicate-validation-error"
                >
                  {validationError}
                </span>
              )}
            </div>

            <div className="quick-ops-field">
              <span className="quick-ops-label">Duplication Mode</span>
              <div className="quick-ops-radio-group">
                <label
                  className={`quick-ops-radio-tile ${mode === 'structure_only' ? 'selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="duplicate-mode"
                    value="structure_only"
                    checked={mode === 'structure_only'}
                    onChange={() => setMode('structure_only')}
                    disabled={isSubmitting}
                    data-testid="duplicate-mode-structure-only"
                  />
                  <div>
                    <div className="quick-ops-radio-title">Structure Only</div>
                    <div className="quick-ops-radio-desc">
                      Clones columns, indexes, and constraints with 0 rows
                    </div>
                  </div>
                </label>

                <label
                  className={`quick-ops-radio-tile ${mode === 'structure_and_data' ? 'selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="duplicate-mode"
                    value="structure_and_data"
                    checked={mode === 'structure_and_data'}
                    onChange={() => setMode('structure_and_data')}
                    disabled={isSubmitting}
                    data-testid="duplicate-mode-structure-and-data"
                  />
                  <div>
                    <div className="quick-ops-radio-title">Structure and Data</div>
                    <div className="quick-ops-radio-desc">
                      Clones table structure and copies all existing rows
                    </div>
                  </div>
                </label>
              </div>
            </div>
          </div>

          <footer className="quick-ops-footer">
            <button
              type="button"
              className="fluent-btn-secondary"
              onClick={onClose}
              disabled={isSubmitting}
              data-testid="duplicate-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="fluent-btn-primary"
              disabled={!isValid || isSubmitting}
              data-testid="duplicate-submit-btn"
            >
              {isSubmitting ? 'Duplicating...' : 'Duplicate Table'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
};
