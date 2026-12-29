import React, { useState, useMemo } from 'react';
import type { DatabaseDialect } from '@shared/types/database';
import './DDLPreviewPane.css';

export interface DDLPreviewPaneProps {
  sql: string;
  dialect: DatabaseDialect;
  isValid: boolean;
  validationErrors?: string[];
  databaseName?: string;
  isLoading?: boolean;
}

type TokenType =
  | 'keyword'
  | 'string'
  | 'identifier'
  | 'comment'
  | 'number'
  | 'boolean'
  | 'punctuation'
  | 'text';

interface Token {
  type: TokenType;
  value: string;
}

const SQL_KEYWORDS = new Set([
  'CREATE', 'DATABASE', 'ALTER', 'DROP', 'WITH', 'OWNER', 'TEMPLATE',
  'ENCODING', 'LC_COLLATE', 'LC_CTYPE', 'TABLESPACE', 'CONNECTION', 'LIMIT',
  'IS_TEMPLATE', 'CHARACTER', 'SET', 'COLLATE', 'DEFAULT', 'ENCRYPTION',
  'COMMENT', 'PRAGMA', 'ATTACH', 'DETACH', 'AS', 'VACUUM', 'use', 'db',
  'createCollection', 'capped', 'size', 'max',
]);

function tokenizeSQL(text: string): Token[] {
  const tokens: Token[] = [];
  const regex = /(--[^\n]*|\/\*[\s\S]*?\*\/)|(`[^`]*`|"[^"]*")|('[^']*')|(\b(?:true|false|null)\b)|(\b\d+\b)|([a-zA-Z_][a-zA-Z0-9_]*)|([;,=()[\]{}])|(\s+)|(.)/gi;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const [
      full,
      comment,
      identifier,
      str,
      bool,
      num,
      word,
      punct,
    ] = match;

    if (comment) {
      tokens.push({ type: 'comment', value: comment });
    } else if (identifier) {
      tokens.push({ type: 'identifier', value: identifier });
    } else if (str) {
      tokens.push({ type: 'string', value: str });
    } else if (bool) {
      tokens.push({ type: 'boolean', value: bool });
    } else if (num) {
      tokens.push({ type: 'number', value: num });
    } else if (word) {
      if (SQL_KEYWORDS.has(word) || SQL_KEYWORDS.has(word.toUpperCase())) {
        tokens.push({ type: 'keyword', value: word });
      } else {
        tokens.push({ type: 'text', value: word });
      }
    } else if (punct) {
      tokens.push({ type: 'punctuation', value: punct });
    } else {
      tokens.push({ type: 'text', value: full });
    }
  }

  return tokens;
}

export const DDLPreviewPane: React.FC<DDLPreviewPaneProps> = ({
  sql,
  dialect,
  isValid,
  validationErrors,
  databaseName,
  isLoading,
}) => {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => {
    return sql.split('\n');
  }, [sql]);

  const tokenizedLines = useMemo(() => {
    return lines.map((line) => tokenizeSQL(line));
  }, [lines]);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sql);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('[DDLPreviewPane] Copy failed:', err);
    }
  };

  const handleExport = () => {
    const ext = dialect === 'mongodb' ? 'js' : 'sql';
    const fileName = `create_${databaseName || 'database'}.${ext}`;
    const header = `-- UnwallDB DDL Export\n-- Dialect: ${dialect}\n-- Generated: ${new Date().toISOString()}\n`;
    const fullContent = `${header}${sql}\n`;

    const blob = new Blob([fullContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="ddl-preview-container" data-testid="ddl-preview-pane">
      <div className="ddl-preview-header">
        <span className="ddl-preview-title">
          DDL Preview ({dialect.toUpperCase()})
          {isLoading && ' ...'}
        </span>
        <div className="ddl-preview-actions">
          <button
            type="button"
            className={`ddl-action-btn ${copied ? 'copied' : ''}`}
            onClick={handleCopy}
            data-testid="ddl-copy-btn"
            title="Copy SQL to Clipboard"
          >
            {copied ? '✓ Copied!' : 'Copy'}
          </button>
          <button
            type="button"
            className="ddl-action-btn"
            onClick={handleExport}
            data-testid="ddl-export-btn"
            title="Export DDL File"
          >
            Export .{dialect === 'mongodb' ? 'js' : 'sql'}
          </button>
        </div>
      </div>

      <div className="ddl-code-area">
        <div className="ddl-line-numbers" data-testid="ddl-line-numbers">
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <pre className="ddl-code-block" data-testid="ddl-preview-code">
          {tokenizedLines.map((tokens, lineIdx) => (
            <div key={lineIdx}>
              {tokens.length === 0 ? (
                ' '
              ) : (
                tokens.map((tok, tokIdx) => (
                  <span key={tokIdx} className={`token-${tok.type}`}>
                    {tok.value}
                  </span>
                ))
              )}
            </div>
          ))}
        </pre>
      </div>

      <div className="ddl-validation-footer">
        <div
          className={`ddl-validation-badge ${isValid ? 'valid' : 'invalid'}`}
          data-testid="ddl-validation-badge"
        >
          {isValid ? '✓ Ready to execute' : '✕ Incomplete or invalid configuration'}
        </div>
        {!isValid && validationErrors && validationErrors.length > 0 && (
          <div className="ddl-validation-message" data-testid="ddl-validation-message">
            <ul>
              {validationErrors.map((err, idx) => (
                <li key={idx}>{err}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
