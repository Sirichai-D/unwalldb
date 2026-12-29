import React, { useState } from 'react';
import { Copy, Check, AlertTriangle } from 'lucide-react';
import type { DDLDiffResult } from '../../../shared/types/designer';
import type { DatabaseDialect } from '../../../shared/types/connection';

export interface RealTimeDDLDiffPaneProps {
  diffResult: DDLDiffResult;
  dialect: DatabaseDialect;
}

export const RealTimeDDLDiffPane: React.FC<RealTimeDDLDiffPaneProps> = ({ diffResult, dialect }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(diffResult.sql);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const statementCount = diffResult.statements ? diffResult.statements.length : 0;

  return (
    <div className="designer-panel" data-testid="real-time-ddl-diff-pane">
      <div className="designer-preview-container">
        <div className="designer-preview-header">
          <div className="designer-preview-meta">
            <span className="designer-preview-badge" data-testid="diff-badge">
              0ms Real-Time DDL Diff
            </span>
            <span style={{ fontSize: '11px', color: '#888' }}>
              Dialect: <strong style={{ color: '#ccc' }}>{dialect.toUpperCase()}</strong> | {statementCount} statement{statementCount !== 1 ? 's' : ''}
            </span>
          </div>
          <button
            type="button"
            className="designer-btn designer-btn-secondary"
            onClick={handleCopy}
            data-testid="copy-sql-btn"
          >
            {copied ? <Check size={14} color="#4caf50" /> : <Copy size={14} />}
            {copied ? 'Copied!' : 'Copy SQL'}
          </button>
        </div>

        {diffResult.warnings && diffResult.warnings.length > 0 && (
          <div className="designer-warning-box" data-testid="diff-warnings">
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, marginBottom: '4px' }}>
              <AlertTriangle size={14} /> Dialect Compatibility Notes
            </div>
            <ul style={{ margin: 0, paddingLeft: '18px' }}>
              {diffResult.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}

        <textarea
          readOnly
          className="designer-sql-viewer"
          value={diffResult.sql || '-- No structural changes detected.'}
          data-testid="diff-sql-viewer"
          spellCheck={false}
        />
      </div>
    </div>
  );
};
