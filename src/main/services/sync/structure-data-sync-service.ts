/**
 * Structure & Data Sync Service (Phase 6 - Module 11)
 * Compares and synchronizes table schemas and row-level data across two database sessions/schemas.
 */

import type { DatabaseDialect } from '@shared/types/connection';
import type { TableSchema, TableColumnDefinition } from '@shared/types/designer';
import type {
  StructureCompareOptions,
  StructureCompareResult,
  TableStructureDiffItem,
  StructureSyncExecuteOptions,
  StructureSyncExecuteResult,
  DataCompareOptions,
  DataCompareResult,
  RowDataDiffItem,
  CellValueDiff,
  DataSyncExecuteOptions,
  DataSyncExecuteResult,
} from '@shared/types/phase6';
import { generateTableDDLDiff } from '@shared/ddl/table-ddl';
import { primaryKeyColumns, indexSignature, foreignKeySignature, forOtherDialect } from '@shared/ddl/definitions';
import { isolateInUtc } from '../connection/adapters/stream-utils';
import { ConnectionManager, type ActiveSession } from '../connection/connection-manager';
import { TableManager } from '../table/table-manager';
import { HistoryLogger } from '../logger/history-logger';
import { quoteIdentifier, quoteTableName, formatSqlValue, toTargetTemporal, readServerZone, type ServerZone } from '../export/result-exporter';

function normalizeColumnType(type: string): string {
  return (type || 'TEXT').trim().toUpperCase().replace(/\s+/g, ' ');
}

function normalizeDefault(val: string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  return String(val).trim();
}

/** Integer display width is cosmetic, and MySQL 8 stopped reporting it, unlike 5.7 */
function comparedLength(col: TableColumnDefinition): string {
  if (/^(SMALLINT|MEDIUMINT|INT|BIGINT)$/i.test(col.type) && !col.zerofill) return '';
  return String(col.length ?? '');
}

function areColumnsEqual(a: TableColumnDefinition, b: TableColumnDefinition): boolean {
  return (
    a.name === b.name &&
    normalizeColumnType(a.type) === normalizeColumnType(b.type) &&
    comparedLength(a) === comparedLength(b) &&
    Number(a.decimals || 0) === Number(b.decimals || 0) &&
    (a.comment || '') === (b.comment || '') &&
    Boolean(a.unsigned) === Boolean(b.unsigned) &&
    Boolean(a.zerofill) === Boolean(b.zerofill) &&
    Boolean(a.generated) === Boolean(b.generated) &&
    (a.onUpdate || '') === (b.onUpdate || '') &&
    (a.collation || '') === (b.collation || '') &&
    Boolean(a.notNull) === Boolean(b.notNull) &&
    Boolean(a.primaryKey) === Boolean(b.primaryKey) &&
    Boolean(a.autoIncrement) === Boolean(b.autoIncrement) &&
    normalizeDefault(a.defaultValue) === normalizeDefault(b.defaultValue)
  );
}

function areSchemasStructurallyEqual(source: TableSchema, target: TableSchema): boolean {
  if (source.columns.length !== target.columns.length) return false;
  const targetColMap = new Map(target.columns.map((c) => [c.name, c]));
  for (const sCol of source.columns) {
    const tCol = targetColMap.get(sCol.name);
    if (!tCol || !areColumnsEqual(sCol, tCol)) return false;
  }

  // primary key order and prefix, index and foreign key definitions
  const keys = (schema: TableSchema) =>
    JSON.stringify([
      primaryKeyColumns(schema.columns).map((c) => [c.name, c.primaryKeyPrefix || 0]),
      (schema.indexes || []).map((i) => `${i.name}:${indexSignature(i)}`).sort(),
      (schema.foreignKeys || []).map((f) => `${f.name}:${foreignKeySignature(f)}`).sort(),
    ]);
  return keys(source) === keys(target);
}

function areCellValuesEqual(a: any, b: any, temporal = false): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return a.equals(b);
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  if (temporal) {
    // '03:04:05.000' (MySQL) and '03:04:05' (PostgreSQL) are the same value
    const trim = (v: string) => v.replace(/(:\d\d)\.(\d*?)0+(?=$|[+-])/, (_m, s, f) => (f ? `${s}.${f}` : s));
    const x = trim(String(a));
    const y = trim(String(b));
    return x === y || compareTemporal(x, y) === 0;
  }
  return String(a) === String(b);
}

/** How one primary key column is ordered, both by the database and by the merge-diff */
export type PkSortKind = 'numeric' | 'temporal' | 'binary' | 'text';

function baseSortKind(type: string, dialect: DatabaseDialect): PkSortKind {
  const t = type.trim().toUpperCase();
  if (/^(TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT|INTEGER|INT2|INT4|INT8|SERIAL|BIGSERIAL|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|YEAR)\b/.test(t)) {
    return 'numeric';
  }
  if (/^(BINARY|VARBINARY|BLOB|TINYBLOB|MEDIUMBLOB|LONGBLOB|BYTEA)\b/.test(t)) return 'binary';
  // SQLite has no date type: such values are stored (and ordered) as text or numbers
  if (dialect !== 'sqlite' && /^(DATE|DATETIME|TIMESTAMP)\b/.test(t)) return 'temporal';
  return 'text';
}

/**
 * ORDER BY expression for one PK column. Text is forced to UTF-8 byte order, which the
 * column's own collation would not guarantee.
 */
function pkOrderExpr(pk: string, type: string, kind: PkSortKind, dialect: DatabaseDialect): string {
  const col = quoteIdentifier(pk, dialect);
  if (kind !== 'text') return col;
  const t = type.trim().toUpperCase();
  if (dialect === 'mysql') return `CAST(CONVERT(${col} USING utf8mb4) AS BINARY)`;
  if (dialect === 'postgres') {
    // uuid already orders like its text form, and keeps using the PK index
    if (t === 'UUID') return col;
    return t === 'TEXT' || t.startsWith('CHARACTER VARYING') ? `${col} COLLATE "C"` : `CAST(${col} AS text) COLLATE "C"`;
  }
  // SQLite: a column may be declared NOCASE; casting only non-text columns keeps the index usable
  return /CHAR|CLOB|TEXT/.test(t) ? `${col} COLLATE BINARY` : `CAST(${col} AS TEXT) COLLATE BINARY`;
}

const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/;

/** Exact comparison of numbers given as number, bigint or string (BIGINT/DECIMAL from the drivers) */
function compareNumeric(a: unknown, b: unknown): number {
  const sa = String(a);
  const sb = String(b);
  const ma = DECIMAL_PATTERN.exec(sa);
  const mb = DECIMAL_PATTERN.exec(sb);
  if (!ma || !mb) {
    const na = Number(sa);
    const nb = Number(sb);
    // SQLite may hold non-numeric text in a numeric column; it sorts after all numbers
    if (Number.isNaN(na) || Number.isNaN(nb)) {
      if (!Number.isNaN(na)) return -1;
      if (!Number.isNaN(nb)) return 1;
      return Buffer.compare(Buffer.from(sa), Buffer.from(sb));
    }
    return Math.sign(na - nb) || 0;
  }
  const parts = (m: RegExpExecArray) => {
    const int = m[2].replace(/^0+/, '');
    const frac = (m[3] ?? '').replace(/0+$/, '');
    return { sign: !int && !frac ? 0 : m[1] ? -1 : 1, int, frac };
  };
  const x = parts(ma);
  const y = parts(mb);
  if (x.sign !== y.sign) return x.sign < y.sign ? -1 : 1;
  let magnitude = Math.sign(x.int.length - y.int.length);
  if (magnitude === 0 && x.int !== y.int) magnitude = x.int < y.int ? -1 : 1;
  if (magnitude === 0 && x.frac !== y.frac) magnitude = x.frac < y.frac ? -1 : 1;
  return magnitude * x.sign || 0;
}

/** Sort value of server date/time text: instant in microseconds, and whether it carried an offset */
function temporalKey(value: string): { wall: bigint; offset: bigint | null } | null {
  if (value === 'infinity' || value === '-infinity') {
    return { wall: BigInt(value === 'infinity' ? 1 : -1) * 10n ** 30n, offset: null };
  }
  const m = /^(\d{4,})-(\d\d)-(\d\d)(?: (\d\d):(\d\d):(\d\d)(?:\.(\d+))?)?(?:([+-])(\d\d)(?::(\d\d))?(?::(\d\d))?)?( BC)?$/.exec(value);
  if (!m) return null;
  const date = new Date(0);
  date.setUTCFullYear(m[12] ? 1 - Number(m[1]) : Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  date.setUTCHours(Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), 0);
  const wall = BigInt(date.getTime()) * 1000n + BigInt((m[7] ?? '').padEnd(6, '0').slice(0, 6));
  if (!m[8]) return { wall, offset: null };
  const seconds = Number(m[9]) * 3600 + Number(m[10] ?? 0) * 60 + Number(m[11] ?? 0);
  return { wall, offset: BigInt(m[8] === '-' ? -seconds : seconds) * 1_000_000n };
}

/** Instants when both values carry an offset, wall-clock time otherwise */
function compareTemporal(a: string, b: string): number | null {
  const x = temporalKey(a);
  const y = temporalKey(b);
  if (!x || !y) return null;
  const zoned = x.offset !== null && y.offset !== null;
  const va = zoned ? x.wall - x.offset! : x.wall;
  const vb = zoned ? y.wall - y.offset! : y.wall;
  return va === vb ? 0 : va < vb ? -1 : 1;
}

export function comparePkTuples(
  rowA: Record<string, any>,
  rowB: Record<string, any>,
  primaryKeys: string[],
  kinds?: PkSortKind[]
): number {
  for (let i = 0; i < primaryKeys.length; i++) {
    const a = rowA[primaryKeys[i]];
    const b = rowB[primaryKeys[i]];
    if (a === b || ((a === null || a === undefined) && (b === null || b === undefined))) {
      continue;
    }
    if (a === null || a === undefined) return -1;
    if (b === null || b === undefined) return 1;
    const kind = kinds?.[i] ?? (typeof a === 'number' && typeof b === 'number' ? 'numeric' : 'text');
    let cmp: number;
    const temporal = kind === 'temporal' ? compareTemporal(String(a), String(b)) : null;
    if (temporal !== null) {
      cmp = temporal;
    } else if (kind === 'numeric') {
      cmp = compareNumeric(a, b);
    } else {
      // UTF-8 byte order; JavaScript's own `<` compares UTF-16 units and differs for emoji
      const bytes = (v: unknown) => (v instanceof Uint8Array ? v : Buffer.from(String(v), 'utf8'));
      cmp = Buffer.compare(bytes(a), bytes(b));
    }
    if (cmp !== 0) return cmp;
  }
  return 0;
}

/**
 * streamQuery() as a sequence that is pulled: the cursor waits until the batch has been taken, so two
 * of them can be merged. return() abandons the statement.
 */
async function* streamBatches(
  adapter: ActiveSession['adapter'],
  sql: string,
  batchSize: number
): AsyncGenerator<Record<string, any>[], void, void> {
  let batch: Record<string, any>[] = [];
  let done = false;
  let failure: unknown;
  let ready!: () => void;
  let taken: (() => void) | undefined;
  let waiting = new Promise<void>((resolve) => (ready = resolve));
  const abort = new AbortController();
  const finished = adapter.streamQuery!(
    sql,
    (rows) => {
      batch = rows;
      ready();
      return new Promise<void>((resolve) => (taken = resolve));
    },
    { batchSize, signal: abort.signal }
  )
    .catch((err) => {
      failure = err;
    })
    .then(() => {
      done = true;
      ready();
    });

  try {
    for (;;) {
      await waiting;
      if (failure) throw failure;
      if (done) return;
      const rows = batch;
      waiting = new Promise<void>((resolve) => (ready = resolve));
      yield rows;
      taken!();
    }
  } finally {
    if (!done) {
      abort.abort();
      taken?.();
      await finished;
    }
  }
}

export class StructureDataSyncService {
  private readonly connectionManager: ConnectionManager;
  private readonly tableManager: TableManager;
  private readonly historyLogger: HistoryLogger;

  constructor(
    connectionManager: ConnectionManager,
    tableManager: TableManager,
    historyLogger?: HistoryLogger
  ) {
    this.connectionManager = connectionManager;
    this.tableManager = tableManager;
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

    // MongoDB
    const adapterAny = session.adapter as any;
    if (adapterAny.db && typeof adapterAny.db.listCollections === 'function') {
      const cols = await adapterAny.db.listCollections().toArray();
      return cols.map((c: any) => c.name);
    }
    const res = await session.adapter.query(JSON.stringify({ listCollections: 1 }));
    return (res.rows || []).map((r: any) => String(r.name || r));
  }

  private qualifyTable(dialect: DatabaseDialect, database: string, tableName: string): string {
    if (dialect === 'mysql' && database && !tableName.includes('.')) {
      return `${quoteIdentifier(database, 'mysql')}.${quoteIdentifier(tableName, 'mysql')}`;
    }
    return quoteTableName(tableName, dialect);
  }

  public async compareStructure(
    options: StructureCompareOptions,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<StructureCompareResult> {
    const start = performance.now();
    const sourceSession = this.connectionManager.getSessionFor(options.sourceSessionId, options.sourceDatabase);
    if (!sourceSession) {
      return {
        success: false,
        sourceDatabase: options.sourceDatabase,
        targetDatabase: options.targetDatabase,
        items: [],
        totalDdlStatements: [],
        executionTimeMs: 0,
        error: `Source session not found: ${options.sourceSessionId}`,
      };
    }
    const targetSession = this.connectionManager.getSessionFor(options.targetSessionId, options.targetDatabase);
    if (!targetSession) {
      return {
        success: false,
        sourceDatabase: options.sourceDatabase,
        targetDatabase: options.targetDatabase,
        items: [],
        totalDdlStatements: [],
        executionTimeMs: 0,
        error: `Target session not found: ${options.targetSessionId}`,
      };
    }

    const targetDialect = targetSession.profile.dialect;
    // parts of a column are the source's SQL, which another dialect may not run
    const forTarget = (schema: TableSchema): TableSchema =>
      sourceSession.profile.dialect === targetDialect
        ? schema
        : { ...schema, columns: schema.columns.map((column) => forOtherDialect(column, targetDialect)) };

    try {
      const [sourceTables, targetTables] = await Promise.all([
        this.listTables(options.sourceSessionId, options.sourceDatabase),
        this.listTables(options.targetSessionId, options.targetDatabase),
      ]);

      const sourceSet = new Set(sourceTables);
      const targetSet = new Set(targetTables);
      const selectedFilter =
        options.tables && options.tables.length > 0 ? new Set(options.tables) : null;
      const allTables = Array.from(new Set([...sourceTables, ...targetTables]))
        .filter((t) => !selectedFilter || selectedFilter.has(t))
        .sort();

      const items: TableStructureDiffItem[] = [];
      const totalDdlStatements: string[] = [];

      for (let tIdx = 0; tIdx < allTables.length; tIdx++) {
        const tableName = allTables[tIdx];
        onProgress?.({
          percent: Math.round(((tIdx + 1) / allTables.length) * 100),
          processed: tIdx + 1,
          total: allTables.length,
          message: `Comparing ${tableName} (${tIdx + 1}/${allTables.length})...`,
        });
        const inSource = sourceSet.has(tableName);
        const inTarget = targetSet.has(tableName);

        if (inSource && !inTarget) {
          const sourceSchema = await this.tableManager.getTableSchema(
            options.sourceSessionId,
            options.sourceDatabase,
            tableName
          );
          const diff = generateTableDDLDiff(targetDialect, null, forTarget(sourceSchema));
          items.push({
            tableName,
            status: 'source_only',
            sourceSchema,
            ddlStatements: diff.statements,
            summary: `Missing in target (${diff.statements.length} DDL statement${diff.statements.length === 1 ? '' : 's'})`,
          });
          totalDdlStatements.push(...diff.statements);
        } else if (!inSource && inTarget) {
          const targetSchema = await this.tableManager.getTableSchema(
            options.targetSessionId,
            options.targetDatabase,
            tableName
          );
          const dropStmts = options.includeDropTargetOnly
            ? [`DROP TABLE IF EXISTS ${this.qualifyTable(targetDialect, options.targetDatabase, tableName)};`]
            : [];
          items.push({
            tableName,
            status: 'target_only',
            targetSchema,
            ddlStatements: dropStmts,
            summary: options.includeDropTargetOnly
              ? 'Exists only in target (DROP scheduled)'
              : 'Exists only in target (kept)',
          });
          totalDdlStatements.push(...dropStmts);
        } else {
          const [sourceSchema, targetSchema] = await Promise.all([
            this.tableManager.getTableSchema(options.sourceSessionId, options.sourceDatabase, tableName),
            this.tableManager.getTableSchema(options.targetSessionId, options.targetDatabase, tableName),
          ]);

          if (areSchemasStructurallyEqual(sourceSchema, targetSchema)) {
            items.push({
              tableName,
              status: 'identical',
              sourceSchema,
              targetSchema,
              ddlStatements: [],
              summary: 'Identical schema',
            });
          } else {
            const diff = generateTableDDLDiff(targetDialect, targetSchema, forTarget(sourceSchema));
            items.push({
              tableName,
              status: 'modified',
              sourceSchema,
              targetSchema,
              ddlStatements: diff.statements,
              summary: `Modified (${diff.statements.length} DDL statement${diff.statements.length === 1 ? '' : 's'})`,
            });
            totalDdlStatements.push(...diff.statements);
          }
        }
      }

      return {
        success: true,
        sourceDatabase: options.sourceDatabase,
        targetDatabase: options.targetDatabase,
        items,
        totalDdlStatements,
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
      };
    } catch (err: any) {
      return {
        success: false,
        sourceDatabase: options.sourceDatabase,
        targetDatabase: options.targetDatabase,
        items: [],
        totalDdlStatements: [],
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    }
  }

  public async executeStructureSync(
    options: StructureSyncExecuteOptions,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<StructureSyncExecuteResult> {
    const start = performance.now();
    const session = this.connectionManager.getSessionFor(options.targetSessionId, options.targetDatabase);
    if (!session) {
      return {
        success: false,
        executedStatements: 0,
        errors: [`Target session not found: ${options.targetSessionId}`],
        executionTimeMs: 0,
        error: `Target session not found: ${options.targetSessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const sessionName = session.profile.name || session.profileId;
    const errors: string[] = [];
    let executedStatements = 0;

    const totalStmts = options.ddlStatements.length;
    for (let i = 0; i < totalStmts; i++) {
      const clean = options.ddlStatements[i].trim();
      // `-- Note:` lines are for the reader; MySQL rejects a comment on its own as an empty query
      if (!clean || clean.startsWith('--')) continue;
      onProgress?.({
        percent: Math.round(((i + 1) / totalStmts) * 100),
        processed: i + 1,
        total: totalStmts,
        message: `Executing DDL (${i + 1}/${totalStmts})...`,
      });
      try {
        await session.adapter.query(clean);
        executedStatements++;
      } catch (err: any) {
        const msg = err?.message || String(err);
        errors.push(`${clean}: ${msg}`);
        if (!options.continueOnError) {
          const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
          await this.historyLogger.logError(sessionName, dialect, executionTimeMs, clean, err).catch(() => {});
          return {
            success: false,
            executedStatements,
            errors,
            executionTimeMs,
            error: msg,
          };
        }
      }
    }

    const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
    await this.historyLogger
      .logSuccess(sessionName, dialect, executionTimeMs, `STRUCTURE SYNC (${executedStatements} statements)`)
      .catch(() => {});

    return {
      success: errors.length === 0,
      executedStatements,
      errors,
      executionTimeMs,
      error: errors.length > 0 ? errors[0] : undefined,
    };
  }

  public async compareData(
    options: DataCompareOptions,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<DataCompareResult> {
    const start = performance.now();
    let sourceSession = this.connectionManager.getSessionFor(options.sourceSessionId, options.sourceDatabase);
    if (!sourceSession) {
      return {
        success: false,
        tableName: options.tableName,
        primaryKeys: [],
        insertCount: 0,
        updateCount: 0,
        deleteCount: 0,
        identicalCount: 0,
        rowDiffs: [],
        syncSqlStatements: [],
        executionTimeMs: 0,
        error: `Source session not found: ${options.sourceSessionId}`,
      };
    }
    let targetSession = this.connectionManager.getSessionFor(options.targetSessionId, options.targetDatabase);
    if (!targetSession) {
      return {
        success: false,
        tableName: options.tableName,
        primaryKeys: [],
        insertCount: 0,
        updateCount: 0,
        deleteCount: 0,
        identicalCount: 0,
        rowDiffs: [],
        syncSqlStatements: [],
        executionTimeMs: 0,
        error: `Target session not found: ${options.targetSessionId}`,
      };
    }

    const sourceDialect = sourceSession.profile.dialect;
    const targetDialect = targetSession.profile.dialect;
    // Between two servers, TIMESTAMP/timestamptz are compared (and later written) in UTC
    const isServer = (d: DatabaseDialect) => d === 'mysql' || d === 'postgres';
    const utcSession = sourceDialect !== 'sqlite' && isServer(targetDialect);
    const closers: (() => Promise<void>)[] = [];

    // The target as its own users see it: its normal connection, before the UTC one replaces it
    const targetUserSession = targetSession;
    let targetZone: ServerZone | undefined;

    try {
      // Each side is streamed, so each server side gets a connection of its own
      const ownConnection = async (session: ActiveSession, sessionId: string, database: string): Promise<ActiveSession> => {
        const dialect = session.profile.dialect;
        if (!isServer(dialect) || typeof (session.adapter as any).openDedicated !== 'function') return session;
        const job = await this.connectionManager.openJobSession(sessionId, database);
        closers.push(job.close);
        if (dialect === 'mysql') {
          if (utcSession) await job.session.adapter.query("SET time_zone = '+00:00'");
          // one side waits while the other catches up: the server must not give up on it
          await job.session.adapter.query('SET SESSION net_write_timeout = 86400');
        }
        return job.session;
      };
      sourceSession = await ownConnection(sourceSession, options.sourceSessionId, options.sourceDatabase);
      targetSession = await ownConnection(targetSession, options.targetSessionId, options.targetDatabase);
      if (utcSession) targetZone = await readServerZone(targetUserSession);
      const sourceMeta = await this.tableManager.getTableColumns(
        options.sourceSessionId,
        options.sourceDatabase,
        options.tableName
      );

      // Mongo values are typed; only SQL targets need column types
      const targetMeta =
        sourceDialect === 'mongodb' || targetDialect === 'mongodb'
          ? undefined
          : await this.tableManager.getTableColumns(
              options.targetSessionId,
              options.targetDatabase,
              options.tableName
            );
      // Generated columns of the target can be neither inserted nor updated, so they are not compared
      const generated = new Set(
        targetDialect === 'mysql'
          ? (
              await this.tableManager.getTableSchema(options.targetSessionId, options.targetDatabase, options.tableName)
            ).columns
              .filter((c) => c.generated)
              .map((c) => c.name)
          : []
      );
      const writable = (columns: string[]) => columns.filter((c) => !generated.has(c));

      const allColumns = [...sourceMeta.columns, ...(targetMeta?.columns ?? [])];
      const temporalColumns = new Set(
        allColumns.filter((c) => /^(DATE|TIME)/i.test(c.type)).map((c) => c.name)
      );
      const sourceColumnTypes = new Map(sourceMeta.columns.map((c) => [c.name, c.type]));
      const targetColumnTypes = new Map((targetMeta?.columns ?? []).map((c) => [c.name, c.type]));
      const valueForTarget = (column: string, value: any) =>
        toTargetTemporal(
          value,
          { type: sourceColumnTypes.get(column), dialect: sourceDialect },
          { type: targetColumnTypes.get(column), dialect: targetDialect, zone: targetZone }
        );

      let primaryKeys =
        options.primaryKeys && options.primaryKeys.length > 0
          ? [...options.primaryKeys]
          : [...sourceMeta.primaryKeys];

      const sourceRef = this.qualifyTable(sourceDialect, options.sourceDatabase, options.tableName);
      const targetRef = this.qualifyTable(targetDialect, options.targetDatabase, options.tableName);
      const chunkSize = Math.max(1, options.chunkSize || 2000);
      const maxDiffs = options.maxDiffs !== undefined ? Math.max(0, options.maxDiffs) : 5000;

      const rowDiffs: RowDataDiffItem[] = [];
      // Kept apart so that identical rows never use up the maxDiffs budget of real changes
      const identicalDiffs: RowDataDiffItem[] = [];
      const syncSqlStatements: string[] = [];
      let insertCount = 0;
      let updateCount = 0;
      let deleteCount = 0;
      let identicalCount = 0;
      let truncated = false;

      const makePkObj = (row: Record<string, any>): Record<string, any> => {
        const obj: Record<string, any> = {};
        for (const pk of primaryKeys) obj[pk] = row[pk];
        return obj;
      };

      const buildWhereClause = (pkObj: Record<string, any>): string =>
        primaryKeys
          .map((pk) => {
            const val = pkObj[pk];
            const colSql = quoteIdentifier(pk, targetDialect);
            return val === null || val === undefined
              ? `${colSql} IS NULL`
              : `${colSql} = ${formatSqlValue(val, targetDialect)}`;
          })
          .join(' AND ');

      const pushDiffItem = (item: RowDataDiffItem, sqlStmt?: string) => {
        if (rowDiffs.length >= maxDiffs) {
          truncated = true;
          return;
        }
        rowDiffs.push(item);
        if (sqlStmt) {
          syncSqlStatements.push(sqlStmt);
        }
      };

      const recordInsert = (sRow: Record<string, any>) => {
        insertCount++;
        const pkObj = makePkObj(sRow);
        if (rowDiffs.length >= maxDiffs) {
          truncated = true;
          return;
        }
        const cols = writable(Object.keys(sRow));
        const colList = cols.map((c) => quoteIdentifier(c, targetDialect)).join(', ');
        const valList = cols.map((c) => formatSqlValue(valueForTarget(c, sRow[c]), targetDialect)).join(', ');
        const sqlPreview = `INSERT INTO ${targetRef} (${colList}) VALUES (${valList});`;
        pushDiffItem({ pk: pkObj, action: 'insert', sourceRow: sRow, sqlPreview }, sqlPreview);
      };

      const recordDelete = (tRow: Record<string, any>) => {
        deleteCount++;
        const pkObj = makePkObj(tRow);
        if (rowDiffs.length >= maxDiffs) {
          truncated = true;
          return;
        }
        const sqlPreview = `DELETE FROM ${targetRef} WHERE ${buildWhereClause(pkObj)};`;
        pushDiffItem({ pk: pkObj, action: 'delete', targetRow: tRow, sqlPreview }, sqlPreview);
      };

      // SQL rows of one table share the same columns, so build that list only once
      let sqlColumns: string[] | undefined;
      const unionColumns = (sRow: Record<string, any>, tRow: Record<string, any>) =>
        Array.from(new Set([...Object.keys(sRow), ...Object.keys(tRow)]));

      const recordMatch = (sRow: Record<string, any>, tRow: Record<string, any>) => {
        const pkObj = makePkObj(sRow);
        const colsToCheck =
          sourceDialect === 'mongodb' || targetDialect === 'mongodb'
            ? unionColumns(sRow, tRow)
            : (sqlColumns ??= writable(unionColumns(sRow, tRow)));
        const cellDiffs: CellValueDiff[] = [];
        for (const col of colsToCheck) {
          if (!areCellValuesEqual(valueForTarget(col, sRow[col]), tRow[col], temporalColumns.has(col))) {
            cellDiffs.push({ column: col, sourceValue: sRow[col], targetValue: tRow[col] });
          }
        }
        if (cellDiffs.length === 0) {
          identicalCount++;
          if (identicalDiffs.length < maxDiffs) {
            identicalDiffs.push({
              pk: pkObj,
              action: 'identical',
              sourceRow: sRow,
              targetRow: tRow,
              sqlPreview: '',
            });
          }
        } else {
          updateCount++;
          if (rowDiffs.length >= maxDiffs) {
            truncated = true;
            return;
          }
          const setClause = cellDiffs
            .map(
              (d) =>
                `${quoteIdentifier(d.column, targetDialect)} = ${formatSqlValue(valueForTarget(d.column, d.sourceValue), targetDialect)}`
            )
            .join(', ');
          const sqlPreview = `UPDATE ${targetRef} SET ${setClause} WHERE ${buildWhereClause(makePkObj(tRow))};`;
          pushDiffItem(
            {
              pk: pkObj,
              action: 'update',
              sourceRow: sRow,
              targetRow: tRow,
              cellDiffs,
              sqlPreview,
            },
            sqlPreview
          );
        }
      };

      let totalRows = 0;
      let comparedRows = 0;
      let lastReportedRows = 0;
      const reportRows = async () => {
        if (!onProgress || comparedRows - lastReportedRows < 2500) return;
        lastReportedRows = comparedRows;
        onProgress({
          percent: totalRows > 0 ? Math.min(99, Math.round((comparedRows / totalRows) * 100)) : 0,
          processed: comparedRows,
          total: totalRows || undefined,
          message: `Comparing rows (${comparedRows.toLocaleString()}/${totalRows.toLocaleString()})...`,
        });
        // Let the main process deliver the progress event (node:sqlite queries are synchronous)
        await new Promise<void>((resolve) => setImmediate(resolve));
      };
      onProgress?.({ percent: 0, processed: 0, message: `Querying ${options.tableName}...` });

      const canStreamMergeDiff =
        sourceDialect !== 'mongodb' && targetDialect !== 'mongodb' && primaryKeys.length > 0;

      if (canStreamMergeDiff) {
        // getTableColumns reports an untyped SQLite column as TEXT, but it can hold numbers
        const pkTypes = async (
          session: typeof sourceSession,
          dialect: DatabaseDialect,
          meta: typeof sourceMeta
        ): Promise<string[]> => {
          const columns: { name: string; type: string }[] =
            dialect === 'sqlite'
              ? (
                  await session!.adapter.query<{ name: string; type: string }>(
                    `PRAGMA table_info(${quoteIdentifier(options.tableName, 'sqlite')});`
                  )
                ).rows
              : meta.columns;
          return primaryKeys.map((pk) => columns.find((c) => c.name === pk)?.type ?? '');
        };
        const sourceTypes = await pkTypes(sourceSession, sourceDialect, sourceMeta);
        const targetTypes = await pkTypes(targetSession, targetDialect, targetMeta!);
        // Both sides must be ordered the same way; any mismatch (e.g. INT vs VARCHAR) is ordered as text
        const pkKinds: PkSortKind[] = primaryKeys.map((_, i) => {
          const kind = baseSortKind(sourceTypes[i], sourceDialect);
          return kind === baseSortKind(targetTypes[i], targetDialect) ? kind : 'text';
        });
        const hasTemporalKey = pkKinds.includes('temporal');
        const buildPkQuery = (
          ref: string,
          types: string[],
          meta: typeof sourceMeta,
          dialect: DatabaseDialect
        ) => {
          const exprs = primaryKeys.map((pk, i) => pkOrderExpr(pk, types[i], pkKinds[i], dialect));
          // Text keys are also selected, so JavaScript compares the very values the database ordered by
          const keyColumns = exprs
            .map((expr, i) => (pkKinds[i] === 'text' ? `, ${expr} AS __unwalldb_pk${i}` : ''))
            .join('');
          // PostgreSQL puts NULLs last by default, unlike comparePkTuples. Only ask for NULLS FIRST
          // on nullable columns (user-chosen keys): it stops PostgreSQL from using the PK index
          const orderBy = exprs
            .map((expr, i) => {
              const nullable = meta.columns.find((c) => c.name === primaryKeys[i])?.nullable;
              return `${expr} ASC${dialect === 'postgres' && nullable ? ' NULLS FIRST' : ''}`;
            })
            .join(', ');
          return `SELECT *${keyColumns} FROM ${ref} ORDER BY ${orderBy}`;
        };
        const sourceQuery = buildPkQuery(sourceRef, sourceTypes, sourceMeta, sourceDialect);
        const targetQuery = buildPkQuery(targetRef, targetTypes, targetMeta!, targetDialect);
        // Moves the sort key columns out of each row and verifies the database order matches ours
        const takeKeys = (rows: Record<string, any>[], previous: Record<string, any> | undefined) =>
          rows.map((row) => {
            const key: Record<string, any> = {};
            primaryKeys.forEach((pk, i) => {
              if (pkKinds[i] === 'text') {
                key[pk] = row[`__unwalldb_pk${i}`];
                delete row[`__unwalldb_pk${i}`];
              } else {
                key[pk] = row[pk];
              }
            });
            if (previous && comparePkTuples(previous, key, primaryKeys, pkKinds) > 0) {
              throw new Error(
                `Data compare stopped: ${options.tableName} was not returned in the expected primary key order`
              );
            }
            previous = key;
            return key;
          });

        if (onProgress) {
          const countRows = async (session: typeof sourceSession, ref: string) => {
            const res = await session!.adapter.query<Record<string, any>>(`SELECT COUNT(*) AS total FROM ${ref};`);
            return Number(res.rows?.[0]?.total ?? 0);
          };
          totalRows =
            (await countRows(sourceSession, sourceRef)) + (await countRows(targetSession, targetRef));
        }

        // one ordered cursor per side: OFFSET would reread all the rows before each chunk
        const sourceStream = streamBatches(sourceSession.adapter, sourceQuery, chunkSize);
        const targetStream = streamBatches(targetSession.adapter, targetQuery, chunkSize);
        const closeStreams = async () => {
          await sourceStream.return();
          await targetStream.return();
        };
        closers.unshift(closeStreams);
        let sourceOffset = 0;
        let targetOffset = 0;
        let sourceHasMore = true;
        let targetHasMore = true;
        let sourceChunk: Record<string, any>[] = [];
        let targetChunk: Record<string, any>[] = [];
        let sourceKeys: Record<string, any>[] = [];
        let targetKeys: Record<string, any>[] = [];
        let si = 0;
        let ti = 0;

        const fetchNextSource = async () => {
          if (!sourceHasMore) return;
          const next = await sourceStream.next();
          sourceChunk = next.done ? [] : next.value;
          sourceKeys = takeKeys(sourceChunk, sourceKeys[sourceKeys.length - 1]);
          sourceOffset += sourceChunk.length;
          sourceHasMore = sourceChunk.length === chunkSize;
          si = 0;
        };

        const fetchNextTarget = async () => {
          if (!targetHasMore) return;
          const next = await targetStream.next();
          targetChunk = next.done ? [] : next.value;
          targetKeys = takeKeys(targetChunk, targetKeys[targetKeys.length - 1]);
          targetOffset += targetChunk.length;
          targetHasMore = targetChunk.length === chunkSize;
          ti = 0;
        };

        await Promise.all([fetchNextSource(), fetchNextTarget()]);

        while (true) {
          if (si >= sourceChunk.length && sourceHasMore) {
            await fetchNextSource();
          }
          if (ti >= targetChunk.length && targetHasMore) {
            await fetchNextTarget();
          }

          const hasSource = si < sourceChunk.length;
          const hasTarget = ti < targetChunk.length;
          if (!hasSource && !hasTarget) break;

          comparedRows = sourceOffset - sourceChunk.length + si + targetOffset - targetChunk.length + ti;
          await reportRows();

          if (!hasSource) {
            recordDelete(targetChunk[ti++]);
          } else if (!hasTarget) {
            recordInsert(sourceChunk[si++]);
          } else {
            const cmp = comparePkTuples(
              // a converted time key (instant vs wall clock) must be matched in the target's form
              hasTemporalKey
                ? Object.fromEntries(
                    primaryKeys.map((pk, i) => [
                      pk,
                      pkKinds[i] === 'temporal' ? valueForTarget(pk, sourceKeys[si][pk]) : sourceKeys[si][pk],
                    ])
                  )
                : sourceKeys[si],
              targetKeys[ti],
              primaryKeys,
              pkKinds
            );
            if (cmp < 0) {
              recordInsert(sourceChunk[si++]);
            } else if (cmp > 0) {
              recordDelete(targetChunk[ti++]);
            } else {
              recordMatch(sourceChunk[si++], targetChunk[ti++]);
            }
          }
        }
        // a short last chunk leaves its cursor open, and the connection busy
        await closeStreams();
      } else {
        const [sourceRes, targetRes] = await Promise.all([
          sourceSession.adapter.query<Record<string, any>>(`SELECT * FROM ${sourceRef};`),
          targetSession.adapter.query<Record<string, any>>(`SELECT * FROM ${targetRef};`),
        ]);

        const sourceRows = sourceRes.rows || [];
        const targetRows = targetRes.rows || [];

        const allCols = sourceMeta.columns.map((c) => c.name);
        if (allCols.length === 0 && sourceRows.length > 0) {
          allCols.push(...Object.keys(sourceRows[0]));
        }
        if (primaryKeys.length === 0) {
          primaryKeys = [...allCols];
        }

        const makePkKey = (row: Record<string, any>): string =>
          JSON.stringify(primaryKeys.map((pk) => row[pk] ?? null));

        const sourceMap = new Map<string, Record<string, any>>();
        for (const r of sourceRows) sourceMap.set(makePkKey(r), r);

        const targetMap = new Map<string, Record<string, any>>();
        for (const r of targetRows) targetMap.set(makePkKey(r), r);

        totalRows = sourceMap.size + targetMap.size;
        for (const [key, sRow] of sourceMap.entries()) {
          comparedRows++;
          await reportRows();
          const tRow = targetMap.get(key);
          if (!tRow) {
            recordInsert(sRow);
          } else {
            recordMatch(sRow, tRow);
          }
        }

        for (const [key, tRow] of targetMap.entries()) {
          comparedRows++;
          await reportRows();
          if (!sourceMap.has(key)) {
            recordDelete(tRow);
          }
        }
      }

      const warnings =
        targetDialect === 'mysql'
          ? await this.findCaseCollisions(targetSession, targetRef, primaryKeys, rowDiffs)
          : [];

      return {
        success: true,
        utcSession,
        warnings,
        tableName: options.tableName,
        primaryKeys,
        insertCount,
        updateCount,
        deleteCount,
        identicalCount,
        rowDiffs: rowDiffs.concat(identicalDiffs.slice(0, maxDiffs - rowDiffs.length)),
        syncSqlStatements,
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        truncated,
      };
    } catch (err: any) {
      return {
        success: false,
        tableName: options.tableName,
        primaryKeys: [],
        insertCount: 0,
        updateCount: 0,
        deleteCount: 0,
        identicalCount: 0,
        rowDiffs: [],
        syncSqlStatements: [],
        executionTimeMs: Math.max(1, Math.round(performance.now() - start)),
        error: err?.message || String(err),
      };
    } finally {
      for (const close of closers) await close();
    }
  }

  /**
   * The merge-diff matches keys exactly, but a case-insensitive MySQL key treats `A` and `a` as
   * one: such a pair shows up as INSERT + DELETE and the INSERT fails with a duplicate key.
   */
  private async findCaseCollisions(
    session: ActiveSession,
    tableRef: string,
    primaryKeys: string[],
    rowDiffs: RowDataDiffItem[]
  ): Promise<string[]> {
    const inserts = rowDiffs.filter((d) => d.action === 'insert');
    const deletes = rowDiffs.filter((d) => d.action === 'delete');
    if (inserts.length === 0 || deletes.length === 0) return [];

    const res = await session.adapter.query<{ Field: string; Collation: string | null }>(
      `SHOW FULL COLUMNS FROM ${tableRef};`
    );
    const collations = primaryKeys.map((pk) => res.rows.find((c) => c.Field === pk)?.Collation ?? '');
    if (!collations.some((c) => c.endsWith('_ci'))) return [];

    // Approximates the collation: ignore case, and accents for `_ai_` collations
    const keyOf = (item: RowDataDiffItem) =>
      JSON.stringify(
        primaryKeys.map((pk, i) => {
          let text = String(item.pk[pk]);
          if (!collations[i].endsWith('_ci')) return text;
          // `_ci` collations also ignore accents unless marked `_as_`. Latin marks only: Thai vowels and tones matter
          if (!collations[i].includes('_as_')) text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          return text.toLowerCase();
        })
      );
    const deleted = new Map(deletes.map((d) => [keyOf(d), d]));
    // Statements run in diff order: it only fails when the INSERT comes before its DELETE
    const pairs = inserts.flatMap((ins) => {
      const del = deleted.get(keyOf(ins));
      return del && rowDiffs.indexOf(ins) < rowDiffs.indexOf(del) ? [[ins, del]] : [];
    });
    if (pairs.length === 0) return [];

    const show = (item: RowDataDiffItem) => primaryKeys.map((pk) => `'${item.pk[pk]}'`).join(', ');
    return [
      `The target primary key is case-insensitive: ${pairs.length} row(s) differ from the source only by ` +
        `letter case or accents (e.g. ${show(pairs[0][0])} vs ${show(pairs[0][1])}). Applying would fail with a ` +
        `duplicate key and be rolled back. Make the keys match, or use a case-sensitive collation on the target.`,
    ];
  }

  public async executeDataSync(
    options: DataSyncExecuteOptions,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<DataSyncExecuteResult> {
    const start = performance.now();
    let session = this.connectionManager.getSessionFor(options.targetSessionId, options.targetDatabase);
    if (!session) {
      return {
        success: false,
        appliedStatements: 0,
        affectedRows: 0,
        errors: [`Target session not found: ${options.targetSessionId}`],
        executionTimeMs: 0,
        error: `Target session not found: ${options.targetSessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const sessionName = session.profile.name || session.profileId;
    const useTx = options.useTransaction !== false && dialect !== 'mongodb';
    const errors: string[] = [];
    let appliedStatements = 0;
    let affectedRows = 0;

    let close: (() => Promise<void>) | undefined;
    try {
      if (options.utcSession !== false && (dialect === 'mysql' || dialect === 'postgres')) {
        const utc = await isolateInUtc(session, options.targetDatabase);
        session = utc.session;
        close = utc.close;
      } else if (typeof (session.adapter as any).openDedicated === 'function') {
        // a transaction needs a connection of its own, not the shared one or any pool client
        const job = await this.connectionManager.openJobSession(options.targetSessionId, options.targetDatabase);
        session = job.session;
        close = job.close;
      }
      if (useTx) {
        await session.adapter.query(dialect === 'mysql' ? 'START TRANSACTION;' : 'BEGIN;');
      }

      const totalStmts = options.sqlStatements.length;
      let lastProgressAt = 0;
      for (let i = 0; i < totalStmts; i++) {
        const clean = options.sqlStatements[i].trim();
        if (!clean) continue;
        const res = await session.adapter.query(clean);
        appliedStatements++;
        affectedRows += res.affectedRows ?? 1;
        const now = Date.now();
        if (onProgress && (now - lastProgressAt >= 100 || i === totalStmts - 1)) {
          lastProgressAt = now;
          onProgress({
            percent: Math.round(((i + 1) / totalStmts) * 100),
            processed: i + 1,
            total: totalStmts,
            message: `Applying sync (${(i + 1).toLocaleString()}/${totalStmts.toLocaleString()})...`,
          });
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }

      if (useTx) {
        await session.adapter.query('COMMIT;');
      }

      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger
        .logSuccess(
          sessionName,
          dialect,
          executionTimeMs,
          `DATA SYNC ${options.tableName} (${appliedStatements} statements)`
        )
        .catch(() => {});

      return {
        success: true,
        appliedStatements,
        affectedRows,
        errors,
        executionTimeMs,
      };
    } catch (err: any) {
      if (useTx) {
        await session.adapter.query('ROLLBACK;').catch(() => {});
      }
      const msg = err?.message || String(err);
      errors.push(msg);
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger
        .logError(sessionName, dialect, executionTimeMs, `DATA SYNC ${options.tableName}`, err)
        .catch(() => {});

      return {
        success: false,
        appliedStatements,
        affectedRows,
        errors,
        executionTimeMs,
        error: msg,
      };
    } finally {
      await close?.();
    }
  }
}
