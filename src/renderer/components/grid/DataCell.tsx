import React, { useState, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { CalendarDays, Clock } from 'lucide-react';
import { DateTimePicker, type PickerKind } from './DateTimePicker';
import type { TableColumnMeta } from '../../../shared/types/table';
import { binaryToHex, isBinaryColumnType, isBinaryValue } from '../../../shared/binary-value';
import { isKey } from '../common/is-key';

export interface DataCellProps {
  rowIndex: number;
  column: TableColumnMeta;
  value: any;
  width?: number;
  isDirty?: boolean;
  originalValue?: any;
  isEditing?: boolean;
  isCurrentSearchMatch?: boolean;
  hasSearchMatch?: boolean;
  searchQuery?: string;
  matchCase?: boolean;
  onStartEdit?: (rowIndex: number, colName: string) => void;
  /** The keyboard cursor is on this cell */
  isSelected?: boolean;
  /** Tab / Shift+Tab in the editor, after the value was accepted */
  onMove?: (step: 1 | -1) => void;
  /** The editor was closed with Enter or Escape */
  onDone?: () => void;
  onCommit?: (newValue: any) => void;
  onCancel?: () => void;
  onContextMenu?: (e: React.MouseEvent, rowIndex: number, colName: string, value: any) => void;
  onSelectCell?: (rowIndex: number, colName: string, value: any) => void;
}

// Anchored, so INTERVAL and POINT are not read as INT
const baseType = (type: string) => type.trim().toUpperCase();
const isNumericType = (type: string) =>
  /^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|INT2|INT4|INT8|SERIAL|BIGSERIAL|SMALLSERIAL|FLOAT|FLOAT4|FLOAT8|REAL|DOUBLE|DECIMAL|NUMERIC)\b/.test(baseType(type));
const isBooleanType = (type: string) => /^(BOOL\b|BOOLEAN\b|TINYINT\(1\))/.test(baseType(type));
// A JS number cannot hold every value of these, so they stay as the typed text
const isExactType = (type: string) => /^(BIGINT|INT8|BIGSERIAL|DECIMAL|NUMERIC)\b/.test(baseType(type));

export type { PickerKind };

/** The calendar / clock a column's editor offers, or null */
export function pickerKind(type: string): PickerKind | null {
  const t = baseType(type);
  if (/^(DATETIME|TIMESTAMP|SMALLDATETIME)/.test(t)) return 'datetime';
  if (/^DATE$|^DATE[^A-Z_]/.test(t)) return 'date';
  if (/^TIME(TZ)?\b/.test(t)) return 'time';
  return null;
}

/** The cell text as the picker's value; '' when it is not a date or time */
export function toPickerValue(text: string, kind: PickerKind): string {
  const s = text.trim();
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0] ?? '';
  if (kind === 'time') return /^\d{2}:\d{2}(:\d{2})?/.exec(s)?.[0] ?? '';
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(:\d{2})?)/.exec(s);
  return m ? `${m[1]}T${m[2]}` : '';
}

/** The picked value as the database writes it, keeping the time zone the old value had */
export function fromPickerValue(picked: string, kind: PickerKind, oldText: string): string {
  if (kind === 'date') return picked;
  // the picker may add .000; whole seconds are what was picked
  const withSeconds = (t: string) => {
    const whole = t.replace(/\.\d+$/, '');
    return /^\d{2}:\d{2}$/.test(whole) ? `${whole}:00` : whole;
  };
  const zone = /\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(oldText.trim())?.[1] ?? '';
  if (kind === 'time') return withSeconds(picked) + zone;
  const [day, time = '00:00'] = picked.split('T');
  return `${day} ${withSeconds(time)}${zone}`;
}

/** The text the editor opens with for a value */
export function toEditText(value: any, type: string): string {
  if (value === null || value === undefined) return '';
  if (isBooleanType(type)) {
    if (value === true || value === 1 || value === '1') return 'true';
    if (value === false || value === 0 || value === '0') return 'false';
  }
  if (typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
  return String(value);
}

export const DataCell: React.FC<DataCellProps> = ({
  rowIndex,
  column,
  value,
  width = 150,
  isDirty = false,
  isEditing = false,
  isCurrentSearchMatch = false,
  searchQuery = '',
  matchCase = false,
  onStartEdit,
  isSelected = false,
  onMove,
  onDone,
  onCommit,
  onCancel,
  onContextMenu,
  onSelectCell,
}) => {
  const [editValue, setEditValue] = useState<string>('');
  const [hasError, setHasError] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const cellRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const picker = pickerKind(column.type);
  // A double-click opens the calendar with the editor; Enter / typing opens only the text box
  const openPickerOnEdit = useRef(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const isNumeric = isNumericType(column.type);
  const isBoolean = isBooleanType(column.type);
  const openedText = useRef('');
  // A key already closed the editor: the blur that may follow must not commit again
  const closed = useRef(false);
  // the text editor would turn bytes into text, so binary cells are read-only
  const isBinary = isBinaryValue(value) || isBinaryColumnType(column.type);

  useEffect(() => {
    if (isEditing) {
      closed.current = false;
      openedText.current = toEditText(value, column.type);
      setEditValue(openedText.current);
      setHasError(false);
      setPickerOpen(openPickerOnEdit.current);
      openPickerOnEdit.current = false;
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
        selectRef.current?.focus();
      }, 10);
    } else {
      setPickerOpen(false);
    }
  }, [isEditing, value]);

  const closePicker = () => {
    setPickerOpen(false);
    inputRef.current?.focus();
  };

  const handlePicked = (picked: string, done: boolean) => {
    if (!picker || !picked) return;
    setEditValue(fromPickerValue(picked, picker, editValue));
    setHasError(false);
    if (done) closePicker();
  };

  /** False when the text is not a value for this column; the editor then stays */
  const finish = (): boolean => {
    if (closed.current) return true;
    closed.current = commit();
    return closed.current;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (isKey(e, 's') || isKey(e, 'w'))) {
      // The window's shortcut runs after this: stage the typed text first, so it is saved or asked about
      let accepted = false;
      flushSync(() => {
        accepted = finish();
      });
      if (!accepted) {
        e.preventDefault();
        e.stopPropagation();
      } else if (isKey(e, 's')) {
        onDone?.();
      }
    } else if (picker && e.altKey && e.key === 'ArrowDown') {
      e.preventDefault();
      setPickerOpen(true);
    } else if (e.key === 'Escape' && pickerOpen) {
      // the first Escape only closes the calendar
      e.preventDefault();
      e.stopPropagation();
      setPickerOpen(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (finish()) onDone?.();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closed.current = true;
      onCancel?.();
      onDone?.();
    } else if (e.key === 'Tab' && !mod) {
      e.preventDefault();
      if (finish()) onMove?.(e.shiftKey ? -1 : 1);
    }
  };

  const handleBlur = (e: React.FocusEvent) => {
    // focus moving into the calendar is not the end of the edit
    if (popoverRef.current?.contains(e.relatedTarget as Node | null)) return;
    if (!closed.current) commit();
  };

  const commit = (): boolean => {
    // Nothing was typed: keep the value as it is, whatever its type
    if (editValue === openedText.current) {
      onCancel?.();
      return true;
    }

    if (isBoolean) {
      if (editValue === '__NULL__') {
        onCommit?.(null);
      } else {
        onCommit?.(editValue === 'true' || editValue === '1');
      }
      return true;
    }

    if (isNumeric) {
      if (editValue.trim() === '') {
        onCommit?.(column.nullable ? null : 0);
        return true;
      }
      const num = Number(editValue);
      if (isNaN(num)) {
        setHasError(true);
        return false;
      }
      // Keep the text when a number would change it (past 2^53, printing the number back can still match)
      const unsafe = Number.isInteger(num) && !Number.isSafeInteger(num);
      onCommit?.(!isExactType(column.type) && !unsafe && String(num) === editValue ? num : editValue);
      return true;
    }

    // String / General
    if (editValue === '' && column.nullable && value === null) {
      onCommit?.(null);
    } else {
      onCommit?.(editValue);
    }
    return true;
  };

  const handleNumericChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val === '' || val === '-' || /^-?\d*(\.\d*)?$/.test(val)) {
      setEditValue(val);
      setHasError(false);
    } else {
      setHasError(true);
    }
  };

  const renderContent = () => {
    if (value === null || value === undefined) {
      return <span className="cell-null" data-testid="cell-null">(NULL)</span>;
    }

    const strVal = binaryToHex(value) ?? (typeof value === 'object' ? JSON.stringify(value) : String(value));

    if (searchQuery && searchQuery.trim().length > 0) {
      const q = matchCase ? searchQuery : searchQuery.toLowerCase();
      const target = matchCase ? strVal : strVal.toLowerCase();
      const matchIndex = target.indexOf(q);

      if (matchIndex !== -1) {
        const before = strVal.slice(0, matchIndex);
        const match = strVal.slice(matchIndex, matchIndex + searchQuery.length);
        const after = strVal.slice(matchIndex + searchQuery.length);

        return (
          <>
            {before}
            <mark
              className={isCurrentSearchMatch ? 'search-highlight-active' : 'search-highlight'}
              data-testid="search-highlight"
            >
              {match}
            </mark>
            {after}
          </>
        );
      }
    }

    return strVal;
  };

  return (
    <div
      ref={cellRef}
      className={`virtual-grid-cell data-cell ${isDirty ? 'is-dirty data-cell-dirty' : ''}${isSelected ? ' is-selected' : ''}`}
      style={{ width, minWidth: width, maxWidth: width }}
      data-testid={`data-cell-${rowIndex}-${column.name}`}
      onClick={() => onSelectCell?.(rowIndex, column.name, value)}
      onDoubleClick={() => {
        if (isBinary) return;
        openPickerOnEdit.current = picker !== null && !isEditing;
        onStartEdit?.(rowIndex, column.name);
      }}
      title={isBinary ? 'Binary data cannot be edited in the grid' : undefined}
      onContextMenu={(e) => onContextMenu?.(e, rowIndex, column.name, value)}
    >
      {isEditing && !isBinary ? (
        isBoolean ? (
          <select
            ref={selectRef}
            className="cell-editor-select"
            data-testid="cell-editor-select"
            value={editValue === '' ? '__NULL__' : editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
          >
            <option value="true">TRUE</option>
            <option value="false">FALSE</option>
            {column.nullable && <option value="__NULL__">(NULL)</option>}
          </select>
        ) : (
          <>
            <input
              ref={inputRef}
              type="text"
              className={`cell-editor-input ${hasError ? 'input-error' : ''}`}
              data-testid="cell-editor-input"
              value={editValue}
              onChange={isNumeric ? handleNumericChange : (e) => setEditValue(e.target.value)}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
            />
            {picker && (
              <>
                <button
                  type="button"
                  className="cell-editor-picker-btn"
                  data-testid="cell-editor-picker-btn"
                  title={picker === 'time' ? 'Pick a time' : 'Pick a date'}
                  aria-label={picker === 'time' ? 'Pick a time' : 'Pick a date'}
                  tabIndex={-1}
                  // keeps the focus (and the edit) in the text box
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPickerOpen((open) => !open)}
                  aria-expanded={pickerOpen}
                >
                  {picker === 'time' ? <Clock size={13} /> : <CalendarDays size={13} />}
                </button>
                {pickerOpen && (
                  <DateTimePicker
                    kind={picker}
                    value={toPickerValue(editValue, picker)}
                    anchor={cellRef.current}
                    popoverRef={popoverRef}
                    onPick={handlePicked}
                    onClose={closePicker}
                    onFocusOut={(next) => {
                      if (next !== inputRef.current && !closed.current) commit();
                    }}
                  />
                )}
              </>
            )}
          </>
        )
      ) : (
        <span className="cell-text-wrapper">{renderContent()}</span>
      )}
    </div>
  );
};
