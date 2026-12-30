import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Copy, MessageSquare, Table as TableIcon, AlertTriangle, Activity, Upload, Loader2, Bot } from 'lucide-react';
import type {
  QueryExecutionResponse,
  QueryStatementResult,
  QueryExplainResponse,
  ExportFormat,
} from '../../../shared/types/query';
import { runningExports } from './running-exports';
import { truncateExcelCells } from '../../../shared/excel-cells';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { binaryToHex } from '../../../shared/binary-value';
import { maskSql, stripLeadingComments, toSplitDialect } from '../../../shared/sql/statement-splitter';
import { ExplainPlanTree, useMeasuredPlan } from './ExplainPlanTree';
import { fitColumnWidth, fontOf, sampleRowIndexes, startColumnResize } from '../grid/column-fit';

export interface QueryResultPaneProps {
  response: QueryExecutionResponse | null;
  explainPlan?: QueryExplainResponse | null;
  /** Where Explain ran, for Measure; `sessionId` and `database` are the shown Run result's */
  explainSource?: { sessionId: string; database?: string };
  isRunning?: boolean;
  dialect?: DatabaseDialect;
  tableName?: string;
  sessionId?: string;
  /** Names the editor tab's own connection, so a re-read for export runs on it */
  editorId?: string;
  database?: string;
  onStatusMessage?: (msg: string) => void;
  /** Given only while AI is on for the tab: offers to fix a failed statement */
  onFixWithAi?: (sql: string, errorMessage: string) => void;
  /** A truncated result's real total, counted when the user asked */
  onRowsCounted?: (statementIndex: number, total: number) => void;
  /** Count a truncated result as soon as it is shown, without the button */
  autoCount?: boolean;
}

/** An automatic count is cancelled after this; the button then counts without a limit */
const AUTO_COUNT_TIMEOUT_MS = 10_000;

/**
 * The statement wrapped in COUNT(*), or null when running it again is not safe: only a plain read
 * (SELECT / WITH) that neither writes nor locks, and never MongoDB.
 */
export function countRowsSql(sql: string, dialect: DatabaseDialect | undefined): string | null {
  if (!dialect || dialect === 'mongodb') return null;
  const splitDialect = toSplitDialect(dialect);
  if (!/^(SELECT|WITH)\b/i.test(stripLeadingComments(sql, splitDialect))) return null;
  if (/\b(INSERT|UPDATE|DELETE|MERGE|INTO|LOCK|SHARE)\b/i.test(maskSql(sql, splitDialect))) return null;
  const body = sql.replace(/[\s;]+$/, '');
  // On lines of their own: a trailing line comment would swallow the closing parenthesis
  return `SELECT COUNT(*) AS unwalldb_total FROM (\n${body}\n) unwalldb_count`;
}

/**
 * The same count with the top-level select list replaced by `1`, for MySQL, which refuses a derived
 * table with two columns of one name (`SELECT *` over a join). Null when that could change the
 * count (DISTINCT, UNION, INTERSECT, EXCEPT) or the statement cannot be read. The top-level ORDER BY
 * goes too, since it may name a column of the dropped list.
 */
export function countRowsFallbackSql(sql: string, dialect: DatabaseDialect | undefined): string | null {
  if (!countRowsSql(sql, dialect)) return null;
  const body = sql.replace(/[\s;]+$/, '');
  const masked = maskSql(body, toSplitDialect(dialect!));
  // Top-level keywords, outside any parentheses
  const words: { word: string; at: number; end: number }[] = [];
  let depth = 0;
  for (const m of masked.matchAll(/[()]|\b[A-Za-z_]+\b/g)) {
    if (m[0] === '(') depth++;
    else if (m[0] === ')') depth--;
    else if (depth === 0) words.push({ word: m[0].toUpperCase(), at: m.index!, end: m.index! + m[0].length });
  }
  if (words.some((w) => ['UNION', 'INTERSECT', 'EXCEPT'].includes(w.word))) return null;
  const select = words.findIndex((w) => w.word === 'SELECT');
  if (select < 0 || ['DISTINCT', 'DISTINCTROW'].includes(words[select + 1]?.word)) return null;
  const from = words.findIndex((w, i) => i > select && w.word === 'FROM');
  if (from < 0) return null;
  const order = words.findIndex((w, i) => i > from && w.word === 'ORDER' && words[i + 1]?.word === 'BY');
  const afterOrder = order < 0 ? -1 : words.findIndex((w, i) => i > order && ['LIMIT', 'OFFSET', 'FETCH'].includes(w.word));
  const tail =
    order < 0
      ? body.slice(words[from].at)
      : body.slice(words[from].at, words[order].at) + (afterOrder < 0 ? '' : body.slice(words[afterOrder].at));
  const rewritten = `${body.slice(0, words[select].end)} 1 ${tail}`;
  return `SELECT COUNT(*) AS unwalldb_total FROM (\n${rewritten}\n) unwalldb_count`;
}

function safeJsonReplacer(_key: string, value: any): any {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.toISOString();
  return binaryToHex(value) ?? value;
}

// Excel cells get the hex text before truncation, which would otherwise measure and cut a JSON form
function binaryCellsAsHex(rows: Record<string, any>[]): Record<string, any>[] {
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, binaryToHex(v) ?? v]))
  );
}

function formatCellText(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'bigint' || typeof val === 'number' || typeof val === 'boolean') {
    return val.toString();
  }
  if (val instanceof Date) return isNaN(val.getTime()) ? '' : val.toISOString();
  const hex = binaryToHex(val);
  if (hex !== null) return hex;
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val, safeJsonReplacer);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

function escapeCsvCell(val: any): string {
  const str = formatCellText(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function resolveResultColumns(stmt: QueryStatementResult | undefined): string[] {
  if (!stmt) return [];
  if (stmt.columns && stmt.columns.length > 0) {
    return stmt.columns.map((c) => c.name);
  }
  if (!stmt.rows || stmt.rows.length === 0) return [];
  const keySet = new Set<string>();
  for (const row of stmt.rows) {
    if (row && typeof row === 'object') {
      for (const k of Object.keys(row)) {
        keySet.add(k);
      }
    }
  }
  return Array.from(keySet);
}

export const QueryResultPane: React.FC<QueryResultPaneProps> = ({
  response,
  explainPlan = null,
  explainSource,
  isRunning = false,
  dialect,
  tableName,
  sessionId,
  editorId,
  database,
  onStatusMessage,
  onFixWithAi,
  onRowsCounted,
  autoCount = false,
}) => {
  const [activeTab, setActiveTab] = useState<number | 'messages' | 'explain'>(0);
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [selectedColIndex, setSelectedColIndex] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string>('');
  const [exportRowScope, setExportRowScope] = useState<'all' | 'displayed'>('all');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('csv');
  const [exportSuccessInfo, setExportSuccessInfo] = useState<{
    format: ExportFormat;
    rowCount: number;
    filePath?: string;
    truncatedCells?: number;
  } | null>(null);
  const [exportingQueryId, setExportingQueryId] = useState<string | null>(null);
  // Real totals of truncated results, by result index; they belong to the response they were counted for
  const [counted, setCounted] = useState<{ response: QueryExecutionResponse | null; totals: Record<number, number> }>({
    response: null,
    totals: {},
  });
  const [countingIndex, setCountingIndex] = useState<number | null>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  // Widths the user set by dragging or double-clicking a column edge; other columns keep the CSS 160px
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const prevResponseRef = useRef<QueryExecutionResponse | null | undefined>(undefined);
  const prevExplainRef = useRef<QueryExplainResponse | null | undefined>(undefined);

  useEffect(() => {
    const responseChanged = response !== prevResponseRef.current;
    const explainChanged = explainPlan !== prevExplainRef.current;
    prevResponseRef.current = response;
    prevExplainRef.current = explainPlan;

    setSelectedRowIndex(null);
    setSelectedColIndex(null);
    setFeedback('');

    if (explainChanged && explainPlan && (!responseChanged || !response)) {
      setActiveTab('explain');
      return;
    }

    if (responseChanged && response) {
      const first = response.results[0];
      if (
        !response.success ||
        response.results.length === 0 ||
        Boolean(first?.error) ||
        (first && first.columns.length === 0 && first.rows.length === 0)
      ) {
        setActiveTab('messages');
      } else {
        setActiveTab(0);
      }
      return;
    }

    if (explainChanged && explainPlan) {
      setActiveTab('explain');
      return;
    }

    if (!response && !explainPlan) {
      setActiveTab(0);
    } else if (!explainPlan && response) {
      setActiveTab((prev) => (prev === 'explain' ? 0 : prev));
    }
  }, [response, explainPlan]);

  const { shown: shownPlan, control: measureControl } = useMeasuredPlan(explainPlan, {
    editorId,
    // Explain may have run without any Run, or on another connection than the shown result
    ...(explainSource ?? { sessionId, database }),
  });

  const activeResult: QueryStatementResult | undefined = useMemo(() => {
    if (!response || typeof activeTab !== 'number') return undefined;
    return response.results[activeTab];
  }, [response, activeTab]);

  const columnNames = useMemo(() => resolveResultColumns(activeResult), [activeResult]);
  const rows = useMemo(() => activeResult?.rows ?? [], [activeResult]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 32,
    overscan: 10,
  });

  const notifyStatus = useCallback(
    (msg: string) => {
      setFeedback(msg);
      onStatusMessage?.(msg);
    },
    [onStatusMessage]
  );

  const countedTotal =
    counted.response === response && typeof activeTab === 'number' ? counted.totals[activeTab] : undefined;
  const countSql =
    activeResult?.truncated && sessionId && typeof activeTab === 'number'
      ? countRowsSql(activeResult.sql, dialect)
      : null;

  // The count in flight, so a new result or a timeout can cancel it and a late answer is ignored
  const countRef = useRef<{ id: string; timer?: ReturnType<typeof setTimeout> } | null>(null);
  // Results already counted automatically once, so a failure is not retried on every render
  const autoTriedRef = useRef<{ response: QueryExecutionResponse | null; indexes: Set<number> }>({
    response: null,
    indexes: new Set(),
  });

  const stopCount = useCallback(() => {
    const running = countRef.current;
    if (!running) return;
    countRef.current = null;
    if (running.timer) clearTimeout(running.timer);
    void window.unwalldbApi?.query?.cancel(running.id);
    setCountingIndex(null);
  }, []);

  // A new result (or closing the tab) ends a count of the old one
  useEffect(() => stopCount, [response, stopCount]);

  const handleCountRows = useCallback(
    async (auto = false) => {
      if (!countSql || !sessionId || typeof activeTab !== 'number' || !window.unwalldbApi?.query?.execute) return;
      const index = activeTab;
      const forResponse = response;
      const id = `count_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const mine = () => countRef.current?.id === id;
      countRef.current = {
        id,
        // An automatic count gives way after a while: the user can still ask and wait
        timer: auto
          ? setTimeout(() => {
              if (!mine()) return;
              stopCount();
              notifyStatus(`Count stopped after ${AUTO_COUNT_TIMEOUT_MS / 1000} s: use Count all rows to wait for it`);
            }, AUTO_COUNT_TIMEOUT_MS)
          : undefined,
      };
      setCountingIndex(index);
      notifyStatus('Counting rows…');
      try {
        let res = await window.unwalldbApi.query.execute({ queryId: id, sessionId, editorId, database, sql: countSql });
        if (!mine()) return;
        // MySQL: two columns of one name in the derived table; count without the select list
        const fallback = activeResult ? countRowsFallbackSql(activeResult.sql, dialect) : null;
        if (fallback && /duplicate column name/i.test(res.results[0]?.error || res.error || '')) {
          res = await window.unwalldbApi.query.execute({ queryId: id, sessionId, editorId, database, sql: fallback });
          if (!mine()) return;
        }
        const first = res.results[0];
        const value = first?.rows[0] ? Number(Object.values(first.rows[0])[0]) : NaN;
        if (!res.success || first?.error || !Number.isFinite(value)) {
          notifyStatus(`Count failed: ${first?.error || res.error || 'no total returned'}`);
          return;
        }
        setCounted((prev) => ({
          response: forResponse,
          totals: { ...(prev.response === forResponse ? prev.totals : {}), [index]: value },
        }));
        onRowsCounted?.(index, value);
        notifyStatus(`${value.toLocaleString()} rows in total`);
      } catch (err) {
        if (mine()) notifyStatus(`Count failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (mine()) {
          if (countRef.current?.timer) clearTimeout(countRef.current.timer);
          countRef.current = null;
          setCountingIndex(null);
        }
      }
    },
    [countSql, activeResult, dialect, sessionId, editorId, database, activeTab, response, notifyStatus, onRowsCounted, stopCount]
  );

  // Auto count: each truncated result of a run is counted once, when it is shown
  useEffect(() => {
    if (!autoCount || !countSql || countedTotal !== undefined || countingIndex !== null || isRunning) return;
    if (typeof activeTab !== 'number') return;
    if (autoTriedRef.current.response !== response) autoTriedRef.current = { response, indexes: new Set() };
    if (autoTriedRef.current.indexes.has(activeTab)) return;
    autoTriedRef.current.indexes.add(activeTab);
    void handleCountRows(true);
  }, [autoCount, countSql, countedTotal, countingIndex, isRunning, activeTab, response, handleCountRows]);

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      if (!activeResult) return;
      // When truncated, "All rows" has to be re-read by the main process
      const needsFullQuery = exportRowScope === 'all' && Boolean(activeResult.truncated);
      let exportId: string | undefined;
      let heldTruncated = 0;
      try {
        let res;
        if (needsFullQuery) {
          if (!sessionId || !window.unwalldbApi?.export?.exportQueryResult) {
            notifyStatus('Export failed: exporting all rows is not available for this result');
            return;
          }
          const queryId = `export_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          setExportingQueryId(queryId);
          // in place of the last run's message ("Export cancelled", "Exported …") while this one runs
          notifyStatus(`Exporting all rows (${format.toUpperCase()})…`);
          exportId = queryId;
          runningExports.add(queryId);
          res = await window.unwalldbApi.export.exportQueryResult({
            queryId,
            sessionId,
            editorId,
            database,
            sql: activeResult.sql,
            format,
            tableName: tableName || 'query_result',
            dialect,
          });
        } else {
          if (!window.unwalldbApi?.export?.exportResult) return;
          const exportRows = exportRowScope === 'displayed' ? rows : activeResult.rows;
          // Excel sheet limits, header row included: 65,536 (XLS) and 1,048,576 (XLSX)
          if (format === 'xls' && exportRows.length > 65535) {
            notifyStatus('Export failed: XLS holds at most 65,535 rows. Use XLSX or CSV instead.');
            return;
          }
          if (format === 'xlsx' && exportRows.length > 1048575) {
            notifyStatus('Export failed: XLSX holds at most 1,048,575 rows. Use CSV, JSON or SQL instead.');
            return;
          }
          // Excel cells have a length limit; CSV / JSON / SQL keep the full value
          const cut =
            format === 'xls' || format === 'xlsx'
              ? truncateExcelCells(binaryCellsAsHex(exportRows), columnNames, safeJsonReplacer)
              : { rows: exportRows, truncatedCells: 0 };
          heldTruncated = cut.truncatedCells;
          res = await window.unwalldbApi.export.exportResult({
            format,
            rows: cut.rows,
            columns: columnNames,
            tableName: tableName || 'query_result',
            dialect,
          });
        }
        if (res.cancelled) {
          notifyStatus('Export cancelled');
        } else if (res.success) {
          const exportedCount = res.rowCount ?? rows.length;
          notifyStatus(`Exported ${exportedCount} rows (${format.toUpperCase()})`);
          setExportSuccessInfo({
            format,
            rowCount: exportedCount,
            filePath: res.filePath,
            truncatedCells: res.truncatedCells ?? heldTruncated,
          });
        } else {
          notifyStatus(`Export failed: ${res.error || 'Unknown error'}`);
        }
      } catch (err: any) {
        notifyStatus(`Export failed: ${err?.message || String(err)}`);
      } finally {
        setExportingQueryId(null);
        if (exportId) runningExports.remove(exportId);
      }
    },
    [activeResult, rows, columnNames, tableName, dialect, sessionId, editorId, database, exportRowScope, notifyStatus]
  );

  const writeToClipboard = useCallback(
    async (text: string, label: string) => {
      try {
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        }
        notifyStatus(label);
      } catch (err: any) {
        notifyStatus(`Clipboard copy failed: ${err?.message || String(err)}`);
      }
    },
    [notifyStatus]
  );

  const handleCopyTsv = useCallback(() => {
    if (!activeResult || columnNames.length === 0) return;
    const header = columnNames.join('\t');
    const body = activeResult.rows.map((r) =>
      columnNames.map((col) => formatCellText(r?.[col]).replace(/[\t\r\n]+/g, ' ')).join('\t')
    );
    writeToClipboard([header, ...body].join('\n'), 'Copied table as TSV');
  }, [activeResult, columnNames, writeToClipboard]);

  const handleCopyCsv = useCallback(() => {
    if (!activeResult || columnNames.length === 0) return;
    const header = columnNames.map(escapeCsvCell).join(',');
    const body = activeResult.rows.map((r) =>
      columnNames.map((col) => escapeCsvCell(r?.[col])).join(',')
    );
    writeToClipboard([header, ...body].join('\r\n'), 'Copied table as CSV');
  }, [activeResult, columnNames, writeToClipboard]);

  const handleCopyRow = useCallback(() => {
    if (!activeResult || selectedRowIndex === null) return;
    const row = activeResult.rows[selectedRowIndex];
    if (!row) return;
    writeToClipboard(JSON.stringify(row, safeJsonReplacer, 2), `Copied row ${selectedRowIndex + 1}`);
  }, [activeResult, selectedRowIndex, writeToClipboard]);

  const handleCopyCell = useCallback(() => {
    if (!activeResult || selectedRowIndex === null || selectedColIndex === null) return;
    const row = activeResult.rows[selectedRowIndex];
    const col = columnNames[selectedColIndex];
    if (!row || !col) return;
    writeToClipboard(formatCellText(row[col]), `Copied cell (${col})`);
  }, [activeResult, selectedRowIndex, selectedColIndex, columnNames, writeToClipboard]);

  const firstError = useMemo(() => {
    if (!response) return undefined;
    if (response.error) return response.error;
    return response.results.find((r) => Boolean(r.error))?.error;
  }, [response]);

  // the statement that failed and its own error: a response-level error has no statement to fix
  const fixButton = (stmt?: QueryStatementResult) =>
    onFixWithAi && stmt?.error && stmt.sql.trim() ? (
      <button
        type="button"
        className="sql-btn query-fix-ai-btn"
        data-testid="query-fix-with-ai-btn"
        onClick={() => onFixWithAi(stmt.sql, stmt.error!)}
        title="Ask AI to explain and fix this error"
      >
        <Bot size={13} />
        Fix with AI
      </button>
    ) : null;

  // a CALL can return several results for one statement
  const statementCount = new Set(response?.results.map((r) => r.statementIndex)).size;

  if (isRunning && !response && !explainPlan) {
    return (
      <section className="query-result-pane" data-testid="query-result-pane">
        <div className="query-empty-state">Executing query...</div>
      </section>
    );
  }

  if (!response && !explainPlan) {
    return (
      <section className="query-result-pane" data-testid="query-result-pane">
        <div className="query-empty-state">Run a SQL query (Ctrl+Enter or F5) to see results.</div>
      </section>
    );
  }

  const virtualItems = rowVirtualizer.getVirtualItems();
  const useJsdomFallback = virtualItems.length === 0 && rows.length > 0;
  const widthStyle = (colName: string): React.CSSProperties | undefined => {
    const w = colWidths[colName];
    return w ? { flex: `0 0 ${w}px`, minWidth: w } : undefined;
  };
  const fitWidthOf = (colName: string): number => {
    const scroller = scrollParentRef.current;
    const values = sampleRowIndexes(rows.length, renderedRows.map((r) => r.index)).map((i) => {
      const val = rows[i]?.[colName];
      return val === null || val === undefined ? 'NULL' : formatCellText(val);
    });
    return fitColumnWidth({
      header: colName,
      headerFont: fontOf(scroller?.querySelector('.query-result-header-cell')),
      headerExtra: 10 + 10 + 2,
      values,
      cellFont: fontOf(scroller?.querySelector('.query-result-cell')),
      cellExtra: 10 + 10 + 4,
    });
  };
  const fitAllResultColumns = () =>
    setColWidths((prev) => {
      const next = { ...prev };
      for (const c of columnNames) next[c] = fitWidthOf(c);
      return next;
    });

  const renderedRows = useJsdomFallback
    ? rows.slice(0, Math.min(rows.length, 100)).map((_, index) => ({
        index,
        start: index * 32,
        size: 32,
      }))
    : virtualItems;

  return (
    <section className="query-result-pane" data-testid="query-result-pane">
      {/* Result Tabs & Direct Export/Clipboard Actions */}
      <div className="result-tabs-bar">
        <div className="result-tabs-list" data-testid="result-tabs">
          {response?.results.map((stmt, idx) => (
            <button
              key={`res-tab-${idx}`}
              type="button"
              className={`result-tab-btn ${activeTab === idx ? 'active' : ''}`}
              data-testid={`result-tab-${idx}`}
              onClick={() => setActiveTab(idx)}
            >
              <TableIcon size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Result {idx + 1} ({stmt.rows.length})
            </button>
          ))}
          {response && (
            <button
              type="button"
              className={`result-tab-btn ${activeTab === 'messages' ? 'active' : ''}`}
              data-testid="result-tab-messages"
              onClick={() => setActiveTab('messages')}
            >
              <MessageSquare size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Messages
            </button>
          )}
          {explainPlan && (
            <button
              type="button"
              className={`result-tab-btn ${activeTab === 'explain' ? 'active' : ''}`}
              data-testid="result-tab-explain"
              onClick={() => setActiveTab('explain')}
            >
              <Activity size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Explain Plan
            </button>
          )}
        </div>

        {/* Outside the actions bar so it stays reachable from the Messages / Explain tabs */}
        {exportingQueryId && (
          <button
            type="button"
            className="sql-btn"
            data-testid="export-cancel-btn"
            onClick={() => window.unwalldbApi?.query?.cancel(exportingQueryId)}
          >
            Cancel export
          </button>
        )}

        {typeof activeTab === 'number' && activeResult && (
          <div className="result-actions-bar">
            {activeResult.truncated && (
              <span
                className="query-truncated-badge"
                data-testid="query-truncated-badge"
                style={{
                  fontSize: 11,
                  padding: '2px 8px',
                  borderRadius: 4,
                  background: 'var(--env-staging-bg, rgba(255, 170, 68, 0.14))',
                  color: 'var(--env-staging-text, #ffcc88)',
                  border: '1px solid var(--fluent-border-default, rgba(255, 170, 68, 0.35))',
                  marginRight: 6,
                  whiteSpace: 'nowrap',
                }}
              >
                Showing first{' '}
                {(activeResult.appliedLimit ?? activeResult.rows.length).toLocaleString()}{' '}
                {countedTotal !== undefined
                  ? `of ${countedTotal.toLocaleString()} rows`
                  : 'rows (limit applied)'}
              </span>
            )}
            {countSql && countedTotal === undefined && (
              <button
                type="button"
                className="sql-btn"
                data-testid="query-count-rows-btn"
                disabled={countingIndex !== null || isRunning}
                onClick={() => void handleCountRows()}
                title="Run the query again as COUNT(*) to get the real number of rows"
              >
                {countingIndex !== null ? 'Counting…' : 'Count all rows'}
              </button>
            )}
            <select
              className="sql-btn"
              data-testid="export-row-scope"
              value={exportRowScope}
              onChange={(e) => setExportRowScope(e.target.value as 'all' | 'displayed')}
              title="Choose rows to export"
            >
              <option value="all">
                All rows (
                {countedTotal !== undefined
                  ? countedTotal.toLocaleString()
                  : activeResult.truncated
                  ? `${activeResult.rows.length.toLocaleString()}+`
                  : activeResult.rows.length.toLocaleString()}
                )
              </option>
              <option value="displayed">Displayed rows ({rows.length.toLocaleString()})</option>
            </select>

            <select
              className="sql-btn"
              data-testid="export-format-select"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
              title="Choose export file format"
            >
              {(['xls', 'xlsx', 'csv', 'json', 'sql'] as ExportFormat[]).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt.toUpperCase()}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="sql-btn primary"
              data-testid="export-btn"
              onClick={() => handleExport(exportFormat)}
              disabled={exportingQueryId !== null}
              title={`Export to ${exportFormat.toUpperCase()}`}
              // Busy, not unavailable: don't grey it out
              style={exportingQueryId ? { opacity: 1, cursor: 'progress' } : undefined}
            >
              {exportingQueryId ? <Loader2 size={12} className="status-spinner" /> : <Upload size={12} />}
              {exportingQueryId ? 'Exporting…' : 'Export'}
            </button>

            <span className="result-action-divider" />

            <button
              type="button"
              className="sql-btn"
              data-testid="copy-table-tsv-btn"
              onClick={handleCopyTsv}
              disabled={columnNames.length === 0}
              title="Copy table as TSV"
            >
              <Copy size={12} />
              TSV
            </button>
            <button
              type="button"
              className="sql-btn"
              data-testid="copy-table-csv-btn"
              onClick={handleCopyCsv}
              disabled={columnNames.length === 0}
              title="Copy table as CSV"
            >
              <Copy size={12} />
              CSV
            </button>
            <button
              type="button"
              className="sql-btn"
              data-testid="copy-row-btn"
              onClick={handleCopyRow}
              disabled={selectedRowIndex === null}
              title="Copy selected row as JSON"
            >
              Row
            </button>
            <button
              type="button"
              className="sql-btn"
              data-testid="copy-cell-btn"
              onClick={handleCopyCell}
              disabled={selectedRowIndex === null || selectedColIndex === null}
              title="Copy selected cell"
            >
              Cell
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <div
          data-testid="result-feedback"
          style={{
            padding: '4px 12px',
            fontSize: '11px',
            color: 'var(--fluent-text-secondary, #a0a0a0)',
            borderBottom: '1px solid var(--fluent-divider, #333333)',
          }}
        >
          {feedback}
        </div>
      )}

      {/* Above every result tab: the lost transaction or temp tables matter whichever one is open */}
      {response?.connectionNotice && !isRunning && (
        <div
          className="query-error-banner"
          role="alert"
          data-testid="connection-notice"
          style={{
            background: 'rgba(216, 59, 1, 0.16)',
            borderColor: 'rgba(255, 185, 0, 0.5)',
            color: '#ffb900',
          }}
        >
          <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
          {response.connectionNotice}
        </div>
      )}

      {/* Body: Explain Plan vs Messages vs Virtualized Grid */}
      {activeTab === 'explain' && explainPlan && shownPlan ? (
        <div
          className="query-explain-panel query-messages-panel"
          data-testid="query-explain-panel"
        >
          <div className="query-message-card" data-testid="explain-summary-card">
            <strong>Dialect:</strong> {shownPlan.dialect} &mdash;{' '}
            <strong>Execution Time:</strong> {shownPlan.executionTimeMs.toFixed(1)} ms &mdash;{' '}
            <strong>Nodes:</strong> {shownPlan.nodes.length}
          </div>

          {!shownPlan.success && shownPlan.error && (
            <div className="query-error-banner" data-testid="explain-error-message">
              <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              {shownPlan.error}
            </div>
          )}

          {shownPlan.hasFullTableScan && (
            <div
              className="query-error-banner"
              data-testid="explain-full-scan-warning"
              style={{
                background: 'var(--env-staging-bg)',
                borderColor: 'var(--env-staging-border)',
                color: 'var(--env-staging-text, var(--env-staging-color))',
              }}
            >
              <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              <strong>Full Table Scan Warning</strong>
              {shownPlan.warnings.length > 0 && (
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {shownPlan.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {!shownPlan.hasFullTableScan && shownPlan.warnings.length > 0 && (
            <div className="query-message-card" data-testid="explain-warnings">
              {shownPlan.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          )}

          {measureControl}

          {shownPlan.hints && shownPlan.hints.length > 0 && (
            <div className="query-message-card" data-testid="explain-hints">
              {shownPlan.hints.map((hint) => (
                <div key={hint}>{hint}</div>
              ))}
            </div>
          )}

          {shownPlan.nodes.length > 0 ? (
            <ExplainPlanTree nodes={shownPlan.nodes} />
          ) : shownPlan.rawRows.length > 0 ? (
            <pre
              className="query-message-card"
              data-testid="explain-raw-json"
              style={{ margin: 0, overflow: 'auto', fontFamily: 'monospace', fontSize: 12 }}
            >
              {/* a measured plan that could not be read as a tree is text: show it as it is */}
              {shownPlan.measured
                ? shownPlan.rawRows.map((row) => Object.values(row).join(' ')).join('\n')
                : JSON.stringify(shownPlan.rawRows, safeJsonReplacer, 2)}
            </pre>
          ) : null}

          {shownPlan.nodes.length > 0 && shownPlan.rawRows.length > 0 && (
            <details className="query-message-card">
              <summary style={{ cursor: 'pointer', fontSize: 12 }}>Raw EXPLAIN Output</summary>
              <pre
                data-testid="explain-raw-json"
                style={{ margin: '8px 0 0', overflow: 'auto', fontFamily: 'monospace', fontSize: 12 }}
              >
                {JSON.stringify(shownPlan.rawRows, safeJsonReplacer, 2)}
              </pre>
            </details>
          )}
        </div>
      ) : activeTab === 'messages' && response ? (
        <div className="query-messages-panel" data-testid="query-messages-panel">
          <div className="query-message-card">
            <strong>Status:</strong>{' '}
            {response.cancelled ? 'Cancelled' : response.success ? 'Completed' : 'Error'} — Total time:{' '}
            {response.totalExecutionTimeMs.toFixed(1)} ms ({statementCount} statement
            {statementCount === 1 ? '' : 's'})
          </div>

          {firstError && (
            <div className="query-error-banner" data-testid="query-error-message">
              <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              {firstError}
              {fixButton(response.results.find((r) => Boolean(r.error)))}
            </div>
          )}

          {response.results.map((stmt, idx) => (
            <div
              key={`msg-stmt-${idx}`}
              className="query-message-card"
              data-testid={`message-statement-${stmt.statementIndex}`}
            >
              <div>
                <strong>Statement {stmt.statementIndex + 1}</strong> ({stmt.executionTimeMs.toFixed(1)} ms)
              </div>
              <div style={{ opacity: 0.8, marginTop: 4, fontFamily: 'monospace' }}>{stmt.sql}</div>
              <div style={{ marginTop: 4 }}>
                {stmt.error ? (
                  <span style={{ color: 'var(--env-prod-text, #ff8a8a)' }}>Error: {stmt.error}</span>
                ) : (
                  <span>
                    Rows returned: {stmt.rows.length}
                    {stmt.affectedRows !== undefined ? ` | Affected rows: ${stmt.affectedRows}` : ''}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : activeResult?.error ? (
        <div className="query-messages-panel" data-testid="query-messages-panel">
          <div className="query-error-banner" data-testid="query-error-message">
            <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
            {activeResult.error}
            {fixButton(activeResult)}
          </div>
        </div>
      ) : columnNames.length === 0 ? (
        <div className="query-empty-state">
          No result rows (Execution time: {activeResult?.executionTimeMs?.toFixed(1) ?? 0} ms)
        </div>
      ) : (
        <div ref={scrollParentRef} className="query-result-grid-container">
          <div className="query-result-grid" data-testid="query-result-grid">
            <div className="query-result-header-row">
              <div
                className="query-result-row-num"
                title="Double-click to fit all columns"
                onDoubleClick={fitAllResultColumns}
                data-testid="result-header-gutter"
              >
                #
              </div>
              {columnNames.map((colName) => (
                <div key={colName} className="query-result-header-cell" title={colName} style={widthStyle(colName)}>
                  <span className="query-result-header-text">{colName}</span>
                  <div
                    className="col-resize-handle"
                    title="Drag to resize · double-click to fit"
                    onMouseDown={(e) =>
                      startColumnResize(e, colWidths[colName] || e.currentTarget.parentElement?.offsetWidth || 160, (w) =>
                        setColWidths((prev) => ({ ...prev, [colName]: w }))
                      )
                    }
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setColWidths((prev) => ({ ...prev, [colName]: fitWidthOf(colName) }));
                    }}
                    data-testid={`result-col-resize-${colName}`}
                  />
                </div>
              ))}
            </div>

            <div
              className="query-result-body"
              style={{
                height: useJsdomFallback ? undefined : `${rowVirtualizer.getTotalSize()}px`,
              }}
            >
              {renderedRows.map((vRow) => {
                const row = rows[vRow.index];
                const isRowSelected = selectedRowIndex === vRow.index;
                return (
                  <div
                    key={vRow.index}
                    data-testid={`result-row-${vRow.index}`}
                    className={`query-result-row ${useJsdomFallback ? 'fallback-row' : ''} ${
                      isRowSelected ? 'selected' : ''
                    }`}
                    style={
                      useJsdomFallback
                        ? undefined
                        : {
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }
                    }
                    onClick={() => setSelectedRowIndex(vRow.index)}
                  >
                    <div className="query-result-row-num">{vRow.index + 1}</div>
                    {columnNames.map((colName, colIdx) => {
                      const val = row?.[colName];
                      const isNull = val === null || val === undefined;
                      const isCellSelected = isRowSelected && selectedColIndex === colIdx;
                      const display = isNull ? 'NULL' : formatCellText(val);
                      return (
                        <div
                          key={`${vRow.index}-${colName}`}
                          data-testid={`result-cell-${vRow.index}-${colIdx}`}
                          className={`query-result-cell ${isNull ? 'query-result-null' : ''} ${
                            isCellSelected ? 'selected' : ''
                          }`}
                          style={widthStyle(colName)}
                          title={display}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedRowIndex(vRow.index);
                            setSelectedColIndex(colIdx);
                          }}
                        >
                          {display}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {exportSuccessInfo && (
        <div
          className="safety-modal-backdrop"
          data-testid="export-success-popup"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-success-title"
        >
          <div className="safety-modal-dialog" style={{ maxWidth: 420 }}>
            <h4 id="export-success-title" style={{ margin: '0 0 8px' }}>
              Export Successful
            </h4>
            <p style={{ margin: '0 0 8px', fontSize: 13 }}>
              Exported <strong>{exportSuccessInfo.rowCount.toLocaleString()}</strong> row(s) as{' '}
              <strong>{exportSuccessInfo.format.toUpperCase()}</strong>.
            </p>
            {exportSuccessInfo.filePath && (
              <p
                style={{
                  margin: '0 0 12px',
                  fontSize: 12,
                  opacity: 0.85,
                  wordBreak: 'break-all',
                }}
              >
                File: {exportSuccessInfo.filePath}
              </p>
            )}
            {Boolean(exportSuccessInfo.truncatedCells) && (
              <p data-testid="export-truncated-cells" style={{ margin: '0 0 12px', fontSize: 12 }}>
                {exportSuccessInfo.truncatedCells!.toLocaleString()} cell(s) were truncated to 32,767
                characters (Excel limit)
              </p>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {exportSuccessInfo.filePath && window.unwalldbApi?.dialog?.revealFile && (
                <button
                  type="button"
                  className="sql-btn"
                  data-testid="export-success-open-folder-btn"
                  onClick={() => {
                    void window.unwalldbApi.dialog?.revealFile(exportSuccessInfo.filePath!);
                    setExportSuccessInfo(null);
                  }}
                >
                  Open folder
                </button>
              )}
              <button
                type="button"
                className="sql-btn primary"
                data-testid="export-success-close-btn"
                onClick={() => setExportSuccessInfo(null)}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
