import React, { useState, useEffect, useMemo, useRef } from 'react';
import { FolderOpen, Search, Upload } from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type {
  ExportTableConfig,
  ExportWizardResult,
  TimestampFormat,
  WizardExportFormat,
} from '../../../shared/types/import-export-wizard';
import type { TableFilterRule, TableSortRule } from '../../../shared/types/table';
import { DialogShell } from '../common';
import './wizards.css';
import '../dump-transfer/dump-transfer.css';

export type ExportScopeType = 'entire_table' | 'filtered' | 'current_page' | 'selected_rows';

/** What the grid hands over for a scope other than the entire table */
export interface ExportScopeData {
  rows?: Record<string, any>[];
  filters?: TableFilterRule[];
  orderBy?: TableSortRule[];
}

export interface ExportWizardModalProps {
  isOpen: boolean;
  sessionId: string;
  database?: string;
  dialect?: DatabaseDialect;
  initialTable?: string;
  initialTables?: string[];
  initialScope?: ExportScopeType;
  initialScopeData?: ExportScopeData;
  onClose: () => void;
}

const EXPORT_FORMATS: { value: WizardExportFormat; label: string }[] = [
  { value: 'csv', label: 'CSV (.csv)' },
  { value: 'txt', label: 'Text (.txt)' },
  { value: 'xlsx', label: 'Excel Workbook (.xlsx)' },
  { value: 'xls', label: 'Excel 2003 XML (.xls)' },
  { value: 'json', label: 'JSON (.json)' },
  { value: 'xml', label: 'XML (.xml)' },
  { value: 'html', label: 'HTML Table (.html)' },
  { value: 'sql', label: 'SQL Inserts (.sql)' },
];

const TIMESTAMP_FORMATS: TimestampFormat[] = [
  'NONE',
  'YYYYMMDD',
  'YYYYMMDDHHNNSS',
  'YYYY-MM-DD',
  'YYYY-MM-DD-HHNNSS',
];

export const ExportWizardModal: React.FC<ExportWizardModalProps> = ({
  isOpen,
  sessionId,
  database = '',
  dialect = 'mysql',
  initialTable,
  initialTables,
  initialScope = 'entire_table',
  initialScopeData,
  onClose,
}) => {
  const [view, setView] = useState<'settings' | 'progress'>('settings');
  const [discoveredTables, setDiscoveredTables] = useState<string[]>([]);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableColumnsMap, setTableColumnsMap] = useState<Record<string, string[]>>({});
  const [selectedColsMap, setSelectedColsMap] = useState<Record<string, string[]>>({});
  const [tablesInput, setTablesInput] = useState<string>('');
  const [columnsInput, setColumnsInput] = useState<string>('');
  const [tableSearch, setTableSearch] = useState<string>('');
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  // Opened without tables in mind: start with every table selected, once per opening
  const selectAllOnLoadRef = useRef<boolean>(false);

  const [format, setFormat] = useState<WizardExportFormat>('csv');
  const [filePath, setFilePath] = useState<string>('');
  const [outputDir, setOutputDir] = useState<string>('');
  const [combineIntoSingleFile, setCombineIntoSingleFile] = useState<boolean>(false);
  const [includeHeaders, setIncludeHeaders] = useState<boolean>(true);
  const [blankIfZero, setBlankIfZero] = useState<boolean>(false);
  const [jsonStyle, setJsonStyle] = useState<'array' | 'records'>('array');
  const [xmlStyle, setXmlStyle] = useState<'attributes' | 'tags'>('tags');
  const [timestampFormat, setTimestampFormat] = useState<TimestampFormat>('NONE');
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [progressMessage, setProgressMessage] = useState<string>('');
  const [result, setResult] = useState<ExportWizardResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setView('settings');
      setBlankIfZero(false);
      setResult(null);
      setIsBusy(false);
      setProgressPercent(0);
      setProgressMessage('');
      const initList =
        initialTables && initialTables.length > 0
          ? initialTables
          : initialTable
            ? [initialTable]
            : [];
      if (initList.length > 0) {
        setSelectedTables(initList);
        setTablesInput(initList.join(', '));
      }
      selectAllOnLoadRef.current = initList.length === 0;
    }
  }, [isOpen, initialTable, initialTables]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.onJobProgress) return;
    return window.unwalldbApi.onJobProgress((ev) => {
      if (ev.kind === 'export') {
        setProgressPercent(ev.percent);
        if (ev.message) setProgressMessage(ev.message);
      }
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !sessionId || !database || !window.unwalldbApi?.table?.listObjects) return;
    let cancelled = false;
    void window.unwalldbApi.table
      .listObjects(sessionId, database)
      .then((objs) => {
        if (cancelled) return;
        const tables = objs
          .filter((o) => o.kind === 'table' || o.kind === 'view' || o.kind === 'collection')
          .map((o) => o.name);
        setDiscoveredTables(tables);
        if (selectAllOnLoadRef.current) {
          selectAllOnLoadRef.current = false;
          setSelectedTables(tables);
          setTablesInput(tables.join(', '));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database]);

  // Fetch columns for selected tables
  useEffect(() => {
    if (!isOpen || !sessionId || !window.unwalldbApi?.designer?.getTableSchema) return;
    const missing = selectedTables.filter((t) => !tableColumnsMap[t]);
    if (missing.length === 0) return;
    let cancelled = false;

    for (const tbl of missing) {
      void window.unwalldbApi.designer
        .getTableSchema(sessionId, database || '', tbl)
        .then((schema) => {
          if (cancelled || !schema?.columns) return;
          const cols = schema.columns.map((c) => c.name);
          setTableColumnsMap((prev) => ({ ...prev, [tbl]: cols }));
          setSelectedColsMap((prev) => (prev[tbl] ? prev : { ...prev, [tbl]: cols }));
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database, selectedTables, tableColumnsMap]);

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return discoveredTables;
    return discoveredTables.filter((t) => t.toLowerCase().includes(q));
  }, [discoveredTables, tableSearch]);

  const handleToggleTable = (tableName: string) => {
    if (isBusy) return;
    setSelectedTables((prev) => {
      const next = prev.includes(tableName)
        ? prev.filter((t) => t !== tableName)
        : [...prev, tableName];
      setTablesInput(next.join(', '));
      return next;
    });
  };

  const handleToggleColumn = (tableName: string, colName: string) => {
    if (isBusy) return;
    setSelectedColsMap((prev) => {
      const curr = prev[tableName] || tableColumnsMap[tableName] || [];
      const next = curr.includes(colName)
        ? curr.filter((c) => c !== colName)
        : [...curr, colName];
      return { ...prev, [tableName]: next };
    });
  };

  const handleTablesInputChange = (val: string) => {
    setTablesInput(val);
    const parsed = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setSelectedTables(parsed);
  };

  const handleBrowseSaveFile = async () => {
    if (isBusy || !window.unwalldbApi?.dialog?.pickSaveFile) return;
    const baseName = selectedTables[0] || database || 'export';
    const picked = await window.unwalldbApi.dialog.pickSaveFile({
      title: `Save ${format.toUpperCase()} Export`,
      defaultPath: `${baseName}.${format}`,
      filters: [
        { name: `${format.toUpperCase()} Files (*.${format})`, extensions: [format] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setFilePath(picked.filePath);
    }
  };

  const handleBrowseDir = async () => {
    if (isBusy || !window.unwalldbApi?.dialog?.pickDirectory) return;
    const picked = await window.unwalldbApi.dialog.pickDirectory({
      title: 'Select Output Directory',
    });
    if (!picked.canceled && picked.filePath) {
      setOutputDir(picked.filePath);
    }
  };

  const effectiveTables = useMemo(() => {
    if (selectedTables.length > 0) return selectedTables;
    return tablesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }, [selectedTables, tablesInput]);

  // The grid's scope applies to the table it was opened from; other tables are exported whole
  const scopeTable = initialScope !== 'entire_table' ? initialTable : undefined;
  const scopeConfig: Partial<ExportTableConfig> =
    initialScope === 'filtered'
      ? { filters: initialScopeData?.filters ?? [], orderBy: initialScopeData?.orderBy }
      : initialScope === 'current_page' || initialScope === 'selected_rows'
        ? { rows: initialScopeData?.rows ?? [] }
        : {};
  const scopeRowCount = scopeConfig.rows?.length ?? 0;
  const scopeNote = !scopeTable
    ? null
    : initialScope === 'filtered'
      ? `Only the rows of ${scopeTable} that match the grid filter are exported (all matching rows, not only the loaded page).`
      : initialScope === 'current_page'
        ? `Only the ${scopeRowCount.toLocaleString()} row(s) on the current page of ${scopeTable} are exported.`
        : `Only the selected row of ${scopeTable} is exported.`;

  // One table, or several combined, go to one file; otherwise one file per table in a folder
  const savesToFile = effectiveTables.length <= 1 || combineIntoSingleFile;
  const startBlocker = !sessionId
    ? 'No connection.'
    : effectiveTables.length === 0
      ? 'Select at least one table.'
      : null;

  const setSelection = (next: string[]) => {
    setSelectedTables(next);
    setTablesInput(next.join(', '));
  };

  const handleStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!sessionId || isBusy || effectiveTables.length === 0 || !window.unwalldbApi?.wizards?.exportData) {
      return;
    }

    const manualCols = columnsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const tables: ExportTableConfig[] = effectiveTables.map((tableName) => {
      const perTableCols = selectedColsMap[tableName];
      const chosenCols =
        manualCols.length > 0
          ? manualCols
          : perTableCols && perTableCols.length > 0
            ? perTableCols
            : undefined;
      return {
        tableName,
        ...(chosenCols ? { selectedColumns: chosenCols } : {}),
        ...(tableName === scopeTable ? scopeConfig : {}),
      };
    });

    setIsBusy(true);
    setIsCancelling(false);
    setResult(null);
    setView('progress');
    try {
      const res = await window.unwalldbApi.wizards.exportData({
        sessionId,
        database: database || undefined,
        dialect,
        format,
        tables,
        outputDir: !savesToFile ? outputDir.trim() || undefined : undefined,
        filePath: savesToFile ? filePath.trim() || undefined : undefined,
        combineIntoSingleFile,
        includeHeaders,
        blankIfZero,
        jsonStyle,
        xmlStyle,
        timestampFormat,
      });
      setResult(res);
    } catch (err: any) {
      setResult({
        success: false,
        filesCreated: [],
        totalRowsExported: 0,
        tablesExported: 0,
        errors: [err?.message || String(err)],
        elapsedMs: 0,
        error: err?.message || String(err),
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleCancel = async () => {
    setIsCancelling(true);
    const res = await window.unwalldbApi?.dumpTransfer?.controlJob('export', 'cancel');
    // nothing was running yet: the button can be used again
    if (!res?.applied) setIsCancelling(false);
  };

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Upload size={16} />
          Export Data Wizard
          <span className="wiz-dialect-badge">{dialect}</span>
        </span>
      }
      titleId="export-wizard-title"
      size="lg"
      targetSummary={`Source: ${database || 'Active Connection'} (${effectiveTables.length} table(s))`}
      isBusy={isBusy}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isBusy) onClose();
      }}
      dataTestId="export-wizard-modal"
      closeButtonTestId="exp-wiz-close-btn"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
          <div>
            {view === 'progress' && !isBusy && (
              <button
                type="button"
                className="wiz-btn"
                onClick={() => setView('settings')}
                data-testid="exp-wiz-back-btn"
              >
                Back to Settings
              </button>
            )}
            {view === 'settings' && startBlocker && (
              <span className="wiz-hint" data-testid="exp-wiz-start-blocker">
                {startBlocker}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {isBusy && (
              <button
                type="button"
                className="wiz-btn"
                data-testid="exp-wiz-cancel-btn"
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
              data-testid="exp-wiz-start-btn"
              disabled={isBusy || startBlocker !== null}
              onClick={() => void handleStart()}
              style={view === 'settings' ? undefined : { display: 'none' }}
            >
              {isBusy ? 'Exporting...' : `Export ${effectiveTables.length || ''} Table(s)`}
            </button>
          </div>
        </div>
      }
    >
      {/* Settings: everything on one page */}
      <div className="wiz-step-panel wiz-form-grid" data-active={view === 'settings'}>
        {scopeNote && (
          <div className="wiz-result-banner success" data-testid="exp-wiz-scope-note">
            {scopeNote} Unsaved changes in the grid are not included.
          </div>
        )}

        <div className="dt-side-by-side">
          <div className="dt-mapping-box" data-testid="exp-wiz-tables-box">
            <div className="dt-mapping-header">
              <span>
                Tables ({effectiveTables.length} of {discoveredTables.length} selected)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {isSearchOpen || tableSearch ? (
                  <input
                    type="text"
                    className="wiz-input dt-search-input"
                    aria-label="Filter tables"
                    placeholder="Filter tables..."
                    autoFocus
                    value={tableSearch}
                    onChange={(e) => setTableSearch(e.target.value)}
                    onBlur={() => setIsSearchOpen(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setTableSearch('');
                        setIsSearchOpen(false);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="dt-icon-btn"
                    title="Filter tables"
                    aria-label="Filter tables"
                    disabled={isBusy || discoveredTables.length === 0}
                    onClick={() => setIsSearchOpen(true)}
                  >
                    <Search size={16} strokeWidth={2.25} />
                  </button>
                )}
                <button
                  type="button"
                  className="wiz-btn"
                  disabled={isBusy || discoveredTables.length === 0}
                  onClick={() => setSelection([...discoveredTables])}
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="wiz-btn"
                  disabled={isBusy || effectiveTables.length === 0}
                  onClick={() => setSelection([])}
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="dt-mapping-list dt-mapping-list-tall">
              {filteredTables.length === 0 ? (
                <div className="wiz-hint" style={{ padding: 8 }}>
                  {discoveredTables.length === 0
                    ? 'No tables found. Type table names under Advanced Options.'
                    : 'No table matches the filter.'}
                </div>
              ) : (
                filteredTables.map((tbl) => (
                  <label key={tbl} className="dt-mapping-row">
                    <input
                      type="checkbox"
                      checked={effectiveTables.includes(tbl)}
                      disabled={isBusy}
                      onChange={() => handleToggleTable(tbl)}
                    />
                    <span>{tbl}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="dt-route-card">
            <div className="wiz-field">
              <label htmlFor="exp-wiz-format-select">Format</label>
              <select
                id="exp-wiz-format-select"
                className="wiz-select"
                data-testid="exp-wiz-format-select"
                value={format}
                disabled={isBusy}
                onChange={(e) => setFormat(e.target.value as WizardExportFormat)}
              >
                {EXPORT_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            <label
              className="wiz-checkbox-row"
              style={effectiveTables.length > 1 ? undefined : { display: 'none' }}
            >
              <input
                type="checkbox"
                data-testid="exp-wiz-combine-checkbox"
                checked={combineIntoSingleFile}
                disabled={isBusy}
                onChange={(e) => setCombineIntoSingleFile(e.target.checked)}
              />
              Put all tables in one file{format === 'xlsx' || format === 'xls' ? ' (one sheet per table)' : ''}
            </label>

            <div className="wiz-field" style={savesToFile ? undefined : { display: 'none' }}>
              <label htmlFor="exp-wiz-filepath-input">Save As File</label>
              <div className="wiz-input-row">
                <input
                  id="exp-wiz-filepath-input"
                  type="text"
                  className="wiz-input"
                  data-testid="exp-wiz-filepath-input"
                  placeholder={`Choose when you start, e.g. ${effectiveTables[0] || 'export'}.${format}`}
                  value={filePath}
                  disabled={isBusy}
                  onChange={(e) => setFilePath(e.target.value)}
                />
                <button
                  type="button"
                  className="wiz-btn"
                  onClick={() => void handleBrowseSaveFile()}
                  disabled={isBusy}
                  data-testid="exp-wiz-browse-file-btn"
                >
                  <FolderOpen size={14} /> Browse
                </button>
              </div>
            </div>

            <div className="wiz-field" style={savesToFile ? { display: 'none' } : undefined}>
              <label htmlFor="exp-wiz-outputdir-input">Save Into Folder (one file per table)</label>
              <div className="wiz-input-row">
                <input
                  id="exp-wiz-outputdir-input"
                  type="text"
                  className="wiz-input"
                  data-testid="exp-wiz-outputdir-input"
                  placeholder="Choose when you start"
                  value={outputDir}
                  disabled={isBusy}
                  onChange={(e) => setOutputDir(e.target.value)}
                />
                <button
                  type="button"
                  className="wiz-btn"
                  onClick={() => void handleBrowseDir()}
                  disabled={isBusy}
                  data-testid="exp-wiz-browse-dir-btn"
                >
                  <FolderOpen size={14} /> Browse
                </button>
              </div>
              {effectiveTables.length > 1 && (
                <span className="wiz-hint">
                  Files: {effectiveTables.slice(0, 3).map((t) => `${t}.${format}`).join(', ')}
                  {effectiveTables.length > 3 ? `, +${effectiveTables.length - 3} more` : ''}
                </span>
              )}
            </div>

            <label className="wiz-checkbox-row">
              <input
                type="checkbox"
                data-testid="exp-wiz-headers-checkbox"
                checked={includeHeaders}
                disabled={isBusy}
                onChange={(e) => setIncludeHeaders(e.target.checked)}
              />
              Include column names as the first row
            </label>
          </div>
        </div>

        <details className="dt-advanced" data-testid="exp-wiz-advanced">
          <summary>Advanced Options</summary>
          <div className="wiz-form-grid" style={{ marginTop: 8 }}>
            <div className="wiz-two-col">
              <div className="wiz-field">
                <label htmlFor="exp-wiz-timestamp-select">Add Date to File Name</label>
                <select
                  id="exp-wiz-timestamp-select"
                  className="wiz-select"
                  data-testid="exp-wiz-timestamp-select"
                  value={timestampFormat}
                  disabled={isBusy}
                  onChange={(e) => setTimestampFormat(e.target.value as TimestampFormat)}
                >
                  {TIMESTAMP_FORMATS.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf === 'NONE' ? 'No' : tf}
                    </option>
                  ))}
                </select>
              </div>

              <label className="wiz-checkbox-row">
                <input
                  type="checkbox"
                  data-testid="exp-wiz-blankzero-checkbox"
                  checked={blankIfZero}
                  disabled={isBusy}
                  onChange={(e) => setBlankIfZero(e.target.checked)}
                />
                Write 0 as an empty cell
              </label>
            </div>

            <div className="wiz-two-col">
              <div className="wiz-field" style={format === 'json' ? undefined : { display: 'none' }}>
                <label htmlFor="exp-wiz-json-style">JSON Style</label>
                <select
                  id="exp-wiz-json-style"
                  className="wiz-select"
                  data-testid="exp-wiz-json-style"
                  value={jsonStyle}
                  disabled={isBusy}
                  onChange={(e) => setJsonStyle(e.target.value as 'array' | 'records')}
                >
                  <option value="array">Array ([...])</option>
                  <option value="records">Records ({'{ RECORDS: [...] }'})</option>
                </select>
              </div>

              <div className="wiz-field" style={format === 'xml' ? undefined : { display: 'none' }}>
                <label htmlFor="exp-wiz-xml-style">XML Style</label>
                <select
                  id="exp-wiz-xml-style"
                  className="wiz-select"
                  data-testid="exp-wiz-xml-style"
                  value={xmlStyle}
                  disabled={isBusy}
                  onChange={(e) => setXmlStyle(e.target.value as 'attributes' | 'tags')}
                >
                  <option value="tags">Child Elements (&lt;RECORD&gt;&lt;col&gt;...)</option>
                  <option value="attributes">Attributes (&lt;RECORD col="..."/&gt;)</option>
                </select>
              </div>
            </div>

            {effectiveTables.some((t) => tableColumnsMap[t]?.length) && (
              <div className="wiz-field">
                <span>Columns to export</span>
                <div className="dt-mapping-box" style={{ maxHeight: 200, overflowY: 'auto' }}>
                  {effectiveTables.map((tbl) => {
                    const cols = tableColumnsMap[tbl];
                    if (!cols || cols.length === 0) return null;
                    const selectedCols = selectedColsMap[tbl] || cols;
                    return (
                      <div key={tbl} style={{ marginBottom: 10 }}>
                        <div className="dt-mapping-header" style={{ marginBottom: 6 }}>
                          <span>
                            {tbl} ({selectedCols.length}/{cols.length} columns)
                          </span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="button"
                              className="wiz-btn wiz-btn-sm"
                              disabled={isBusy}
                              onClick={() => setSelectedColsMap((prev) => ({ ...prev, [tbl]: [...cols] }))}
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              className="wiz-btn wiz-btn-sm"
                              disabled={isBusy}
                              onClick={() => setSelectedColsMap((prev) => ({ ...prev, [tbl]: [] }))}
                            >
                              Clear
                            </button>
                          </div>
                        </div>
                        <div
                          data-testid={`exp-wiz-cols-grid-${tbl}`}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                            gap: '6px 12px',
                          }}
                        >
                          {cols.map((col) => (
                            <label
                              key={col}
                              className="wiz-checkbox-row"
                              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                              title={col}
                            >
                              <input
                                type="checkbox"
                                checked={selectedCols.includes(col)}
                                disabled={isBusy}
                                onChange={() => handleToggleColumn(tbl, col)}
                              />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{col}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="wiz-two-col">
              <div className="wiz-field">
                <label htmlFor="exp-wiz-tables-input">Table Names (comma-separated)</label>
                <input
                  id="exp-wiz-tables-input"
                  type="text"
                  className="wiz-input"
                  data-testid="exp-wiz-tables-input"
                  placeholder="e.g. users, orders"
                  value={tablesInput}
                  disabled={isBusy}
                  onChange={(e) => handleTablesInputChange(e.target.value)}
                />
              </div>
              <div className="wiz-field">
                <label htmlFor="exp-wiz-columns-input">Same Columns For Every Table (comma-separated)</label>
                <input
                  id="exp-wiz-columns-input"
                  type="text"
                  className="wiz-input"
                  data-testid="exp-wiz-columns-input"
                  placeholder="Leave empty to use the columns ticked above"
                  value={columnsInput}
                  disabled={isBusy}
                  onChange={(e) => setColumnsInput(e.target.value)}
                />
              </div>
            </div>
          </div>
        </details>
      </div>

      {/* Progress & Result */}
      <div className="wiz-step-panel wiz-form-grid" data-active={view === 'progress'}>
        {isBusy && (
          <div className="wiz-review-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span>{progressMessage || `Exporting ${effectiveTables.length} table(s)...`}</span>
              <strong data-testid="exp-wiz-progress-percent">{progressPercent}%</strong>
            </div>
            <div style={{ width: '100%', height: 8, background: 'rgba(255,255,255,0.12)', borderRadius: 4, overflow: 'hidden', marginTop: 8 }}>
              <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--fluent-accent-primary, #0078d4)', transition: 'width 0.15s ease' }} />
            </div>
          </div>
        )}

        {result && (
          <div
            className={`wiz-result-banner ${result.success ? 'success' : 'error'}`}
            data-testid="exp-wiz-result-banner"
          >
            {result.success
              ? `Exported ${result.totalRowsExported} row(s) across ${result.tablesExported} table(s) -> ${result.filesCreated.join(', ')} (${result.elapsedMs} ms)`
              : result.cancelled
                ? result.tablesExported > 0
                  ? `Export cancelled: ${result.tablesExported} table(s), ${result.totalRowsExported} row(s) were written before it stopped.`
                  : 'Export cancelled.'
                : `Export failed: ${result.error || result.errors.join('; ')}`}
            {Boolean(result.truncatedCells) && (
              <div data-testid="exp-wiz-truncated-cells">
                {result.truncatedCells!.toLocaleString()} cell(s) were truncated to 32,767 characters (Excel
                limit)
              </div>
            )}
          </div>
        )}
      </div>
    </DialogShell>
  );
};
