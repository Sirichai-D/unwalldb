import React, { useState, useEffect, useRef } from 'react';
import { Search, X, ChevronUp, ChevronDown, CaseSensitive } from 'lucide-react';
import type { TableColumnMeta } from '../../../shared/types/table';
import { binaryToHex } from '../../../shared/binary-value';

export interface FindMatch {
  rowIndex: number;
  columnName: string;
  value: string;
}

export interface FindBarProps {
  isOpen: boolean;
  onClose: () => void;
  rows: Record<string, any>[];
  columns: TableColumnMeta[];
  onScrollToRow: (rowIndex: number) => void;
  onHighlightMatch: (activeMatch: FindMatch | null, query: string, matchCase: boolean) => void;
}

export const FindBar: React.FC<FindBarProps> = ({
  isOpen,
  onClose,
  rows,
  columns,
  onScrollToRow,
  onHighlightMatch,
}) => {
  const [query, setQuery] = useState<string>('');
  const [matchCase, setMatchCase] = useState<boolean>(false);
  const [matches, setMatches] = useState<FindMatch[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus input on open
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
    } else {
      setQuery('');
      setMatches([]);
      setCurrentIndex(-1);
      onHighlightMatch(null, '', false);
    }
  }, [isOpen]);

  // Compute matches across rows
  useEffect(() => {
    if (!query || query.trim().length === 0) {
      setMatches([]);
      setCurrentIndex(-1);
      onHighlightMatch(null, '', matchCase);
      return;
    }

    const q = matchCase ? query : query.toLowerCase();
    const found: FindMatch[] = [];

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (const col of columns) {
        const val = row[col.name];
        if (val === null || val === undefined) continue;
        const strVal = binaryToHex(val) ?? String(val);
        const target = matchCase ? strVal : strVal.toLowerCase();
        if (target.includes(q)) {
          found.push({
            rowIndex: r,
            columnName: col.name,
            value: strVal,
          });
        }
      }
    }

    setMatches(found);
    if (found.length > 0) {
      setCurrentIndex(0);
      onScrollToRow(found[0].rowIndex);
      onHighlightMatch(found[0], query, matchCase);
    } else {
      setCurrentIndex(-1);
      onHighlightMatch(null, query, matchCase);
    }
  }, [query, matchCase, rows, columns]);

  const handleNext = () => {
    if (matches.length === 0) return;
    const nextIdx = (currentIndex + 1) % matches.length;
    setCurrentIndex(nextIdx);
    onScrollToRow(matches[nextIdx].rowIndex);
    onHighlightMatch(matches[nextIdx], query, matchCase);
  };

  const handlePrev = () => {
    if (matches.length === 0) return;
    const prevIdx = (currentIndex - 1 + matches.length) % matches.length;
    setCurrentIndex(prevIdx);
    onScrollToRow(matches[prevIdx].rowIndex);
    onHighlightMatch(matches[prevIdx], query, matchCase);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        handlePrev();
      } else {
        handleNext();
      }
    } else if (e.key === 'F3') {
      e.preventDefault();
      if (e.shiftKey) {
        handlePrev();
      } else {
        handleNext();
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div className="grid-find-bar" data-testid="grid-find-bar" onKeyDown={handleKeyDown}>
      <div className="find-input-container">
        <Search size={13} className="find-search-icon" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder="Find in table..."
          onChange={(e) => setQuery(e.target.value)}
          data-testid="find-input"
          className="find-input"
        />
        <button
          type="button"
          className={`fluent-btn-icon-xs find-case-btn ${matchCase ? 'active' : ''}`}
          onClick={() => setMatchCase(!matchCase)}
          data-testid="find-match-case-btn"
          title="Match Case (Aa)"
        >
          <CaseSensitive size={14} />
        </button>
      </div>

      <span
        className="find-scope-badge"
        data-testid="find-scope-badge"
        style={{ fontSize: 12, opacity: 0.85, whiteSpace: 'nowrap' }}
        title="Search runs across rows currently loaded in this page"
      >
        Scope: Loaded Page
      </span>

      <div className="find-match-count" data-testid="find-match-count">
        {query.trim().length === 0
          ? ''
          : matches.length > 0
          ? `${currentIndex + 1} of ${matches.length}`
          : 'No matches'}
      </div>

      <div className="find-navigation-buttons">
        <button
          type="button"
          className="fluent-btn-icon-xs"
          onClick={handlePrev}
          disabled={matches.length === 0}
          data-testid="find-prev-btn"
          title="Previous Match (Shift+F3)"
        >
          <ChevronUp size={14} />
        </button>
        <button
          type="button"
          className="fluent-btn-icon-xs"
          onClick={handleNext}
          disabled={matches.length === 0}
          data-testid="find-next-btn"
          title="Next Match (F3)"
        >
          <ChevronDown size={14} />
        </button>
        <button
          type="button"
          className="fluent-btn-icon-xs find-close-btn"
          onClick={onClose}
          data-testid="find-close-btn"
          title="Close (Esc)"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
