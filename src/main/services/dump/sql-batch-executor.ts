import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { dialog, BrowserWindow } from 'electron';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type {
  SqlBatchExecuteOptions,
  SqlBatchExecuteResult,
  SqlBatchErrorItem,
  JobControlAction,
  JobControlResult,
} from '../../../shared/types/dump-transfer';
import type { ConnectionManager } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';
import {
  createStatementSplitter,
  stripLeadingComments,
  toSplitDialect,
  type SplitDialect,
} from '../../../shared/sql/statement-splitter';

export interface StreamingSqlSplitter {
  feed: (chunk: string) => Promise<void>;
  flush: () => Promise<void>;
}

/** Async wrapper over the shared splitter: statements are handed over one at a time, in order */
export function createStreamingSqlSplitter(
  onStatement: (sql: string) => Promise<void> | void,
  dialect: SplitDialect = 'mysql'
): StreamingSqlSplitter {
  const ready: string[] = [];
  const splitter = createStatementSplitter(dialect, (statement) => ready.push(statement.text));
  const drain = async () => {
    for (const sql of ready.splice(0)) await onStatement(sql);
  };

  return {
    feed: async (chunk: string) => {
      splitter.feed(chunk);
      await drain();
    },
    flush: async () => {
      splitter.flush();
      await drain();
    },
  };
}

const INSERT_BATCH_MAX_ROWS = 500;
const INSERT_BATCH_MAX_BYTES = 512 * 1024;
const STMT_BATCH_MAX_COUNT = 100;
const STMT_BATCH_MAX_BYTES = 256 * 1024;

/**
 * Statements that may be joined into one SQLite/PostgreSQL round-trip. Anything else (PRAGMA, SELECT,
 * transaction control, VACUUM, ...) must run alone: SQLiteAdapter.query would execute only the first
 * statement of a batch that starts with SELECT/PRAGMA/EXPLAIN.
 */
const BATCHABLE_STATEMENT =
  /^(?:INSERT|UPDATE|DELETE|REPLACE|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX|VIEW)|CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:TEMP|TEMPORARY)\s+)?(?:TABLE|VIEW|(?:UNIQUE\s+)?INDEX(?!\s+CONCURRENTLY)))\b/i;

/** PostgreSQL statements that must not be wrapped: releasing our savepoint would also release theirs */
const PG_TX_CONTROL =
  /^(?:BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE\s+TRANSACTION|SET\s+TRANSACTION)\b/i;

/**
 * Returns the number of rows when `values` is nothing but `(..),(..)` groups, otherwise 0
 * (e.g. a trailing ON CONFLICT / ON DUPLICATE KEY / RETURNING clause, which cannot be merged).
 */
function countValueTuples(values: string, backslashEscapes: boolean): number {
  let depth = 0;
  let quote = '';
  let rows = 0;
  let expectGroup = true;
  for (let i = 0; i < values.length; i++) {
    const ch = values[i];
    if (quote) {
      if (ch === '\\' && backslashEscapes) i++;
      else if (ch === quote) quote = '';
    } else if (depth === 0) {
      if (ch === '(' && expectGroup) {
        depth = 1;
        expectGroup = false;
      } else if (ch === ',' && !expectGroup) {
        expectGroup = true;
      } else if (!/\s/.test(ch)) {
        return 0;
      }
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) rows++;
    }
  }
  return depth === 0 && !quote && !expectGroup ? rows : 0;
}

/**
 * Streaming Execute SQL Batch Engine (Phase 4 - Milestone 2)
 */
export class SqlBatchExecutor {
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;
  private readonly activeJobs = new Map<string, { status: 'running' | 'paused' | 'cancelled' | 'completed'; resumeResolvers: Array<() => void> }>();

  constructor(connectionManager: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager;
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  public controlJob(jobId: string, action: JobControlAction): JobControlResult {
    const job = this.activeJobs.get(jobId);
    if (!job || job.status === 'completed') {
      return { jobId, action, applied: false, status: job?.status };
    }
    if (action === 'pause' && job.status === 'running') {
      job.status = 'paused';
      return { jobId, action, applied: true, status: 'paused' };
    }
    if (action === 'resume' && job.status === 'paused') {
      job.status = 'running';
      const resolvers = job.resumeResolvers.splice(0, job.resumeResolvers.length);
      for (const r of resolvers) r();
      return { jobId, action, applied: true, status: 'running' };
    }
    if (action === 'cancel' && job.status !== 'cancelled') {
      job.status = 'cancelled';
      const resolvers = job.resumeResolvers.splice(0, job.resumeResolvers.length);
      for (const r of resolvers) r();
      return { jobId, action, applied: true, status: 'cancelled' };
    }
    return { jobId, action, applied: false, status: job.status };
  }

  private async checkJobControl(jobId: string): Promise<boolean> {
    const job = this.activeJobs.get(jobId);
    if (!job) return false;
    while (job.status === 'paused') {
      await new Promise<void>((resolve) => job.resumeResolvers.push(resolve));
    }
    return job.status === 'cancelled';
  }

  public async executeSqlFile(
    options: SqlBatchExecuteOptions,
    parentWindow?: BrowserWindow | null,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<SqlBatchExecuteResult> {
    const startTime = performance.now();
    const jobId = options.jobId || crypto.randomUUID();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);

    if (!session) {
      return {
        jobId,
        success: false,
        executedStatements: 0,
        succeededStatements: 0,
        failedStatements: 0,
        errors: [],
        elapsedMs: Math.round(performance.now() - startTime),
        error: `Invalid session ID: ${options.sessionId}`,
      };
    }

    let resolvedPath = options.filePath;
    if (!resolvedPath && options.sqlContent === undefined) {
      const dialogResult = await dialog.showOpenDialog(parentWindow || (undefined as any), {
        title: 'Execute SQL File',
        properties: ['openFile'],
        filters: [
          { name: 'SQL Files (*.sql)', extensions: ['sql'] },
          { name: 'All Files (*.*)', extensions: ['*'] },
        ],
      });

      if (dialogResult.canceled || !dialogResult.filePaths || dialogResult.filePaths.length === 0) {
        return {
          jobId,
          success: false,
          executedStatements: 0,
          succeededStatements: 0,
          failedStatements: 0,
          errors: [],
          elapsedMs: Math.round(performance.now() - startTime),
          cancelled: true,
        };
      }
      resolvedPath = dialogResult.filePaths[0];
    }

    const jobState = { status: 'running' as const, resumeResolvers: [] as Array<() => void> };
    this.activeJobs.set(jobId, jobState);

    const dialect: DatabaseDialect = session.profile.dialect;
    const useTransaction = Boolean(options.useTransaction);
    const continueOnError = Boolean(options.continueOnError);

    let executedStatements = 0;
    let succeededStatements = 0;
    let failedStatements = 0;
    const errors: SqlBatchErrorItem[] = [];
    let aborted = false;
    let cancelled = false;
    let txActive = false;

    // Index of the next parsed statement; `executedStatements` only counts statements actually sent.
    let parsedStatements = 0;
    let scriptTxActive = false;
    // Whether the server is in a transaction now: the file's own COMMIT also ends the one opened here
    let inTx = false;

    type QueuedStatement = { stmtIdx: number; sql: string };
    // A dump changes session settings (time zone, foreign key checks) and restores them in its last
    // lines, which a failed or cancelled run never reaches. On a server the file therefore runs on a
    // connection of its own that is thrown away; SQLite has one connection, so the setting is restored.
    let runSql = (sql: string): Promise<any> => session.adapter.query(sql);
    let closeDedicated: (() => Promise<void>) | undefined;
    let foreignKeysBefore: number | undefined;
    let succeeded = false;

    const executeSingleStatement = async ({ stmtIdx, sql }: QueuedStatement) => {
      executedStatements++;
      // A failed statement aborts a PostgreSQL transaction, and the final COMMIT would then discard
      // everything; a savepoint keeps the other statements when errors are skipped
      const useSavepoint = dialect === 'postgres' && continueOnError && inTx && !PG_TX_CONTROL.test(sql);
      try {
        if (useSavepoint) await runSql('SAVEPOINT unwalldb_stmt;');
        try {
          await runSql(sql);
        } catch (err: any) {
          if (useSavepoint) await runSql('ROLLBACK TO SAVEPOINT unwalldb_stmt;').catch(() => {});
          // A version comment the server is too old for leaves nothing to run
          if (!(dialect === 'mysql' && err?.code === 'ER_EMPTY_QUERY')) throw err;
        }
        if (useSavepoint) await runSql('RELEASE SAVEPOINT unwalldb_stmt;');
        succeededStatements++;
        if (/^(BEGIN|START\s+TRANSACTION)\b/i.test(sql)) scriptTxActive = inTx = true;
        else if (/^(COMMIT|END|ROLLBACK(?!(\s+(WORK|TRANSACTION))?\s+TO\b))\b/i.test(sql)) scriptTxActive = inTx = false;
      } catch (err: any) {
        failedStatements++;
        errors.push({
          statementIndex: stmtIdx,
          sql: sql.slice(0, 500),
          error: err?.message || String(err),
        });
        if (!continueOnError) {
          aborted = true;
        }
      }
    };

    /**
     * Sends `combinedSql` in one round-trip. If it fails, nothing of it stays applied and the items are
     * re-run one by one so the exact failing statement is reported.
     */
    const executeBatch = async (combinedSql: string, items: QueuedStatement[], isInsert: boolean) => {
      // A multi-row INSERT is atomic by itself; joined statements on SQLite are not. PostgreSQL only
      // needs a savepoint inside a transaction, where a failure would otherwise poison it.
      const useSavepoint =
        (dialect === 'sqlite' && !isInsert) || (dialect === 'postgres' && inTx);
      try {
        if (useSavepoint) await runSql('SAVEPOINT unwalldb_batch;');
        await runSql(combinedSql);
        if (useSavepoint) await runSql('RELEASE SAVEPOINT unwalldb_batch;');
        executedStatements += items.length;
        succeededStatements += items.length;
      } catch {
        if (useSavepoint) {
          try {
            await runSql('ROLLBACK TO SAVEPOINT unwalldb_batch;');
            await runSql('RELEASE SAVEPOINT unwalldb_batch;');
          } catch {}
        }
        for (const item of items) {
          if (aborted) break;
          await executeSingleStatement(item);
        }
      }
    };

    let insertPrefix = '';
    let insertItems: Array<QueuedStatement & { values: string }> = [];
    let insertRows = 0;
    let insertBytes = 0;
    let stmtItems: QueuedStatement[] = [];
    let stmtBytes = 0;

    // At most one of the two queues is non-empty, so statement order is preserved.
    const flushBatches = async () => {
      const inserts = insertItems;
      const others = stmtItems;
      insertItems = [];
      stmtItems = [];
      insertRows = 0;
      insertBytes = 0;
      stmtBytes = 0;

      if (inserts.length === 1) {
        await executeSingleStatement(inserts[0]);
      } else if (inserts.length > 1) {
        await executeBatch(`${insertPrefix}${inserts.map((it) => it.values).join(',')};`, inserts, true);
      }
      if (others.length === 1) {
        await executeSingleStatement(others[0]);
      } else if (others.length > 1) {
        // The newline before ';' keeps a trailing "-- comment" from swallowing the separator
        await executeBatch(others.map((it) => `${it.sql}\n;`).join('\n'), others, false);
      }
    };

    const executeStatement = async (rawStmt: string) => {
      if (aborted || cancelled) return;

      if (await this.checkJobControl(jobId)) {
        cancelled = true;
        return;
      }

      const executableSql = stripLeadingComments(rawStmt, toSplitDialect(dialect));
      if (!executableSql) return;

      const item = { stmtIdx: parsedStatements++, sql: executableSql };
      const bytes = Buffer.byteLength(executableSql, 'utf8');

      const insert = executableSql.match(/^(INSERT\s+(?:IGNORE\s+)?INTO\s+.+?\s+VALUES\s*)(\([\s\S]+\))$/i);
      const rows = insert ? countValueTuples(insert[2], dialect === 'mysql') : 0;

      if (insert && rows > 0) {
        if (
          stmtItems.length > 0 ||
          (insertItems.length > 0 &&
            (insertPrefix !== insert[1] ||
              insertRows + rows > INSERT_BATCH_MAX_ROWS ||
              insertBytes + bytes > INSERT_BATCH_MAX_BYTES))
        ) {
          await flushBatches();
          if (aborted) return;
        }
        insertPrefix = insert[1];
        insertItems.push({ ...item, values: insert[2] });
        insertRows += rows;
        insertBytes += bytes;
        return;
      }

      if (dialect !== 'mysql' && BATCHABLE_STATEMENT.test(executableSql)) {
        if (
          insertItems.length > 0 ||
          stmtItems.length >= STMT_BATCH_MAX_COUNT ||
          stmtBytes + bytes > STMT_BATCH_MAX_BYTES
        ) {
          await flushBatches();
          if (aborted) return;
        }
        stmtItems.push(item);
        stmtBytes += bytes;
        return;
      }

      await flushBatches();
      if (aborted) return;
      await executeSingleStatement(item);
    };

    // Queued statements are dropped, not run, once the job is aborted or cancelled
    const finishBatches = async () => {
      if (!cancelled && (await this.checkJobControl(jobId))) cancelled = true;
      if (!aborted && !cancelled) await flushBatches();
    };

    let totalBytes = 0;
    let bytesRead = 0;
    let lastProgressAt = 0;

    const emitProgress = (force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastProgressAt < 100) return;
      lastProgressAt = now;
      onProgress({
        percent: totalBytes > 0 ? Math.min(100, Math.round((bytesRead / totalBytes) * 100)) : 0,
        processed: executedStatements,
        total: totalBytes || undefined,
        message: `Executed ${executedStatements} statement(s)...`,
      });
    };

    try {
      const adapter = session.adapter as any;
      if (dialect !== 'sqlite' && typeof adapter.openDedicated === 'function') {
        const job = await this.connectionManager.openJobSession(options.sessionId, options.database);
        closeDedicated = job.close;
        runSql = (sql) => job.session.adapter.query(sql);
      }
      if (dialect === 'sqlite') {
        const res = await runSql('PRAGMA foreign_keys');
        foreignKeysBefore = res?.rows?.[0]?.foreign_keys;
      }
      if (options.database && dialect === 'mysql') {
        await runSql(`USE \`${options.database.replace(/`/g, '``')}\`;`);
      }

      if (useTransaction) {
        const beginCmd = dialect === 'mysql' ? 'START TRANSACTION;' : 'BEGIN;';
        await runSql(beginCmd);
        txActive = inTx = true;
      }

      const splitter = createStreamingSqlSplitter(executeStatement, toSplitDialect(dialect));

      if (options.sqlContent !== undefined) {
        await splitter.feed(options.sqlContent);
        if (!aborted && !cancelled) {
          await splitter.flush();
        }
        await finishBatches();
        bytesRead = totalBytes = Buffer.byteLength(options.sqlContent, 'utf8');
        emitProgress(true);
      } else if (resolvedPath) {
        if (onProgress) {
          try {
            totalBytes = fs.statSync(resolvedPath).size;
          } catch {}
        }

        const stream = fs.createReadStream(resolvedPath, {
          encoding: 'utf8',
          highWaterMark: 64 * 1024,
        });

        try {
          for await (const chunk of stream) {
            await splitter.feed(chunk);
            bytesRead = stream.bytesRead;
            emitProgress();
            if (aborted || cancelled) {
              stream.destroy();
              break;
            }
          }
          if (!aborted && !cancelled) {
            await splitter.flush();
          }
          await finishBatches();
          emitProgress(true);
        } finally {
          stream.destroy();
        }
      }

      if (txActive) {
        if (aborted || cancelled || (failedStatements > 0 && !continueOnError)) {
          try {
            await runSql('ROLLBACK;');
          } catch {}
        } else {
          await runSql('COMMIT;');
        }
        txActive = false;
      }

      const elapsedMs = Math.round(performance.now() - startTime);
      const overallSuccess = !cancelled && !aborted && failedStatements === 0;
      succeeded = overallSuccess;

      await this.historyLogger.append({
        action: 'SQL_BATCH_EXECUTE',
        database: options.database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: overallSuccess ? 'SUCCESS' : 'ERROR',
        executionTimeMs: elapsedMs,
        sqlOrCommand: `EXEC ${resolvedPath ? path.basename(resolvedPath) : 'inline'} (${succeededStatements}/${executedStatements} ok)`,
        errorMessage: errors.length > 0 ? errors[0].error : undefined,
      });

      return {
        jobId,
        success: overallSuccess,
        filePath: resolvedPath,
        executedStatements,
        succeededStatements,
        failedStatements,
        errors,
        elapsedMs,
        cancelled: cancelled || undefined,
        error: cancelled
          ? 'Execution cancelled by user'
          : errors.length > 0
            ? errors[0].error
            : undefined,
      };
    } catch (err: any) {
      if (txActive) {
        try {
          await runSql('ROLLBACK;');
        } catch {}
      }
      const elapsedMs = Math.round(performance.now() - startTime);
      return {
        jobId,
        success: false,
        filePath: resolvedPath,
        executedStatements,
        succeededStatements,
        failedStatements,
        errors,
        elapsedMs,
        error: err?.message || String(err),
      };
    } finally {
      // PRAGMA foreign_keys is ignored inside a transaction, so end the one a failed script left open
      if (!succeeded && scriptTxActive && !closeDedicated) await runSql('ROLLBACK;').catch(() => {});
      if (foreignKeysBefore !== undefined) {
        await runSql(`PRAGMA foreign_keys = ${foreignKeysBefore ? 'ON' : 'OFF'}`).catch(() => {});
      }
      await closeDedicated?.().catch(() => {});
      // The status bar only clears a job at 100%, so always finish there, also after an abort or error
      onProgress?.({
        percent: 100,
        processed: executedStatements,
        message: cancelled ? 'Execution cancelled' : `Finished: ${succeededStatements} ok, ${failedStatements} failed`,
      });
      this.activeJobs.delete(jobId);
    }
  }
}
