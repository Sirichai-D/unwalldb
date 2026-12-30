/**
 * Query Execution Engine (Phase 3 - Feature 1-6)
 * Handles multi-statement SQL execution, MongoDB raw commands,
 * timing tracking, row limits, cancellation, and history logging.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ExportPayload, ExportResult, QueryExportPayload } from '@shared/types/query';
import type {
  QueryExecuteOptions,
  QueryExecutionResponse,
  QueryStatementResult,
  QueryColumnMeta,
  QueryCancelResponse,
  ExplainPlanNode,
  QueryExplainResponse,
  SqlFileOpenResult,
  SqlFileSavePayload,
  SqlFileSaveResult,
} from '@shared/types/query';
import type {
  DatabaseDialect,
  IDatabaseAdapter,
  QueryResult,
  StreamBatchHandler,
} from '@shared/types/connection';
import { ConnectionManager, type ActiveSession } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';
import { IPC_CHANNELS } from '../../../shared/channels';
import { truncateExcelCells } from '../../../shared/excel-cells';
import { ResultExporter, jsonSafeReplacer, resolveColumns, binaryToHex } from '../export/result-exporter';
import { createSpreadsheetWriter } from '../export/spreadsheet-stream-writer';
import type { MongoAdapter } from '../connection/adapters/mongo-adapter';
import {
  hasExecutableSql,
  maskSql,
  splitSqlStatements,
  stripLeadingComments,
  toSplitDialect,
  type SplitDialect,
} from '../../../shared/sql/statement-splitter';
import { assertReadOnly, isDataModifyingCte } from '../connection/read-only-guard';
import { parseMysqlJson, parseMysqlTree, parsePostgresPlan, planHints } from './explain-plan';

export { isDataModifyingCte };

export { hasExecutableSql, splitSqlStatements, stripLeadingComments };

/** A statement the server can plan without running it */
const PLANNABLE = /^[(\s]*(SELECT|WITH|VALUES|TABLE|INSERT|UPDATE|DELETE|REPLACE)\b/i;
/** A statement that may be run to be measured, once the read-only guard agrees */
const MEASURABLE = /^[(\s]*(SELECT|WITH|VALUES|TABLE)\b/i;
/** A typed EXPLAIN / EXPLAIN ANALYZE without options, rebuilt in the app's own format */
const BARE_EXPLAIN = /^(?:EXPLAIN(\s+ANALY[SZ]E)?|(ANALY[SZ]E))\s+(?=[(\s]*(?:SELECT|WITH|VALUES|TABLE|INSERT|UPDATE|DELETE|REPLACE)\b)/i;

/** MySQL has EXPLAIN ANALYZE from 8.0.18; MariaDB spells it another way */
function canMeasureOn(dialect: DatabaseDialect, version = ''): boolean {
  if (dialect === 'postgres') return true;
  if (dialect !== 'mysql' || /mariadb/i.test(version)) return false;
  const [major, minor, patch] = version.split(/[.-]/).map(Number);
  return major * 1_000_000 + minor * 1_000 + patch >= 8_000_018;
}

/** Rows per batch for All-rows export. Multiple of the SQL exporter's 500-row INSERT batch. */
const EXPORT_CHUNK_SIZE = 5000;
/** A batch is written in slices of about this many characters, far below V8's string limit. */
export const EXPORT_SLICE_CHARS = 16 * 1024 * 1024;

/** Splits wide rows so no single output string grows too large. Yields at least once. */
export function* sliceBySize(rows: Record<string, any>[]): Generator<Record<string, any>[]> {
  let start = 0;
  let size = 0;
  for (let i = 0; i < rows.length; i++) {
    for (const key in rows[i]) {
      const value = rows[i][key];
      size += key.length + 64; // name and markup around the value
      if (typeof value === 'string') size += value.length;
      else if (Buffer.isBuffer(value)) size += value.length * 4;
      else if (value && typeof value === 'object') size += JSON.stringify(value, jsonSafeReplacer).length;
    }
    if (size >= EXPORT_SLICE_CHARS) {
      yield rows.slice(start, i + 1);
      start = i + 1;
      size = 0;
    }
  }
  if (start < rows.length || rows.length === 0) yield rows.slice(start);
}

export interface ActiveQueryState {
  queryId: string;
  sessionId: string;
  cancelled: boolean;
  startTime: number;
  abort?: AbortController;
  /** The connection the statement runs on, which is the one to cancel on */
  adapter?: IDatabaseAdapter;
}

const CONNECTION_REOPENED =
  'The connection was re-opened: any open transaction, temp tables and session settings from earlier runs were lost.';

/** Work waiting for one editor connection, see takeTurn() */
interface EditorLane {
  tail: Promise<void>;
  released: boolean;
}

const useStatement = (database: string) => `USE \`${database.replace(/`/g, '``')}\``;

/**
 * Strips comments and quoted literals, replacing them with spaces while
 * keeping only top-level (paren depth 0) tokens for safe SQL clause inspection.
 */
function extractTopLevelSql(sql: string, dialect: SplitDialect, executableBodies = true): string {
  let out = '';
  let depth = 0;
  for (const ch of maskSql(sql, dialect, executableBodies)) {
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth > 0) depth--;
    } else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * Safely appends `LIMIT (maxRows + 1)` to read-only SELECT / WITH queries that do not
 * already specify a top-level LIMIT, FETCH FIRST/NEXT, INTO OUTFILE, or FOR UPDATE.
 */
export function applySafeSelectLimit(
  sql: string,
  dialect: DatabaseDialect,
  maxRows: number
): { sql: string; applied: boolean } {
  if (dialect === 'mongodb' || maxRows <= 0) {
    return { sql, applied: false };
  }

  const splitDialect = toSplitDialect(dialect);
  const stripped = stripLeadingComments(sql, splitDialect);
  if (!/^(SELECT|WITH)\b/i.test(stripped) || isWriteOrDdlStatement(stripped, splitDialect)) {
    return { sql, applied: false };
  }

  const topLevel = extractTopLevelSql(stripped, splitDialect);
  if (/\b(LIMIT|FETCH\s+FIRST|FETCH\s+NEXT|INTO\s+OUTFILE|FOR\s+UPDATE)\b/i.test(topLevel)) {
    return { sql, applied: false };
  }

  const withoutTrailingSemi = sql.replace(/[\s;]+$/, '');
  // A trailing line comment would swallow a LIMIT appended on the same line
  const lastLine = withoutTrailingSemi.slice(withoutTrailingSemi.lastIndexOf('\n') + 1);
  const separator = /--|#/.test(lastLine) ? '\n' : ' ';
  return {
    sql: `${withoutTrailingSemi}${separator}LIMIT ${maxRows + 1}`,
    applied: true,
  };
}

const WRITE_OR_DDL_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'MERGE',
  'UPSERT',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'CALL',
  'EXEC',
  'EXECUTE',
  'DO',
  'LOAD',
  'IMPORT',
  'VACUUM',
  'REINDEX',
]);

/** True when part of the code sits in a MySQL executable comment, which the server may skip */
function hasExecutableBody(sql: string, dialect: SplitDialect): boolean {
  return maskSql(sql, dialect) !== maskSql(sql, dialect, false);
}

/**
 * Returns true if the statement performs a write or DDL operation (blocked in Read-Only mode).
 */
export function isWriteOrDdlStatement(sql: string, dialect: SplitDialect = 'mysql'): boolean {
  const clean = stripLeadingComments(sql, dialect);
  if (!clean) return false;

  // MongoDB JSON command or db.<coll>.* write operations
  if (clean.startsWith('{') || /^db\./i.test(clean)) {
    return /\b(insert|insertOne|insertMany|update|updateOne|updateMany|replaceOne|delete|deleteOne|deleteMany|findAndModify|drop|create|createIndexes|dropIndexes|renameCollection|bulkWrite)\b/i.test(
      clean
    );
  }

  // Which parts run is up to the server's version, so any write keyword counts
  if (
    hasExecutableBody(clean, dialect) &&
    maskSql(clean, dialect)
      .split(/\W+/)
      .some((word) => WRITE_OR_DDL_KEYWORDS.has(word.toUpperCase()))
  ) {
    return true;
  }

  // Masked, so a keyword inside a MySQL executable comment counts
  const firstWordMatch = maskSql(clean, dialect).trim().match(/^([A-Za-z_]+)/);
  if (!firstWordMatch) return false;
  const keyword = firstWordMatch[1].toUpperCase();

  if (keyword === 'PRAGMA') {
    return /=/.test(extractTopLevelSql(clean, dialect));
  }

  return WRITE_OR_DDL_KEYWORDS.has(keyword) || isDataModifyingCte(clean, dialect);
}

/**
 * Detects destructive production SQL statements (DROP TABLE/DATABASE/SCHEMA,
 * TRUNCATE, or DELETE/UPDATE without a top-level WHERE clause).
 * Returns a descriptive warning string or null if safe.
 */
export function detectDangerousProductionSql(sql: string, dialect: SplitDialect = 'mysql'): string | null {
  const topLevel = extractTopLevelSql(sql, dialect).trim();
  if (!topLevel) return null;

  // With an executable comment, a destructive keyword counts anywhere and a WHERE only outside it
  const conditional = hasExecutableBody(sql, dialect);
  const starts = (pattern: string) => new RegExp(`${conditional ? '\\b' : '^'}${pattern}\\b`, 'i').test(topLevel);
  const limiting = conditional ? extractTopLevelSql(sql, dialect, false) : topLevel;
  const unfiltered = !/\bWHERE\b/i.test(limiting);

  if (starts('DROP\\s+(?:TABLE|DATABASE|SCHEMA)')) {
    return 'DROP statement detected on production database. This will permanently delete schema/data.';
  }

  if (starts('TRUNCATE')) {
    return 'TRUNCATE statement detected on production database. This will permanently delete all rows.';
  }

  if (starts('DELETE') && !/\bON\s+DELETE\b/i.test(limiting) && unfiltered) {
    return 'DELETE statement without a WHERE clause detected on production database.';
  }

  if (starts('UPDATE') && /\bSET\b/i.test(topLevel) && !/\bON\s+UPDATE\b/i.test(limiting) && unfiltered) {
    return 'UPDATE statement without a WHERE clause detected on production database.';
  }

  return null;
}

/**
 * Normalizes MongoDB raw commands (JSON, db.runCommand, db.<coll>.find).
 */
export function normalizeMongoCommand(sqlOrCommand: string): string {
  const trimmed = sqlOrCommand.trim();
  if (trimmed.startsWith('{')) {
    // Strip trailing semicolons and trailing whitespace from raw JSON objects
    return trimmed.replace(/[\s;]+$/, '');
  }

  // db.runCommand({ ... }) - allow multiple semicolons and whitespace after closing parenthesis
  const runCommandMatch = trimmed.match(/^db\.runCommand\s*\(\s*(\{[\s\S]*\})\s*\)[\s;]*$/);
  if (runCommandMatch) {
    return runCommandMatch[1];
  }

  // db.<coll>.find(...) - allow multiple semicolons and whitespace after closing parenthesis
  const findMatch = trimmed.match(/^db\.([a-zA-Z0-9_]+)\.find\s*\(\s*(\{[\s\S]*\})?\s*\)[\s;]*$/);
  if (findMatch) {
    const collection = findMatch[1];
    const filterStr = findMatch[2];
    if (filterStr) {
      try {
        const filter = JSON.parse(filterStr);
        return JSON.stringify({ find: collection, filter });
      } catch {
        return JSON.stringify({ find: collection });
      }
    }
    return JSON.stringify({ find: collection });
  }

  return trimmed;
}

export class QueryExecutor {
  private static instance: QueryExecutor | null = null;
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;
  private activeQueries: Map<string, ActiveQueryState> = new Map();
  private editorLanes: Map<string, EditorLane> = new Map();

  constructor(connectionManager?: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager || ConnectionManager.getInstance();
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  public static getInstance(connectionManager?: ConnectionManager, historyLogger?: HistoryLogger): QueryExecutor {
    if (!QueryExecutor.instance) {
      QueryExecutor.instance = new QueryExecutor(connectionManager, historyLogger);
    }
    return QueryExecutor.instance;
  }

  public static resetInstance(): void {
    QueryExecutor.instance = null;
  }

  /**
   * Executes SQL or MongoDB commands sequentially, tracking duration,
   * enforcing row limits, supporting cancellation, and logging history.
   */
  public async execute(options: QueryExecuteOptions): Promise<QueryExecutionResponse> {
    const queryId = options.queryId || crypto.randomUUID();
    const totalStart = performance.now();

    this.activeQueries.set(queryId, {
      queryId,
      sessionId: options.sessionId,
      cancelled: false,
      startTime: Date.now(),
    });

    let endTurn: (() => void) | undefined;
    try {
      let session = this.connectionManager.getSession(options.sessionId);
      if (!session) {
        return {
          queryId,
          success: false,
          totalExecutionTimeMs: 0,
          results: [],
          error: `Session not found: ${options.sessionId}`,
        };
      }

      const dialect = session.profile.dialect;
      const sessionName = session.profile.name || session.profileId;

      // Determine statements
      let statements: string[];
      const isMongo = dialect === 'mongodb' || options.sql.trim().startsWith('{');

      if (isMongo) {
        statements = [normalizeMongoCommand(options.sql)];
      } else {
        statements = splitSqlStatements(options.sql, toSplitDialect(dialect));
      }

      if (statements.length === 0) {
        return {
          queryId,
          success: true,
          totalExecutionTimeMs: 0,
          results: [],
        };
      }

      // Read-Only Mode enforcement
      if (session.profile.readOnly === true) {
        const writeStmt = statements.find((stmt) => isWriteOrDdlStatement(stmt, toSplitDialect(dialect)));
        if (writeStmt) {
          const readOnlyMsg = `Blocked by Read-Only mode: write or DDL statements are not allowed on "${sessionName}".`;
          return {
            queryId,
            success: false,
            totalExecutionTimeMs: Math.round(performance.now() - totalStart),
            results: [],
            error: readOnlyMsg,
          };
        }
      }

      // Production Safe Guard enforcement
      const isProd =
        session.profile.environment === 'production' ||
        (session.profile.environment as string) === 'prod';
      if (isProd && !options.confirmedDangerous && !isMongo) {
        for (const stmt of statements) {
          const warningMessage = detectDangerousProductionSql(stmt, toSplitDialect(dialect));
          if (warningMessage) {
            return {
              queryId,
              success: false,
              totalExecutionTimeMs: 0,
              results: [],
              requiresConfirmation: true,
              warningMessage,
              error: warningMessage,
            };
          }
        }
      }

      const database = options.database?.trim();
      const onEditor = this.usesEditorSession(options, dialect);
      let connectionNotice: string | undefined;
      try {
        if (onEditor) {
          const turn = this.takeTurn(options.sessionId, options.editorId!);
          // not awaited when free: a release arriving now must find the connection being opened
          endTurn = turn instanceof Promise ? await turn : turn;
          if (this.activeQueries.get(queryId)?.cancelled) {
            return { queryId, success: true, totalExecutionTimeMs: 0, results: [], cancelled: true };
          }
          const editor = await this.connectionManager.getEditorSession(options.sessionId, options.editorId!, database);
          session = editor;
          if (editor.reopened) connectionNotice = CONNECTION_REOPENED;
          // each run starts in the tab's database; the script's own USE holds until the run ends
          if (dialect === 'mysql' && database) await session.adapter.query(useStatement(database));
        } else if (dialect !== 'mysql') {
          session = this.connectionManager.getSessionFor(options.sessionId, database)!;
        }
      } catch (err: any) {
        return {
          queryId,
          success: false,
          totalExecutionTimeMs: Math.round(performance.now() - totalStart),
          results: [],
          error: err?.message || String(err),
          connectionNotice,
        };
      }
      // MySQL without a tab shares one connection: each statement runs right after a USE of this,
      // which the script's own USE changes
      let currentDatabase = dialect === 'mysql' && !onEditor ? database : undefined;

      const effectiveTimeoutMs =
        options.queryTimeoutMs && options.queryTimeoutMs > 0
          ? options.queryTimeoutMs
          : session.profile.queryTimeoutMs && session.profile.queryTimeoutMs > 0
            ? session.profile.queryTimeoutMs
            : 0;

      const effectiveLimit =
        options.limit && options.limit > 0
          ? options.limit
          : options.defaultRowLimit && options.defaultRowLimit > 0
            ? options.defaultRowLimit
            : options.displayLimit && options.displayLimit > 0
              ? options.displayLimit
              : 0;

      const results: QueryStatementResult[] = [];
      let hasError = false;
      let errorMessage: string | undefined;
      let wasCancelled = false;

      for (let i = 0; i < statements.length; i++) {
        // Pre-statement cancellation check
        const activeState = this.activeQueries.get(queryId);
        if (activeState?.cancelled) {
          wasCancelled = true;
          break;
        }

        const stmtSql = statements[i];
        const adapter = currentDatabase
          ? this.connectionManager.getSessionFor(options.sessionId, currentDatabase)!.adapter
          : session.adapter;
        if (activeState) activeState.adapter = adapter;
        const statementStart = performance.now();

        try {
          const cleanSql = isMongo ? stmtSql : stripLeadingComments(stmtSql, toSplitDialect(dialect));
          const sqlToExecute = cleanSql.length > 0 ? cleanSql : stmtSql;
          const execSql =
            !isMongo && effectiveLimit > 0
              ? applySafeSelectLimit(sqlToExecute, dialect, effectiveLimit).sql
              : sqlToExecute;

          // MongoDB cannot take the limit in the text: its adapter reads the cursor up to it
          const mongo = adapter as Partial<Pick<MongoAdapter, 'queryDocuments'>>;
          const rawResultPromise: Promise<QueryResult> = mongo.queryDocuments
            ? mongo.queryDocuments.call(adapter, execSql, effectiveLimit, queryId)
            : adapter.queryWithCancelToken
              ? adapter.queryWithCancelToken(execSql, undefined, queryId)
              : adapter.query(execSql);

          let rawResult: QueryResult;
          if (effectiveTimeoutMs > 0) {
            let timer: ReturnType<typeof setTimeout> | null = null;
            try {
              const timeoutPromise = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  try {
                    this.cancel(queryId);
                  } catch {
                    // ignore cancel errors on timeout
                  }
                  reject(new Error(`Query timed out after ${effectiveTimeoutMs} ms`));
                }, effectiveTimeoutMs);
              });
              rawResult = await Promise.race([rawResultPromise, timeoutPromise]);
            } finally {
              if (timer !== null) {
                clearTimeout(timer);
              }
            }
          } else {
            rawResult = await rawResultPromise;
          }
          const rawDuration = performance.now() - statementStart;
          const executionTimeMs = Math.max(1, Math.round(rawDuration));

          let rows: Record<string, any>[] = rawResult.rows || [];
          let affectedRows = rawResult.affectedRows;
          const insertId = rawResult.insertId;

          // A MongoDB cursor with a non-zero id has more rows on the server
          const mongoHasMore =
            isMongo && rows.length === 1 && Boolean(Number(rows[0]?.cursor?.id ?? 0));

          // MongoDB cursor unpacking
          if (isMongo && rows.length === 1 && rows[0]?.cursor?.firstBatch && Array.isArray(rows[0].cursor.firstBatch)) {
            rows = rows[0].cursor.firstBatch;
            affectedRows = rows.length;
          }

          const fetchedCount = rows.length;

          // Enforce row limit if specified (limit + 1 probe detects truncation)
          let truncated = false;
          let appliedLimit: number | undefined;
          if (effectiveLimit > 0 && rows.length > effectiveLimit) {
            rows = rows.slice(0, effectiveLimit);
            truncated = true;
            appliedLimit = effectiveLimit;
          }

          if (mongoHasMore) truncated = true;

          // Infer column metadata
          let columns: QueryColumnMeta[] = [];
          if (rawResult.fields && Array.isArray(rawResult.fields) && rawResult.fields.length > 0) {
            columns = rawResult.fields.map((f) => ({
              name: f.name,
              type: f.type,
            }));
          } else if (rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null) {
            columns = Object.keys(rows[0]).map((name) => ({ name }));
          }

          const statementResult: QueryStatementResult = {
            statementIndex: i,
            sql: stmtSql,
            rows,
            ...(!truncated ? { totalRowCount: fetchedCount } : {}),
            columns,
            affectedRows: affectedRows !== undefined ? affectedRows : rows.length,
            insertId,
            executionTimeMs,
            ...(truncated ? { truncated: true, appliedLimit } : {}),
          };

          results.push(statementResult);

          // MySQL CALL: each further result set is its own result of the same statement
          for (const set of rawResult.moreResultSets ?? []) {
            const cut = effectiveLimit > 0 && set.rows.length > effectiveLimit;
            const setRows = cut ? set.rows.slice(0, effectiveLimit) : set.rows;
            results.push({
              statementIndex: i,
              sql: stmtSql,
              rows: setRows,
              ...(!cut ? { totalRowCount: set.rows.length } : {}),
              columns: (set.fields ?? []).map((f) => ({ name: f.name, type: f.type })),
              affectedRows: setRows.length,
              executionTimeMs,
              ...(cut ? { truncated: true, appliedLimit: effectiveLimit } : {}),
            });
          }

          if (currentDatabase || (dialect === 'mysql' && !onEditor)) {
            // the server has accepted it, so only the name matters (a comment may follow)
            const use = sqlToExecute.match(/^USE\s+(?:`((?:[^`]|``)+)`|([^\s;`#]+))/i);
            if (use) currentDatabase = use[1]?.replace(/``/g, '`') ?? use[2];
          }

          // Log execution success
          await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, stmtSql).catch(() => {});
        } catch (err: any) {
          // A version comment the server is too old for leaves nothing to run
          if (dialect === 'mysql' && err?.code === 'ER_EMPTY_QUERY') continue;

          const rawDuration = performance.now() - statementStart;
          const executionTimeMs = Math.max(1, Math.round(rawDuration));
          const errText = err?.message || String(err);
          const errCode = err?.code || err?.errorCode;

          const statementResult: QueryStatementResult = {
            statementIndex: i,
            sql: stmtSql,
            rows: [],
            columns: [],
            executionTimeMs,
            error: errText,
            errorCode: errCode,
          };

          results.push(statementResult);
          hasError = true;
          errorMessage = errText;

          // Log execution error
          await this.historyLogger.logError(sessionName, dialect, executionTimeMs, stmtSql, err).catch(() => {});

          // Capture cancellation state if query was cancelled during statement execution
          if (this.activeQueries.get(queryId)?.cancelled) {
            wasCancelled = true;
          }

          // Stop executing subsequent statements on error
          break;
        }

        // Post-statement cancellation check
        const postActiveState = this.activeQueries.get(queryId);
        if (postActiveState?.cancelled) {
          wasCancelled = true;
          break;
        }
      }

      const totalDuration = performance.now() - totalStart;
      const totalExecutionTimeMs = Math.max(1, Math.round(totalDuration));

      const isCancelled = wasCancelled || Boolean(this.activeQueries.get(queryId)?.cancelled);

      if (isCancelled) {
        return {
          queryId,
          success: !hasError,
          totalExecutionTimeMs,
          results,
          cancelled: true,
          error: errorMessage,
          connectionNotice,
        };
      }

      return {
        queryId,
        success: !hasError,
        totalExecutionTimeMs,
        results,
        error: errorMessage,
        connectionNotice,
      };
    } finally {
      endTurn?.();
      this.activeQueries.delete(queryId);
    }
  }

  /**
   * Re-runs a single read-only statement and writes every row to a file from the main process.
   * Every format is written batch by batch; XLS / XLSX stop at Excel's row limits.
   * With payload.queryId set, cancel(queryId) stops the export and leaves no file behind.
   */
  public async exportQueryResult(
    payload: QueryExportPayload,
    parentWindow?: BrowserWindow | null
  ): Promise<ExportResult> {
    const abort = new AbortController();
    const { queryId } = payload;
    if (queryId) {
      this.activeQueries.set(queryId, {
        queryId,
        sessionId: payload.sessionId,
        cancelled: false,
        startTime: Date.now(),
        abort,
      });
    }
    try {
      const result = await this.runExport(payload, abort.signal, parentWindow);
      // A cancelled driver reports its own error text; report the cancellation instead
      return abort.signal.aborted && !result.success ? { success: false, cancelled: true } : result;
    } finally {
      if (queryId) this.activeQueries.delete(queryId);
    }
  }

  private async runExport(
    payload: QueryExportPayload,
    signal: AbortSignal,
    parentWindow?: BrowserWindow | null
  ): Promise<ExportResult> {
    let endTurn: (() => void) | undefined;
    try {
      const base = this.connectionManager.getSession(payload.sessionId);
      if (!base) {
        return { success: false, error: `Session not found: ${payload.sessionId}` };
      }
      const dialect = base.profile.dialect;
      const isMongo = dialect === 'mongodb' || payload.sql.trim().startsWith('{');
      const statements = isMongo
        ? [normalizeMongoCommand(payload.sql)]
        : splitSqlStatements(payload.sql, toSplitDialect(dialect));
      if (statements.length !== 1) {
        return { success: false, error: 'Export requires exactly one statement.' };
      }
      const sql = isMongo
        ? statements[0]
        : stripLeadingComments(statements[0], toSplitDialect(dialect)).replace(/[\s;]+$/, '');

      // Exporting re-executes the statement, so anything that could write is refused
      if (isWriteOrDdlStatement(sql, toSplitDialect(dialect))) {
        return { success: false, error: 'Only read-only statements can be exported with All rows.' };
      }

      const format = payload.format;
      if (!['csv', 'json', 'sql', 'xlsx', 'xls'].includes(format)) {
        return { success: false, error: `Unsupported export format: ${format}` };
      }

      let targetPath = payload.filePath?.trim();
      if (!targetPath) {
        const { dialog } = await import('electron');
        const dialogResult = await dialog.showSaveDialog(parentWindow || (undefined as any), {
          title: `Export to ${format.toUpperCase()}`,
          defaultPath: `${payload.tableName?.trim() || 'export'}.${format}`,
          filters: [{ name: format.toUpperCase(), extensions: [format] }],
        });
        if (dialogResult.canceled || !dialogResult.filePath) {
          return { success: false, cancelled: true };
        }
        targetPath = dialogResult.filePath;
      }
      if (signal.aborted) {
        return { success: false, cancelled: true };
      }

      // The shown result's tab may have released or left that connection: export never opens one
      const database = payload.database?.trim();
      let session: ActiveSession | undefined;
      if (this.usesEditorSession(payload, dialect)) {
        const turn = this.takeTurn(payload.sessionId, payload.editorId!);
        endTurn = turn instanceof Promise ? await turn : turn;
        if (signal.aborted) return { success: false, cancelled: true };
        // looked up after the wait: the connection may have changed meanwhile
        session = this.connectionManager.peekEditorSession(payload.sessionId, payload.editorId!, database);
        if (!session) endTurn();
      }
      if (session && dialect === 'mysql' && database) await session.adapter.query(useStatement(database));
      session ??= this.connectionManager.getSessionFor(payload.sessionId, database)!;
      const state = payload.queryId ? this.activeQueries.get(payload.queryId) : undefined;
      if (state) state.adapter = session.adapter;

      const readBatches = async (onBatch: StreamBatchHandler): Promise<void> => {
        if (session.adapter.streamQuery) {
          await session.adapter.streamQuery(sql, onBatch, {
            batchSize: EXPORT_CHUNK_SIZE,
            queryId: payload.queryId,
            database: payload.database,
            signal,
          });
          return;
        }
        await this.readPages(session.adapter, dialect, sql, isMongo, payload.database, signal, onBatch);
      };

      const exporter = new ResultExporter();
      const exportPayload = (rows: Record<string, any>[], columns?: string[]): ExportPayload => ({
        format,
        rows,
        columns: columns?.length ? columns : undefined,
        tableName: payload.tableName,
        dialect: payload.dialect ?? dialect,
        filePath: targetPath,
      });

      const targetDir = path.dirname(targetPath);
      if (targetDir && !fs.existsSync(targetDir)) {
        await fs.promises.mkdir(targetDir, { recursive: true });
      }

      // Write to a temp file so a failed export never leaves a partial or clobbered target
      const tempPath = `${targetPath}.part`;
      let rowCount = 0;
      let truncatedCells = 0;
      let lastProgress = -Infinity;
      const handle = await fs.promises.open(tempPath, 'w');
      try {
        let first = true;
        let header: string[] = [];
        // Columns are fixed by the first batch; schemaless rows must not add fields afterwards
        const headerFor = (rows: Record<string, any>[], names: string[]) => {
          if (first) {
            header = names.length ? names : resolveColumns(exportPayload(rows));
          } else if (!names.length) {
            const extra = resolveColumns(exportPayload(rows)).find((k) => !header.includes(k));
            if (extra !== undefined) {
              throw new Error(`Field "${extra}" appears after the header row was written. Export as JSON instead.`);
            }
          }
          return header;
        };
        const sheet =
          format === 'xlsx' || format === 'xls'
            ? await createSpreadsheetWriter(format, handle, {
                tableName: payload.tableName,
                dialect: payload.dialect ?? dialect,
              })
            : undefined;

        const writeSlice = async (rows: Record<string, any>[], names: string[], columns: string[]) => {
          let text = '';
          if (sheet) {
            // Binary cells become hex text first, so the length limit applies to what is written
            const hexRows = rows.map((row) =>
              Object.fromEntries(Object.entries(row).map(([key, v]) => [key, binaryToHex(v) ?? v]))
            );
            const cut = truncateExcelCells(hexRows, columns, jsonSafeReplacer);
            truncatedCells += cut.truncatedCells;
            await sheet.writeRows(columns, cut.rows);
          } else if (format === 'csv') {
            const csv = exporter.generateCsv(exportPayload(rows, columns));
            // Later batches drop the BOM and header line
            if (first) text = csv;
            else if (rows.length) text = csv.slice(csv.indexOf('\r\n') + 2);
          } else if (format === 'json') {
            if (first) text = '[';
            if (rows.length) {
              // Strip the surrounding "[\n" and "\n]" of each batch
              text += (first ? '\n' : ',\n') + exporter.generateJson(exportPayload(rows)).slice(2, -2);
            }
          } else if (rows.length || first) {
            text = (first ? '' : '\n') + exporter.generateSql(exportPayload(rows, names));
          }
          first = false;
          rowCount += rows.length;
          if (text) await handle.writeFile(text);
        };
        await readBatches(async (rows, names) => {
          // Taken from the whole batch, before it is sliced
          const columns = format === 'json' || format === 'sql' ? names : headerFor(rows, names);
          for (const slice of sliceBySize(rows)) {
            await writeSlice(slice, names, columns);
          }
          const { queryId } = payload;
          if (queryId && parentWindow && !parentWindow.isDestroyed() && !signal.aborted) {
            const now = Date.now();
            if (now - lastProgress >= 250) {
              lastProgress = now;
              parentWindow.webContents.send(IPC_CHANNELS.RESULT_EXPORT_PROGRESS, { queryId, rowCount });
            }
          }
        });
        await sheet?.finish();
        if (format === 'json') await handle.writeFile(rowCount ? '\n]' : ']');
        await handle.close();
        if (signal.aborted) throw new Error('Query cancelled');
        await fs.promises.rename(tempPath, targetPath);
      } catch (err) {
        await handle.close().catch(() => {});
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw err;
      }

      const stat = await fs.promises.stat(targetPath);
      return {
        success: true,
        filePath: targetPath,
        rowCount,
        fileSizeBytes: stat.size,
        ...(truncatedCells ? { truncatedCells } : {}),
      };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    } finally {
      endTurn?.();
    }
  }

  /**
   * LIMIT/OFFSET fallback for adapters without streamQuery. Without a unique ORDER BY,
   * the server does not guarantee stable order between pages.
   */
  private async readPages(
    adapter: IDatabaseAdapter,
    dialect: DatabaseDialect,
    sql: string,
    isMongo: boolean,
    database: string | undefined,
    signal: AbortSignal,
    onBatch: StreamBatchHandler
  ): Promise<void> {
    const isSelect = /^(SELECT|WITH)\b/i.test(sql);
    const useSql =
      dialect === 'mysql' && database && database.trim() !== ''
        ? `USE \`${database.trim().replace(/`/g, '``')}\`;`
        : null;
    // Append paging directly (keeps ORDER BY); wrap only when the statement has its own LIMIT
    const base =
      isSelect && applySafeSelectLimit(sql, dialect, 1).applied
        ? sql
        : `SELECT * FROM (\n${sql}\n) AS unwalldb_export`;

    for (let offset = 0; ; offset += EXPORT_CHUNK_SIZE) {
      if (signal.aborted) throw new Error('Query cancelled');
      // Queue USE and the page together: other tabs share this connection and may switch database
      const [, res] = await Promise.all([
        useSql ? adapter.query(useSql) : null,
        adapter.query(isSelect ? `${base}\nLIMIT ${EXPORT_CHUNK_SIZE} OFFSET ${offset}` : sql),
      ]);
      let rows: Record<string, any>[] = res.rows || [];
      if (isMongo && rows.length === 1 && Array.isArray(rows[0]?.cursor?.firstBatch)) {
        if (Number(rows[0].cursor.id ?? 0)) {
          throw new Error('MongoDB result spans multiple batches and cannot be exported in full.');
        }
        rows = rows[0].cursor.firstBatch;
      }
      if (isSelect && rows.length > EXPORT_CHUNK_SIZE) {
        throw new Error('Paging LIMIT was not applied to this statement.');
      }
      await onBatch(rows, res.fields?.map((f) => f.name) ?? []);
      if (!isSelect || rows.length < EXPORT_CHUNK_SIZE) break;
    }
  }

  /**
   * Cancels an in-flight query by queryId and triggers server-side cancellation if supported.
   */
  public cancel(queryId: string): QueryCancelResponse {
    const active = this.activeQueries.get(queryId);
    if (active) {
      active.cancelled = true;
      active.abort?.abort();
      const adapter = active.adapter ?? this.connectionManager.getSession(active.sessionId)?.adapter;
      adapter?.cancelQuery?.(queryId).catch(() => {});
      return { queryId, cancelled: true };
    }
    return { queryId, cancelled: false };
  }

  /** Closes the connection of an editor tab; anything open on it is rolled back */
  public async releaseEditor(sessionId: string, editorId: string): Promise<void> {
    const key = `${sessionId}\n${editorId}`;
    const lane = this.editorLanes.get(key);
    if (lane) lane.released = true;
    this.editorLanes.delete(key);
    await this.connectionManager.releaseEditorSession(sessionId, editorId);
  }

  /**
   * One thing at a time on an editor connection: a USE, BEGIN or ROLLBACK of an explain or export must
   * not land in the middle of a run. Resolves to the function that ends the turn.
   */
  private takeTurn(sessionId: string, editorId: string): (() => void) | Promise<() => void> {
    const key = `${sessionId}\n${editorId}`;
    const busy = this.editorLanes.get(key);
    const lane = busy ?? { tail: Promise.resolve(), released: false };
    this.editorLanes.set(key, lane);
    const previous = lane.tail;
    let done!: () => void;
    const mine = new Promise<void>((resolve) => (done = resolve));
    const tail = previous.then(() => mine);
    lane.tail = tail;
    const end = () => {
      done();
      if (lane.tail === tail && this.editorLanes.get(key) === lane) this.editorLanes.delete(key);
    };
    if (!busy) return end;
    return previous.then(() => {
      if (!lane.released) return end;
      end();
      throw new Error('The editor connection was closed before this could run');
    });
  }

  private usesEditorSession(options: { editorId?: string }, dialect: DatabaseDialect): boolean {
    return Boolean(options.editorId) && (dialect === 'mysql' || dialect === 'postgres');
  }

  /** For explain: the tab's connection, opened if need be. The re-open notice is left for execute */
  private async sessionFor(
    options: { sessionId: string; database?: string; editorId?: string },
    dialect: DatabaseDialect
  ) {
    const database = options.database?.trim();
    if (!this.usesEditorSession(options, dialect)) {
      return this.connectionManager.getSessionFor(options.sessionId, database)!;
    }
    const session = await this.connectionManager.getEditorSession(options.sessionId, options.editorId!, database, true);
    if (dialect === 'mysql' && database) await session.adapter.query(useStatement(database));
    return session;
  }

  /**
   * Generates an execution plan (EXPLAIN) for SQL or MongoDB queries and flags full table scans.
   */
  public async explain(options: QueryExecuteOptions): Promise<QueryExplainResponse> {
    const start = performance.now();
    const base = this.connectionManager.getSession(options.sessionId);
    if (!base) {
      return {
        success: false,
        sql: options.sql,
        dialect: 'sqlite',
        nodes: [],
        hasFullTableScan: false,
        warnings: [],
        rawRows: [],
        executionTimeMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    const dialect: DatabaseDialect = base.profile.dialect;
    const isMongo = dialect === 'mongodb' || options.sql.trim().startsWith('{');

    const splitDialect = toSplitDialect(dialect);
    let cleanSql = isMongo
      ? normalizeMongoCommand(options.sql)
      : stripLeadingComments(options.sql, splitDialect);
    if (!isMongo) {
      const stmts = splitSqlStatements(cleanSql, splitDialect);
      cleanSql = stmts.length > 0 ? stripLeadingComments(stmts[0], splitDialect) : '';
    }

    if (!cleanSql) {
      return {
        success: false,
        sql: options.sql,
        dialect,
        nodes: [],
        hasFullTableScan: false,
        warnings: [],
        rawRows: [],
        executionTimeMs: 0,
        error: 'No SQL or command provided to explain',
      };
    }

    // Safety guard: reject destructive DDL or multi-statement injection in SQL EXPLAIN
    if (!isMongo) {
      const upper = maskSql(cleanSql, splitDialect).trim().toUpperCase();
      if (/^(DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE)\b/.test(upper)) {
        return {
          success: false,
          sql: cleanSql,
          dialect,
          nodes: [],
          hasFullTableScan: false,
          warnings: [],
          rawRows: [],
          executionTimeMs: 0,
          error: 'EXPLAIN only supports DML/query statements (SELECT, WITH, INSERT, UPDATE, DELETE)',
        };
      }
    }

    // What runs. A plan the app asks for itself never runs the statement; anything else that could
    // (ANALYZE, or a command passed on as typed) must get through the read-only guard first.
    const sqlDialect = dialect === 'mysql' || dialect === 'postgres' ? dialect : undefined;
    const bare = sqlDialect && !isMongo ? BARE_EXPLAIN.exec(cleanSql) : null;
    const statement = bare ? cleanSql.slice(bare[0].length) : cleanSql;
    const measure = Boolean(sqlDialect && (options.analyze || bare?.[1] || bare?.[2]));
    const planned = Boolean(sqlDialect && !isMongo && PLANNABLE.test(statement));
    const passedOn = /^EXPLAIN\b/i.test(cleanSql) ? cleanSql : `EXPLAIN ${cleanSql}`;
    let measurable = false;
    if (!isMongo && (measure || !planned)) {
      try {
        if (measure) {
          if (!MEASURABLE.test(statement)) throw new Error();
          assertReadOnly(dialect, statement);
        } else if (dialect !== 'sqlite' || /^EXPLAIN\b/i.test(cleanSql)) {
          assertReadOnly(dialect, dialect === 'sqlite' ? cleanSql : passedOn);
        }
        if (measure && !canMeasureOn(dialect, base.serverInfo?.version)) {
          throw new Error('Measuring needs MySQL 8.0.18 or later');
        }
      } catch (err: any) {
        const refused = base.profile.readOnly
          ? err?.message || 'Blocked by Read-Only mode on this connection.'
          : err?.message && !/Read-Only mode/.test(err.message)
            ? err.message
            : 'Explain runs only read-only statements, and ANALYZE executes the statement. Nothing was run.';
        return {
          success: false,
          sql: cleanSql,
          dialect,
          nodes: [],
          hasFullTableScan: false,
          warnings: [],
          rawRows: [],
          executionTimeMs: 0,
          error: refused,
        };
      }
    }
    if (planned && MEASURABLE.test(statement) && canMeasureOn(dialect, base.serverInfo?.version)) {
      try {
        assertReadOnly(dialect, statement);
        measurable = true;
      } catch {
        // it writes: offered no measuring
      }
    }

    // registered before the wait for a turn, so Stop works while waiting too
    const queryId = options.queryId;
    const state: ActiveQueryState | undefined = queryId
      ? { queryId, sessionId: options.sessionId, cancelled: false, startTime: Date.now() }
      : undefined;
    if (state) this.activeQueries.set(state.queryId, state);
    const stopped = (): QueryExplainResponse => ({
      success: false,
      cancelled: true,
      sql: cleanSql,
      dialect,
      nodes: [],
      hasFullTableScan: false,
      warnings: [],
      rawRows: [],
      executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
    });

    let endTurn: (() => void) | undefined;
    let closeJob: (() => Promise<void>) | undefined;
    try {
      let explainCommand: string;
      if (dialect === 'sqlite') {
        explainCommand = /^EXPLAIN\b/i.test(cleanSql) ? cleanSql : `EXPLAIN QUERY PLAN ${cleanSql}`;
      } else if (dialect === 'mysql') {
        explainCommand = measure
          ? `EXPLAIN ANALYZE ${statement}`
          : planned
            ? `EXPLAIN FORMAT=JSON ${statement}`
            : passedOn;
      } else if (dialect === 'postgres') {
        explainCommand = measure
          ? `EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${statement}`
          : planned
            ? `EXPLAIN (VERBOSE, FORMAT JSON) ${statement}`
            : passedOn;
      } else {
        // MongoDB: parse JSON command or .explain()
        let parsedCmd: Record<string, any>;
        try {
          parsedCmd = JSON.parse(cleanSql);
        } catch {
          return {
            success: false,
            sql: cleanSql,
            dialect,
            nodes: [],
            hasFullTableScan: false,
            warnings: [],
            rawRows: [],
            executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
            error: 'Invalid MongoDB command JSON for EXPLAIN',
          };
        }
        explainCommand = parsedCmd.explain ? JSON.stringify(parsedCmd) : JSON.stringify({ explain: parsedCmd });
      }

      if (!measure && this.usesEditorSession(options, dialect)) {
        const turn = this.takeTurn(options.sessionId, options.editorId!);
        endTurn = turn instanceof Promise ? await turn : turn;
      }
      if (state?.cancelled) return stopped();
      let session: ActiveSession;
      if (measure) {
        // a connection of its own, where the server itself refuses writes, those of functions too
        const job = await this.connectionManager.openJobSession(options.sessionId, options.database?.trim());
        closeJob = job.close;
        session = job.session;
        await session.adapter.query('START TRANSACTION READ ONLY');
      } else {
        session = await this.sessionFor(options, dialect);
      }
      if (state?.cancelled) return stopped();
      if (state) state.adapter = session.adapter;

      const rawResult: QueryResult = session.adapter.queryWithCancelToken
        ? await session.adapter.queryWithCancelToken(explainCommand, undefined, queryId)
        : await session.adapter.query(explainCommand);
      // a killed MySQL SLEEP() answers with a normal result
      if (state?.cancelled) return stopped();
      const rawRows = rawResult.rows || [];
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));

      let nodes: ExplainPlanNode[];
      let hints: string[] = [];
      if (sqlDialect && (measure || planned)) {
        const parse = dialect === 'postgres' ? parsePostgresPlan : measure ? parseMysqlTree : parseMysqlJson;
        let tree = parse(rawRows);
        // a shape this does not know: the plain table, or a measured plan's own text
        if (!tree && !measure) {
          tree = parseExplainNodes(dialect, (await session.adapter.query(`EXPLAIN ${statement}`)).rows);
        }
        nodes = tree ?? [];
        hints = await planHints(sqlDialect, nodes, session.adapter, statement);
      } else {
        nodes = parseExplainNodes(dialect, rawRows);
      }
      const hasFullTableScan = nodes.some((n) => n.isFullScan);
      const warnings: string[] = [];
      if (hasFullTableScan) {
        warnings.push('Full table scan detected');
      }

      return {
        success: true,
        sql: cleanSql,
        dialect,
        nodes,
        hasFullTableScan,
        warnings,
        rawRows,
        executionTimeMs,
        hints,
        measurable,
        measured: measure,
      };
    } catch (err: any) {
      if (state?.cancelled) return stopped();
      return {
        success: false,
        sql: cleanSql,
        dialect,
        nodes: [],
        hasFullTableScan: false,
        warnings: [],
        rawRows: [],
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    } finally {
      if (state) this.activeQueries.delete(state.queryId);
      // closing the connection rolls the read-only transaction back
      await closeJob?.().catch(() => {});
      endTurn?.();
    }
  }

  /**
   * Opens a .sql file from disk (or via native Electron file dialog if filePath is omitted),
   * stripping UTF-8 BOM if present.
   */
  public async openSqlFile(
    filePath?: string,
    parentWindow?: BrowserWindow | null
  ): Promise<SqlFileOpenResult> {
    let targetPath = filePath;

    if (!targetPath) {
      const { dialog, BrowserWindow: ElectronBrowserWindow } = await import('electron');
      const win = parentWindow ?? ElectronBrowserWindow.getAllWindows()[0];
      const dialogOpts: Electron.OpenDialogOptions = {
        title: 'Open SQL File',
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      };
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);

      if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
        return { success: false, cancelled: true };
      }
      targetPath = res.filePaths[0];
    }

    try {
      let content = fs.readFileSync(targetPath, 'utf8');
      if (content.charCodeAt(0) === 0xfeff) {
        content = content.slice(1);
      }
      return {
        success: true,
        filePath: targetPath,
        content,
      };
    } catch (err: any) {
      return {
        success: false,
        filePath: targetPath,
        error: err?.message || String(err),
      };
    }
  }

  /**
   * Saves SQL content to disk (or via native Electron save dialog if payload.filePath is omitted).
   */
  public async saveSqlFile(
    payload: SqlFileSavePayload,
    parentWindow?: BrowserWindow | null
  ): Promise<SqlFileSaveResult> {
    let targetPath = payload.filePath;

    if (!targetPath) {
      const { dialog, BrowserWindow: ElectronBrowserWindow } = await import('electron');
      const win = parentWindow ?? ElectronBrowserWindow.getAllWindows()[0];
      const dialogOpts: Electron.SaveDialogOptions = {
        title: 'Save SQL File',
        defaultPath: payload.defaultFileName || 'query.sql',
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      };
      const res = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts);

      if (res.canceled || !res.filePath) {
        return { success: false, cancelled: true };
      }
      targetPath = res.filePath;
    }

    try {
      const saveDir = path.dirname(targetPath);
      if (saveDir && !fs.existsSync(saveDir)) {
        fs.mkdirSync(saveDir, { recursive: true });
      }
      fs.writeFileSync(targetPath, payload.content, 'utf8');
      const fileSizeBytes = Buffer.byteLength(payload.content, 'utf8');
      return {
        success: true,
        filePath: targetPath,
        fileSizeBytes,
      };
    } catch (err: any) {
      return {
        success: false,
        filePath: targetPath,
        error: err?.message || String(err),
      };
    }
  }
}

/**
 * Parses dialect-specific EXPLAIN rows into normalized ExplainPlanNode[].
 */
export function parseExplainNodes(
  dialect: DatabaseDialect,
  rawRows: Record<string, any>[]
): ExplainPlanNode[] {
  if (!rawRows || rawRows.length === 0) return [];

  if (dialect === 'sqlite') {
    return rawRows.map((row, idx) => {
      const detail = String(row.detail ?? row.DETAIL ?? Object.values(row).join(' '));
      const isFullScan = /\bSCAN\b/i.test(detail) && !/\bSEARCH\b/i.test(detail);
      const targetMatch = detail.match(/\b(?:SCAN|SEARCH)\s+(?:TABLE\s+)?([^\s(]+)/i);
      return {
        id: row.id ?? idx,
        parentId: row.parent || undefined,
        operation: detail,
        target: targetMatch?.[1],
        isFullScan,
        raw: row,
      };
    });
  }

  if (dialect === 'mysql') {
    return rawRows.map((row, idx) => {
      const accessType = String(row.type ?? '').trim();
      const isFullScan = accessType.toUpperCase() === 'ALL';
      const selectType = String(row.select_type ?? 'SIMPLE');
      return {
        id: row.id ?? idx,
        operation: accessType ? `${selectType} (${accessType})` : selectType,
        target: row.table ? String(row.table) : undefined,
        isFullScan,
        rows: row.rows !== undefined && row.rows !== null ? Number(row.rows) : undefined,
        extra: row.Extra ?? row.extra ?? undefined,
        raw: row,
      };
    });
  }

  if (dialect === 'postgres') {
    return rawRows.map((row, idx) => {
      const planLine = String(
        row['QUERY PLAN'] ?? row.query_plan ?? row.plan ?? Object.values(row)[0] ?? ''
      );
      const isFullScan = /\bSeq Scan\b/i.test(planLine);
      const costMatch = planLine.match(/\(cost=[\d.]+\.\.([\d.]+)\s+rows=(\d+)/i);
      const targetMatch = planLine.match(/\bon\s+([^\s(]+)/i);
      const operation = planLine.replace(/\s*\(cost=.*$/, '').trim() || planLine;
      return {
        id: idx,
        operation,
        target: targetMatch?.[1],
        isFullScan,
        cost: costMatch ? Number(costMatch[1]) : undefined,
        rows: costMatch ? Number(costMatch[2]) : undefined,
        extra: costMatch ? planLine : undefined,
        raw: row,
      };
    });
  }

  // MongoDB
  const nodes: ExplainPlanNode[] = [];
  const walkMongoPlan = (planNode: any, parentNs?: string, parentId?: number) => {
    if (!planNode || typeof planNode !== 'object') return;
    let ownId = parentId;
    if (planNode.stage) {
      const stage = String(planNode.stage);
      ownId = nodes.length;
      nodes.push({
        id: ownId,
        parentId,
        operation: stage,
        target: planNode.indexName || parentNs,
        isFullScan: stage.toUpperCase() === 'COLLSCAN',
        rows:
          typeof planNode.nReturned === 'number'
            ? planNode.nReturned
            : typeof planNode.docsExamined === 'number'
              ? planNode.docsExamined
              : undefined,
        extra: planNode.filter ? JSON.stringify(planNode.filter) : undefined,
        raw: planNode,
      });
    }
    if (planNode.inputStage) {
      walkMongoPlan(planNode.inputStage, parentNs, ownId);
    }
    if (Array.isArray(planNode.inputStages)) {
      for (const child of planNode.inputStages) {
        walkMongoPlan(child, parentNs, ownId);
      }
    }
  };

  for (const row of rawRows) {
    const ns = row?.command?.find || row?.queryPlanner?.namespace;
    if (row?.queryPlanner?.winningPlan) {
      walkMongoPlan(row.queryPlanner.winningPlan, ns);
    } else if (row?.stage || row?.operation) {
      const op = String(row.stage || row.operation);
      nodes.push({
        id: nodes.length,
        operation: op,
        target: row.target || ns,
        isFullScan: op.toUpperCase() === 'COLLSCAN',
        rows: typeof row.rows === 'number' ? row.rows : undefined,
        raw: row,
      });
    }
  }
  return nodes;
}
