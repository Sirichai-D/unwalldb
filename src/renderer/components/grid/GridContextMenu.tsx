import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Trash2, RotateCcw, FileText, Code } from 'lucide-react';
import type { TableColumnMeta } from '../../../shared/types/table';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { binarySqlLiteral, binaryToHex, isBinaryColumnType, isBinaryValue } from '../../../shared/binary-value';
import { quoteIdentifier } from '../../../shared/sql/object-name';

export interface ContextMenuPosition {
  x: number;
  y: number;
  rowIndex: number;
  columnName: string;
  cellValue: any;
  row: Record<string, any>;
  isDirty?: boolean;
}

export interface GridContextMenuProps {
  position: ContextMenuPosition | null;
  onClose: () => void;
  tableName: string;
  dialect?: DatabaseDialect;
  columns: TableColumnMeta[];
  onSetCellValue?: (rowIndex: number, colName: string, value: any) => void;
  onDeleteRow?: (rowIndex: number) => void;
  onRevertCell?: (rowIndex: number, colName: string) => void;
  onRevertRow?: (rowIndex: number) => void;
  onInspectCell?: (rowIndex: number, colName: string) => void;
}

export const GridContextMenu: React.FC<GridContextMenuProps> = ({
  position,
  onClose,
  tableName,
  dialect = 'sqlite',
  columns,
  onSetCellValue,
  onDeleteRow,
  onRevertCell,
  onRevertRow,
  onInspectCell,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!position) {
      setCoords(null);
      return;
    }
    const maxW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = menuRef.current?.getBoundingClientRect();
    const w = rect?.width || 220;
    const h = rect?.height || 300;
    setCoords({
      x: Math.max(8, Math.min(position.x, maxW - w - 8)),
      y: Math.max(8, Math.min(position.y, maxH - h - 8)),
    });
  }, [position]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    if (position) {
      window.addEventListener('mousedown', handleOutsideClick);
      window.addEventListener('keydown', handleEscape);
    }
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [position, onClose]);

  if (!position) return null;

  const quoteId = (id: string) => quoteIdentifier(id, dialect);

  const cellText = (val: any): string =>
    val === null || val === undefined ? '' : binaryToHex(val) ?? String(val);

  // text written into a binary cell would replace its bytes
  const isBinaryCell =
    isBinaryValue(position.cellValue) ||
    isBinaryColumnType(columns.find((c) => c.name === position.columnName)?.type);
  const binaryTitle = isBinaryCell ? 'Binary data cannot be edited in the grid' : undefined;

  // RFC 4180 CSV escaping
  const formatCSVCell = (val: any): string => {
    const str = cellText(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const handleCopyCell = () => {
    const text = cellText(position.cellValue);
    navigator.clipboard?.writeText(text);
    onClose();
  };

  const handleCopyTSV = () => {
    const tsv = columns.map((c) => cellText(position.row[c.name])).join('\t');
    navigator.clipboard?.writeText(tsv);
    onClose();
  };

  const handleCopyCSV = () => {
    const csv = columns.map((c) => formatCSVCell(position.row[c.name])).join(',');
    navigator.clipboard?.writeText(csv);
    onClose();
  };

  // a PostgreSQL table outside public is named `schema.table`, split at the first dot as the main process does
  const quotedTable = () => {
    const dot = dialect === 'postgres' ? tableName.indexOf('.') : -1;
    return dot === -1 ? quoteId(tableName) : `${quoteId(tableName.slice(0, dot))}.${quoteId(tableName.slice(dot + 1))}`;
  };

  const handleCopyInsertSQL = () => {
    const cols = columns.map((c) => quoteId(c.name)).join(', ');
    const vals = columns
      .map((c) => {
        const v = position.row[c.name];
        if (v === null || v === undefined) return 'NULL';
        if (isBinaryValue(v)) return binarySqlLiteral(v, dialect);
        if (typeof v === 'number') return String(v);
        if (typeof v === 'boolean') return dialect === 'postgres' ? (v ? 'TRUE' : 'FALSE') : v ? '1' : '0';
        return `'${String(v).replace(/'/g, "''")}'`;
      })
      .join(', ');

    const sql = `INSERT INTO ${quotedTable()} (${cols}) VALUES (${vals});`;
    navigator.clipboard?.writeText(sql);
    onClose();
  };

  const handleSetNull = () => {
    onSetCellValue?.(position.rowIndex, position.columnName, null);
    onClose();
  };

  const handleSetEmpty = () => {
    onSetCellValue?.(position.rowIndex, position.columnName, '');
    onClose();
  };

  const handleGenerateUUID = () => {
    const uuid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '00000000-0000-4000-8000-000000000000';
    onSetCellValue?.(position.rowIndex, position.columnName, uuid);
    onClose();
  };

  const handleDeleteRow = () => {
    onDeleteRow?.(position.rowIndex);
    onClose();
  };

  const handleRevertChanges = () => {
    onRevertCell?.(position.rowIndex, position.columnName);
    onClose();
  };

  const handleInspect = () => {
    onInspectCell?.(position.rowIndex, position.columnName);
    onClose();
  };

  const x = coords?.x ?? Math.max(8, Math.min(position.x, window.innerWidth - 220));
  const y = coords?.y ?? Math.max(8, Math.min(position.y, window.innerHeight - 300));

  return (
    <div
      ref={menuRef}
      className="grid-context-menu"
      style={{ left: `${x}px`, top: `${y}px`, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
      data-testid="grid-context-menu"
    >
      <div className="menu-group">
        <button type="button" className="menu-item" onClick={handleCopyCell} data-testid="menu-copy-cell">
          <Copy size={13} />
          <span>Copy Cell</span>
        </button>
        <button type="button" className="menu-item" onClick={handleCopyTSV} data-testid="menu-copy-tsv">
          <FileText size={13} />
          <span>Copy Row as TSV</span>
        </button>
        <button type="button" className="menu-item" onClick={handleCopyCSV} data-testid="menu-copy-csv">
          <FileText size={13} />
          <span>Copy Row as CSV</span>
        </button>
        <button type="button" className="menu-item" onClick={handleCopyInsertSQL} data-testid="menu-copy-insert">
          <Code size={13} />
          <span>Copy as INSERT INTO</span>
        </button>
      </div>

      <div className="menu-divider" />

      <div className="menu-group">
        <button type="button" className="menu-item" onClick={handleSetNull} data-testid="menu-set-null">
          <span>Set to NULL</span>
        </button>
        <button type="button" className="menu-item" onClick={handleSetEmpty} disabled={isBinaryCell} title={binaryTitle} data-testid="menu-set-empty">
          <span>Set to Empty String ("")</span>
        </button>
        <button type="button" className="menu-item" onClick={handleGenerateUUID} disabled={isBinaryCell} title={binaryTitle} data-testid="menu-generate-uuid">
          <span>Generate UUID</span>
        </button>
      </div>

      <div className="menu-divider" />

      <div className="menu-group">
        <button type="button" className="menu-item" onClick={handleInspect} data-testid="menu-inspect-cell">
          <span>Inspect in Drawer (Ctrl+I)</span>
        </button>
        {position.isDirty && (
          <>
            <button type="button" className="menu-item" onClick={handleRevertChanges} data-testid="menu-revert-changes">
              <RotateCcw size={13} />
              <span>Revert Staged Changes</span>
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                onRevertRow?.(position.rowIndex);
                onClose();
              }}
              data-testid="menu-revert-row"
            >
              <RotateCcw size={13} />
              <span>Revert Entire Row</span>
            </button>
          </>
        )}
        <button type="button" className="menu-item menu-item-danger" onClick={handleDeleteRow} data-testid="menu-delete-row">
          <Trash2 size={13} />
          <span>Delete Row</span>
        </button>
      </div>
    </div>
  );
};
