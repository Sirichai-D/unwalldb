import React, { useState } from 'react';
import { ChevronUp, ChevronDown, Copy, Check, Save, RotateCcw } from 'lucide-react';
import type { StagedSummary } from '../../../shared/types/table';

export interface SQLPreviewFooterProps {
  isOpen: boolean;
  stagedSummary: StagedSummary;
  generatedSql: string;
  isApplying?: boolean;
  onApply: () => Promise<unknown>;
  onDiscardAll: () => void;
  onCopySql?: () => void;
  onToggleExpand?: () => void;
  isExpanded?: boolean;
  /** Why the last Apply failed; nothing was saved */
  applyError?: string | null;
}

export const SQLPreviewFooter: React.FC<SQLPreviewFooterProps> = ({
  isOpen,
  stagedSummary,
  generatedSql,
  isApplying = false,
  onApply,
  onDiscardAll,
  onCopySql,
  onToggleExpand,
  isExpanded: controlledExpanded,
  applyError,
}) => {
  const [internalExpanded, setInternalExpanded] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const isExpanded = controlledExpanded !== undefined ? controlledExpanded : internalExpanded;
  const toggleExpand = () => {
    if (onToggleExpand) {
      onToggleExpand();
    } else {
      setInternalExpanded(!internalExpanded);
    }
  };

  const handleCopy = () => {
    if (onCopySql) {
      onCopySql();
    } else {
      navigator.clipboard?.writeText(generatedSql);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!isOpen || stagedSummary.totalDirtyCount === 0) return null;

  return (
    <div className={`sql-preview-footer ${isExpanded ? 'expanded' : 'collapsed'}`} data-testid="sql-preview-footer">
      <div className="sql-preview-summary-bar">
        <div className="summary-left" onClick={toggleExpand}>
          <button
            type="button"
            className="fluent-btn-icon-xs expand-btn"
            data-testid="sql-preview-expand-btn"
            title={isExpanded ? 'Collapse SQL Preview' : 'Expand SQL Preview'}
          >
            {isExpanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <span className="summary-badge" data-testid="sql-preview-badge">
            {stagedSummary.totalDirtyCount} unsaved change{stagedSummary.totalDirtyCount > 1 ? 's' : ''}
          </span>
          <span className="summary-details">
            ({stagedSummary.modifiedRowsCount} row{stagedSummary.modifiedRowsCount > 1 ? 's' : ''} modified
            {stagedSummary.deletedRowsCount > 0 ? `, ${stagedSummary.deletedRowsCount} deleted` : ''}
            {stagedSummary.insertedRowsCount > 0 ? `, ${stagedSummary.insertedRowsCount} added` : ''})
          </span>
        </div>

        <div className="summary-right">
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            onClick={handleCopy}
            data-testid="sql-preview-copy-btn"
            title="Copy Generated SQL"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Copied' : 'Copy SQL'}</span>
          </button>
          <button
            type="button"
            className="dialog-btn-danger btn-xs"
            onClick={onDiscardAll}
            disabled={isApplying}
            data-testid="sql-preview-discard-btn"
          >
            <RotateCcw size={12} />
            <span>Discard All</span>
          </button>
          <button
            type="button"
            className="dialog-btn-primary btn-xs"
            onClick={onApply}
            disabled={isApplying}
            data-testid="sql-preview-apply-btn"
          >
            <Save size={12} />
            <span>{isApplying ? 'Applying...' : 'Apply Changes'}</span>
          </button>
        </div>
      </div>

      {applyError && (
        <div
          role="alert"
          data-testid="sql-preview-apply-error"
          style={{ padding: '6px 12px', fontSize: 12, color: '#b91c1c', background: '#fef2f2', borderTop: '1px solid #fecaca' }}
        >
          <strong>Nothing was saved.</strong> {applyError}
        </div>
      )}

      {isExpanded && (
        <div className="sql-preview-drawer-content" data-testid="sql-preview-drawer-content">
          <pre className="sql-preview-code" data-testid="sql-preview-code">
            {generatedSql || '-- No pending SQL statements'}
          </pre>
        </div>
      )}
    </div>
  );
};
