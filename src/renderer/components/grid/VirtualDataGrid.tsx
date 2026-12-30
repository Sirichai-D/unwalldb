import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Key,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  Loader2,
  Search,
  Filter,
  Columns,
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  FileSpreadsheet,
  Plus,
  Trash2,
  ArrowUpDown,
  Upload,
  Download,
  Code2,
  Table2,
  Wrench,
  FileCode2,
} from 'lucide-react';
import type { WorkspaceTab } from '../../../shared/types/workspace';
import type {
  TableColumnMeta,
  TableSortRule,
  TableFilterRule,
  StagedRowState,
  StagedSummary,
  DirtyRowMap,
  TableChangeOperation,
} from '../../../shared/types/table';
import { resolveRowKey, areValuesEqual, SHOW_ALL_MAX_ROWS } from '../../../shared/types/table';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { useTableData, toActiveFilters } from './useTableData';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { isKey } from '../common/is-key';
import { TableSchemaDesigner } from '../designer';
import type { TableSchema } from '../../../shared/types/designer';
import { DataCell, toEditText } from './DataCell';
import { binarySqlLiteral, binaryToHex, isBinaryColumnType, isBinaryValue } from '../../../shared/binary-value';
import { FilterBar, type FilterCondition } from './FilterBar';
import { FindBar, type FindMatch } from './FindBar';
import { GridContextMenu, type ContextMenuPosition } from './GridContextMenu';
import { InspectorDrawer } from './InspectorDrawer';
import { SQLPreviewFooter } from './SQLPreviewFooter';
import { consumeResizeClick, fitColumnWidth, fontOf, sampleRowIndexes, startColumnResize } from './column-fit';
import { useGridFontScale, GRID_FONT_MIN, GRID_FONT_MAX, GRID_FONT_STEP } from './grid-font-scale';
import { importJumpTarget } from './import-boundary';

export type GridExportScope = 'entire_table' | 'filtered_rows' | 'current_page' | 'selected_rows';

export interface ImportedTarget {
  sessionId: string;
  database: string;
  table: string;
  /** Rows the import added and deleted: the grid offers to show where the added rows start */
  added?: number;
  deleted?: number;
}

export interface VirtualDataGridProps {
  /** False while the grid is kept mounted behind another tab */
  isActive?: boolean;
  /** A new object each time an import writes into a table */
  importedTarget?: ImportedTarget | null;
  tab: WorkspaceTab;
  initialRows?: Record<string, any>[];
  initialColumns?: TableColumnMeta[];
  initialLimit?: number;
  onOpenImport?: (ctx: {
    sessionId: string;
    database: string;
    table: string;
    dialect: DatabaseDialect;
  }) => void;
  onOpenExport?: (ctx: {
    sessionId: string;
    database: string;
    table: string;
    dialect: DatabaseDialect;
    scope: GridExportScope;
    /** current_page / selected_rows: the saved rows shown in the grid */
    rows?: Record<string, any>[];
    /** filtered_rows: the active filter and sort, applied by the export on the whole table */
    filters?: TableFilterRule[];
    orderBy?: TableSortRule[];
  }) => void;
}

/** Property on an unsaved new row holding its staging key; never sent to the server */
const DRAFT_KEY = '__unwalldbDraftKey';

const stripDraftKey = (row: Record<string, any>) => {
  const { [DRAFT_KEY]: _draft, ...rest } = row;
  return rest;
};

export function generateStagedSql(
  tableName: string,
  dialect: DatabaseDialect,
  dirtyRows: StagedRowState[]
): string {
  const quote = (id: string) => (dialect === 'mysql' ? `\`${id}\`` : `"${id}"`);
  const formatVal = (v: any) => {
    if (v === null || v === undefined) return 'NULL';
    if (isBinaryValue(v)) return binarySqlLiteral(v, dialect);
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return dialect === 'postgres' ? (v ? 'TRUE' : 'FALSE') : v ? '1' : '0';
    return `'${String(v).replace(/'/g, "''")}'`;
  };

  const statements: string[] = [];

  for (const row of dirtyRows) {
    if (row.status === 'deleted') {
      if (row.rowKey.startsWith('__new_')) continue;
      const whereClauses = Object.entries(row.primaryKeyValues).map(
        ([k, v]) => `${quote(k)} = ${formatVal(v)}`
      );
      statements.push(`DELETE FROM ${quote(tableName)} WHERE ${whereClauses.join(' AND ')};`);
    } else if (row.status === 'modified') {
      const setClauses = Object.values(row.stagedCells)
        .filter((c) => c.isDirty)
        .map((c) => `${quote(c.columnName)} = ${formatVal(c.currentValue)}`);

      if (setClauses.length === 0) continue;

      let whereStr = '';
      if (Object.keys(row.primaryKeyValues).length > 0) {
        whereStr = Object.entries(row.primaryKeyValues)
          .map(([k, v]) => `${quote(k)} = ${formatVal(v)}`)
          .join(' AND ');
      } else {
        whereStr =
          Object.entries(row.originalRow)
            .map(([k, v]) => (v === null ? `${quote(k)} IS NULL` : `${quote(k)} = ${formatVal(v)}`))
            .join(' AND ') + (dialect === 'mysql' ? ' LIMIT 1' : '');
      }

      statements.push(`UPDATE ${quote(tableName)} SET ${setClauses.join(', ')} WHERE ${whereStr};`);
    } else if (row.status === 'inserted') {
      const merged: Record<string, any> = {};
      for (const [col, cell] of Object.entries(row.stagedCells)) {
        merged[col] = cell.currentValue;
      }
      const cols = Object.keys(merged);
      if (cols.length > 0) {
        statements.push(
          `INSERT INTO ${quote(tableName)} (${cols.map(quote).join(', ')}) VALUES (${cols
            .map((c) => formatVal(merged[c]))
            .join(', ')});`
        );
      }
    }
  }

  return statements.join('\n');
}

export const VirtualDataGrid: React.FC<VirtualDataGridProps> = ({
  tab,
  initialRows,
  initialColumns,
  initialLimit = 1000,
  importedTarget,
  isActive = true,
  onOpenImport,
  onOpenExport,
}) => {
  const { setTabDirty, updateStatusBar, openTab, registerTabSaver, renameTableTabs } = useWorkspace();

  const tableName = (tab.data?.tableName as string) || tab.title || 'table';
  const dialect: DatabaseDialect = (tab.data?.dialect as DatabaseDialect) || 'sqlite';
  const sessionId =
    tab.sessionId || (tab.data?.sessionId as string) || (tab.connectionId as string) || 'default-session';
  const database = (tab.database as string) || '';

  // The page size last chosen for this table, All Rows (0) included, is used again when it is opened
  const pageSizeKey = tab.profileId && !initialRows ? `unwalldb:page-size:${tab.profileId}:${database}:${tableName}` : null;
  const [startLimit] = useState(() => {
    const stored = pageSizeKey ? window.localStorage?.getItem(pageSizeKey) : null;
    const saved = stored ? Number(stored) : NaN; // nothing saved is not 0 (All Rows)
    return Number.isInteger(saved) && saved >= 0 && saved <= SHOW_ALL_MAX_ROWS ? saved : initialLimit;
  });
  // A page size being typed in; null when the dropdown is shown
  const [customLimit, setCustomLimit] = useState<string | null>(null);

  // Subview & Toolbar Popovers
  const [subview, setSubview] = useState<'data' | 'structure' | 'sql'>('data');
  const [isSortOpen, setIsSortOpen] = useState<boolean>(false);
  const [sortDraftCol, setSortDraftCol] = useState<string>('');
  const [sortDraftDir, setSortDraftDir] = useState<'ASC' | 'DESC'>('ASC');
  const [isExportMenuOpen, setIsExportMenuOpen] = useState<boolean>(false);
  const [pendingGuardAction, setPendingGuardAction] = useState<{
    label: string;
    run: () => void;
  } | null>(null);

  // Filtering
  const [isFilterOpen, setIsFilterOpen] = useState<boolean>(false);

  // Searching (FindBar)
  const [isFindOpen, setIsFindOpen] = useState<boolean>(false);
  const [activeSearchQuery, setActiveSearchQuery] = useState<string>('');
  const [matchCase, setMatchCase] = useState<boolean>(false);
  const [activeMatch, setActiveMatch] = useState<FindMatch | null>(null);

  // Selection & Editing
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [selectedCell, setSelectedCell] = useState<{
    rowIndex: number;
    column: TableColumnMeta;
    value: any;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowIndex: number; colName: string } | null>(null);

  // Staging
  const [stagedMap, setStagedMap] = useState<DirtyRowMap>(new Map());
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const {
    rows,
    setRows,
    columns,
    primaryKeys,
    setPrimaryKeys,
    totalRowCount,
    setTotalRowCount,
    isEstimatedCount,
    isCounting,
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
    markStale,
  } = useTableData({
    tab,
    sessionId,
    database,
    tableName,
    initialRows,
    initialColumns,
    initialLimit: startLimit,
    importedTarget,
    isActive,
    busy: stagedMap.size > 0 || editingCell !== null,
    onQueryChange: () => {
      // another page, order or filter puts another row under the cursor
      setSelectedCell(null);
      setSelectedRowIndex(null);
    },
    updateStatusBar,
  });

  // Text size, in percent; rows grow and shrink with it
  const [fontPercent, setFontPercent] = useGridFontScale();
  const rowHeight = Math.round((32 * fontPercent) / 100);
  const pageSize = limit > 0 ? limit : SHOW_ALL_MAX_ROWS;

  // After an import that added rows: where they start in table order, once the user asked to see it
  const [importMark, setImportMark] = useState<{ added: number; oldCount: number | null } | null>(null);
  const seenImportMarkRef = useRef(importedTarget);
  useEffect(() => {
    if (!importedTarget || seenImportMarkRef.current === importedTarget) return;
    seenImportMarkRef.current = importedTarget;
    const isThisTable =
      importedTarget.sessionId === sessionId &&
      importedTarget.database === database &&
      importedTarget.table === tableName;
    if (!isThisTable) return;
    // A table emptied first (Copy mode) has no old rows to compare with
    const added = importedTarget.added ?? 0;
    setImportMark(added > 0 && !importedTarget.deleted ? { added, oldCount: null } : null);
  }, [importedTarget, sessionId, database, tableName]);
  // The row to scroll to once the page asked for has loaded
  const pendingScrollRef = useRef<number | null>(null);

  // Context Menu
  const [contextMenuPos, setContextMenuPos] = useState<ContextMenuPosition | null>(null);

  // Inspector Drawer
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(false);
  const [columnStatsMap, setColumnStatsMap] = useState<Record<string, any>>({});

  // Column Resizing
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});

  // Scroll Container Ref
  const parentRef = useRef<HTMLDivElement>(null);
  // Update primary keys from columns if not set
  useEffect(() => {
    if (columns.length > 0 && primaryKeys.length === 0) {
      const pks = columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
      setPrimaryKeys(pks);
    }
    // Initialize default column widths
    const widths: Record<string, number> = {};
    for (const c of columns) {
      widths[c.name] = columnWidths[c.name] || (c.isPrimaryKey ? 100 : 160);
    }
    setColumnWidths(widths);
  }, [columns]);

  // Client-side sorting for in-memory rows
  const displayRows = useMemo(() => {
    // Fetched rows are already in the server's order, which a JS comparison would not reproduce
    if (orderBy.length === 0 || !initialRows) return rows;
    // Cached so a large BLOB is turned into hex once, not on every comparison
    const hexCache = new Map<unknown, string | null>();
    const hexOf = (v: unknown) => {
      if (!hexCache.has(v)) hexCache.set(v, binaryToHex(v));
      return hexCache.get(v)!;
    };
    return [...rows].sort((a, b) => {
      for (const rule of orderBy) {
        const valA = a[rule.column];
        const valB = b[rule.column];
        if (valA === valB) continue;
        if (valA === null || valA === undefined) return 1;
        if (valB === null || valB === undefined) return -1;
        let cmp = 0;
        if (typeof valA === 'number' && typeof valB === 'number') {
          cmp = valA - valB;
        } else {
          const hexA = hexOf(valA);
          const hexB = hexOf(valB);
          // Padded lowercase hex in code unit order is byte order, shorter prefix first
          cmp =
            hexA !== null && hexB !== null
              ? Number(hexA > hexB) - Number(hexA < hexB)
              : String(valA).localeCompare(String(valB));
        }
        if (cmp !== 0) return rule.direction === 'DESC' ? -cmp : cmp;
      }
      return 0;
    });
  }, [rows, orderBy, initialRows]);

  // Virtualizer
  const rowVirtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });
  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight]);
  useEffect(() => {
    if (pendingScrollRef.current === null || isLoading) return;
    const index = pendingScrollRef.current;
    pendingScrollRef.current = null;
    rowVirtualizer.scrollToIndex(index, { align: 'start' });
  }, [rows, isLoading]);

  // Calculate Staged Summary
  const stagedSummary = useMemo<StagedSummary>(() => {
    let modifiedRowsCount = 0;
    let deletedRowsCount = 0;
    let dirtyCellsCount = 0;
    let insertedRowsCount = 0;

    for (const r of stagedMap.values()) {
      if (r.status === 'deleted') {
        deletedRowsCount++;
      } else if (r.status === 'inserted') {
        insertedRowsCount++;
      } else if (r.status === 'modified') {
        modifiedRowsCount++;
        for (const c of Object.values(r.stagedCells)) {
          if (c.isDirty) dirtyCellsCount++;
        }
      }
    }

    return {
      modifiedRowsCount,
      deletedRowsCount,
      dirtyCellsCount,
      insertedRowsCount,
      totalDirtyCount: dirtyCellsCount + deletedRowsCount + insertedRowsCount,
    };
  }, [stagedMap]);

  // The Structure subview's designer shares this tab, so it reports here and the grid speaks for both
  const [isStructureDirty, setIsStructureDirty] = useState(false);
  const structureDirtyRef = useRef(isStructureDirty);
  structureDirtyRef.current = isStructureDirty;
  const structureSaverRef = useRef<(() => Promise<boolean>) | null>(null);
  const handleStructureDirty = useCallback((_tabId: string, isDirty: boolean) => setIsStructureDirty(isDirty), []);
  const registerStructureSaver = useCallback((_tabId: string, save: () => Promise<boolean>) => {
    structureSaverRef.current = save;
    return () => {
      structureSaverRef.current = null;
    };
  }, []);
  // Mounted on the first visit and kept, so its edits survive a subview switch
  const structureOpenedRef = useRef(false);
  if (subview === 'structure') structureOpenedRef.current = true;

  // Tab dirty sync
  useEffect(() => {
    const isDirty = stagedSummary.totalDirtyCount > 0 || isStructureDirty;
    setTabDirty(tab.id, isDirty);
  }, [stagedSummary.totalDirtyCount, isStructureDirty, tab.id, setTabDirty]);

  // A structure change applied from the Structure subview: follow a rename, then reload
  const handleStructureApplied = (schema: TableSchema) => {
    const newName = schema.tableName;
    if (newName !== tableName) {
      renameTableTabs(tab.connectionId, tab.database, tableName, newName);
    }
    // A sort or filter on a column that is gone would make every reload fail
    const exists = (rule: { column: string }) => schema.columns.some((c) => c.name === rule.column);
    if (!orderBy.every(exists)) setOrderBy(orderBy.filter(exists));
    if (!filters.every(exists)) setFilters(filters.filter(exists));
    setColumnStatsMap({});
    markStale();
    if (busyRef.current) {
      updateStatusBar({
        statusMessage: `Structure of ${newName} changed. The data view is out of date until you save or discard your data edits.`,
      });
    }
  };

  // Generated SQL preview
  const generatedSql = useMemo(() => {
    return generateStagedSql(tableName, dialect, Array.from(stagedMap.values()));
  }, [tableName, dialect, stagedMap]);

  // A new set of conditions starts again from page 1
  const applyFilters = (label: string, next: FilterCondition[], enabled: boolean) => {
    const changed =
      JSON.stringify(toActiveFilters(next, enabled)) !== JSON.stringify(activeExportFilters);
    const run = () => {
      setFilters(next);
      setFilterEnabled(enabled);
      if (changed) setPage(1);
    };
    if (changed) guardDirtyAction(label, run);
    else run();
  };

  // Sorting Header Click Cycle: None -> ASC -> DESC -> None
  const handleColumnHeaderClick = (colName: string, multiSort: boolean) => {
    setOrderBy((prev) => {
      const existingIdx = prev.findIndex((s) => s.column === colName);
      let nextDir: 'ASC' | 'DESC' | null = 'ASC';

      if (existingIdx !== -1) {
        if (prev[existingIdx].direction === 'ASC') {
          nextDir = 'DESC';
        } else {
          nextDir = null; // None
        }
      }

      if (!multiSort) {
        return nextDir ? [{ column: colName, direction: nextDir }] : [];
      } else {
        if (existingIdx !== -1) {
          if (nextDir === null) {
            return prev.filter((_, i) => i !== existingIdx);
          } else {
            const next = [...prev];
            next[existingIdx] = { column: colName, direction: nextDir };
            return next;
          }
        } else {
          return [...prev, { column: colName, direction: 'ASC' }];
        }
      }
    });
  };

  // A new row has no key values yet, so it carries the key it was staged under
  const rowKeyAt = (row: Record<string, any>, rowIndex: number): string =>
    row[DRAFT_KEY] ?? resolveRowKey(row, primaryKeys, rowIndex);

  // Cell Commit
  const handleCommitCell = (rowIndex: number, colName: string, newValue: any) => {
    const row = displayRows[rowIndex];
    if (!row) return;

    const rowKey = rowKeyAt(row, rowIndex);
    const originalVal = row[colName];
    const type = columns.find((c) => c.name === colName)?.type ?? '';
    // Typing the original back counts, even though the editor hands over text for 5 or {"a":1}
    const isChanged = !(
      areValuesEqual(originalVal, newValue) ||
      (originalVal != null && newValue != null && !isBinaryValue(originalVal) && toEditText(originalVal, type) === toEditText(newValue, type))
    );

    setStagedMap((prev) => {
      const next = new Map(prev);
      const existing: StagedRowState = next.get(rowKey) || {
        rowKey,
        rowIndex,
        primaryKeyValues: primaryKeys.reduce<Record<string, any>>((acc, pk) => ({ ...acc, [pk]: row[pk] }), {}),
        originalRow: { ...row },
        stagedCells: {},
        status: 'modified',
        stagedAt: Date.now(),
      };

      if (isChanged) {
        existing.stagedCells[colName] = {
          columnName: colName,
          originalValue: originalVal,
          currentValue: newValue,
          isDirty: true,
          updatedAt: Date.now(),
        };
        // A new row stays an insert, so it is never dropped as an edit that was undone
        if (existing.status !== 'inserted') existing.status = 'modified';
        next.set(rowKey, { ...existing });
      } else {
        delete existing.stagedCells[colName];
        if (Object.keys(existing.stagedCells).length === 0 && existing.status === 'modified') {
          next.delete(rowKey);
        } else {
          next.set(rowKey, { ...existing });
        }
      }
      return next;
    });

    setEditingCell(null);
  };

  const getDirtyInfo = (rIdx: number, colName: string) => {
    const row = displayRows[rIdx];
    if (!row) return { isDirty: false, value: undefined };
    const rowKey = rowKeyAt(row, rIdx);
    const staged = stagedMap.get(rowKey);
    if (staged?.stagedCells && staged.stagedCells[colName]?.isDirty) {
      return { isDirty: true, value: staged.stagedCells[colName].currentValue };
    }
    return { isDirty: false, value: row[colName] };
  };

  // Revert single cell
  const handleRevertCell = (rowIndex: number, colName: string) => {
    const row = displayRows[rowIndex];
    if (!row) return;
    const rowKey = rowKeyAt(row, rowIndex);

    setStagedMap((prev) => {
      const next = new Map(prev);
      const staged = next.get(rowKey);
      if (staged) {
        delete staged.stagedCells[colName];
        if (Object.keys(staged.stagedCells).length === 0 && staged.status === 'modified') {
          next.delete(rowKey);
        } else {
          next.set(rowKey, { ...staged });
        }
      }
      return next;
    });
  };

  // Revert row
  const handleRevertRow = (rowIndex: number) => {
    const row = displayRows[rowIndex];
    if (!row) return;
    const rowKey = rowKeyAt(row, rowIndex);
    setStagedMap((prev) => {
      const next = new Map(prev);
      next.delete(rowKey);
      return next;
    });
  };

  // Delete row
  const handleDeleteRow = (rowIndex: number) => {
    const row = displayRows[rowIndex];
    if (!row) return;
    const rowKey = rowKeyAt(row, rowIndex);

    setStagedMap((prev) => {
      const next = new Map(prev);
      const existing = next.get(rowKey) || {
        rowKey,
        rowIndex,
        primaryKeyValues: primaryKeys.reduce((acc, pk) => ({ ...acc, [pk]: row[pk] }), {}),
        originalRow: { ...row },
        stagedCells: {},
        status: 'deleted' as const,
        stagedAt: Date.now(),
      };
      existing.status = 'deleted';
      next.set(rowKey, existing);
      return next;
    });
  };

  // Add Row (inline draft): the grid scrolls to the new row once it is rendered
  const scrollToNewRow = useRef<number | null>(null);
  useEffect(() => {
    if (scrollToNewRow.current === null) return;
    rowVirtualizer.scrollToIndex(scrollToNewRow.current, { align: 'end' });
    scrollToNewRow.current = null;
  }, [displayRows.length]);
  const handleAddRow = () => {
    const newRow: Record<string, any> = {};
    for (const col of columns) {
      newRow[col.name] = null;
    }
    const newIndex = rows.length;
    const rowKey = `__new_${Date.now()}_${newIndex}`;
    newRow[DRAFT_KEY] = rowKey;
    setRows((prev) => [...prev, newRow]);
    setStagedMap((prev) => {
      const next = new Map(prev);
      next.set(rowKey, {
        rowKey,
        rowIndex: newIndex,
        primaryKeyValues: {},
        originalRow: { ...newRow },
        stagedCells: {},
        status: 'inserted',
        stagedAt: Date.now(),
      });
      return next;
    });
    setSelectedRowIndex(newIndex);
    scrollToNewRow.current = newIndex;
    const editable = columns.filter((c) => !isBinaryColumnType(c.type));
    if (editable.length > 0) {
      const firstEditable = editable.find((c) => !c.isPrimaryKey) || editable[0];
      setEditingCell({ rowIndex: newIndex, colName: firstEditable.name });
    }
  };

  const handleDiscardAll = () => {
    setRows((prev) => prev.filter((r) => !r[DRAFT_KEY]));
    setStagedMap(new Map());
    setApplyError(null);
    setTabDirty(tab.id, structureDirtyRef.current);
  };

  const choosePageSize = (size: number) =>
    guardDirtyAction('changing page size', () => {
      setLimit(size);
      setPage(1);
      if (pageSizeKey) window.localStorage?.setItem(pageSizeKey, String(size));
    });

  const guardDirtyAction = (label: string, action: () => void) => {
    if (stagedMap.size > 0) {
      setPendingGuardAction({ label, run: action });
      return;
    }
    action();
  };

  // Shows the imported rows in table order (no sort, no filter), the last old rows just above them.
  // Assumes the added rows come last in table order, as with an auto-increment key.
  const showImportedRows = () => {
    if (!importMark) return;
    const { added } = importMark;
    guardDirtyAction('showing the imported rows', () => {
      void (async () => {
        let total = totalRowCount;
        // Sorted or filtered, or an estimate: the shown total is not the table's exact row count
        if (isEstimatedCount || orderBy.length > 0 || activeExportFilters.length > 0) {
          try {
            const res = await window.unwalldbApi.table.queryTableData({
              sessionId,
              database,
              table: tableName,
              page: 1,
              limit: 1,
              orderBy: [],
              filters: [],
              exactCount: true,
            });
            total = res.totalRowCount;
          } catch (err: any) {
            updateStatusBar({ statusMessage: `Could not count the rows: ${err?.message || err}` });
            return;
          }
        }
        const oldCount = Math.max(0, total - added);
        const target = importJumpTarget(oldCount, pageSize);
        setImportMark({ added, oldCount });
        pendingScrollRef.current = target.index;
        setOrderBy([]);
        setFilterEnabled(false);
        setPage(target.page);
        setReloadNonce((n) => n + 1);
      })();
    });
  };
  // Index on this page of the first imported row, while rows are in table order
  const importStart =
    importMark?.oldCount != null && orderBy.length === 0 && activeExportFilters.length === 0
      ? importMark.oldCount - (page - 1) * pageSize
      : null;

  // Apply Changes: one transaction on the server, so either everything is saved or nothing is.
  // Resolves false when something is still unsaved.
  const applyStagedChanges = async (): Promise<boolean> => {
    if (stagedMap.size === 0) return true;
    const staged = [...stagedMap.values()].sort((a, b) => a.stagedAt - b.stagedAt);
    const operations: TableChangeOperation[] = [];
    const sources: StagedRowState[] = [];
    for (const row of staged) {
      const isDraft = row.rowKey.startsWith('__new_');
      const changes: Record<string, any> = {};
      for (const [col, cell] of Object.entries(row.stagedCells)) {
        if (cell.isDirty) changes[col] = cell.currentValue;
      }
      if (row.status === 'deleted') {
        if (isDraft) continue; // a new row deleted before saving never reaches the server
        operations.push({ kind: 'delete', primaryKeyValues: row.primaryKeyValues, oldValues: stripDraftKey(row.originalRow) });
      } else if (row.status === 'inserted' || isDraft) {
        operations.push({ kind: 'insert', values: changes });
      } else if (Object.keys(changes).length > 0) {
        operations.push({
          kind: 'update',
          primaryKeyValues: row.primaryKeyValues,
          oldValues: stripDraftKey(row.originalRow),
          changes,
        });
      } else {
        continue;
      }
      sources.push(row);
    }

    setIsApplying(true);
    setApplyError(null);
    try {
      const res = await window.unwalldbApi.table.applyTableChanges({ sessionId, database, table: tableName, operations });
      if (!res.success) {
        const failed = res.failedIndex !== undefined ? sources[res.failedIndex] : undefined;
        const where = failed ? `${describeStagedRow(failed)}: ` : '';
        const message = `${where}${res.error ?? 'Unknown error'}`;
        setApplyError(message);
        updateStatusBar({ statusMessage: `Nothing was saved to ${tableName}. ${message}` });
        return false;
      }
      setStagedMap(new Map());
      setTabDirty(tab.id, structureDirtyRef.current);
      const delta = operations.reduce((sum, op) => sum + (op.kind === 'insert' ? 1 : op.kind === 'delete' ? -1 : 0), 0);
      const expectedTotal = delta !== 0 ? Math.max(0, totalRowCount + delta) : undefined;
      if (expectedTotal !== undefined) setTotalRowCount(expectedTotal); // stands even if the reload fails
      const reload = await fetchData({ force: true, expectedTotal });
      const stale = reload === 'cancelled' ? '. Load cancelled: the rows shown are from before the save; Refresh to load again.' : '';
      updateStatusBar({ statusMessage: `Saved ${res.appliedCount} change(s) to ${tableName}${stale}` });
      return true;
    } catch (err: any) {
      setApplyError(err.message);
      updateStatusBar({ statusMessage: `Nothing was saved to ${tableName}. ${err.message}` });
      return false;
    } finally {
      setIsApplying(false);
    }
  };

  // Ctrl+S, the Apply button and "Save" in the close prompt share one run, so a row is not inserted twice
  const applyInFlightRef = useRef<Promise<boolean> | null>(null);
  const handleApplyChanges = (): Promise<boolean> => {
    // A valid editor closed itself when it lost the focus; one still open holds text that is not a value
    if (editingCell) {
      updateStatusBar({
        statusMessage: `Nothing was saved: the text in ${editingCell.colName} is not a valid value`,
      });
      return Promise.resolve(false);
    }
    applyInFlightRef.current ??= applyStagedChanges().finally(() => {
      applyInFlightRef.current = null;
    });
    return applyInFlightRef.current;
  };

  // "Save" in the close prompt: data first, then structure, stopping at the first failure
  // with the subview that explains it in front
  const saveTab = async (): Promise<boolean> => {
    if (!(await handleApplyChanges())) {
      setSubview('data');
      return false;
    }
    if (!structureDirtyRef.current) return true;
    const saved = (await structureSaverRef.current?.()) ?? false;
    if (!saved) setSubview('structure');
    return saved;
  };

  const saveTabRef = useRef(saveTab);
  saveTabRef.current = saveTab;
  useEffect(() => registerTabSaver(tab.id, () => saveTabRef.current()), [tab.id, registerTabSaver]);

  const describeStagedRow = (row: StagedRowState): string => {
    if (row.rowKey.startsWith('__new_')) return 'New row';
    const pk = Object.entries(row.primaryKeyValues);
    const verb = row.status === 'deleted' ? 'Deleting row' : 'Row';
    if (pk.length > 0) return `${verb} ${pk.map(([k, v]) => `${k} = ${v === null ? 'NULL' : binaryToHex(v) ?? String(v)}`).join(', ')}`;
    return `${verb} ${row.rowIndex + 1}`;
  };

  // Context Menu opener
  const handleOpenContextMenu = (
    e: React.MouseEvent,
    rowIndex: number,
    columnName: string,
    cellValue: any
  ) => {
    e.preventDefault();
    const row = displayRows[rowIndex];
    const rowKey = rowKeyAt(row, rowIndex);
    const staged = stagedMap.get(rowKey);
    const isDirty = Boolean(staged?.stagedCells[columnName]?.isDirty || staged?.status === 'deleted');

    setContextMenuPos({
      x: e.clientX,
      y: e.clientY,
      rowIndex,
      columnName,
      cellValue,
      row,
      isDirty,
    });
  };

  // Column Resizing handlers
  const handleResizeStart = (colName: string, e: React.MouseEvent) => {
    startColumnResize(e, columnWidths[colName] || 150, (width) =>
      setColumnWidths((prev) => ({ ...prev, [colName]: width }))
    );
  };

  // Double-click on a column's edge: fit it to its header and the values on screen plus the first rows
  const fitWidthOf = (col: TableColumnMeta): number => {
    const scroller = parentRef.current;
    const indexes = sampleRowIndexes(
      displayRows.length,
      rowVirtualizer.getVirtualItems().map((v) => v.index)
    );
    const values = indexes.map((i) => {
      const value = getDirtyInfo(i, col.name).value;
      if (value === null || value === undefined) return '(NULL)';
      return binaryToHex(value) ?? (typeof value === 'object' ? JSON.stringify(value) : String(value));
    });
    return fitColumnWidth({
      header: col.name,
      headerFont: fontOf(scroller?.querySelector('.virtual-grid-header-cell:not(.gutter)')),
      // 8px left + 14px right padding, the 22px sort button and gaps, the key icon
      headerExtra: 8 + 14 + 22 + 8 + (col.isPrimaryKey ? 15 : 0),
      values,
      cellFont: fontOf(scroller?.querySelector('.virtual-grid-cell:not(.gutter)')),
      cellExtra: 8 + 8 + 4,
    });
  };
  const fitColumn = (col: TableColumnMeta) =>
    setColumnWidths((prev) => ({ ...prev, [col.name]: fitWidthOf(col) }));
  const fitAllColumns = () =>
    setColumnWidths((prev) => {
      const next = { ...prev };
      for (const col of columns) next[col.name] = fitWidthOf(col);
      return next;
    });

  // Keyboard cursor: the scroll container holds the focus, because virtualized cells unmount
  const focusGrid = () => parentRef.current?.focus();
  const isBinaryCell = (col: TableColumnMeta, value: unknown) => isBinaryValue(value) || isBinaryColumnType(col.type);

  const isStagedForDelete = (rowIndex: number) =>
    stagedMap.get(rowKeyAt(displayRows[rowIndex], rowIndex))?.status === 'deleted';

  // Only a keyboard move scrolls: scrolling under the mouse would move the second click of a double-click
  const scrollToCursor = useRef(false);
  const moveTo = (rowIndex: number, col: TableColumnMeta) => {
    scrollToCursor.current = true;
    setSelectedRowIndex(rowIndex);
    setSelectedCell({ rowIndex, column: col, value: getDirtyInfo(rowIndex, col.name).value });
    updateStatusBar({ selectedRowCount: 1 });
    rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' });
  };
  useEffect(() => {
    if (!selectedCell || !scrollToCursor.current) return;
    scrollToCursor.current = false;
    parentRef.current
      ?.querySelector(`[data-testid="data-cell-${selectedCell.rowIndex}-${CSS.escape(selectedCell.column.name)}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selectedCell?.rowIndex, selectedCell?.column.name]);

  /** Tab in an editor: the next cell that can be edited, wrapping over rows */
  const editNext = (rowIndex: number, colName: string, step: 1 | -1) => {
    let at = rowIndex * columns.length + columns.findIndex((c) => c.name === colName);
    for (at += step; at >= 0 && at < displayRows.length * columns.length; at += step) {
      const r = Math.floor(at / columns.length);
      const col = columns[at % columns.length];
      if (!isStagedForDelete(r) && !isBinaryCell(col, getDirtyInfo(r, col.name).value)) {
        moveTo(r, col);
        setEditingCell({ rowIndex: r, colName: col.name });
        return;
      }
    }
    setEditingCell(null);
    focusGrid();
  };

  const handleGridKeyDown = (e: React.KeyboardEvent) => {
    // keys typed in the editor are the editor's
    if (e.target !== e.currentTarget || displayRows.length === 0 || columns.length === 0) return;
    const mod = e.ctrlKey || e.metaKey;
    const steps: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (!mod && !e.shiftKey && !e.altKey && steps[e.key]) {
      e.preventDefault();
      if (!selectedCell) {
        moveTo(0, columns[0]);
        return;
      }
      const [dRow, dCol] = steps[e.key];
      const colIndex = columns.findIndex((c) => c.name === selectedCell.column.name);
      moveTo(
        Math.min(displayRows.length - 1, Math.max(0, selectedCell.rowIndex + dRow)),
        columns[Math.min(columns.length - 1, Math.max(0, colIndex + dCol))]
      );
      return;
    }
    // Page Up / Page Down move a screenful of rows, Ctrl+Home / Ctrl+End to the first / last row
    const pageRows = Math.max(1, Math.floor((parentRef.current?.clientHeight ?? 0) / rowHeight) - 1);
    const jump: Record<string, (r: number) => number> = mod
      ? { Home: () => 0, End: () => displayRows.length - 1 }
      : { PageUp: (r) => r - pageRows, PageDown: (r) => r + pageRows };
    if (!e.shiftKey && !e.altKey && jump[e.key]) {
      e.preventDefault();
      const target = jump[e.key](selectedCell?.rowIndex ?? 0);
      moveTo(Math.min(displayRows.length - 1, Math.max(0, target)), selectedCell?.column ?? columns[0]);
      return;
    }
    const row = selectedCell && displayRows[selectedCell.rowIndex];
    if (!selectedCell || !row) return;
    const { rowIndex, column } = selectedCell;
    const value = getDirtyInfo(rowIndex, column.name).value;
    if (mod && isKey(e, 'c')) {
      // selected text keeps the normal copy
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      const text =
        value === null || value === undefined
          ? ''
          : binaryToHex(value) ?? (typeof value === 'object' ? JSON.stringify(value) : String(value));
      void navigator.clipboard?.writeText(text);
    } else if (!mod && (e.key === 'Enter' || e.key === 'F2')) {
      e.preventDefault();
      // editing a row staged for deletion would quietly cancel the deletion
      if (!isStagedForDelete(rowIndex) && !isBinaryCell(column, value)) setEditingCell({ rowIndex, colName: column.name });
    } else if (!mod && e.key === 'Delete') {
      e.preventDefault();
      if (isStagedForDelete(rowIndex)) return;
      const why = column.isPrimaryKey
        ? 'is a primary key'
        : isBinaryCell(column, value)
          ? 'holds binary data'
          : !column.nullable
            ? 'cannot be NULL'
            : null;
      if (why) updateStatusBar({ statusMessage: `${column.name} ${why}: nothing was changed` });
      else handleCommitCell(rowIndex, column.name, null);
    }
  };

  // Keyboard Shortcuts: Ctrl+F, Ctrl+I, Ctrl+S
  useEffect(() => {
    if (!isActive) return; // hidden grids ignore shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && isKey(e, 'f')) {
        e.preventDefault();
        setIsFindOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && isKey(e, 'i')) {
        e.preventDefault();
        setIsInspectorOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && isKey(e, 's')) {
        e.preventDefault();
        // On Structure the designer takes Ctrl+S; data and schema writes must not run at once
        if (subview !== 'structure') handleApplyChanges();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, subview, stagedMap, editingCell, tableName, sessionId, database, totalRowCount]);

  // Load column stats for inspector
  const loadColumnStats = async () => {
    if (!window.unwalldbApi?.table?.getTableStats) return;
    try {
      const stats = await window.unwalldbApi.table.getTableStats(sessionId, database, tableName);
      if (stats?.columnStats) {
        setColumnStatsMap(stats.columnStats);
      }
    } catch {
      // safe fallback
    }
  };

  useEffect(() => {
    if (isInspectorOpen && Object.keys(columnStatsMap).length === 0) {
      loadColumnStats();
    }
  }, [isInspectorOpen]);

  // Total columns width calculation
  const totalColumnsWidth = useMemo(() => {
    return columns.reduce((acc, col) => acc + (columnWidths[col.name] || 150), 50);
  }, [columns, columnWidths]);

  const totalPages = Math.max(1, Math.ceil(totalRowCount / (limit === 0 ? SHOW_ALL_MAX_ROWS : Math.max(1, limit))));

  return (
    <div
      className="virtual-data-grid-root"
      data-testid="virtual-data-grid"
      style={{ '--grid-scale': String(fontPercent / 100), '--grid-row-h': `${rowHeight}px` } as React.CSSProperties}
    >
      {/* Unified Table Workspace Subviews */}
      <div
        className="grid-subview-tabs"
        data-testid="grid-subview-tabs"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 12px',
          borderBottom: '1px solid var(--fluent-border-default)',
          background: 'var(--fluent-bg-card)',
        }}
      >
        <button
          type="button"
          className={`fluent-btn-subtle btn-xs ${subview === 'data' ? 'active' : ''}`}
          data-testid="grid-subview-data"
          onClick={() => setSubview('data')}
          style={{ height: 30, fontSize: 13 }}
        >
          <Table2 size={13} color="#34d399" />
          <span>Data</span>
        </button>
        <button
          type="button"
          className={`fluent-btn-subtle btn-xs ${subview === 'structure' ? 'active' : ''}`}
          data-testid="grid-subview-structure"
          onClick={() => setSubview('structure')}
          style={{ height: 30, fontSize: 13 }}
        >
          <Wrench size={13} color="#fbbf24" />
          <span>Structure</span>
        </button>
        <button
          type="button"
          className={`fluent-btn-subtle btn-xs ${subview === 'sql' ? 'active' : ''}`}
          data-testid="grid-subview-sql"
          onClick={() => setSubview('sql')}
          style={{ height: 30, fontSize: 13 }}
        >
          <Code2 size={13} color="#60a5fa" />
          <span>SQL Preview</span>
        </button>
        <span
          style={{
            width: 1,
            height: 18,
            background: 'var(--fluent-divider, #444444)',
            margin: '0 2px',
          }}
        />
        <button
          type="button"
          className="fluent-btn-subtle btn-xs"
          data-testid="grid-subview-new-query"
          onClick={() => {
            const quotedTable = dialect === 'mysql' ? `\`${tableName}\`` : `"${tableName}"`;
            openTab({
              title: `Query @ ${tableName}`,
              type: 'query',
              profileId: tab.profileId,
              sessionId,
              connectionId: sessionId,
              connectionName: tab.connectionName,
              database,
              environment: tab.environment,
              data: {
                sessionId,
                database,
                dialect,
                sql:
                  dialect === 'mongodb'
                    ? JSON.stringify({ find: tableName, limit: 100 })
                    : `SELECT * FROM ${quotedTable} LIMIT 100;`,
              },
            });
          }}
          style={{ height: 30, fontSize: 13 }}
          title={`Open a new SQL query tab for ${tableName}`}
        >
          <FileCode2 size={13} color="#f59e0b" />
          <span>New Query</span>
        </button>
      </div>

      {structureOpenedRef.current && (
        <div
          data-testid="grid-structure-panel"
          inert={subview !== 'structure'}
          style={{ flex: 1, minHeight: 0, display: subview === 'structure' ? 'flex' : 'none', flexDirection: 'column' }}
        >
          <TableSchemaDesigner
            tab={{
              ...tab,
              type: 'designer',
              data: { ...(tab.data || {}), table: tableName, tableName, dialect, sessionId },
            }}
            isActive={isActive && subview === 'structure'}
            setTabDirty={handleStructureDirty}
            registerTabSaver={registerStructureSaver}
            onApplied={handleStructureApplied}
          />
        </div>
      )}

      {subview === 'sql' && (
        <div
          data-testid="grid-sql-preview-panel"
          style={{ flex: 1, padding: 16, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 14 }}>
              Pending SQL Preview ({stagedSummary.totalDirtyCount} change{stagedSummary.totalDirtyCount === 1 ? '' : 's'})
            </strong>
            {stagedSummary.totalDirtyCount > 0 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="dialog-btn-danger btn-xs"
                  onClick={handleDiscardAll}
                  disabled={isApplying}
                >
                  Discard Changes
                </button>
                <button
                  type="button"
                  className="dialog-btn-primary btn-xs"
                  onClick={handleApplyChanges}
                  disabled={isApplying}
                >
                  Save Changes
                </button>
              </div>
            )}
          </div>
          <pre
            data-testid="grid-sql-preview-code"
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 6,
              background: 'var(--fluent-bg-canvas)',
              border: '1px solid var(--fluent-border-default)',
              color: 'var(--fluent-text-primary)',
              fontFamily: 'monospace',
              fontSize: 13,
              whiteSpace: 'pre-wrap',
            }}
          >
            {generatedSql || `-- No pending changes for ${tableName}`}
          </pre>
        </div>
      )}

      {subview === 'data' && (
      <>
      {/* Grid Toolbar */}
      <div className="virtual-grid-toolbar" data-testid="virtual-grid-toolbar">
        <div className="toolbar-left">
          <span className="grid-table-title">
            <FileSpreadsheet size={15} color="#10b981" />
            {database && <span className="grid-db-badge">{database}</span>}
            <strong>{tableName}</strong>
          </span>
        </div>

        <div className="toolbar-right" style={{ flexWrap: 'wrap', gap: 4 }}>
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            onClick={handleAddRow}
            data-testid="grid-add-row-btn"
            title="Add Row"
            style={{ height: 32, fontSize: 13 }}
          >
            <Plus size={13} color="#22c55e" />
            <span>Add Row</span>
          </button>
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            disabled={selectedRowIndex === null}
            onClick={() => {
              if (selectedRowIndex !== null) handleDeleteRow(selectedRowIndex);
            }}
            data-testid="grid-delete-row-btn"
            title="Delete Selected Rows"
            style={{ height: 32, fontSize: 13 }}
          >
            <Trash2 size={13} color="#ef4444" />
            <span>Delete</span>
          </button>
          <button
            type="button"
            className={`fluent-btn-subtle btn-xs ${isFilterOpen ? 'active' : ''}`}
            onClick={() => setIsFilterOpen(!isFilterOpen)}
            data-testid="grid-toggle-filter-btn"
            title="Toggle Filter Bar"
            style={{ height: 32, fontSize: 13 }}
          >
            <Filter size={13} color="#38bdf8" />
            <span>Filter</span>
          </button>
          <button
            type="button"
            className={`fluent-btn-subtle btn-xs ${isSortOpen ? 'active' : ''}`}
            onClick={() => setIsSortOpen(!isSortOpen)}
            data-testid="grid-toggle-sort-btn"
            title="Sort Columns"
            style={{ height: 32, fontSize: 13 }}
          >
            <ArrowUpDown size={13} color="#a78bfa" />
            <span>Sort</span>
          </button>
          <button
            type="button"
            className={`fluent-btn-subtle btn-xs ${isFindOpen ? 'active' : ''}`}
            onClick={() => setIsFindOpen(!isFindOpen)}
            data-testid="grid-toggle-find-btn"
            title="Find in Grid (Ctrl+F)"
            style={{ height: 32, fontSize: 13 }}
          >
            <Search size={13} color="#f59e0b" />
            <span>Find</span>
          </button>
          <button
            type="button"
            className={`fluent-btn-subtle btn-xs ${isInspectorOpen ? 'active' : ''}`}
            onClick={() => setIsInspectorOpen(!isInspectorOpen)}
            data-testid="grid-toggle-inspector-btn"
            title="Toggle Row Details Drawer (Ctrl+I)"
            style={{ height: 32, fontSize: 13 }}
          >
            <Columns size={13} color="#06b6d4" />
            <span>Details</span>
          </button>
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            onClick={() => guardDirtyAction('refreshing table data', () => void fetchData())}
            disabled={isLoading}
            data-testid="grid-refresh-btn"
            title="Refresh Data"
            style={{ height: 32, fontSize: 13 }}
          >
            <RefreshCw size={13} color="#10b981" className={isLoading ? 'spin-icon' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            onClick={() => onOpenImport?.({ sessionId, database, table: tableName, dialect })}
            data-testid="grid-import-btn"
            title="Import into this table"
            style={{ height: 32, fontSize: 13 }}
          >
            <Download size={13} color="#14b8a6" />
            <span>Import</span>
          </button>
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="fluent-btn-subtle btn-xs"
              onClick={() => setIsExportMenuOpen((prev) => !prev)}
              data-testid="grid-export-btn"
              title="Export Table Data"
              style={{ height: 32, fontSize: 13 }}
            >
              <Upload size={13} color="#0ea5e9" />
              <span>Export</span>
            </button>
            {isExportMenuOpen && (
              <div
                data-testid="grid-export-menu"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: '100%',
                  zIndex: 50,
                  minWidth: 170,
                  background: 'var(--fluent-bg-flyout, #252526)',
                  border: '1px solid var(--fluent-divider, #444)',
                  borderRadius: 6,
                  padding: 4,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                {(
                  [
                    ['entire_table', 'Entire Table', 'grid-export-entire-table', ''],
                    [
                      'filtered_rows',
                      'Filtered Rows',
                      'grid-export-filtered-rows',
                      activeExportFilters.length === 0 ? 'No filter is applied' : '',
                    ],
                    ['current_page', 'Current Page', 'grid-export-current-page', ''],
                    [
                      'selected_rows',
                      'Selected Row',
                      'grid-export-selected-rows',
                      selectedRowIndex === null ? 'Select a row first' : '',
                    ],
                  ] as const
                ).map(([scope, label, testid, disabledReason]) => (
                  <button
                    key={scope}
                    type="button"
                    className="fluent-btn-subtle btn-xs"
                    data-testid={testid}
                    disabled={disabledReason !== ''}
                    title={disabledReason || undefined}
                    style={{ justifyContent: 'flex-start', fontSize: 13 }}
                    onClick={() => {
                      setIsExportMenuOpen(false);
                      const savedRows = (list: Record<string, any>[]) =>
                        list.filter((r) => !r[DRAFT_KEY]).map(stripDraftKey);
                      onOpenExport?.({
                        sessionId,
                        database,
                        table: tableName,
                        dialect,
                        scope,
                        ...(scope === 'current_page' ? { rows: savedRows(displayRows) } : {}),
                        ...(scope === 'selected_rows' && selectedRowIndex !== null
                          ? { rows: savedRows([displayRows[selectedRowIndex]].filter(Boolean)) }
                          : {}),
                        ...(scope === 'filtered_rows' ? { filters: activeExportFilters, orderBy } : {}),
                      });
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Draft Protection Banner */}
      {pendingGuardAction && (
        <div
          data-testid="grid-draft-guard-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '6px 12px',
            background: 'rgba(216, 59, 1, 0.18)',
            borderBottom: '1px solid rgba(255, 185, 0, 0.5)',
            fontSize: 13,
          }}
        >
          <span>
            You have {stagedSummary.totalDirtyCount} unsaved change(s). Save or discard them before{' '}
            {pendingGuardAction.label}?
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="dialog-btn-primary btn-xs"
              data-testid="grid-draft-guard-save"
              onClick={async () => {
                const actFn = pendingGuardAction.run;
                setPendingGuardAction(null);
                // A failed save keeps the edits, so the rows must not be replaced
                if (await handleApplyChanges()) actFn();
              }}
            >
              Save Changes
            </button>
            <button
              type="button"
              className="dialog-btn-danger btn-xs"
              data-testid="grid-draft-guard-discard"
              onClick={() => {
                const actFn = pendingGuardAction.run;
                setPendingGuardAction(null);
                handleDiscardAll();
                actFn();
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="dialog-btn-secondary btn-xs"
              data-testid="grid-draft-guard-cancel"
              onClick={() => setPendingGuardAction(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Sort Bar */}
      {isSortOpen && (
        <div
          data-testid="grid-sort-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            padding: '6px 12px',
            borderBottom: '1px solid var(--fluent-divider, #333333)',
            fontSize: 13,
          }}
        >
          <select
            className="fluent-select-xs"
            data-testid="grid-sort-col-select"
            value={sortDraftCol || columns[0]?.name || ''}
            onChange={(e) => setSortDraftCol(e.target.value)}
          >
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="fluent-select-xs"
            data-testid="grid-sort-dir-select"
            value={sortDraftDir}
            onChange={(e) => setSortDraftDir(e.target.value as 'ASC' | 'DESC')}
          >
            <option value="ASC">ASC</option>
            <option value="DESC">DESC</option>
          </select>
          <button
            type="button"
            className="fluent-btn-primary btn-xs"
            data-testid="grid-sort-apply-btn"
            onClick={() => {
              const targetCol = sortDraftCol || columns[0]?.name;
              if (!targetCol) return;
              guardDirtyAction('sorting rows', () => {
                setPage(1);
                setOrderBy((prev) => {
                  const filtered = prev.filter((r) => r.column !== targetCol);
                  return [...filtered, { column: targetCol, direction: sortDraftDir }];
                });
              });
            }}
          >
            Add / Apply Sort
          </button>
          {orderBy.length > 0 && (
            <button
              type="button"
              className="fluent-btn-subtle btn-xs"
              data-testid="grid-sort-clear-btn"
              onClick={() =>
                guardDirtyAction('clearing sort', () => {
                  setPage(1);
                  setOrderBy([]);
                })
              }
            >
              Clear Sort ({orderBy.length})
            </button>
          )}
        </div>
      )}

      {/* Filter Bar (Collapsible) */}
      {isFilterOpen && (
        <FilterBar
          columns={columns}
          filters={filters}
          enabled={filterEnabled}
          onFilterChange={(f) => {
            if (f !== filters) applyFilters('applying filters', f, filterEnabled);
          }}
          onEnabledToggle={(en) => applyFilters('toggling filters', filters, en)}
          onApply={(f) =>
            guardDirtyAction('applying filters', () => {
              setFilters(f);
              setPage(1);
              setReloadNonce((n) => n + 1);
            })
          }
          onClearAll={() => applyFilters('clearing filters', [], filterEnabled)}
        />
      )}

      {/* Find Bar (Ctrl+F) */}
      <FindBar
        isOpen={isFindOpen}
        onClose={() => setIsFindOpen(false)}
        rows={displayRows}
        columns={columns}
        onScrollToRow={(rIdx) => {
          rowVirtualizer.scrollToIndex(rIdx, { align: 'auto' });
        }}
        onHighlightMatch={(match, q, mCase) => {
          setActiveMatch(match);
          setActiveSearchQuery(q);
          setMatchCase(mCase);
        }}
      />

      {importMark && (
        <div className="grid-import-bar" data-testid="grid-import-bar" role="status">
          <span>
            Imported <strong>{importMark.added.toLocaleString()}</strong> {importMark.added === 1 ? 'row' : 'rows'}
          </span>
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            data-testid="grid-import-jump-btn"
            onClick={showImportedRows}
            disabled={isLoading}
            title="Clears sort and filter, then shows the last 5 old rows above the first imported row. Assumes new rows come last in table order (auto-increment key)."
          >
            Show where they start
          </button>
          <button
            type="button"
            className="fluent-btn-icon-xs grid-import-dismiss"
            data-testid="grid-import-dismiss"
            aria-label="Close"
            title="Close"
            onClick={() => setImportMark(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* Grid Content Area (Table + Inspector Drawer) */}
      <div className="virtual-grid-workspace-layout">
        {isLoading && (
          <div className="grid-loading-overlay" role="status" aria-live="polite" data-testid="grid-loading-overlay">
            <span className="grid-loading-badge">
              <Loader2 size={18} className="spin-icon" />
              Loading rows…
              {/* a SQLite query blocks the main process, so a cancel would only arrive after it */}
              {(dialect === 'mysql' || dialect === 'postgres') && (
                <button
                  type="button"
                  className="fluent-btn-subtle btn-xs"
                  data-testid="grid-load-cancel-btn"
                  onClick={cancelLoad}
                >
                  Cancel
                </button>
              )}
            </span>
          </div>
        )}
        <div
          ref={parentRef}
          className="virtual-grid-scroll-container"
          data-testid="virtual-grid-container"
          tabIndex={0}
          aria-label="Table data"
          onKeyDown={handleGridKeyDown}
        >
          <div
            className="virtual-grid-content-wrapper"
            style={{ minWidth: totalColumnsWidth }}
          >
            {/* Sticky Column Headers */}
            <div className="virtual-grid-header-row" data-testid="virtual-grid-header-row">
              <div
                className="virtual-grid-header-cell gutter"
                title="Double-click to fit all columns"
                onDoubleClick={fitAllColumns}
                data-testid="grid-header-gutter"
              >
                #
              </div>
              {columns.map((col) => {
                const sortIndex = orderBy.findIndex((s) => s.column === col.name);
                const sortRule = sortIndex >= 0 ? orderBy[sortIndex] : undefined;
                const width = columnWidths[col.name] || 150;
                return (
                  <div
                    key={col.name}
                    className="virtual-grid-header-cell"
                    style={{ width, minWidth: width, maxWidth: width }}
                    onClick={(e) => {
                      if (consumeResizeClick()) return;
                      const multiSort = e.shiftKey;
                      guardDirtyAction('sorting rows', () => {
                        setPage(1);
                        handleColumnHeaderClick(col.name, multiSort);
                      });
                    }}
                    data-testid={`grid-header-${col.name}`}
                  >
                    <span className="col-name">{col.name}</span>
                    {col.isPrimaryKey && (
                      <span title="Primary Key" className="pk-icon-wrapper">
                        <Key size={11} className="pk-icon" />
                      </span>
                    )}
                    <span
                      className={`sort-icon-badge${sortRule ? ' active' : ''}`}
                      title={sortRule ? undefined : 'Sort (Shift+click to add)'}
                      data-testid={sortRule ? `sort-icon-${col.name}` : undefined}
                    >
                      {!sortRule ? (
                        <ArrowUpDown size={12} />
                      ) : sortRule.direction === 'ASC' ? (
                        <ChevronUp size={12} />
                      ) : (
                        <ChevronDown size={12} />
                      )}
                      {sortRule && orderBy.length > 1 && <span className="sort-order-num">{sortIndex + 1}</span>}
                    </span>
                    <div
                      className="col-resize-handle"
                      title="Drag to resize · double-click to fit"
                      onMouseDown={(e) => handleResizeStart(col.name, e)}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        fitColumn(col);
                      }}
                      data-testid={`col-resize-${col.name}`}
                    />
                  </div>
                );
              })}
            </div>

            {/* Virtual Body */}
            <div
              className="virtual-grid-virtual-body"
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: 'relative',
              }}
              data-testid="virtual-grid-body"
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const row = displayRows[virtualRow.index];
                if (!row) return null;

                const isSelected = selectedRowIndex === virtualRow.index;
                const rowKey = rowKeyAt(row, virtualRow.index);
                const isRowDeleted = stagedMap.get(rowKey)?.status === 'deleted';
                const isImported =
                  importStart !== null &&
                  virtualRow.index >= importStart &&
                  virtualRow.index < importStart + importMark!.added;

                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    className={`virtual-grid-row ${isSelected ? 'row-selected' : ''} ${
                      isRowDeleted ? 'row-deleted' : ''
                    }${isImported ? ' row-imported' : ''}${
                      isImported && virtualRow.index === importStart ? ' row-import-first' : ''
                    }`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    onClick={() => {
                      setSelectedRowIndex(virtualRow.index);
                      updateStatusBar({ selectedRowCount: 1 });
                    }}
                  >
                    {/* Sticky Row Gutter */}
                    <div className="virtual-grid-cell gutter">{virtualRow.index + 1}</div>

                    {/* Data Cells */}
                    {columns.map((col) => {
                      const dirtyInfo = getDirtyInfo(virtualRow.index, col.name);
                      const isEditing =
                        editingCell?.rowIndex === virtualRow.index &&
                        editingCell?.colName === col.name;

                      const isMatch =
                        activeMatch?.rowIndex === virtualRow.index &&
                        activeMatch?.columnName === col.name;

                      return (
                        <DataCell
                          key={col.name}
                          rowIndex={virtualRow.index}
                          column={col}
                          value={dirtyInfo.value}
                          width={columnWidths[col.name] || 150}
                          isDirty={dirtyInfo.isDirty}
                          isEditing={isEditing}
                          isCurrentSearchMatch={isMatch}
                          searchQuery={activeSearchQuery}
                          matchCase={matchCase}
                          onStartEdit={(rIdx, cName) => setEditingCell({ rowIndex: rIdx, colName: cName })}
                          onCommit={(val) => handleCommitCell(virtualRow.index, col.name, val)}
                          onCancel={() => setEditingCell(null)}
                          isSelected={
                            selectedCell?.rowIndex === virtualRow.index && selectedCell.column.name === col.name
                          }
                          onMove={(step) => editNext(virtualRow.index, col.name, step)}
                          onDone={focusGrid}
                          onContextMenu={handleOpenContextMenu}
                          onSelectCell={(rIdx, _cName, val) =>
                            setSelectedCell({ rowIndex: rIdx, column: col, value: val })
                          }
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Inspector Drawer */}
        <InspectorDrawer
          isOpen={isInspectorOpen}
          onClose={() => setIsInspectorOpen(false)}
          selectedCell={selectedCell}
          columnStats={selectedCell ? columnStatsMap[selectedCell.column.name] : undefined}
          totalRows={totalRowCount}
        />
      </div>

      {/* SQL Preview Footer */}
      <SQLPreviewFooter
        isOpen={stagedSummary.totalDirtyCount > 0}
        stagedSummary={stagedSummary}
        generatedSql={generatedSql}
        isApplying={isApplying}
        applyError={applyError}
        onApply={handleApplyChanges}
        onDiscardAll={handleDiscardAll}
      />

      {/* Pagination Toolbar */}
      <div className="grid-pagination-bar" data-testid="grid-pagination-bar">
        <div className="pagination-left" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>
            {isCounting ? (
              <>
                Total: <strong>loading<span className="grid-loading-dots" /></strong> (Showing{' '}
                {rows.length.toLocaleString()} rows)
              </>
            ) : isEstimatedCount ? (
              <>
                Total: <strong>~{totalRowCount.toLocaleString()}</strong> rows (est.) (Showing{' '}
                {rows.length.toLocaleString()} rows)
              </>
            ) : (
              <>
                Total: <strong>{totalRowCount.toLocaleString()}</strong> rows (Showing{' '}
                {rows.length.toLocaleString()} of {totalRowCount.toLocaleString()} rows)
              </>
            )}
          </span>
          {isEstimatedCount && (
            <button
              type="button"
              className="fluent-btn-subtle btn-xs"
              data-testid="grid-exact-count-btn"
              onClick={() => void fetchData({ exactCount: true })}
              disabled={isLoading || isCounting}
              style={{ height: 22, fontSize: 11, padding: '0 6px' }}
            >
              Exact Count
            </button>
          )}
          {limit === 0 && totalPages > 1 && (
            <span
              data-testid="grid-capped-badge"
              style={{
                fontSize: 11,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'var(--env-staging-bg, rgba(255, 170, 68, 0.14))',
                color: 'var(--env-staging-text, #ffcc88)',
                border: '1px solid var(--fluent-border-default, rgba(255, 170, 68, 0.35))',
              }}
            >
              {SHOW_ALL_MAX_ROWS.toLocaleString()} rows per page: the rest on the next pages
            </span>
          )}
          <span className="grid-dialect-badge" data-testid="grid-dialect-badge">
            {dialect}
          </span>
          {primaryKeys.length === 0 && (
            <span
              className="grid-no-pk-badge"
              data-testid="grid-no-pk-warning"
              title="No primary key detected — updates use full-row matching and may be ambiguous."
            >
              No PK (Ambiguous Match Warning)
            </span>
          )}
        </div>

        <div className="pagination-controls">
          <div className="grid-font-controls" role="group" aria-label="Text size">
            <button
              type="button"
              className="fluent-btn-icon-xs"
              data-testid="grid-font-smaller"
              title="Smaller text"
              aria-label="Smaller text"
              disabled={fontPercent <= GRID_FONT_MIN}
              onClick={() => setFontPercent(fontPercent - GRID_FONT_STEP)}
            >
              A−
            </button>
            <button
              type="button"
              className="fluent-btn-subtle btn-xs grid-font-scale"
              data-testid="grid-font-scale"
              title="Text size: click for 100%"
              onClick={() => setFontPercent(100)}
            >
              {fontPercent}%
            </button>
            <button
              type="button"
              className="fluent-btn-icon-xs"
              data-testid="grid-font-larger"
              title="Larger text"
              aria-label="Larger text"
              disabled={fontPercent >= GRID_FONT_MAX}
              onClick={() => setFontPercent(fontPercent + GRID_FONT_STEP)}
            >
              A+
            </button>
          </div>
          <button
            type="button"
            className="fluent-btn-icon-xs"
            onClick={() => guardDirtyAction('changing page', () => setPage(1))}
            disabled={page <= 1}
            data-testid="pagination-first-btn"
            title="First Page"
          >
            <ChevronsLeft size={14} />
          </button>
          <button
            type="button"
            className="fluent-btn-icon-xs"
            onClick={() =>
              guardDirtyAction('changing page', () => setPage((p) => Math.max(1, p - 1)))
            }
            disabled={page <= 1}
            data-testid="pagination-prev-btn"
            title="Previous Page"
          >
            <ChevronLeft size={14} />
          </button>

          <span className="page-indicator" data-testid="pagination-page-indicator">
            Page {page} of {totalPages}
          </span>

          <button
            type="button"
            className="fluent-btn-icon-xs"
            onClick={() =>
              guardDirtyAction('changing page', () => setPage((p) => Math.min(totalPages, p + 1)))
            }
            disabled={page >= totalPages}
            data-testid="pagination-next-btn"
            title="Next Page"
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            className="fluent-btn-icon-xs"
            onClick={() => guardDirtyAction('changing page', () => setPage(totalPages))}
            disabled={page >= totalPages}
            data-testid="pagination-last-btn"
            title="Last Page"
          >
            <ChevronsRight size={14} />
          </button>

          {customLimit !== null ? (
            <input
              type="number"
              min={1}
              max={SHOW_ALL_MAX_ROWS}
              autoFocus
              value={customLimit}
              onChange={(e) => setCustomLimit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setCustomLimit(null);
              }}
              onBlur={() => {
                const typed = Math.floor(Number(customLimit));
                setCustomLimit(null);
                if (Number.isFinite(typed) && typed >= 1) choosePageSize(Math.min(typed, SHOW_ALL_MAX_ROWS));
              }}
              className="fluent-select-xs limit-selector"
              style={{ width: 90 }}
              title={`Rows per page, 1 to ${SHOW_ALL_MAX_ROWS.toLocaleString()}; Enter to apply, Esc to cancel`}
              data-testid="pagination-custom-limit-input"
            />
          ) : (
          <select
            value={limit}
            onChange={(e) => {
              if (e.target.value === 'custom') {
                setCustomLimit(String(limit || 1000));
                return;
              }
              const nextLimit = Number(e.target.value);
              if (nextLimit > 0) {
                choosePageSize(nextLimit);
                return;
              }
              if (
                nextLimit === 0 &&
                totalRowCount > 50000 &&
                !window.confirm(
                  `This table has approximately ${totalRowCount.toLocaleString()} rows. Loading all rows (${SHOW_ALL_MAX_ROWS.toLocaleString()} per page) may be slow and use a lot of memory. Continue?`
                )
              ) {
                return;
              }
              choosePageSize(nextLimit);
            }}
            className="fluent-select-xs limit-selector"
            data-testid="pagination-limit-select"
          >
            <option value="100">100 / page</option>
            <option value="500">500 / page</option>
            <option value="1000">1000 / page</option>
            <option value="5000">5000 / page</option>
            <option value="10000">10000 / page</option>
            {limit > 0 && ![100, 500, 1000, 5000, 10000].includes(limit) && (
              <option value={limit}>{limit} / page</option>
            )}
            <option value="0">All Rows</option>
            <option value="custom">Custom…</option>
          </select>
          )}

          <button
            type="button"
            className={`fluent-btn-subtle btn-xs ${limit === 0 ? 'active' : ''}`}
            data-testid="pagination-show-all-btn"
            onClick={() => {
              if (
                totalRowCount > 50000 &&
                !window.confirm(
                  `This table has approximately ${totalRowCount.toLocaleString()} rows. Loading all rows (${SHOW_ALL_MAX_ROWS.toLocaleString()} per page) may be slow and use a lot of memory. Continue?`
                )
              ) {
                return;
              }
              guardDirtyAction('showing all rows', () => {
                setLimit(0);
                setPage(1);
              });
            }}
            style={{ height: 24, fontSize: 12, padding: '0 8px' }}
          >
            All Rows
          </button>
        </div>
      </div>

      {/* Context Menu */}
      <GridContextMenu
        position={contextMenuPos}
        onClose={() => setContextMenuPos(null)}
        tableName={tableName}
        dialect={dialect}
        columns={columns}
        onSetCellValue={(rIdx, cName, val) => handleCommitCell(rIdx, cName, val)}
        onDeleteRow={(rIdx) => handleDeleteRow(rIdx)}
        onRevertCell={(rIdx, cName) => handleRevertCell(rIdx, cName)}
        onRevertRow={(rIdx) => handleRevertRow(rIdx)}
        onInspectCell={(rIdx, cName) => {
          const row = displayRows[rIdx];
          const col = columns.find((c) => c.name === cName);
          if (row && col) {
            setSelectedCell({ rowIndex: rIdx, column: col, value: row[cName] });
            setIsInspectorOpen(true);
          }
        }}
      />
      </>
      )}
    </div>
  );
};
