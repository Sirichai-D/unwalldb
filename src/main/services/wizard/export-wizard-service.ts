/**
 * Export Wizard Service (Phase 5 - Zero-Dependency 7-Format Multi-Table Export)
 * Supports CSV, TXT (delimited & fixed-width), XLSX (multi-sheet), XLS (multi-sheet),
 * JSON (array & RECORDS), XML (attributes & tags), HTML, and SQL INSERTs.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { DatabaseDialect } from '@shared/types/connection';
import type {
  ExportWizardOptions,
  ExportWizardResult,
  ExportTableConfig,
  TimestampFormat,
  WizardExportFormat,
} from '@shared/types/import-export-wizard';
import type { JobControlAction, JobControlResult } from '@shared/types/dump-transfer';
import { CancellableJob } from './cancellable-job';
import { ConnectionManager } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';
import { rotateLog } from '../logger/log-file';
import {
  UTF8_BOM,
  escapeCsvField,
  jsonSafeReplacer,
  binaryToHex,
  quoteIdentifier,
  quoteTableName,
  formatSqlValue,
  escapeXml,
  getColumnLetter,
  sanitizeSheetName,
  createZipArchive,
} from '../export/result-exporter';
import { EXCEL_MAX_CELL_CHARS, truncateExcelCells } from '../../../shared/excel-cells';
import { buildFilterWhere } from '../table/filter-sql';

/**
 * WHERE / ORDER BY for a table exported with a grid filter. Empty strings when there is none.
 */
function buildRowScopeSql(
  tbl: ExportTableConfig,
  dialect: DatabaseDialect
): { whereSql: string; orderSql: string; params: any[] } {
  const hasFilters = Array.isArray(tbl.filters) && tbl.filters.some((f) => f.enabled !== false);
  const hasOrder = Array.isArray(tbl.orderBy) && tbl.orderBy.length > 0;
  if ((hasFilters || hasOrder) && dialect === 'mongodb') {
    throw new Error('Exporting filtered rows is not supported for MongoDB. Export the entire collection instead.');
  }
  const { clauses, params } = buildFilterWhere(dialect, tbl.filters);
  const whereSql = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
  const orderSql = hasOrder
    ? ` ORDER BY ${tbl
        .orderBy!.map((o) => `${quoteIdentifier(o.column, dialect)} ${o.direction === 'DESC' ? 'DESC' : 'ASC'}`)
        .join(', ')}`
    : '';
  return { whereSql, orderSql, params };
}

interface ResolvedTableDataset {
  tableName: string;
  columns: string[];
  rows: Record<string, any>[];
}

/**
 * Formats a Date into the requested TimestampFormat token.
 */
export function formatTimestampToken(
  timestampFormat?: TimestampFormat,
  now: Date = new Date()
): string {
  if (!timestampFormat || timestampFormat === 'NONE') {
    return '';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = String(now.getFullYear());
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const nn = pad(now.getMinutes());
  const ss = pad(now.getSeconds());

  switch (timestampFormat) {
    case 'YYYYMMDD':
      return `${yyyy}${mm}${dd}`;
    case 'YYYYMMDDHHNNSS':
      return `${yyyy}${mm}${dd}${hh}${nn}${ss}`;
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`;
    case 'YYYY-MM-DD-HHNNSS':
      return `${yyyy}-${mm}-${dd}-${hh}${nn}${ss}`;
    default:
      return '';
  }
}

/**
 * Appends a timestamp token before the file extension when timestampFormat is set.
 */
export function applyTimestampToFilename(
  filePath: string,
  timestampFormat?: TimestampFormat,
  now: Date = new Date()
): string {
  const token = formatTimestampToken(timestampFormat, now);
  if (!token) return filePath;
  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}_${token}${parsed.ext}`);
}

/**
 * Sanitizes a table name into a safe file basename.
 */
function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'export';
}

/**
 * Sanitizes an XML tag/attribute name.
 */
function sanitizeXmlName(name: string): string {
  let clean = name.replace(/[^a-zA-Z0-9_.-]/g, '_');
  if (!clean || !/^[a-zA-Z_]/.test(clean)) {
    clean = `_${clean}`;
  }
  return clean;
}

/**
 * Escapes HTML special characters.
 */
function escapeHtml(val: any): string {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formats a cell value as a plain string for TXT/XML/HTML output.
 */
function formatScalarText(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Date) return isNaN(val.getTime()) ? '' : val.toISOString();
  if (typeof val === 'object') return binaryToHex(val) ?? JSON.stringify(val, jsonSafeReplacer);
  return String(val);
}

/**
 * Formats a export.log timestamp: [YYYY-MM-DD HH:MM:SS]
 */
function formatLogTimestamp(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

export class ExportWizardService {
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;

  constructor(connectionManager?: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager || ConnectionManager.getInstance();
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  private readonly jobs = new Set<CancellableJob>();

  /** Cancel only: a paused job would keep its transaction and locks */
  public controlJob(jobId: string, action: JobControlAction): JobControlResult {
    if (jobId !== 'export' || action !== 'cancel' || this.jobs.size === 0) return { jobId, action, applied: false };
    for (const job of this.jobs) job.cancel();
    return { jobId, action, applied: true, status: 'cancelled' };
  }

  public async exportData(
    options: ExportWizardOptions,
    parentWindow?: BrowserWindow | null,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<ExportWizardResult> {
    let lastPercent: number | undefined;
    const track =
      onProgress &&
      ((progress: Parameters<NonNullable<typeof onProgress>>[0]) => {
        lastPercent = progress.percent;
        onProgress(progress);
      });
    let result: ExportWizardResult | undefined;
    const job = new CancellableJob();
    const connection: { close?: () => Promise<void> } = {};
    this.jobs.add(job);
    try {
      result = await this.runExport(options, job, connection, parentWindow, track);
      return result;
    } finally {
      this.jobs.delete(job);
      await connection.close?.().catch(() => {});
      // The status bar only clears a job at 100%, so finish there on success and on failure
      if (lastPercent !== undefined && lastPercent < 100) {
        onProgress?.({
          percent: 100,
          processed: result?.totalRowsExported ?? 0,
          message: result?.success ? 'Export complete' : result?.cancelled ? 'Export cancelled' : 'Export failed',
        });
      }
    }
  }

  private async runExport(
    options: ExportWizardOptions,
    job: CancellableJob,
    connection: { close?: () => Promise<void> },
    parentWindow?: BrowserWindow | null,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<ExportWizardResult> {
    const start = performance.now();
    const filesCreated: string[] = [];
    const errors: string[] = [];
    let totalRowsExported = 0;
    let tablesExported = 0;

    if (!options.tables || options.tables.length === 0) {
      return {
        success: false,
        filesCreated: [],
        totalRowsExported: 0,
        tablesExported: 0,
        errors: ['No tables selected for export'],
        elapsedMs: 0,
        error: 'No tables selected for export',
      };
    }

    let session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    const needsSession = options.tables.some((t) => !Array.isArray(t.rows));
    if (needsSession && !session) {
      return {
        success: false,
        filesCreated: [],
        totalRowsExported: 0,
        tablesExported: 0,
        errors: [`Session not found: ${options.sessionId}`],
        elapsedMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    const dialect: DatabaseDialect =
      options.dialect || session?.profile.dialect || 'sqlite';
    const sessionName = session?.profile.name || options.sessionId;

    // 1. Resolve target paths (headless or Electron dialog)
    let singleFilePath: string | undefined;
    let outputDir: string | undefined;

    if (options.combineIntoSingleFile) {
      singleFilePath = options.filePath;
      if (!singleFilePath && options.outputDir) {
        singleFilePath = path.join(options.outputDir, `export.${options.format}`);
      }
      if (!singleFilePath) {
        const { dialog, BrowserWindow: ElectronBrowserWindow } = await import('electron');
        const win = parentWindow ?? ElectronBrowserWindow.getAllWindows()[0];
        const dialogOpts: Electron.SaveDialogOptions = {
          title: 'Export Data',
          defaultPath: `export.${options.format}`,
          filters: this.getFormatFilters(options.format),
        };
        const res = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (res.canceled || !res.filePath) {
          return {
            success: false,
            filesCreated: [],
            totalRowsExported: 0,
            tablesExported: 0,
            errors: [],
            elapsedMs: Math.max(1, Math.round(performance.now() - start)),
            cancelled: true,
          };
        }
        singleFilePath = res.filePath;
      }
      singleFilePath = applyTimestampToFilename(singleFilePath, options.timestampFormat);
    } else {
      outputDir =
        options.outputDir || (options.filePath ? path.dirname(options.filePath) : undefined);

      if (!outputDir && options.tables.length === 1 && options.filePath) {
        singleFilePath = applyTimestampToFilename(options.filePath, options.timestampFormat);
      } else if (!outputDir) {
        const { dialog, BrowserWindow: ElectronBrowserWindow } = await import('electron');
        const win = parentWindow ?? ElectronBrowserWindow.getAllWindows()[0];
        if (options.tables.length === 1) {
          const tblName = sanitizeFileName(options.tables[0].tableName);
          const dialogOpts: Electron.SaveDialogOptions = {
            title: 'Export Table',
            defaultPath: `${tblName}.${options.format}`,
            filters: this.getFormatFilters(options.format),
          };
          const res = win
            ? await dialog.showSaveDialog(win, dialogOpts)
            : await dialog.showSaveDialog(dialogOpts);
          if (res.canceled || !res.filePath) {
            return {
              success: false,
              filesCreated: [],
              totalRowsExported: 0,
              tablesExported: 0,
              errors: [],
              elapsedMs: Math.max(1, Math.round(performance.now() - start)),
              cancelled: true,
            };
          }
          singleFilePath = applyTimestampToFilename(res.filePath, options.timestampFormat);
        } else {
          const dialogOpts: Electron.OpenDialogOptions = {
            title: 'Select Export Output Directory',
            properties: ['openDirectory', 'createDirectory'],
          };
          const res = win
            ? await dialog.showOpenDialog(win, dialogOpts)
            : await dialog.showOpenDialog(dialogOpts);
          if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
            return {
              success: false,
              filesCreated: [],
              totalRowsExported: 0,
              tablesExported: 0,
              errors: [],
              elapsedMs: Math.max(1, Math.round(performance.now() - start)),
              cancelled: true,
            };
          }
          outputDir = res.filePaths[0];
        }
      }
    }

    // A connection of its own, so that Cancel cannot stop a tab's statement
    if (needsSession && dialect !== 'mongodb' && this.connectionManager.openJobSession) {
      const own = await this.connectionManager.openJobSession(options.sessionId, options.database);
      session = own.session;
      connection.close = own.close;
    }

    /** What was written before the cancel; the table being written left no file */
    const stopped = (): ExportWizardResult => {
      this.appendExportLog(options.customLogPath, `[${formatLogTimestamp()}] [INFO] Export cancelled by user`);
      this.historyLogger
        .logError(sessionName, dialect, Math.round(performance.now() - start), `EXPORT WIZARD (${options.format.toUpperCase()})`, 'Cancelled by user')
        ?.catch(() => {});
      return {
        success: false,
        cancelled: true,
        filesCreated,
        totalRowsExported,
        tablesExported,
        errors,
        elapsedMs: Math.max(1, Math.round(performance.now() - start)),
      };
    };

    // 2. Determine if we can stream DB-backed per-table exports directly to disk
    const canStreamPerTable =
      !options.combineIntoSingleFile &&
      dialect !== 'mongodb' &&
      (options.format === 'csv' ||
        (options.format === 'txt' && !options.fixedWidth) ||
        options.format === 'json' ||
        options.format === 'sql') &&
      options.tables.every((t) => !Array.isArray(t.rows));

    if (canStreamPerTable) {
      const chunkSize = Math.max(1, options.chunkSize || 1000);
      const streamedTableNames: string[] = [];

      const totalTables = options.tables.length;
      for (let tIdx = 0; tIdx < totalTables; tIdx++) {
        const tbl = options.tables[tIdx];
        const baseName = sanitizeFileName(tbl.tableName);
        let targetPath =
          options.tables.length === 1 && singleFilePath
            ? singleFilePath
            : options.tables.length === 1 && options.filePath
              ? applyTimestampToFilename(options.filePath, options.timestampFormat)
              : applyTimestampToFilename(
                  path.join(outputDir!, `${baseName}.${options.format}`),
                  options.timestampFormat
                );

        try {
          const exportedRows = await this.streamTableToFile(
            tbl,
            session,
            dialect,
            options,
            targetPath,
            chunkSize,
            job,
            onProgress &&
              ((tableRows, tableTotal) => {
                const fraction = tableTotal > 0 ? Math.min(1, tableRows / tableTotal) : 0;
                onProgress({
                  percent: Math.min(99, Math.round(((tIdx + fraction) / totalTables) * 100)),
                  processed: totalRowsExported + tableRows,
                  message: `Exporting ${tbl.tableName} (${tableRows.toLocaleString()} rows)...`,
                });
              })
          );
          filesCreated.push(targetPath);
          totalRowsExported += exportedRows;
          tablesExported += 1;
          streamedTableNames.push(tbl.tableName);
          onProgress?.({
            percent: Math.round(((tIdx + 1) / totalTables) * 100),
            processed: totalRowsExported,
            message: `Exported ${tbl.tableName} (${exportedRows.toLocaleString()} rows)`,
          });

          this.appendExportLog(
            options.customLogPath,
            `[${formatLogTimestamp()}] [INFO] Exported [${tbl.tableName}] to ${targetPath}`
          );
        } catch (err: any) {
          if (job.cancelled) return stopped();
          const msg = `Table '${tbl.tableName}': ${err?.message || String(err)}`;
          errors.push(msg);
          this.appendExportLog(
            options.customLogPath,
            `[${formatLogTimestamp()}] [Err] Export table [${tbl.tableName}] Failed - ${msg}`
          );
          if (!options.continueOnError) {
            return {
              success: false,
              filesCreated,
              totalRowsExported,
              tablesExported,
              errors,
              elapsedMs: Math.max(1, Math.round(performance.now() - start)),
              error: msg,
            };
          }
        }
      }

      if (tablesExported === 0) {
        return {
          success: false,
          filesCreated: [],
          totalRowsExported: 0,
          tablesExported: 0,
          errors,
          elapsedMs: Math.max(1, Math.round(performance.now() - start)),
          error: errors[0] || 'No table datasets could be exported',
        };
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      if (session) {
        await this.historyLogger
          .logSuccess(
            sessionName,
            dialect,
            elapsedMs,
            `EXPORT WIZARD (${options.format.toUpperCase()}): ${streamedTableNames.join(', ')}`
          )
          .catch(() => {});
      }

      return {
        success: errors.length === 0 || Boolean(options.continueOnError),
        filesCreated,
        totalRowsExported,
        tablesExported,
        errors,
        elapsedMs,
      };
    }

    // 3. Fetch and transform datasets for each table (in-memory path for XLSX/XLS/XML/HTML/combined/MongoDB)
    const datasets: ResolvedTableDataset[] = [];
    const isExcel = options.format === 'xlsx' || options.format === 'xls';
    let truncatedCells = 0;
    const totalTables = options.tables.length;
    for (let tIdx = 0; tIdx < totalTables; tIdx++) {
      const tbl = options.tables[tIdx];
      try {
        await job.checkpoint();
        let ds = await this.fetchAndProjectTable(tbl, session, dialect, options, job);
        if (isExcel) {
          // Binary cells become hex text first, so the length limit applies to what is written
          const hexRows = ds.rows.map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, v]) => [key, binaryToHex(v) ?? v]))
          );
          const cut = truncateExcelCells(hexRows, ds.columns, jsonSafeReplacer);
          ds = { ...ds, rows: cut.rows };
          if (cut.truncatedCells > 0) {
            truncatedCells += cut.truncatedCells;
            this.appendExportLog(
              options.customLogPath,
              `[${formatLogTimestamp()}] [INFO] Export table [${ds.tableName}] ${cut.truncatedCells} cell(s) over ${EXCEL_MAX_CELL_CHARS} characters were truncated`
            );
          }
        }
        datasets.push(ds);
        onProgress?.({
          percent: Math.min(90, Math.round(((tIdx + 1) / totalTables) * 80)),
          processed: tIdx + 1,
          total: totalTables,
          message: `Fetched ${tbl.tableName} (${ds.rows.length} rows)`,
        });
      } catch (err: any) {
        if (job.cancelled) return stopped();
        const msg = `Table '${tbl.tableName}': ${err?.message || String(err)}`;
        errors.push(msg);
        if (!options.continueOnError) {
          this.appendExportLog(
            options.customLogPath,
            `[${formatLogTimestamp()}] [Err] Export table [${tbl.tableName}] Failed - ${msg}`
          );
          return {
            success: false,
            filesCreated,
            totalRowsExported,
            tablesExported,
            errors,
            elapsedMs: Math.max(1, Math.round(performance.now() - start)),
            error: msg,
          };
        }
      }
    }

    if (datasets.length === 0) {
      return {
        success: false,
        filesCreated: [],
        totalRowsExported: 0,
        tablesExported: 0,
        errors,
        elapsedMs: Math.max(1, Math.round(performance.now() - start)),
        error: errors[0] || 'No table datasets could be exported',
      };
    }

    // 3. Render & Write Files
    try {
      await job.checkpoint(true);
      if (options.combineIntoSingleFile || singleFilePath) {
        const targetPath = singleFilePath!;
        const content = this.renderCombined(datasets, dialect, options);
        await this.writeOutputFile(targetPath, content, Boolean(options.appendMode));
        filesCreated.push(targetPath);
        totalRowsExported = datasets.reduce((acc, d) => acc + d.rows.length, 0);
        tablesExported = datasets.length;

        const tableList = datasets.map((d) => d.tableName).join(', ');
        this.appendExportLog(
          options.customLogPath,
          `[${formatLogTimestamp()}] [INFO] Exported [${tableList}] to ${targetPath}`
        );
      } else {
        const dir = outputDir!;
        if (dir && dir !== '.' && !fs.existsSync(dir)) {
          await fs.promises.mkdir(dir, { recursive: true });
        }

        for (let i = 0; i < datasets.length; i++) {
          await job.checkpoint();
          const ds = datasets[i];
          const baseName = sanitizeFileName(ds.tableName);
          let targetPath =
            options.tables.length === 1 && options.filePath
              ? options.filePath
              : path.join(dir, `${baseName}.${options.format}`);
          targetPath = applyTimestampToFilename(targetPath, options.timestampFormat);

          const content = this.renderCombined([ds], dialect, options);
          await this.writeOutputFile(targetPath, content, Boolean(options.appendMode));
          filesCreated.push(targetPath);
          totalRowsExported += ds.rows.length;
          tablesExported += 1;

          this.appendExportLog(
            options.customLogPath,
            `[${formatLogTimestamp()}] [INFO] Exported [${ds.tableName}] to ${targetPath}`
          );
        }
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      if (session) {
        await this.historyLogger
          .logSuccess(
            sessionName,
            dialect,
            elapsedMs,
            `EXPORT WIZARD (${options.format.toUpperCase()}): ${datasets.map((d) => d.tableName).join(', ')}`
          )
          .catch(() => {});
      }

      return {
        success: errors.length === 0 || Boolean(options.continueOnError),
        filesCreated,
        totalRowsExported,
        tablesExported,
        errors,
        elapsedMs,
        truncatedCells: truncatedCells || undefined,
      };
    } catch (err: any) {
      if (job.cancelled) return stopped();
      const msg = err?.message || String(err);
      errors.push(msg);

      return {
        success: false,
        filesCreated,
        totalRowsExported,
        tablesExported,
        errors,
        elapsedMs: Math.max(1, Math.round(performance.now() - start)),
        error: msg,
      };
    }
  }

  // ==========================================================================
  // Streaming Per-Table Export (CSV, Delimited TXT, JSON, SQL)
  // ==========================================================================

  private async streamTableToFile(
    tbl: ExportTableConfig,
    session: any,
    dialect: DatabaseDialect,
    options: ExportWizardOptions,
    targetPath: string,
    chunkSize: number,
    job: CancellableJob,
    onChunk?: (tableRows: number, tableTotal: number) => void
  ): Promise<number> {
    const tableDir = path.dirname(targetPath);
    if (tableDir && !fs.existsSync(tableDir)) {
      await fs.promises.mkdir(tableDir, { recursive: true });
    }
    const flag = options.appendMode && fs.existsSync(targetPath) ? 'a' : 'w';
    // A new file is written beside its name, so that the old one survives a cancel or a failure
    const writePath = flag === 'w' ? `${targetPath}.part` : targetPath;
    const oldSize = flag === 'a' ? (await fs.promises.stat(targetPath)).size : 0;
    // a target that cannot be written (open in Excel) fails before the rows are read, not after
    if (flag === 'w' && fs.existsSync(targetPath)) await (await fs.promises.open(targetPath, 'r+')).close();
    const fileHandle = await fs.promises.open(writePath, flag);
    let failed = false;

    const qualified =
      options.database && !tbl.tableName.includes('.') && dialect === 'mysql'
        ? `${quoteIdentifier(options.database, dialect)}.${quoteIdentifier(tbl.tableName, dialect)}`
        : quoteTableName(tbl.tableName, dialect);
    const selectCols =
      tbl.selectedColumns && tbl.selectedColumns.length > 0
        ? tbl.selectedColumns.map((c) => quoteIdentifier(c, dialect)).join(', ')
        : '*';
    const scope = buildRowScopeSql(tbl, dialect);

    let columns: string[] = tbl.selectedColumns && tbl.selectedColumns.length > 0
      ? [...tbl.selectedColumns]
      : [];
    let totalRows = 0;
    let chunkIndex = 0;
    let headerWritten = false;
    let jsonRowWritten = false;

    const includeHeaders = options.includeHeaders !== false;
    const csvDelimiter = options.delimiter || ',';
    const txtDelimiter = options.delimiter ?? '\t';
    const sqlDialect = dialect === 'mongodb' ? 'sqlite' : dialect;

    const projectRow = (row: Record<string, any>, cols: string[]): Record<string, any> => {
      const out: Record<string, any> = {};
      for (const col of cols) {
        let val = row?.[col];
        if (options.blankIfZero && (val === 0 || val === 0n)) {
          val = '';
        }
        out[col] = val;
      }
      return out;
    };

    try {
      let tableTotal = 0;
      if (onChunk) {
        const countRes = await job.query(
          session.adapter,
          `SELECT COUNT(*) AS total FROM ${qualified}${scope.whereSql};`,
          scope.params
        );
        tableTotal = Number(countRes.rows?.[0]?.total ?? 0);
      }

      const writeChunk = async (rawRows: Record<string, any>[]) => {
        await job.checkpoint();

        if (columns.length === 0 && rawRows.length > 0) {
          const colSet = new Set<string>();
          for (const r of rawRows) {
            if (r && typeof r === 'object') {
              for (const k of Object.keys(r)) colSet.add(k);
            }
          }
          columns = Array.from(colSet);
        }

        const projectedRows = rawRows.map((r) => projectRow(r, columns));

        if (options.format === 'csv') {
          let chunkText = '';
          if (chunkIndex === 0) {
            chunkText += UTF8_BOM;
            if (includeHeaders && columns.length > 0) {
              chunkText +=
                columns.map((c) => this.escapeDelimited(c, csvDelimiter)).join(csvDelimiter) + '\r\n';
              headerWritten = true;
            }
          }
          if (projectedRows.length > 0) {
            const lines = projectedRows.map((row) =>
              columns.map((c) => this.escapeDelimited(row[c], csvDelimiter)).join(csvDelimiter)
            );
            chunkText += lines.join('\r\n') + '\r\n';
          } else if (chunkIndex === 0 && !headerWritten) {
            chunkText += '\r\n';
          }
          if (chunkText.length > 0) {
            await fileHandle.write(chunkText, null, 'utf8');
          }
        } else if (options.format === 'txt') {
          let chunkText = '';
          if (chunkIndex === 0 && includeHeaders && columns.length > 0) {
            chunkText += columns.join(txtDelimiter) + '\r\n';
            headerWritten = true;
          }
          if (projectedRows.length > 0) {
            const lines = projectedRows.map((row) =>
              columns.map((col) => formatScalarText(row[col])).join(txtDelimiter)
            );
            chunkText += lines.join('\r\n') + '\r\n';
          } else if (chunkIndex === 0 && !headerWritten) {
            chunkText += '\r\n';
          }
          if (chunkText.length > 0) {
            await fileHandle.write(chunkText, null, 'utf8');
          }
        } else if (options.format === 'json') {
          if (chunkIndex === 0) {
            const prefix = options.jsonStyle === 'records' ? '{\n  "RECORDS": [' : '[';
            await fileHandle.write(prefix, null, 'utf8');
          }
          if (projectedRows.length > 0) {
            const indent = options.jsonStyle === 'records' ? '    ' : '  ';
            let jsonChunk = '';
            for (const row of projectedRows) {
              const serialized = JSON.stringify(row, jsonSafeReplacer, 2)
                .split('\n')
                .map((line) => `${indent}${line}`)
                .join('\n');
              jsonChunk += (jsonRowWritten ? ',\n' : '\n') + serialized;
              jsonRowWritten = true;
            }
            await fileHandle.write(jsonChunk, null, 'utf8');
          }
        } else if (options.format === 'sql') {
          if (projectedRows.length > 0 && columns.length > 0) {
            const quotedTable = quoteTableName(tbl.tableName, sqlDialect);
            const quotedCols = columns.map((c) => quoteIdentifier(c, sqlDialect)).join(', ');
            const batchSize = 500;
            const statements: string[] = [];
            for (let i = 0; i < projectedRows.length; i += batchSize) {
              const sub = projectedRows.slice(i, i + batchSize);
              const valueTuples = sub.map((row) => {
                const vals = columns.map((col) => formatSqlValue(row[col], sqlDialect));
                return `  (${vals.join(', ')})`;
              });
              statements.push(
                `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n${valueTuples.join(',\n')};`
              );
            }
            const prefix = chunkIndex > 0 ? '\n\n' : '';
            await fileHandle.write(prefix + statements.join('\n\n'), null, 'utf8');
          } else if (chunkIndex === 0) {
            await fileHandle.write(`-- Table ${tbl.tableName}: 0 rows`, null, 'utf8');
          }
        }

        totalRows += projectedRows.length;
        onChunk?.(totalRows, tableTotal);
        chunkIndex++;
      };

      const select = `SELECT ${selectCols} FROM ${qualified}${scope.whereSql}${scope.orderSql}`;
      // one statement read through a cursor: no paging, so no row is skipped or repeated
      await job.run(session.adapter, (queryId) =>
        session.adapter.streamQuery(select, writeChunk, { batchSize: chunkSize, queryId, params: scope.params })
      );

      if (options.format === 'json') {
        const suffix =
          options.jsonStyle === 'records'
            ? jsonRowWritten
              ? '\n  ]\n}'
              : ']\n}'
            : jsonRowWritten
              ? '\n]'
              : ']';
        await fileHandle.write(suffix, null, 'utf8');
      } else if (options.format === 'sql') {
        await fileHandle.write('\n', null, 'utf8');
      }
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      // A failed export must not leave a half-written file, or half an append, behind
      await fileHandle.close();
      // by name: Windows does not truncate through a handle opened for appending
      if (failed && flag === 'a') await fs.promises.truncate(targetPath, oldSize).catch(() => {});
      if (failed && flag === 'w') await fs.promises.rm(writePath, { force: true });
    }
    if (flag === 'w') await this.moveIntoPlace(writePath, targetPath);

    return totalRows;
  }

  // ==========================================================================
  // Dataset Fetching, Column Projection & Blank-If-Zero
  // ==========================================================================

  private async fetchAndProjectTable(
    tbl: ExportTableConfig,
    session: any,
    dialect: DatabaseDialect,
    options: ExportWizardOptions,
    job: CancellableJob
  ): Promise<ResolvedTableDataset> {
    let rawRows: Record<string, any>[];

    if (Array.isArray(tbl.rows)) {
      rawRows = tbl.rows;
    } else if (dialect === 'mongodb') {
      buildRowScopeSql(tbl, dialect); // rejects a grid filter: it cannot be applied to a collection
      // the whole cursor: query() alone answers with the first 101 documents
      const res: any = await job.run(session.adapter, (queryId) =>
        session.adapter.queryDocuments(JSON.stringify({ find: tbl.tableName }), 0, queryId)
      );
      rawRows = res.rows?.[0]?.cursor?.firstBatch ?? [];
    } else {
      const qualified =
        options.database && !tbl.tableName.includes('.') && dialect === 'mysql'
          ? `${quoteIdentifier(options.database, dialect)}.${quoteIdentifier(tbl.tableName, dialect)}`
          : quoteTableName(tbl.tableName, dialect);
      const scope = buildRowScopeSql(tbl, dialect);
      const res = await job.query(
        session.adapter,
        `SELECT * FROM ${qualified}${scope.whereSql}${scope.orderSql};`,
        scope.params
      );
      rawRows = res.rows || [];
    }

    let columns: string[];
    if (tbl.selectedColumns && tbl.selectedColumns.length > 0) {
      columns = [...tbl.selectedColumns];
    } else {
      const colSet = new Set<string>();
      for (const r of rawRows) {
        if (r && typeof r === 'object') {
          for (const k of Object.keys(r)) {
            colSet.add(k);
          }
        }
      }
      columns = Array.from(colSet);
    }

    const projectedRows = rawRows.map((row) => {
      const out: Record<string, any> = {};
      for (const col of columns) {
        let val = row?.[col];
        if (options.blankIfZero && (val === 0 || val === 0n)) {
          val = '';
        }
        out[col] = val;
      }
      return out;
    });

    return {
      tableName: tbl.tableName,
      columns,
      rows: projectedRows,
    };
  }

  // ==========================================================================
  // Format Renderers (7 Format Groups, Single or Multi-Table)
  // ==========================================================================

  private renderCombined(
    datasets: ResolvedTableDataset[],
    dialect: DatabaseDialect,
    options: ExportWizardOptions
  ): string | Buffer {
    switch (options.format) {
      case 'csv':
        return this.renderCsv(datasets, options);
      case 'txt':
        return this.renderTxt(datasets, options);
      case 'xlsx':
        return this.renderXlsx(datasets, options);
      case 'xls':
        return this.renderXls(datasets, options);
      case 'json':
        return this.renderJson(datasets, options);
      case 'xml':
        return this.renderXml(datasets, options);
      case 'html':
        return this.renderHtml(datasets);
      case 'sql':
        return this.renderSql(datasets, dialect);
      default:
        throw new Error(`Unsupported export format: ${String(options.format)}`);
    }
  }

  private renderCsv(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): string {
    const includeHeaders = options.includeHeaders !== false;
    const delimiter = options.delimiter || ',';
    const sections: string[] = [];

    for (const ds of datasets) {
      const lines: string[] = [];
      if (datasets.length > 1) {
        lines.push(`# Table: ${ds.tableName}`);
      }
      if (includeHeaders && ds.columns.length > 0) {
        lines.push(ds.columns.map((c) => this.escapeDelimited(c, delimiter)).join(delimiter));
      }
      for (const row of ds.rows) {
        lines.push(
          ds.columns.map((c) => this.escapeDelimited(row[c], delimiter)).join(delimiter)
        );
      }
      sections.push(lines.join('\r\n'));
    }

    return UTF8_BOM + sections.join('\r\n\r\n') + '\r\n';
  }

  private escapeDelimited(val: any, delimiter: string): string {
    if (delimiter === ',') {
      return escapeCsvField(val);
    }
    if (val === null || val === undefined) return '';
    const str = formatScalarText(val);
    if (str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  private renderTxt(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): string {
    const includeHeaders = options.includeHeaders !== false;
    const padding = options.fixedWidthPadding ?? 2;
    const delimiter = options.delimiter ?? '\t';
    const sections: string[] = [];

    for (const ds of datasets) {
      const lines: string[] = [];
      if (datasets.length > 1) {
        lines.push(`-- Table: ${ds.tableName}`);
      }

      if (options.fixedWidth) {
        const widths = ds.columns.map((col) => {
          let maxLen = includeHeaders ? col.length : 0;
          for (const row of ds.rows) {
            const len = formatScalarText(row[col]).length;
            if (len > maxLen) maxLen = len;
          }
          return maxLen + padding;
        });

        if (includeHeaders && ds.columns.length > 0) {
          lines.push(ds.columns.map((col, idx) => col.padEnd(widths[idx], ' ')).join(''));
        }
        for (const row of ds.rows) {
          lines.push(
            ds.columns
              .map((col, idx) => formatScalarText(row[col]).padEnd(widths[idx], ' '))
              .join('')
          );
        }
      } else {
        if (includeHeaders && ds.columns.length > 0) {
          lines.push(ds.columns.join(delimiter));
        }
        for (const row of ds.rows) {
          lines.push(ds.columns.map((col) => formatScalarText(row[col])).join(delimiter));
        }
      }

      sections.push(lines.join('\r\n'));
    }

    return sections.join('\r\n\r\n') + '\r\n';
  }

  private renderXlsx(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): Buffer {
    const includeHeaders = options.includeHeaders !== false;
    const usedSheetNames = new Set<string>();
    const files: { name: string; data: string | Buffer }[] = [];
    const contentTypeOverrides: string[] = [
      '  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ];
    const workbookSheets: string[] = [];
    const workbookRels: string[] = [];

    datasets.forEach((ds, idx) => {
      const sheetNum = idx + 1;
      let sheetName = sanitizeSheetName(ds.tableName);
      if (usedSheetNames.has(sheetName)) {
        const suffix = `_${sheetNum}`;
        sheetName = `${sheetName.slice(0, 31 - suffix.length)}${suffix}`;
      }
      usedSheetNames.add(sheetName);

      const sheetRows: string[] = [];
      let currentRowIdx = 1;

      if (includeHeaders && ds.columns.length > 0) {
        const headerCells = ds.columns.map((col, colIdx) => {
          const ref = `${getColumnLetter(colIdx)}${currentRowIdx}`;
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(col)}</t></is></c>`;
        });
        sheetRows.push(`<row r="${currentRowIdx}">${headerCells.join('')}</row>`);
        currentRowIdx++;
      }

      for (const row of ds.rows) {
        const cells: string[] = [];
        ds.columns.forEach((col, colIdx) => {
          const ref = `${getColumnLetter(colIdx)}${currentRowIdx}`;
          const val = row[col];
          if (val === null || val === undefined) {
            cells.push(`<c r="${ref}"/>`);
          } else if (typeof val === 'number' && Number.isFinite(val)) {
            cells.push(`<c r="${ref}" t="n"><v>${val}</v></c>`);
          } else if (typeof val === 'bigint') {
            cells.push(`<c r="${ref}" t="n"><v>${val.toString()}</v></c>`);
          } else if (typeof val === 'boolean') {
            cells.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
          } else if (val instanceof Date && !isNaN(val.getTime())) {
            cells.push(
              `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${val.toISOString()}</t></is></c>`
            );
          } else {
            const str =
              typeof val === 'object' ? JSON.stringify(val, jsonSafeReplacer) : String(val);
            cells.push(
              `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`
            );
          }
        });
        sheetRows.push(`<row r="${currentRowIdx}">${cells.join('')}</row>`);
        currentRowIdx++;
      }

      const sheetXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">\n` +
        `  <sheetData>\n` +
        `    ${sheetRows.join('\n    ')}\n` +
        `  </sheetData>\n` +
        `</worksheet>`;

      files.push({ name: `xl/worksheets/sheet${sheetNum}.xml`, data: sheetXml });
      contentTypeOverrides.push(
        `  <Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      );
      workbookSheets.push(
        `    <sheet name="${escapeXml(sheetName)}" sheetId="${sheetNum}" r:id="rId${sheetNum}"/>`
      );
      workbookRels.push(
        `  <Relationship Id="rId${sheetNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`
      );
    });

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
      `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
      `  <Default Extension="xml" ContentType="application/xml"/>\n` +
      `${contentTypeOverrides.join('\n')}\n` +
      `</Types>`;

    const relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
      `  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n` +
      `  <sheets>\n` +
      `${workbookSheets.join('\n')}\n` +
      `  </sheets>\n` +
      `</workbook>`;

    const workbookRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
      `${workbookRels.join('\n')}\n` +
      `</Relationships>`;

    return createZipArchive([
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: relsXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
      ...files,
    ]);
  }

  private renderXls(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): string {
    const includeHeaders = options.includeHeaders !== false;
    const usedNames = new Set<string>();
    const worksheetsXml: string[] = [];

    datasets.forEach((ds, idx) => {
      let sheetName = sanitizeSheetName(ds.tableName);
      if (usedNames.has(sheetName)) {
        const suffix = `_${idx + 1}`;
        sheetName = `${sheetName.slice(0, 31 - suffix.length)}${suffix}`;
      }
      usedNames.add(sheetName);

      const rowsXml: string[] = [];
      if (includeHeaders && ds.columns.length > 0) {
        const headerCells = ds.columns.map(
          (col) => `    <Cell><Data ss:Type="String">${escapeXml(col)}</Data></Cell>`
        );
        rowsXml.push(`   <Row ss:StyleID="HeaderStyle">\n${headerCells.join('\n')}\n   </Row>`);
      }

      for (const row of ds.rows) {
        const cells: string[] = [];
        for (const col of ds.columns) {
          const val = row[col];
          if (val === null || val === undefined) {
            cells.push('    <Cell/>');
          } else if (typeof val === 'number' && Number.isFinite(val)) {
            cells.push(`    <Cell><Data ss:Type="Number">${val}</Data></Cell>`);
          } else if (typeof val === 'bigint') {
            cells.push(`    <Cell><Data ss:Type="Number">${val.toString()}</Data></Cell>`);
          } else if (typeof val === 'boolean') {
            cells.push(`    <Cell><Data ss:Type="Boolean">${val ? 1 : 0}</Data></Cell>`);
          } else if (val instanceof Date && !isNaN(val.getTime())) {
            cells.push(`    <Cell><Data ss:Type="DateTime">${val.toISOString()}</Data></Cell>`);
          } else {
            const str =
              typeof val === 'object' ? JSON.stringify(val, jsonSafeReplacer) : String(val);
            cells.push(`    <Cell><Data ss:Type="String">${escapeXml(str)}</Data></Cell>`);
          }
        }
        rowsXml.push(`   <Row>\n${cells.join('\n')}\n   </Row>`);
      }

      worksheetsXml.push(
        ` <Worksheet ss:Name="${escapeXml(sheetName)}">\n` +
          `  <Table>\n` +
          `${rowsXml.join('\n')}\n` +
          `  </Table>\n` +
          ` </Worksheet>`
      );
    });

    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<?mso-application progid="Excel.Sheet"?>\n` +
      `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"\n` +
      ` xmlns:o="urn:schemas-microsoft-com:office:office"\n` +
      ` xmlns:x="urn:schemas-microsoft-com:office:excel"\n` +
      ` xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"\n` +
      ` xmlns:html="http://www.w3.org/TR/REC-html40">\n` +
      ` <Styles>\n` +
      `  <Style ss:ID="Default" ss:Name="Normal">\n` +
      `   <Alignment ss:Vertical="Bottom"/>\n` +
      `   <Font ss:FontName="Calibri" x:Family="Swiss" ss:Size="11" ss:Color="#000000"/>\n` +
      `  </Style>\n` +
      `  <Style ss:ID="HeaderStyle">\n` +
      `   <Font ss:FontName="Calibri" x:Family="Swiss" ss:Size="11" ss:Color="#000000" ss:Bold="1"/>\n` +
      `   <Interior ss:Color="#EFEFEF" ss:Pattern="Solid"/>\n` +
      `  </Style>\n` +
      ` </Styles>\n` +
      `${worksheetsXml.join('\n')}\n` +
      `</Workbook>\n`
    );
  }

  private renderJson(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): string {
    if (datasets.length === 1) {
      const payload =
        options.jsonStyle === 'records'
          ? { RECORDS: datasets[0].rows }
          : datasets[0].rows;
      return JSON.stringify(payload, jsonSafeReplacer, 2);
    }

    const combined: Record<string, any> = {};
    for (const ds of datasets) {
      combined[ds.tableName] =
        options.jsonStyle === 'records' ? { RECORDS: ds.rows } : ds.rows;
    }
    return JSON.stringify(combined, jsonSafeReplacer, 2);
  }

  private renderXml(
    datasets: ResolvedTableDataset[],
    options: ExportWizardOptions
  ): string {
    const renderRecords = (ds: ResolvedTableDataset): string => {
      const recordLines: string[] = [];
      for (const row of ds.rows) {
        if (options.xmlStyle === 'attributes') {
          const attrs = ds.columns
            .map((col) => `${sanitizeXmlName(col)}="${escapeXml(formatScalarText(row[col]))}"`)
            .join(' ');
          recordLines.push(`  <RECORD ${attrs}/>`);
        } else {
          const children = ds.columns
            .map((col) => {
              const tag = sanitizeXmlName(col);
              return `    <${tag}>${escapeXml(formatScalarText(row[col]))}</${tag}>`;
            })
            .join('\n');
          recordLines.push(`  <RECORD>\n${children}\n  </RECORD>`);
        }
      }
      return recordLines.join('\n');
    };

    if (datasets.length === 1) {
      return (
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<RECORDS>\n` +
        `${renderRecords(datasets[0])}\n` +
        `</RECORDS>\n`
      );
    }

    const sections = datasets.map(
      (ds) =>
        `<TABLE name="${escapeXml(ds.tableName)}">\n<RECORDS>\n${renderRecords(ds)}\n</RECORDS>\n</TABLE>`
    );
    return `<?xml version="1.0" encoding="UTF-8"?>\n<EXPORT>\n${sections.join('\n')}\n</EXPORT>\n`;
  }

  private renderHtml(datasets: ResolvedTableDataset[]): string {
    const sections = datasets.map((ds) => {
      const ths = ds.columns.map((col) => `<th>${escapeHtml(col)}</th>`).join('');
      const trs = ds.rows
        .map((row) => {
          const tds = ds.columns
            .map((col) => `<td>${escapeHtml(formatScalarText(row[col]))}</td>`)
            .join('');
          return `<tr>${tds}</tr>`;
        })
        .join('\n');

      return (
        `<section>\n` +
        `<h2>${escapeHtml(ds.tableName)}</h2>\n` +
        `<table border="1" cellspacing="0" cellpadding="4">\n` +
        `<thead><tr>${ths}</tr></thead>\n` +
        `<tbody>\n${trs}\n</tbody>\n` +
        `</table>\n` +
        `</section>`
      );
    });

    return (
      `<!DOCTYPE html>\n` +
      `<html lang="en">\n` +
      `<head>\n` +
      `<meta charset="UTF-8">\n` +
      `<title>UnwallDB Export</title>\n` +
      `</head>\n` +
      `<body>\n` +
      `${sections.join('\n')}\n` +
      `</body>\n` +
      `</html>\n`
    );
  }

  private renderSql(
    datasets: ResolvedTableDataset[],
    dialect: DatabaseDialect
  ): string {
    const sqlDialect = dialect === 'mongodb' ? 'sqlite' : dialect;
    const sections: string[] = [];

    for (const ds of datasets) {
      if (ds.rows.length === 0 || ds.columns.length === 0) {
        sections.push(`-- Table ${ds.tableName}: 0 rows`);
        continue;
      }

      const quotedTable = quoteTableName(ds.tableName, sqlDialect);
      const quotedCols = ds.columns.map((c) => quoteIdentifier(c, sqlDialect)).join(', ');
      const batchSize = 500;
      const statements: string[] = [];

      for (let i = 0; i < ds.rows.length; i += batchSize) {
        const chunk = ds.rows.slice(i, i + batchSize);
        const valueTuples = chunk.map((row) => {
          const vals = ds.columns.map((col) => formatSqlValue(row[col], sqlDialect));
          return `  (${vals.join(', ')})`;
        });
        statements.push(
          `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n${valueTuples.join(',\n')};`
        );
      }

      sections.push(statements.join('\n\n'));
    }

    return sections.join('\n\n') + '\n';
  }

  // ==========================================================================
  // File I/O & export.log
  // ==========================================================================

  private async writeOutputFile(
    targetPath: string,
    content: string | Buffer,
    appendMode: boolean
  ): Promise<void> {
    const targetDir = path.dirname(targetPath);
    if (targetDir && !fs.existsSync(targetDir)) {
      await fs.promises.mkdir(targetDir, { recursive: true });
    }
    if (appendMode && typeof content === 'string' && fs.existsSync(targetPath)) {
      await fs.promises.appendFile(targetPath, content, 'utf8');
    } else {
      const writePath = `${targetPath}.part`;
      try {
        await fs.promises.writeFile(writePath, content);
      } catch (err) {
        await fs.promises.rm(writePath, { force: true });
        throw err;
      }
      await this.moveIntoPlace(writePath, targetPath);
    }
  }

  private async moveIntoPlace(writePath: string, targetPath: string): Promise<void> {
    try {
      await fs.promises.rename(writePath, targetPath);
    } catch (err) {
      await fs.promises.rm(writePath, { force: true });
      throw err;
    }
  }

  private appendExportLog(customLogPath: string | undefined, line: string): void {
    try {
      const logPath = customLogPath || path.join(this.historyLogger.getLogDirectory(), 'export.log');
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      rotateLog(logPath);
      fs.appendFileSync(logPath, `${line}\n`, 'utf8');
    } catch {
      // Never fail export due to log write error
    }
  }

  private getFormatFilters(
    format: WizardExportFormat
  ): { name: string; extensions: string[] }[] {
    const map: Record<WizardExportFormat, { name: string; extensions: string[] }> = {
      csv: { name: 'CSV Files (*.csv)', extensions: ['csv'] },
      txt: { name: 'Text Files (*.txt)', extensions: ['txt'] },
      xlsx: { name: 'Excel Workbook (*.xlsx)', extensions: ['xlsx'] },
      xls: { name: 'Excel 97-2003 Workbook (*.xls)', extensions: ['xls'] },
      json: { name: 'JSON Files (*.json)', extensions: ['json'] },
      xml: { name: 'XML Files (*.xml)', extensions: ['xml'] },
      html: { name: 'HTML Files (*.html)', extensions: ['html'] },
      sql: { name: 'SQL Files (*.sql)', extensions: ['sql'] },
    };
    return [
      map[format] || { name: `${format.toUpperCase()} Files`, extensions: [format] },
      { name: 'All Files (*.*)', extensions: ['*'] },
    ];
  }
}
