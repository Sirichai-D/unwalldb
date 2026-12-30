import React, { useState, useEffect, useMemo } from 'react';
import { ImportSamplePreview } from './ImportSamplePreview';
import { Eye, FolderOpen, Download } from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { TableColumnDefinition } from '../../../shared/types/designer';
import type {
  ImportDateOrder,
  ImportFieldMapping,
  ImportMode,
  ImportPreviewResult,
  ImportWizardResult,
  WizardImportFormat,
} from '../../../shared/types/import-export-wizard';
import { DialogShell } from '../common';
import './wizards.css';
import '../dump-transfer/dump-transfer.css';

export interface ImportWizardModalProps {
  isOpen: boolean;
  sessionId: string;
  database?: string;
  dialect?: DatabaseDialect;
  initialTable?: string;
  onClose: () => void;
  /** Called when an import has written rows into a table */
  onImported?: (target: { sessionId: string; database: string; table: string; added: number; deleted: number }) => void;
}

const IMPORT_FORMATS: { value: WizardImportFormat; label: string }[] = [
  { value: 'csv', label: 'CSV (.csv)' },
  { value: 'txt', label: 'Text (.txt)' },
  { value: 'xlsx', label: 'Excel Workbook (.xlsx)' },
  { value: 'xls', label: 'Excel 97-2003 Workbook (.xls)' },
  { value: 'json', label: 'JSON (.json)' },
  { value: 'xml', label: 'XML (.xml)' },
];

// help() gets the Key column names, e.g. "pid" or "order_id + line"
const IMPORT_MODES: { value: ImportMode; label: string; help: (keys: string) => string }[] = [
  { value: 'append', label: 'Add rows', help: () => 'Each file row is added to the table as a new row.' },
  {
    value: 'update',
    label: 'Update matching rows',
    help: (keys) =>
      `Each file row finds the table row with the same ${keys} and changes the columns chosen below. File rows with no match are skipped.`,
  },
  {
    value: 'append_update',
    label: 'Add or update',
    help: (keys) => `A file row whose ${keys} is already in the table updates that row; the other file rows are added.`,
  },
  {
    value: 'append_no_update',
    label: 'Add new rows only',
    help: (keys) => `A file row whose ${keys} is already in the table is skipped; the other file rows are added.`,
  },
  {
    value: 'delete',
    label: 'Delete matching rows',
    help: (keys) => `Each file row deletes the table row with the same ${keys}. Nothing is added or changed.`,
  },
  {
    value: 'copy',
    label: 'Replace all rows',
    help: () => 'Every row in the table is deleted first, then the file rows are added.',
  },
];

// Modes that find table rows by the Key columns
const KEY_MODES: ImportMode[] = ['update', 'append_update', 'append_no_update', 'delete'];

const DATE_ORDERS: { value: ImportDateOrder; label: string }[] = [
  { value: 'DMY', label: 'Day/Month/Year' },
  { value: 'MDY', label: 'Month/Day/Year' },
  { value: 'YMD', label: 'Year-Month-Day' },
];

const AMBIGUOUS_DATES = 'Dates such as 01/02/2024 can be read two ways — choose a Date Order.';

// The options that change what a preview reads; a different key means the preview is stale
function previewKey(o: {
  filePath: string;
  rawContent: string;
  format: WizardImportFormat;
  sheetName: string;
  delimiter: string;
  fieldNameRow: number;
  firstDataRow: number;
  xmlAttributesAsFields: boolean;
  dateOrder: ImportDateOrder | 'auto';
  decimalSymbol: '.' | ',';
}): string {
  return JSON.stringify([
    o.filePath.trim(),
    o.rawContent,
    o.format,
    o.sheetName,
    o.delimiter,
    Number(o.fieldNameRow) || 0,
    Number(o.firstDataRow) || 1,
    o.xmlAttributesAsFields,
    o.dateOrder,
    o.decimalSymbol,
  ]);
}

export const ImportWizardModal: React.FC<ImportWizardModalProps> = ({
  isOpen,
  sessionId,
  database = '',
  dialect = 'mysql',
  initialTable = '',
  onClose,
  onImported,
}) => {
  const [view, setView] = useState<'settings' | 'progress'>('settings');
  const [format, setFormat] = useState<WizardImportFormat>('csv');
  const [filePath, setFilePath] = useState<string>('');
  // Excel only; empty means the first sheet
  const [sheetName, setSheetName] = useState<string>('');
  const [rawContent, setRawContent] = useState<string>('');
  const [delimiter, setDelimiter] = useState<string>(',');
  const [fieldNameRow, setFieldNameRow] = useState<number>(1);
  const [firstDataRow, setFirstDataRow] = useState<number>(2);
  const [xmlAttributesAsFields, setXmlAttributesAsFields] = useState<boolean>(false);
  const [emptyStringAsNull, setEmptyStringAsNull] = useState<boolean>(true);
  const [dateOrder, setDateOrder] = useState<ImportDateOrder | 'auto'>('auto');
  const [decimalSymbol, setDecimalSymbol] = useState<'.' | ','>('.');

  const [previewInfo, setPreviewInfo] = useState<ImportPreviewResult | null>(null);

  const [existingTables, setExistingTables] = useState<string[]>([]);
  const [tablesLoaded, setTablesLoaded] = useState<boolean>(false);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [targetColumns, setTargetColumns] = useState<TableColumnDefinition[]>([]);
  // The table the loaded columns belong to, so Start never sends one table's columns to another
  const [columnsTable, setColumnsTable] = useState<string>('');
  const [columnsError, setColumnsError] = useState<string | null>(null);
  // The file column each table column takes its value from ('' = not imported)
  const [sourceFor, setSourceFor] = useState<Record<string, string>>({});
  const [keyFor, setKeyFor] = useState<Record<string, boolean>>({});
  const [targetTable, setTargetTable] = useState<string>(initialTable || '');
  const [mode, setMode] = useState<ImportMode>('append');
  const [useExtendedInsert, setUseExtendedInsert] = useState<boolean>(true);
  const [continueOnError, setContinueOnError] = useState<boolean>(false);
  const [destructiveConfirmed, setDestructiveConfirmed] = useState<boolean>(false);

  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [progressMessage, setProgressMessage] = useState<string>('');
  const [result, setResult] = useState<ImportWizardResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [lastPreviewKey, setLastPreviewKey] = useState<string>('');

  // Import only fills a table that already exists; a new table is made in the Table Designer first
  const tableName = targetTable.trim();
  const isExistingTable = tableName !== '' && existingTables.includes(tableName);

  useEffect(() => {
    if (isOpen) {
      setView('settings');
      setResult(null);
      setPreviewError(null);
      setIsBusy(false);
      setIsImporting(false);
      setProgressPercent(0);
      setProgressMessage('');
      setDestructiveConfirmed(false);
      if (initialTable) {
        setTargetTable(initialTable);
      }
    }
  }, [isOpen, initialTable]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.onJobProgress) return;
    return window.unwalldbApi.onJobProgress((ev) => {
      if (ev.kind === 'import') {
        setProgressPercent(ev.percent);
        if (ev.message) setProgressMessage(ev.message);
      }
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !sessionId || !database || !window.unwalldbApi?.table?.listObjects) {
      setTablesLoaded(true);
      return;
    }
    let cancelled = false;
    setTablesLoaded(false);
    setTablesError(null);
    void window.unwalldbApi.table
      .listObjects(sessionId, database)
      .then((objs) => {
        if (cancelled) return;
        const tables = objs
          .filter((o) => o.kind === 'table' || o.kind === 'collection')
          .map((o) => o.name);
        setExistingTables(tables);
      })
      .catch((err: any) => {
        if (!cancelled) setTablesError(err?.message || String(err));
      })
      .finally(() => {
        if (!cancelled) setTablesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database]);

  useEffect(() => {
    setTargetColumns([]);
    setColumnsTable('');
    setColumnsError(null);
    if (!isOpen || !sessionId || !isExistingTable) return;
    if (!window.unwalldbApi?.designer?.getTableSchema) return;
    let cancelled = false;
    const table = targetTable.trim();
    // A collection has no schema to read: its fields are those of its newest documents
    const readColumns = async (): Promise<TableColumnDefinition[]> => {
      if (dialect !== 'mongodb') {
        const schema = await window.unwalldbApi.designer.getTableSchema(sessionId, database || '', table);
        return schema?.columns ?? [];
      }
      const res = await window.unwalldbApi.table.queryTableData({
        sessionId,
        database: database || '',
        table,
        limit: 50,
        skipCount: true,
        orderBy: [{ column: '_id', direction: 'DESC' }],
      });
      return res.columns.map((c) => ({
        name: c.name,
        type: c.type,
        notNull: !c.nullable,
        primaryKey: Boolean(c.isPrimaryKey),
      }));
    };
    void readColumns()
      .then((columns) => {
        if (cancelled) return;
        setTargetColumns(columns);
        setColumnsTable(table);
      })
      .catch((err: any) => {
        if (!cancelled) setColumnsError(err?.message || String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database, targetTable, isExistingTable, dialect]);

  const handleBrowseFile = async () => {
    if (isBusy || !window.unwalldbApi?.dialog?.pickOpenFile) return;
    const picked = await window.unwalldbApi.dialog.pickOpenFile({
      title: 'Select Import File',
      filters: [
        { name: 'Supported Data Files', extensions: ['csv', 'txt', 'xlsx', 'xls', 'json', 'xml'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setFilePath(picked.filePath);
      const ext = picked.filePath.split('.').pop()?.toLowerCase();
      const pickedFormat =
        ext === 'csv' || ext === 'txt' || ext === 'xlsx' || ext === 'xls' || ext === 'json' || ext === 'xml'
          ? ext
          : format;
      setFormat(pickedFormat);
      setSheetName('');
      // Show what is in the file straight away
      await handlePreview({ filePath: picked.filePath, format: pickedFormat, sheetName: '' });
    }
  };

  const handlePreview = async (over?: {
    filePath: string;
    format: WizardImportFormat;
    sheetName: string;
  }): Promise<boolean> => {
    if (isBusy || !window.unwalldbApi?.wizards?.previewImport) return false;
    setIsBusy(true);
    setPreviewError(null);
    setResult(null);
    let ok = false;
    const source = {
      filePath: over?.filePath ?? filePath,
      format: over?.format ?? format,
      sheetName: over?.sheetName ?? sheetName,
    };
    try {
      const res = await window.unwalldbApi.wizards.previewImport({
        filePath: source.filePath.trim() || undefined,
        rawContent: rawContent || undefined,
        format: source.format,
        sheetName: source.sheetName || undefined,
        delimiter: delimiter || undefined,
        fieldNameRow: Number(fieldNameRow) || 0,
        firstDataRow: Number(firstDataRow) || 1,
        xmlAttributesAsFields,
        emptyStringAsNull,
        dateOrder,
        decimalSymbol,
      });
      setPreviewInfo(res);
      if (res.success) {
        setSheetName(res.sheet ?? '');
        setLastPreviewKey(
          previewKey({
            ...source,
            sheetName: res.sheet ?? '',
            rawContent,
            delimiter,
            fieldNameRow,
            firstDataRow,
            xmlAttributesAsFields,
            dateOrder,
            decimalSymbol,
          })
        );
        ok = true;
      } else {
        setPreviewError(res.error || 'Failed to preview import source.');
      }
    } catch (err: any) {
      setPreviewInfo(null);
      setPreviewError(err?.message || String(err));
    } finally {
      setIsBusy(false);
    }
    return ok;
  };

  const handlePreviewRequest = async () => {
    if (isBusy) return;
    await handlePreview();
  };

  // Keyed on the field names, so previewing the same columns again keeps the chosen file columns
  const sourceFieldsKey = JSON.stringify(previewInfo?.sourceFields ?? []);
  const sourceFields = useMemo(() => JSON.parse(sourceFieldsKey) as string[], [sourceFieldsKey]);

  const matchByName = (cols: TableColumnDefinition[], fields: string[]): Record<string, string> =>
    Object.fromEntries(
      cols.map((c) => [c.name, fields.find((f) => f.toLowerCase() === c.name.toLowerCase()) ?? ''])
    );

  // Another table or a new preview starts from matching by name, with the table's own primary key
  useEffect(() => {
    setSourceFor(matchByName(targetColumns, sourceFields));
    setKeyFor(Object.fromEntries(targetColumns.map((c) => [c.name, Boolean(c.primaryKey)])));
  }, [targetColumns, sourceFields]);

  const handleMatchByName = () => setSourceFor(matchByName(targetColumns, sourceFields));

  const handleMatchByPosition = () =>
    setSourceFor(Object.fromEntries(targetColumns.map((c, idx) => [c.name, sourceFields[idx] ?? ''])));

  const handleClearMatches = () => setSourceFor(Object.fromEntries(targetColumns.map((c) => [c.name, ''])));

  const usesKey = KEY_MODES.includes(mode);
  const keyColumns = usesKey ? targetColumns.filter((c) => keyFor[c.name]) : [];
  const keyNames = keyColumns.length > 0 ? keyColumns.map((c) => c.name).join(' + ') : 'Key';

  // What the service gets: one mapping per table column that has a file column (only the Key columns for Delete)
  const effectiveMappings: ImportFieldMapping[] = useMemo(
    () =>
      targetColumns
        .filter((c) => sourceFor[c.name] && (mode !== 'delete' || keyFor[c.name]))
        .map((c) => ({
          sourceField: sourceFor[c.name],
          targetField: c.name,
          // The table column's own type, so numbers are sent as numbers
          dataType: c.type,
          isPrimaryKey: KEY_MODES.includes(mode) && Boolean(keyFor[c.name]),
          skip: false,
        })),
    [targetColumns, sourceFor, keyFor, mode]
  );

  // Key columns that do not cover the whole primary key may match several rows
  const primaryKey = targetColumns.filter((c) => c.primaryKey);
  const keyWarning =
    keyColumns.length === 0
      ? null
      : primaryKey.length === 0
        ? `The table has no primary key — make sure ${keyNames} identifies a single row; every row with the same value is ${mode === 'delete' ? 'deleted' : 'changed'}.`
        : primaryKey.every((c) => keyFor[c.name])
          ? null
          : `${keyNames} is not the table's primary key (${primaryKey.map((c) => c.name).join(' + ')}) — every row with the same value is ${mode === 'delete' ? 'deleted' : 'changed'}.`;

  const unusedFileColumns = sourceFields.filter((f) => !Object.values(sourceFor).includes(f));

  const mappingValidationError = useMemo(() => {
    if (targetColumns.length === 0) return 'The table has no columns to import into.';
    if (usesKey) {
      if (keyColumns.length === 0) return 'Tick the Key box of the column(s) that identify a row.';
      const missing = keyColumns.find((c) => !sourceFor[c.name]);
      if (missing) return `Key column "${missing.name}" has no file column — choose one in From File Column.`;
      if (mode === 'update' && !targetColumns.some((c) => !keyFor[c.name] && sourceFor[c.name])) {
        return 'Choose a file column for at least one column to update.';
      }
    }
    if (effectiveMappings.length === 0) {
      return 'Choose a file column for at least one table column.';
    }
    return null;
  }, [effectiveMappings, targetColumns, mode, usesKey, keyColumns, sourceFor, keyFor]);

  const isDestructiveMode = mode === 'copy' || mode === 'delete';
  const hasPreview = Boolean(previewInfo?.success);
  const isPreviewStale =
    hasPreview &&
    lastPreviewKey !==
      previewKey({
        filePath,
        rawContent,
        format,
        sheetName,
        delimiter,
        fieldNameRow,
        firstDataRow,
        xmlAttributesAsFields,
        dateOrder,
        decimalSymbol,
      });
  const detectedDateOrder = hasPreview ? previewInfo?.detectedDateOrder : undefined;
  const detectedLabel = DATE_ORDERS.find((d) => d.value === detectedDateOrder)?.label;
  const needsDateOrder = hasPreview && dateOrder === 'auto' && Boolean(previewInfo?.dateOrderAmbiguous);

  const startBlocker = !sessionId
    ? 'No connection is open.'
    : !filePath.trim() && !rawContent
      ? 'Choose a file to import.'
      : !hasPreview
        ? previewError
          ? 'Fix the file settings, then click Preview.'
          : 'Click Preview to read the file.'
        : isPreviewStale
          ? 'File settings changed — click Preview again.'
          : needsDateOrder
            ? AMBIGUOUS_DATES
            : !tablesLoaded
              ? 'Loading the tables in the database…'
              : !isExistingTable
              ? 'Choose the target table.'
              : columnsError
              ? `Could not read the columns of "${tableName}": ${columnsError}`
              : columnsTable !== tableName
              ? 'Loading the columns of the table…'
              : mappingValidationError
              ? mappingValidationError
              : isDestructiveMode && !destructiveConfirmed
                ? 'Tick the confirmation to run this mode.'
                : null;

  const handleImport = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isBusy || startBlocker !== null || !window.unwalldbApi?.wizards?.importData) return;

    setIsBusy(true);
    setIsCancelling(false);
    setIsImporting(true);
    setProgressPercent(0);
    setProgressMessage('');
    setResult(null);
    setView('progress');
    try {
      const res = await window.unwalldbApi.wizards.importData({
        sessionId,
        database: database || undefined,
        targetTable: targetTable.trim(),
        createTargetTable: false,
        mode: mode,
        mappings: effectiveMappings,
        useExtendedInsert,
        continueOnError,
        filePath: filePath.trim() || undefined,
        rawContent: rawContent || undefined,
        format,
        sheetName: sheetName || undefined,
        delimiter: delimiter || undefined,
        fieldNameRow: Number(fieldNameRow) || 0,
        firstDataRow: Number(firstDataRow) || 1,
        xmlAttributesAsFields,
        emptyStringAsNull,
        dateOrder: dateOrder === 'auto' ? (previewInfo?.detectedDateOrder ?? undefined) : dateOrder,
        decimalSymbol,
      });
      setResult(res);
      // A partly failed import (Continue on error) has still changed the table
      if (res.success || res.added + res.updated + res.deleted > 0) {
        onImported?.({ sessionId, database, table: targetTable.trim(), added: res.added, deleted: res.deleted });
      }
    } catch (err: any) {
      setResult({
        success: false,
        processed: 0,
        added: 0,
        updated: 0,
        deleted: 0,
        errors: 1,
        errorMessages: [err?.message || String(err)],
        elapsedMs: 0,
        error: err?.message || String(err),
      });
    } finally {
      setIsBusy(false);
      setIsImporting(false);
    }
  };

  const handleCancel = async () => {
    setIsCancelling(true);
    const res = await window.unwalldbApi?.dumpTransfer?.controlJob('import', 'cancel');
    // nothing was running yet: the button can be used again
    if (!res?.applied) setIsCancelling(false);
  };

  const showDelimiterControls = format === 'csv' || format === 'txt';
  const showXmlControls = format === 'xml';
  const showSheetSelect = (format === 'xlsx' || format === 'xls') && (previewInfo?.sheets?.length ?? 0) > 0;

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Download size={16} />
          Import Data Wizard
          <span className="wiz-dialect-badge">{dialect}</span>
        </span>
      }
      titleId="import-wizard-title"
      size="lg"
      targetSummary={`Target: ${database || 'Active Connection'}${isExistingTable ? ` > ${tableName}` : ''}`}
      isBusy={isBusy}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isBusy) onClose();
      }}
      dataTestId="import-wizard-modal"
      closeButtonTestId="imp-wiz-close-btn"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
          <div>
            {view === 'progress' && !isBusy && (
              <button
                type="button"
                className="wiz-btn"
                onClick={() => setView('settings')}
                data-testid="imp-wiz-back-btn"
              >
                Back to Settings
              </button>
            )}
            {view === 'settings' && startBlocker && (
              <span className="wiz-hint" data-testid="imp-wiz-start-blocker">
                {startBlocker}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {isImporting && (
              <button
                type="button"
                className="wiz-btn"
                data-testid="imp-wiz-cancel-btn"
                disabled={isCancelling}
                onClick={() => void handleCancel()}
              >
                {isCancelling ? 'Cancelling…' : 'Cancel'}
              </button>
            )}
            <button type="button" className="wiz-btn" onClick={onClose} disabled={isBusy}>
              Close
            </button>
            <button
              type="button"
              className="wiz-btn wiz-btn-primary"
              data-testid="imp-wiz-start-btn"
              disabled={isBusy || startBlocker !== null}
              onClick={() => void handleImport()}
              style={view === 'settings' ? undefined : { display: 'none' }}
            >
              {isImporting ? 'Importing...' : 'Start Import'}
            </button>
          </div>
        </div>
      }
    >
      {/* Settings: everything on one page */}
      <div className="wiz-step-panel wiz-form-grid" data-active={view === 'settings'}>
        <div className="wiz-section-box">
          <div className="wiz-section-header">Target Table</div>
          <div className="wiz-field">
            <label htmlFor="imp-wiz-target-table-select">Import Into Table</label>
            <select
              id="imp-wiz-target-table-select"
              className="wiz-select"
              data-testid="imp-wiz-target-table-select"
              value={isExistingTable ? tableName : ''}
              disabled={isBusy || !tablesLoaded}
              onChange={(e) => {
                setTargetTable(e.target.value);
                // A confirmation given for one table must not carry over to another
                setDestructiveConfirmed(false);
              }}
            >
              <option value="">{tablesLoaded ? '-- Choose a table --' : 'Loading tables…'}</option>
              {existingTables.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {!database && (
            <span className="wiz-hint" data-testid="imp-wiz-no-database">
              Open a database in the sidebar first, then start Import from it.
            </span>
          )}

          {tablesError && (
            <div className="wiz-result-banner error" data-testid="imp-wiz-tables-error">
              Could not load the tables: {tablesError}
            </div>
          )}

          {database && tablesLoaded && !tablesError && existingTables.length === 0 && (
            <span className="wiz-hint" data-testid="imp-wiz-no-tables">
              This database has no tables. Create the table first (New Table), then import into it.
            </span>
          )}

          {isExistingTable && (
            <div className="wiz-field">
              <label htmlFor="imp-wiz-mode-select">Import Mode</label>
              <select
                id="imp-wiz-mode-select"
                className="wiz-select"
                data-testid="imp-wiz-mode-select"
                value={mode}
                disabled={isBusy}
                onChange={(e) => {
                  setMode(e.target.value as ImportMode);
                  setDestructiveConfirmed(false);
                }}
              >
                {IMPORT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <span className="wiz-hint" data-testid="imp-wiz-mode-help">
                {IMPORT_MODES.find((m) => m.value === mode)?.help(keyNames)}
              </span>
            </div>
          )}

          {isDestructiveMode && isExistingTable && (
            <label className="wiz-checkbox-row" style={{ color: '#f59e0b' }}>
              <input
                type="checkbox"
                checked={destructiveConfirmed}
                disabled={isBusy}
                onChange={(e) => setDestructiveConfirmed(e.target.checked)}
                data-testid="imp-wiz-destructive-confirm"
              />
              {mode === 'delete'
                ? `I understand that rows of "${tableName}" whose ${keyNames} matches a file row will be deleted.`
                : `I understand that all rows of "${tableName}" will be deleted before the file rows are added.`}
            </label>
          )}
        </div>

        <div className="wiz-section-box">
          <div className="wiz-section-header">Source File</div>
          <div className="wiz-field">
            <label htmlFor="imp-wiz-filepath-input">Source File Path</label>
            <div className="wiz-input-row">
              <input
                id="imp-wiz-filepath-input"
                type="text"
                className="wiz-input"
                data-testid="imp-wiz-filepath-input"
                placeholder="C:\imports\data.csv"
                value={filePath}
                disabled={isBusy}
                onChange={(e) => {
                  setFilePath(e.target.value);
                  setSheetName('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handlePreviewRequest();
                  }
                }}
              />
              <button
                type="button"
                className="wiz-btn"
                onClick={() => void handleBrowseFile()}
                disabled={isBusy}
                data-testid="imp-wiz-browse-btn"
              >
                <FolderOpen size={14} /> Browse
              </button>
              <button
                type="button"
                className="wiz-btn"
                data-testid="imp-wiz-preview-btn"
                onClick={() => void handlePreviewRequest()}
                disabled={isBusy}
              >
                <Eye size={14} /> Preview
              </button>
            </div>
          </div>

          <div className={showDelimiterControls || showSheetSelect ? 'wiz-three-col' : 'wiz-two-col'}>
            <div className="wiz-field">
              <label htmlFor="imp-wiz-format-select">Source Format</label>
              <select
                id="imp-wiz-format-select"
                className="wiz-select"
                data-testid="imp-wiz-format-select"
                value={format}
                disabled={isBusy}
                onChange={(e) => {
                  setFormat(e.target.value as WizardImportFormat);
                  setSheetName('');
                }}
              >
                {IMPORT_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            {showSheetSelect && (
              <div className="wiz-field">
                <label htmlFor="imp-wiz-sheet-select">Sheet</label>
                <select
                  id="imp-wiz-sheet-select"
                  className="wiz-select"
                  data-testid="imp-wiz-sheet-select"
                  value={sheetName}
                  disabled={isBusy}
                  onChange={(e) => {
                    setSheetName(e.target.value);
                    // Other rows: confirm a destructive run again
                    setDestructiveConfirmed(false);
                    void handlePreview({ filePath, format, sheetName: e.target.value });
                  }}
                >
                  {!sheetName && <option value="">(first sheet)</option>}
                  {previewInfo!.sheets!.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {showDelimiterControls && (
              <div className="wiz-field">
                <label htmlFor="imp-wiz-delimiter-input">Delimiter</label>
                <input
                  id="imp-wiz-delimiter-input"
                  type="text"
                  className="wiz-input"
                  data-testid="imp-wiz-delimiter-input"
                  value={delimiter}
                  disabled={isBusy}
                  onChange={(e) => setDelimiter(e.target.value)}
                />
              </div>
            )}

            <div className="wiz-field">
              <label htmlFor="imp-wiz-date-order-select">Date Order</label>
              <select
                id="imp-wiz-date-order-select"
                className="wiz-select"
                data-testid="imp-wiz-date-order-select"
                value={dateOrder}
                disabled={isBusy}
                onChange={(e) => setDateOrder(e.target.value as ImportDateOrder | 'auto')}
              >
                <option value="auto">{detectedLabel ? `Auto (${detectedLabel})` : 'Auto'}</option>
                {DATE_ORDERS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {previewInfo?.success && (
            <span style={{ fontSize: 13, color: 'var(--fluent-info-text, #9cdcfe)' }}>
              Detected {previewInfo.sourceFields.length} field(s), {previewInfo.totalRowsDetected} row(s)
            </span>
          )}

          {rawContent && (
            <span className="wiz-hint" data-testid="imp-wiz-raw-note">
              The pasted data in Advanced Options is imported instead of the file.
            </span>
          )}

          {previewError && <div className="wiz-result-banner error">{previewError}</div>}

          {previewInfo?.success && previewInfo.sampleRows.length > 0 && (
            <ImportSamplePreview
              sessionId={sessionId}
              database={database || ''}
              dialect={dialect}
              table={columnsTable && columnsTable === targetTable.trim() ? columnsTable : ''}
              targetColumns={targetColumns}
              sourceFor={sourceFor}
              sourceFields={sourceFields}
              sampleRows={previewInfo.sampleRows}
              refreshKey={result}
              paused={view !== 'settings' || isImporting}
            />
          )}

          {needsDateOrder && (
            <span className="wiz-hint" style={{ color: '#f59e0b' }} data-testid="imp-wiz-date-order-warning">
              {AMBIGUOUS_DATES}
            </span>
          )}
        </div>

        <div className="wiz-section-box">
          <div className="wiz-section-header">
            <span>Columns</span>
            {hasPreview && isExistingTable && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="wiz-btn"
                  data-testid="imp-wiz-match-name-btn"
                  onClick={handleMatchByName}
                  disabled={isBusy}
                >
                  Match by Name
                </button>
                <button
                  type="button"
                  className="wiz-btn"
                  data-testid="imp-wiz-match-pos-btn"
                  onClick={handleMatchByPosition}
                  disabled={isBusy}
                >
                  Match by Position
                </button>
                <button
                  type="button"
                  className="wiz-btn"
                  data-testid="imp-wiz-clear-matches-btn"
                  onClick={handleClearMatches}
                  disabled={isBusy}
                >
                  Clear Matches
                </button>
              </div>
            )}
          </div>

          {isExistingTable ? (
            <>
              <table className="wiz-mapping-table" data-testid="imp-wiz-mapping-table">
                <thead>
                  <tr>
                    <th>Table Column</th>
                    <th>Type</th>
                    {usesKey && <th>Key</th>}
                    <th>From File Column</th>
                  </tr>
                </thead>
                <tbody>
                  {targetColumns.map((c, idx) => (
                    <tr key={c.name} data-testid={`imp-wiz-map-row-${idx}`}>
                      <td>{c.name}</td>
                      <td className="wiz-hint">{c.type}</td>
                      {usesKey && (
                        <td>
                          <input
                            type="checkbox"
                            data-testid={`imp-wiz-map-pk-${idx}`}
                            title="Table rows are found by the Key columns"
                            checked={Boolean(keyFor[c.name])}
                            disabled={isBusy}
                            onChange={(e) => setKeyFor((prev) => ({ ...prev, [c.name]: e.target.checked }))}
                          />
                        </td>
                      )}
                      <td>
                        {mode === 'delete' && !keyFor[c.name] ? (
                          <span className="wiz-hint" data-testid={`imp-wiz-map-unused-${idx}`}>
                            Not used for Delete
                          </span>
                        ) : (
                        <select
                          className={`wiz-select${hasPreview && !sourceFor[c.name] ? ' wiz-select-unmapped' : ''}`}
                          data-testid={`imp-wiz-map-source-${idx}`}
                          value={sourceFor[c.name] ?? ''}
                          disabled={isBusy || !hasPreview}
                          onChange={(e) => setSourceFor((prev) => ({ ...prev, [c.name]: e.target.value }))}
                        >
                          <option value="">(Not imported)</option>
                          {sourceFields.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {keyWarning && (
                <span className="wiz-hint" style={{ color: '#f59e0b' }} data-testid="imp-wiz-key-warning">
                  {keyWarning}
                </span>
              )}
              {mode !== 'delete' && unusedFileColumns.length > 0 && (
                <span className="wiz-hint" data-testid="imp-wiz-unused-columns">
                  File columns not imported: {unusedFileColumns.join(', ')}
                </span>
              )}
            </>
          ) : (
            <div className="wiz-hint">Choose the target table to see its columns.</div>
          )}

          {hasPreview && mappingValidationError && (
            <div className="wiz-result-banner error">{mappingValidationError}</div>
          )}
        </div>

        <details className="dt-advanced" data-testid="imp-wiz-advanced">
          <summary>Advanced Options</summary>
          <div className="wiz-form-grid" style={{ marginTop: 8 }}>
            <div className="wiz-field">
              <label htmlFor="imp-wiz-raw-input">Paste data instead of a file</label>
              <textarea
                id="imp-wiz-raw-input"
                className="wiz-textarea"
                data-testid="imp-wiz-raw-input"
                placeholder="Paste CSV / JSON / XML content for preview or import..."
                value={rawContent}
                disabled={isBusy}
                onChange={(e) => setRawContent(e.target.value)}
              />
            </div>

            <div className="wiz-two-col">
              <div className="wiz-field">
                <label htmlFor="imp-wiz-header-row">Field Name Row (0 = auto)</label>
                <input
                  id="imp-wiz-header-row"
                  type="number"
                  min={0}
                  className="wiz-input"
                  value={fieldNameRow}
                  disabled={isBusy}
                  onChange={(e) => setFieldNameRow(Number(e.target.value))}
                />
              </div>

              <div className="wiz-field">
                <label htmlFor="imp-wiz-first-row">First Data Row</label>
                <input
                  id="imp-wiz-first-row"
                  type="number"
                  min={1}
                  className="wiz-input"
                  value={firstDataRow}
                  disabled={isBusy}
                  onChange={(e) => setFirstDataRow(Number(e.target.value) || 1)}
                />
              </div>
            </div>

            <div className="wiz-field">
              <label htmlFor="imp-wiz-decimal-select">Decimal Symbol</label>
              <select
                id="imp-wiz-decimal-select"
                className="wiz-select"
                data-testid="imp-wiz-decimal-select"
                value={decimalSymbol}
                disabled={isBusy}
                onChange={(e) => setDecimalSymbol(e.target.value as '.' | ',')}
              >
                <option value=".">Point ( . )</option>
                <option value=",">Comma ( , )</option>
              </select>
            </div>

            <div className="wiz-checkbox-group">
              {showXmlControls && (
                <label className="wiz-checkbox-row">
                  <input
                    type="checkbox"
                    data-testid="imp-wiz-xml-attr-checkbox"
                    checked={xmlAttributesAsFields}
                    disabled={isBusy}
                    onChange={(e) => setXmlAttributesAsFields(e.target.checked)}
                  />
                  Parse XML Attributes as Fields
                </label>
              )}

              <label className="wiz-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="imp-wiz-empty-null-checkbox"
                  checked={emptyStringAsNull}
                  disabled={isBusy}
                  onChange={(e) => setEmptyStringAsNull(e.target.checked)}
                />
                Treat Empty Strings as NULL
              </label>

              <label className="wiz-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="imp-wiz-extended-insert-checkbox"
                  checked={useExtendedInsert}
                  disabled={isBusy}
                  onChange={(e) => setUseExtendedInsert(e.target.checked)}
                />
                Use Extended Batch INSERT
              </label>

              <label className="wiz-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="imp-wiz-continue-error-checkbox"
                  checked={continueOnError}
                  disabled={isBusy}
                  onChange={(e) => setContinueOnError(e.target.checked)}
                />
                Continue on Error
              </label>
            </div>
          </div>
        </details>
      </div>

      {/* Progress & Result */}
      <div className="wiz-step-panel wiz-form-grid" data-active={view === 'progress'}>
        {isBusy && (
          <div className="wiz-review-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span>{progressMessage || `Importing rows into "${targetTable}"... Please wait until the operation completes.`}</span>
              <strong data-testid="imp-wiz-progress-percent">{progressPercent}%</strong>
            </div>
            <div style={{ width: '100%', height: 8, background: 'rgba(255,255,255,0.12)', borderRadius: 4, overflow: 'hidden', marginTop: 8 }}>
              <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--fluent-accent-primary, #0078d4)', transition: 'width 0.15s ease' }} />
            </div>
          </div>
        )}

        {view === 'progress' && result && (
          <div
            className={`wiz-result-banner ${result.success ? 'success' : 'error'}`}
            data-testid="imp-wiz-result-banner"
          >
            {result.success
              ? `Import complete (${result.elapsedMs} ms): Processed: ${result.processed} / Added: ${result.added} / Updated: ${result.updated} / Deleted: ${result.deleted} / Errors: ${result.errors}`
              : result.cancelled
                ? `Import cancelled after ${result.processed} row(s): Added: ${result.added} / Updated: ${result.updated} / Deleted: ${result.deleted}. ${result.errorMessages.filter((m) => /roll/i.test(m)).join(' ')}`
                : `Import failed: ${result.error || result.errorMessages[0] || 'Unknown error'}`}
          </div>
        )}
      </div>
    </DialogShell>
  );
};
