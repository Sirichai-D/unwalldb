/**
 * ER Diagram, Data Dictionary & Quick Column Profiling Service (Phase 6 - Module 12)
 * Reverse-engineers ER diagrams with auto-layout, exports HTML/Markdown/XLSX data dictionaries,
 * and computes column-level statistical profiles & frequency histograms.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { DatabaseDialect } from '@shared/types/connection';
import type { TableSchema } from '@shared/types/designer';
import type {
  ERDiagramModel,
  ERDiagramNode,
  ERDiagramEdge,
  DataDictionaryExportOptions,
  DataDictionaryExportResult,
  ColumnProfileOptions,
  ColumnProfileResult,
  ColumnValueFrequency,
} from '@shared/types/phase6';
import { generateTableDDLDiff } from '@shared/ddl/table-ddl';
import { ConnectionManager } from '../connection/connection-manager';
import { TableManager } from '../table/table-manager';
import { ResultExporter, quoteIdentifier, quoteTableName, escapeXml } from '../export/result-exporter';
import { HistoryLogger } from '../logger/history-logger';

const NUMERIC_TYPE_RE = /\b(INT|INTEGER|BIGINT|SMALLINT|TINYINT|MEDIUMINT|REAL|FLOAT|DOUBLE|DECIMAL|NUMERIC|NUMBER)\b/i;

function escapeHtml(val: any): string {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class ErDictionaryProfilingService {
  private readonly connectionManager: ConnectionManager;
  private readonly tableManager: TableManager;
  private readonly resultExporter: ResultExporter;
  private readonly historyLogger: HistoryLogger;

  constructor(
    connectionManager: ConnectionManager,
    tableManager: TableManager,
    resultExporter: ResultExporter,
    historyLogger?: HistoryLogger
  ) {
    this.connectionManager = connectionManager;
    this.tableManager = tableManager;
    this.resultExporter = resultExporter;
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  private async listTables(sessionId: string, database: string): Promise<string[]> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Session not found: ${sessionId}`);

    const dialect = session.profile.dialect;
    if (dialect === 'sqlite') {
      const res = await session.adapter.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
      );
      return res.rows.map((r) => r.name);
    }
    if (dialect === 'mysql') {
      const dbClause = database ? ` FROM ${quoteIdentifier(database, 'mysql')}` : '';
      const res = await session.adapter.query<Record<string, any>>(
        `SHOW FULL TABLES${dbClause} WHERE Table_type = 'BASE TABLE';`
      );
      return res.rows.map((r) => String(Object.values(r)[0]));
    }
    if (dialect === 'postgres') {
      const res = await session.adapter.query<{ schema: string; name: string }>(
        `SELECT table_schema AS schema, table_name AS name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND table_schema NOT LIKE 'pg_toast%'
           AND table_schema NOT LIKE 'pg_temp_%'
           AND table_type = 'BASE TABLE'
         ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_schema ASC, table_name ASC;`
      );
      return res.rows
        .map((r) => {
          const schema = String(r.schema ?? 'public');
          const name = String(r.name ?? '');
          if (!name) return '';
          return schema === 'public' ? name : `${schema}.${name}`;
        })
        .filter(Boolean);
    }
    const adapterAny = session.adapter as any;
    if (adapterAny.db && typeof adapterAny.db.listCollections === 'function') {
      const cols = await adapterAny.db.listCollections().toArray();
      return cols.map((c: any) => c.name);
    }
    return [];
  }

  private qualifyTable(dialect: DatabaseDialect, database: string, tableName: string): string {
    if (dialect === 'mysql' && database && !tableName.includes('.')) {
      return `${quoteIdentifier(database, 'mysql')}.${quoteIdentifier(tableName, 'mysql')}`;
    }
    return quoteTableName(tableName, dialect);
  }

  // ==========================================================================
  // ER Diagram Reverse Engineering & Auto Layout
  // ==========================================================================

  public async buildERDiagram(
    sessionId: string,
    database: string
  ): Promise<ERDiagramModel> {
    const start = performance.now();
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) {
      return {
        success: false,
        database,
        dialect: 'sqlite',
        nodes: [],
        edges: [],
        ddlScript: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;

    try {
      const tableNames = await this.listTables(sessionId, database);
      const schemas: TableSchema[] = [];
      for (const name of tableNames) {
        const schema = await this.tableManager.getTableSchema(sessionId, database, name);
        schemas.push(schema);
      }

      const cardWidth = 260;
      const hGap = 80;
      const vGap = 60;
      const colsPerRow = Math.max(1, Math.ceil(Math.sqrt(schemas.length || 1)));

      const nodes: ERDiagramNode[] = [];
      const edges: ERDiagramEdge[] = [];
      const ddlParts: string[] = [];

      let currentY = 40;
      let rowMaxHeight = 0;

      schemas.forEach((schema, idx) => {
        const colIdx = idx % colsPerRow;
        if (colIdx === 0 && idx > 0) {
          currentY += rowMaxHeight + vGap;
          rowMaxHeight = 0;
        }

        const fkCols = new Set<string>();
        for (const fk of schema.foreignKeys || []) {
          for (const fc of fk.columns) fkCols.add(fc);
        }

        const nodeCols = schema.columns.map((c) => ({
          name: c.name,
          type: c.type,
          isPrimaryKey: Boolean(c.primaryKey),
          isForeignKey: fkCols.has(c.name),
          nullable: !c.notNull,
        }));

        const height = Math.max(88, 48 + nodeCols.length * 24);
        if (height > rowMaxHeight) rowMaxHeight = height;

        nodes.push({
          tableName: schema.tableName,
          x: 40 + colIdx * (cardWidth + hGap),
          y: currentY,
          width: cardWidth,
          height,
          columns: nodeCols,
        });

        // Collect unique column sets to classify 1:1 vs 1:N
        const uniqueSingleCols = new Set<string>();
        for (const c of schema.columns) {
          if (c.primaryKey && schema.columns.filter((col) => col.primaryKey).length === 1) {
            uniqueSingleCols.add(c.name);
          }
        }
        for (const ix of schema.indexes || []) {
          if (ix.type === 'UNIQUE' && ix.columns.length === 1) {
            uniqueSingleCols.add(ix.columns[0].name);
          }
        }

        for (const fk of schema.foreignKeys || []) {
          const sourceCol = fk.columns[0] || '';
          const targetCol = fk.referencedColumns[0] || '';
          const isOneToOne = fk.columns.length === 1 && uniqueSingleCols.has(sourceCol);
          edges.push({
            id: `${schema.tableName}.${sourceCol}->${fk.referencedTable}.${targetCol}`,
            constraintName: fk.name || `fk_${schema.tableName}_${fk.referencedTable}`,
            sourceTable: schema.tableName,
            sourceColumn: sourceCol,
            targetTable: fk.referencedTable,
            targetColumn: targetCol,
            relationType: isOneToOne ? '1:1' : '1:N',
          });
        }

        const ddl = generateTableDDLDiff(dialect, null, schema);
        if (ddl.sql) ddlParts.push(ddl.sql);
      });

      return {
        success: true,
        database,
        dialect,
        nodes,
        edges,
        ddlScript: ddlParts.join('\n\n'),
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
      };
    } catch (err: any) {
      return {
        success: false,
        database,
        dialect,
        nodes: [],
        edges: [],
        ddlScript: '',
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    }
  }

  // ==========================================================================
  // Data Dictionary Export (HTML, Markdown, XLSX)
  // ==========================================================================

  public async exportDataDictionary(
    options: DataDictionaryExportOptions,
    mainWindow?: BrowserWindow | null
  ): Promise<DataDictionaryExportResult> {
    const start = performance.now();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        format: options.format,
        tableCount: 0,
        executionTimeMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    try {
      const allTables = await this.listTables(options.sessionId, options.database);
      const targetTables =
        options.tables && options.tables.length > 0
          ? allTables.filter((t) => options.tables!.includes(t))
          : allTables;

      const schemas: TableSchema[] = [];
      for (const name of targetTables) {
        schemas.push(await this.tableManager.getTableSchema(options.sessionId, options.database, name));
      }

      const title = options.title || `Data Dictionary — ${options.database || 'Database'}`;
      let fileContent: string | Buffer;
      let contentPreview: string;

      if (options.format === 'markdown') {
        const md = this.renderMarkdownDictionary(title, schemas);
        fileContent = md;
        contentPreview = md;
      } else if (options.format === 'html') {
        const html = this.renderHtmlDictionary(title, schemas);
        fileContent = html;
        contentPreview = html;
      } else if (options.format === 'xlsx') {
        const flatRows: Record<string, any>[] = [];
        for (const s of schemas) {
          const fkByCol = new Map<string, string>();
          for (const fk of s.foreignKeys || []) {
            fk.columns.forEach((col, i) => {
              fkByCol.set(col, `${fk.referencedTable}.${fk.referencedColumns[i] || ''}`);
            });
          }
          for (const c of s.columns) {
            flatRows.push({
              Table: s.tableName,
              Column: c.name,
              Type: c.type,
              Nullable: c.notNull ? 'NO' : 'YES',
              PrimaryKey: c.primaryKey ? 'PK' : '',
              Default: c.defaultValue ?? '',
              ForeignKey: fkByCol.get(c.name) ?? '',
            });
          }
        }
        fileContent = this.resultExporter.generateXlsx({
          format: 'xlsx',
          tableName: 'DataDictionary',
          rows: flatRows,
        });
        contentPreview = this.renderMarkdownDictionary(title, schemas);
      } else {
        return {
          success: false,
          format: options.format,
          tableCount: 0,
          executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
          error: `Unsupported Data Dictionary format: ${String(options.format)}`,
        };
      }

      let targetPath = options.filePath;
      if (!targetPath) {
        const { dialog, BrowserWindow: ElectronBrowserWindow } = await import('electron');
        const win = mainWindow ?? ElectronBrowserWindow.getAllWindows()[0];
        const extMap: Record<string, { name: string; extensions: string[] }> = {
          html: { name: 'HTML Document', extensions: ['html'] },
          markdown: { name: 'Markdown Document', extensions: ['md'] },
          xlsx: { name: 'Excel Workbook', extensions: ['xlsx'] },
        };
        const ext = options.format === 'markdown' ? 'md' : options.format;
        const dialogOpts: Electron.SaveDialogOptions = {
          title: 'Export Data Dictionary',
          defaultPath: `data-dictionary.${ext}`,
          filters: [extMap[options.format], { name: 'All Files', extensions: ['*'] }],
        };
        const res = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (res.canceled || !res.filePath) {
          return {
            success: false,
            format: options.format,
            tableCount: schemas.length,
            contentPreview,
            cancelled: true,
            executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
          };
        }
        targetPath = res.filePath;
      }

      const targetDir = path.dirname(targetPath);
      if (targetDir && !fs.existsSync(targetDir)) {
        await fs.promises.mkdir(targetDir, { recursive: true });
      }
      await fs.promises.writeFile(targetPath, fileContent);

      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      const sessionName = session.profile.name || session.profileId;
      await this.historyLogger
        .logSuccess(sessionName, session.profile.dialect, executionTimeMs, `EXPORT DATA DICTIONARY (${options.format})`)
        .catch(() => {});

      return {
        success: true,
        filePath: targetPath,
        format: options.format,
        tableCount: schemas.length,
        contentPreview,
        executionTimeMs,
      };
    } catch (err: any) {
      return {
        success: false,
        format: options.format,
        tableCount: 0,
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    }
  }

  private renderMarkdownDictionary(title: string, schemas: TableSchema[]): string {
    const lines: string[] = [`# ${title}`, '', `Total Tables: ${schemas.length}`, ''];
    for (const s of schemas) {
      lines.push(`## Table: \`${s.tableName}\``, '');
      lines.push('| Column | Type | Nullable | PK | Default |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const c of s.columns) {
        lines.push(
          `| ${c.name} | ${c.type} | ${c.notNull ? 'NO' : 'YES'} | ${c.primaryKey ? 'PK' : ''} | ${c.defaultValue ?? ''} |`
        );
      }
      if (s.indexes && s.indexes.length > 0) {
        lines.push('', '**Indexes:**');
        for (const ix of s.indexes) {
          lines.push(`- \`${ix.name}\` (${ix.type}): ${ix.columns.map((c) => c.name).join(', ')}`);
        }
      }
      if (s.foreignKeys && s.foreignKeys.length > 0) {
        lines.push('', '**Foreign Keys:**');
        for (const fk of s.foreignKeys) {
          lines.push(
            `- \`${fk.name}\`: (${fk.columns.join(', ')}) -> \`${fk.referencedTable}\` (${fk.referencedColumns.join(', ')})`
          );
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  private renderHtmlDictionary(title: string, schemas: TableSchema[]): string {
    const sections = schemas.map((s) => {
      const rows = s.columns
        .map(
          (c) =>
            `<tr><td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.type)}</td><td>${c.notNull ? 'NO' : 'YES'}</td><td>${c.primaryKey ? 'PK' : ''}</td><td>${escapeHtml(c.defaultValue ?? '')}</td></tr>`
        )
        .join('\n');
      const fkHtml =
        s.foreignKeys && s.foreignKeys.length > 0
          ? `<p><strong>Foreign Keys:</strong> ${s.foreignKeys
              .map(
                (fk) =>
                  `${escapeHtml(fk.columns.join(','))} &rarr; ${escapeHtml(fk.referencedTable)}(${escapeHtml(fk.referencedColumns.join(','))})`
              )
              .join('; ')}</p>`
          : '';
      return (
        `<section>\n` +
        `<h2>${escapeHtml(s.tableName)}</h2>\n` +
        `<table border="1" cellspacing="0" cellpadding="6">\n` +
        `<thead><tr><th>Column</th><th>Type</th><th>Nullable</th><th>PK</th><th>Default</th></tr></thead>\n` +
        `<tbody>\n${rows}\n</tbody>\n` +
        `</table>\n` +
        `${fkHtml}\n` +
        `</section>`
      );
    });

    return (
      `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n<title>${escapeXml(title)}</title>\n` +
      `<style>body{font-family:Segoe UI,sans-serif;margin:24px;}table{border-collapse:collapse;width:100%;margin-bottom:16px;}th,td{border:1px solid #ccc;text-align:left;}th{background:#f3f3f3;}</style>\n` +
      `</head>\n<body>\n<h1>${escapeHtml(title)}</h1>\n${sections.join('\n')}\n</body>\n</html>\n`
    );
  }

  // ==========================================================================
  // Quick Column Profiling
  // ==========================================================================

  public async profileColumn(options: ColumnProfileOptions): Promise<ColumnProfileResult> {
    const start = performance.now();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        table: options.table,
        column: options.column,
        dataType: '',
        totalRows: 0,
        nullCount: 0,
        nullPercentage: 0,
        uniqueCount: 0,
        uniquePercentage: 0,
        duplicateCount: 0,
        topValues: [],
        executionTimeMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const topN = Math.max(1, options.topN ?? 10);

    try {
      let dataType = 'UNKNOWN';
      try {
        const meta = await this.tableManager.getTableColumns(
          options.sessionId,
          options.database,
          options.table
        );
        const colMeta = meta.columns.find((c) => c.name === options.column);
        if (colMeta) dataType = colMeta.type;
      } catch {
        // Fallback if metadata lookup fails
      }

      const tableRef = this.qualifyTable(dialect, options.database, options.table);
      const colRef = quoteIdentifier(options.column, dialect);

      const summarySql =
        `SELECT COUNT(*) AS total_rows, ` +
        `SUM(CASE WHEN ${colRef} IS NULL THEN 1 ELSE 0 END) AS null_count, ` +
        `COUNT(DISTINCT ${colRef}) AS unique_count, ` +
        `MIN(${colRef}) AS min_val, ` +
        `MAX(${colRef}) AS max_val ` +
        `FROM ${tableRef};`;

      const summaryRes = await session.adapter.query<Record<string, any>>(summarySql);
      const sRow = summaryRes.rows[0] || {};
      const totalRows = Number(sRow.total_rows ?? 0);
      const nullCount = Number(sRow.null_count ?? 0);
      const uniqueCount = Number(sRow.unique_count ?? 0);
      const nonNullCount = Math.max(0, totalRows - nullCount);
      const duplicateCount = Math.max(0, nonNullCount - uniqueCount);

      const nullPercentage = totalRows > 0 ? Number(((nullCount / totalRows) * 100).toFixed(2)) : 0;
      const uniquePercentage = totalRows > 0 ? Number(((uniqueCount / totalRows) * 100).toFixed(2)) : 0;

      let sum: number | undefined;
      let avg: number | undefined;
      const isNumericType =
        NUMERIC_TYPE_RE.test(dataType) ||
        typeof sRow.min_val === 'number' ||
        typeof sRow.max_val === 'number';

      if (isNumericType && nonNullCount > 0) {
        try {
          const numRes = await session.adapter.query<Record<string, any>>(
            `SELECT SUM(${colRef}) AS sum_val, AVG(${colRef}) AS avg_val FROM ${tableRef} WHERE ${colRef} IS NOT NULL;`
          );
          const nRow = numRes.rows[0];
          if (nRow && nRow.sum_val !== null && nRow.sum_val !== undefined) {
            const parsedSum = Number(nRow.sum_val);
            const parsedAvg = Number(nRow.avg_val);
            if (Number.isFinite(parsedSum)) sum = parsedSum;
            if (Number.isFinite(parsedAvg)) avg = Number(parsedAvg.toFixed(4));
          }
        } catch {
          // Non-numeric column fallback
        }
      }

      const topSql =
        `SELECT ${colRef} AS val, COUNT(*) AS cnt ` +
        `FROM ${tableRef} ` +
        `WHERE ${colRef} IS NOT NULL ` +
        `GROUP BY ${colRef} ` +
        `ORDER BY cnt DESC LIMIT ${topN};`;
      const topRes = await session.adapter.query<Record<string, any>>(topSql);
      const topValues: ColumnValueFrequency[] = (topRes.rows || []).map((r) => {
        const cnt = Number(r.cnt ?? 0);
        return {
          value: String(r.val ?? ''),
          count: cnt,
          percentage: totalRows > 0 ? Number(((cnt / totalRows) * 100).toFixed(2)) : 0,
        };
      });

      return {
        success: true,
        table: options.table,
        column: options.column,
        dataType,
        totalRows,
        nullCount,
        nullPercentage,
        uniqueCount,
        uniquePercentage,
        duplicateCount,
        min: sRow.min_val ?? undefined,
        max: sRow.max_val ?? undefined,
        sum,
        avg,
        topValues,
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
      };
    } catch (err: any) {
      return {
        success: false,
        table: options.table,
        column: options.column,
        dataType: '',
        totalRows: 0,
        nullCount: 0,
        nullPercentage: 0,
        uniqueCount: 0,
        uniquePercentage: 0,
        duplicateCount: 0,
        topValues: [],
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    }
  }
}
