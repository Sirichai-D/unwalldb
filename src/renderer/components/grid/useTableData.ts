import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { WorkspaceTab, StatusBarState } from '../../../shared/types/workspace';
import type { TableColumnMeta, TableSortRule, TableFilterRule } from '../../../shared/types/table';
import { SHOW_ALL_MAX_ROWS } from '../../../shared/types/table';
import type { FilterCondition } from './FilterBar';
import type { ImportedTarget } from './VirtualDataGrid';

/** The conditions that are really sent: enabled, and either given a value or needing none */
export const toActiveFilters = (filters: FilterCondition[], enabled: boolean): TableFilterRule[] =>
  enabled
    ? filters
        .filter((f) => f.enabled && (f.value !== undefined || f.operator === 'IS NULL' || f.operator === 'IS NOT NULL'))
        .map((f) => ({ column: f.column, operator: f.operator, value: f.value ?? '' }))
    : [];

/** A table estimated this large is only counted when asked: COUNT(*) reads all of it */
const AUTO_COUNT_BELOW = 1_000_000;

/** The rows of a table grid: which page, order and filter, loading them, and reloading when they are out of date */
export function useTableData({
  tab,
  sessionId,
  database,
  tableName,
  initialRows,
  initialColumns,
  initialLimit,
  importedTarget,
  isActive,
  busy,
  onQueryChange,
  updateStatusBar,
}: {
  tab: WorkspaceTab;
  sessionId: string;
  database: string;
  tableName: string;
  initialRows?: Record<string, any>[];
  initialColumns?: TableColumnMeta[];
  initialLimit: number;
  importedTarget?: ImportedTarget | null;
  isActive: boolean;
  /** Edits are staged or a cell is being typed in: the rows must not move */
  busy: boolean;
  /** Another page, order or filter is about to be shown */
  onQueryChange: () => void;
  updateStatusBar: (info: Partial<StatusBarState>) => void;
}) {
  // Data state
  const [rows, setRows] = useState<Record<string, any>[]>(() => {
    if (initialRows) return initialRows;
    if (Array.isArray(tab.data?.rows)) return tab.data.rows;
    return [];
  });
  const [columns, setColumns] = useState<TableColumnMeta[]>(() => {
    if (initialColumns) return initialColumns;
    if (Array.isArray(tab.data?.columns)) return tab.data.columns;
    return [];
  });
  const [primaryKeys, setPrimaryKeys] = useState<string[]>([]);
  const [totalRowCount, setTotalRowCount] = useState<number>(() => rows.length);
  const [isEstimatedCount, setIsEstimatedCount] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(initialLimit);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // The exact total of a table whose pages only come with an estimate, counted after the rows show
  const [counted, setCounted] = useState<{ key: string; total: number | null } | null>(null);
  // Bumped when the rows may have changed, so the table is counted again
  const [countRun, setCountRun] = useState(0);

  // Sorting
  const [orderBy, setOrderBy] = useState<TableSortRule[]>([]);

  // Filtering
  const [filterEnabled, setFilterEnabled] = useState<boolean>(true);
  const [filters, setFilters] = useState<FilterCondition[]>([]);
  // Bumped by Apply, so it reloads even when the conditions did not change
  const [reloadNonce, setReloadNonce] = useState(0);

  // Only the newest request may update the grid
  const requestSeqRef = useRef(0);
  // Loads the server is still working on, by queryId, and what ends the wait for each
  const runningLoadsRef = useRef(new Map<string, () => void>());
  // Shown instead of a row estimate that has not moved since our own inserts/deletes
  const adjustedEstimateRef = useRef<{ raw: number; shown: number } | null>(null);

  // Read after a background reload returns: rows must not move under an edit started meanwhile
  const busyRef = useRef(false);
  busyRef.current = busy;

  const [isDataStale, setIsDataStale] = useState(false);

  // Fetch data if rows empty or page/limit/sort/filter changes. Answers 'cancelled' when cancelLoad() ended it.
  const fetchData = useCallback(async (fetchOpts?: { exactCount?: boolean; force?: boolean; expectedTotal?: number; background?: boolean; keepEdits?: boolean }) => {
    if (
      !fetchOpts?.exactCount &&
      !fetchOpts?.force &&
      initialRows &&
      rows.length > 0 &&
      page === 1 &&
      limit === initialLimit &&
      orderBy.length === 0 &&
      filters.length === 0
    ) {
      return;
    }
    if (!window.unwalldbApi?.table?.queryTableData) return;
    // Refresh, save and import count again; another page, order or filter does not
    if (!fetchOpts?.keepEdits && !fetchOpts?.exactCount) setCountRun((n) => n + 1);

    const seq = ++requestSeqRef.current;
    const queryId = `grid_${seq}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const cancelled = new Promise<null>((resolve) => runningLoadsRef.current.set(queryId, () => resolve(null)));
    setIsLoading(true);
    try {
      const activeFilters = toActiveFilters(filters, filterEnabled);

      const request = window.unwalldbApi.table.queryTableData({
        queryId,
        sessionId,
        database,
        table: tableName,
        page,
        limit,
        orderBy,
        filters: activeFilters,
        ...(fetchOpts?.exactCount ? { exactCount: true } : {}),
      });
      const res = await Promise.race([request, cancelled]);
      if (!res) return 'cancelled' as const;
      if (seq !== requestSeqRef.current) return;
      if (fetchOpts?.background && busyRef.current) return;
      // Editing started while this loaded: the rows stay put until it is saved or discarded
      if (fetchOpts?.keepEdits && busyRef.current) {
        setIsDataStale(true);
        return;
      }

      setRows(res.rows);
      if (res.columns && res.columns.length > 0) {
        setColumns(res.columns);
      }
      if (res.primaryKeys) {
        setPrimaryKeys(res.primaryKeys);
      }
      if (res.isEstimatedCount) {
        if (fetchOpts?.expectedTotal !== undefined) {
          adjustedEstimateRef.current = { raw: res.totalRowCount, shown: fetchOpts.expectedTotal };
        } else if (adjustedEstimateRef.current?.raw !== res.totalRowCount) {
          adjustedEstimateRef.current = null;
        }
        setTotalRowCount(adjustedEstimateRef.current?.shown ?? res.totalRowCount);
      } else {
        setTotalRowCount(res.totalRowCount);
      }
      setIsEstimatedCount(Boolean(res.isEstimatedCount));
      setHasMore(Boolean(res.hasMore));

      // An estimate is never shown as a total: report the rows reached so far, "+" if more exist
      const isExactTotal = !res.isEstimatedCount;
      const offset = (page - 1) * (limit > 0 ? limit : SHOW_ALL_MAX_ROWS);
      const reached = res.rows.length > 0 || offset === 0 ? offset + res.rows.length : undefined;
      updateStatusBar({
        rowCount: res.rows.length,
        totalRowCount: isExactTotal ? res.totalRowCount : reached,
        totalIsLowerBound: !isExactTotal && Boolean(res.hasMore),
        latencyMs: res.executionTimeMs,
        statusMessage: isExactTotal
          ? `Loaded ${res.rows.length} rows of ${res.totalRowCount}`
          : `Loaded ${res.rows.length} rows`,
      });
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      updateStatusBar({ statusMessage: `Query error: ${err.message}` });
    } finally {
      runningLoadsRef.current.delete(queryId);
      if (seq === requestSeqRef.current) setIsLoading(false);
    }
  }, [sessionId, database, tableName, page, limit, orderBy, filters, filterEnabled, initialRows, updateStatusBar]);

  /** Stops every load of this grid, here at once and on the server; the rows stay as they are */
  const cancelLoad = () => {
    requestSeqRef.current++; // what still arrives is ignored
    setIsLoading(false);
    for (const [queryId, stop] of runningLoadsRef.current) {
      stop();
      void window.unwalldbApi.query.cancel(queryId).catch(() => {});
    }
    updateStatusBar({
      statusMessage:
        rows.length > 0
          ? 'Load cancelled. Showing the previous rows; Refresh to load again.'
          : 'Load cancelled. Refresh to load again.',
    });
  };

  useEffect(() => {
    if (rows.length === 0 && !initialRows) {
      fetchData();
    }
  }, []);

  // Same filter the grid sends to the server, for "Export > Filtered Rows"
  const activeExportFilters = useMemo(() => toActiveFilters(filters, filterEnabled), [filters, filterEnabled]);

  // Reload after an import into this table, unless that would disturb unsaved edits.
  // The value present at mount is skipped: mounting already loads.
  const seenImportRef = useRef(importedTarget);
  useEffect(() => {
    if (!importedTarget || seenImportRef.current === importedTarget) return;
    seenImportRef.current = importedTarget;
    const isThisTable =
      importedTarget.sessionId === sessionId &&
      importedTarget.database === database &&
      importedTarget.table === tableName;
    if (!isThisTable || busyRef.current) return;
    adjustedEstimateRef.current = null;
    void fetchData({ force: true, background: true });
  }, [importedTarget, sessionId, database, tableName, busy, fetchData]);

  // Waits for staged edits to be saved or discarded: rows must not move under them
  useEffect(() => {
    if (!isDataStale || busyRef.current) return;
    setIsDataStale(false);
    void fetchData({ force: true, background: true });
  }, [isDataStale, busy, fetchData]);

  // Coming back to a tab reloads it, as remounting used to, unless there are unsaved edits
  const wasActiveRef = useRef(isActive);
  useEffect(() => {
    const cameBack = isActive && !wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (cameBack && !busyRef.current) void fetchData({ force: true, background: true });
  }, [isActive]);

  // Fetch after page, size, sort or filter changes, once the new values are in state.
  // Rows handed in by the caller are sorted here instead.
  // sessionId: a reconnect reloads a clean grid and marks an edited one stale
  const queryKey = JSON.stringify([sessionId, page, limit, initialRows ? null : orderBy, activeExportFilters, reloadNonce]);
  const lastQueryKeyRef = useRef(queryKey);
  useEffect(() => {
    if (lastQueryKeyRef.current === queryKey) return;
    lastQueryKeyRef.current = queryKey;
    onQueryChange();
    if (busyRef.current) setIsDataStale(true);
    else void fetchData({ force: true, keepEdits: true });
  }, [queryKey]);

  const countKey = JSON.stringify([sessionId, database, tableName, countRun]);
  const count = counted?.key === countKey ? counted.total : undefined;
  const countable = isEstimatedCount && totalRowCount < AUTO_COUNT_BELOW;
  // A page load stops the count: on MySQL both take turns on one connection
  const needsCount = countable && isActive && !isLoading && count === undefined;

  useEffect(() => {
    if (!needsCount) return;
    let over = false;
    const queryId = `grid_count_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const finish = (total: number | null) => {
      if (over) return;
      over = true;
      setCounted({ key: countKey, total });
    };
    window.unwalldbApi.table
      .queryTableData({ queryId, sessionId, database, table: tableName, limit: 1, exactCount: true })
      .then(
        (res) => finish(res.isEstimatedCount ? null : res.totalRowCount),
        () => finish(null) // the estimate stays, with the button to try again
      );
    return () => {
      if (over) return;
      over = true;
      void window.unwalldbApi.query?.cancel(queryId)?.catch(() => {});
    };
  }, [needsCount, countKey]);

  const exact = isEstimatedCount && typeof count === 'number' ? count : null;

  return {
    rows,
    setRows,
    columns,
    primaryKeys,
    setPrimaryKeys,
    totalRowCount: exact ?? totalRowCount,
    setTotalRowCount,
    isEstimatedCount: isEstimatedCount && exact === null,
    isCounting: countable && count === undefined,
    hasMore,
    page,
    setPage,
    limit,
    setLimit,
    isLoading,
    orderBy,
    setOrderBy,
    filters,
    setFilters,
    filterEnabled,
    setFilterEnabled,
    setReloadNonce,
    activeExportFilters,
    fetchData,
    cancelLoad,
    busyRef,
    /** The structure changed: reload as soon as no edit is in the way */
    markStale: () => setIsDataStale(true),
  };
}
