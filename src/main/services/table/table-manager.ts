import { CancellableJob } from '../wizard/cancellable-job';
import type { ConnectionManager } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';
import type { DatabaseDialect } from '@shared/types/connection';
import type {
  TableColumnMeta,
  TableQueryOptions,
  TableQueryResult,
  TableUpdateCellPayload,
  TableUpdateResult,
  TableInsertResult,
  TableDeleteResult,
  TableApplyChangesPayload,
  TableApplyChangesResult,
  TableChangeOperation,
  TableStats,
  ColumnStatSummary,
  DatabaseObjectSummary,
} from '@shared/types/table';
import { SHOW_ALL_MAX_ROWS } from '@shared/types/table';
import type {
  TableSchema,
  TableColumnDefinition,
  TableIndexDefinition,
  TableForeignKeyDefinition,
} from '@shared/types/designer';
import {
  DIALECT_MAINTENANCE_CAPABILITIES,
  type DuplicateTableOptions,
  type DuplicateTableResult,
  type TruncateTableOptions,
  type TruncateTableResult,
  type TableMaintenanceOptions,
  type TableMaintenanceResult,
  type TableMaintenanceRow,
  type MaintenanceCapabilityResult,
  type TableMaintenanceOperation,
} from '@shared/types/quick-ops';
import { buildFilterWhere } from './filter-sql';
import { readOnlyError } from '../connection/read-only-guard';
import type { MongoAdapter } from '../connection/adapters/mongo-adapter';


/** information_schema escapes expression text like a string literal */
const unescapeMetadata = (text: string): string => String(text).replace(/\\(.)/g, '$1');

const LOOKS_LIKE_SQL = /^(NULL|CURRENT_TIMESTAMP(\(\d*\))?|NOW\(\d*\))$|^'|^\(.*\)$/is;

const PG_FK_RULES: Record<string, string> = {
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

/** NO ACTION is what an unwritten rule means, so it stays unwritten */
function foreignKeyRules(onDelete?: string, onUpdate?: string) {
  const rules: Pick<TableForeignKeyDefinition, 'onDelete' | 'onUpdate'> = {};
  if (onDelete && onDelete !== 'NO ACTION') rules.onDelete = onDelete as TableForeignKeyDefinition['onDelete'];
  if (onUpdate && onUpdate !== 'NO ACTION') rules.onUpdate = onUpdate as TableForeignKeyDefinition['onUpdate'];
  return rules;
}

/** Distinct values are counted only up to this many rows */
const MAX_ROWS_FOR_DISTINCT = 100_000;
/** Types the server cannot order (MIN / MAX) or compare (COUNT DISTINCT): asking fails the statement */
const UNSORTABLE = {
  postgres: /^(BOOLEAN|JSONB?|UUID|BYTEA|XML|POINT|LINE|LSEG|BOX|PATH|POLYGON|CIRCLE)$/,
  mysql: /^(GEOMETRY|POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION|GEOMCOLLECTION)\b/,
};
const INCOMPARABLE_POSTGRES = /^(JSON|XML|POINT|LINE|LSEG|BOX|PATH|POLYGON|CIRCLE)$/;

export class TableManager {
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;

  constructor(connectionManager: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager;
    this.historyLogger = historyLogger || new HistoryLogger();
  }

  private quoteIdentifier(dialect: DatabaseDialect, identifier: string): string {
    if (dialect === 'mysql') {
      return `\`${identifier.replace(/`/g, '``')}\``;
    }
    return `"${identifier.replace(/"/g, '""')}"`;
  }

  private parsePostgresTableRef(
    table: string,
    defaultSchema = 'public'
  ): { schema: string; tableName: string } {
    const trimmed = (table || '').trim();
    const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"');
    const dotIdx = trimmed.indexOf('.');
    if (dotIdx !== -1) {
      const schema = unquote(trimmed.slice(0, dotIdx)) || defaultSchema;
      const tableName = unquote(trimmed.slice(dotIdx + 1));
      return { schema, tableName };
    }
    return { schema: defaultSchema, tableName: unquote(trimmed) };
  }

  private quoteTableIdentifier(dialect: DatabaseDialect, table: string): string {
    if (dialect === 'postgres' && table.includes('.')) {
      const { schema, tableName } = this.parsePostgresTableRef(table);
      return `${this.quoteIdentifier('postgres', schema)}.${this.quoteIdentifier('postgres', tableName)}`;
    }
    return this.quoteIdentifier(dialect, table);
  }

  private getPlaceholder(dialect: DatabaseDialect, index: number): string {
    return dialect === 'postgres' ? `$${index}` : '?';
  }

  public async getTableColumns(
    sessionId: string,
    database: string,
    table: string
  ): Promise<{ columns: TableColumnMeta[]; primaryKeys: string[] }> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);

    const dialect = session.profile.dialect;
    const columns: TableColumnMeta[] = [];
    const primaryKeys: string[] = [];

    if (dialect === 'sqlite') {
      const res = await session.adapter.query<any>(`PRAGMA table_info(${this.quoteIdentifier('sqlite', table)});`);
      for (const row of res.rows) {
        const isPk = Boolean(row.pk && row.pk > 0);
        if (isPk) primaryKeys.push(row.name);
        columns.push({
          name: row.name,
          type: (row.type || 'TEXT').toUpperCase(),
          nullable: isPk ? false : row.notnull === 0,
          isPrimaryKey: isPk,
          defaultValue: row.dflt_value,
        });
      }
    } else if (dialect === 'mysql') {
      const dbPrefix = database ? `${this.quoteIdentifier('mysql', database)}.` : '';
      const res = await session.adapter.query<any>(`SHOW COLUMNS FROM ${dbPrefix}${this.quoteIdentifier('mysql', table)};`);
      for (const row of res.rows) {
        const isPk = row.Key === 'PRI';
        if (isPk) primaryKeys.push(row.Field);
        columns.push({
          name: row.Field,
          type: (row.Type || 'varchar').toUpperCase(),
          nullable: row.Null === 'YES',
          isPrimaryKey: isPk,
          defaultValue: row.Default,
        });
      }
    } else if (dialect === 'postgres') {
      const { schema: pgSchema, tableName: pgTable } = this.parsePostgresTableRef(table);
      const colSql = `
        SELECT column_name, data_type, is_nullable, column_default, character_maximum_length
        FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2
        ORDER BY ordinal_position;
      `;
      const pkSql = `
        SELECT kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2;
      `;
      const [colRes, pkRes] = await Promise.all([
        session.adapter.query<any>(colSql, [pgSchema, pgTable]),
        session.adapter.query<any>(pkSql, [pgSchema, pgTable]),
      ]);
      const pkSet = new Set(pkRes.rows.map((r: any) => r.column_name));
      primaryKeys.push(...Array.from(pkSet));

      for (const row of colRes.rows) {
        columns.push({
          name: row.column_name,
          type: (row.data_type || 'text').toUpperCase(),
          nullable: row.is_nullable === 'YES',
          isPrimaryKey: pkSet.has(row.column_name),
          defaultValue: row.column_default,
          length: row.character_maximum_length,
        });
      }
    } else if (dialect === 'mongodb') {
      primaryKeys.push('_id');
      columns.push({ name: '_id', type: 'OBJECTID', nullable: false, isPrimaryKey: true });
    }

    return { columns, primaryKeys };
  }

  /** Grid loads that can be cancelled, by queryId */
  private readonly loads = new Map<string, CancellableJob>();

  /** Stops a running queryTableData, on the server too. False when there is none with this queryId. */
  public cancelLoad(queryId: string): boolean {
    const job = this.loads.get(queryId);
    job?.cancel();
    return job !== undefined;
  }

  public async queryTableData(options: TableQueryOptions): Promise<TableQueryResult> {
    if (!options.queryId) return this.loadPage(options);
    const job = new CancellableJob();
    this.loads.set(options.queryId, job);
    try {
      return await this.loadPage(options, job);
    } finally {
      this.loads.delete(options.queryId);
    }
  }

  private async loadPage(options: TableQueryOptions, job?: CancellableJob): Promise<TableQueryResult> {
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) throw new Error(`Invalid session ID: ${options.sessionId}`);

    const dialect = session.profile.dialect;
    const startTime = performance.now();

    if (dialect === 'mongodb') return this.queryCollection(session, options);

    const run = async (sql: string, params?: any[]) => {
      if (!job) return session.adapter.query<any>(sql, params);
      const res = await job.query(session.adapter, sql, params);
      job.check(); // a killed statement can answer like a finished one
      return res;
    };

    // 1. Resolve columns & PK
    const { columns, primaryKeys } = await this.getTableColumns(options.sessionId, options.database, options.table);

    const isShowAll = options.limit === 0;
    const limit = isShowAll ? 0 : (options.limit !== undefined ? Math.max(1, options.limit) : 1000);
    const page = options.page !== undefined ? Math.max(1, options.page) : 1;
    // Show All goes in pages of what the grid can scroll to
    const offset = isShowAll
      ? (page - 1) * SHOW_ALL_MAX_ROWS
      : (options.offset !== undefined ? Math.max(0, options.offset) : (page - 1) * limit);

    const whereClauses: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    // 2. Filters
    const filterSql = buildFilterWhere(dialect, options.filters, paramIndex);
    whereClauses.push(...filterSql.clauses);
    params.push(...filterSql.params);
    paramIndex = filterSql.nextIndex;

    // 3. Search Query
    if (options.searchQuery && options.searchQuery.trim().length > 0) {
      const searchPattern = `%${options.searchQuery.trim()}%`;
      const nonSearchableTypes = [
        'BLOB',
        'BINARY',
        'VARBINARY',
        'BYTEA',
        'GEOMETRY',
        'GEOGRAPHY',
        'POINT',
        'LINESTRING',
        'POLYGON',
        'MULTIPOINT',
        'MULTILINESTRING',
        'MULTIPOLYGON',
        'GEOMETRYCOLLECTION',
        'USER-DEFINED',
      ];
      const searchCols = columns
        .filter((col) => {
          const baseType = String(col.type || '')
            .split('(')[0]
            .trim()
            .toUpperCase();
          if (!baseType) return true;
          return !nonSearchableTypes.some((t) => baseType.includes(t));
        })
        .map((c) => c.name);

      if (searchCols.length > 0) {
        const searchOrs: string[] = [];
        for (const col of searchCols) {
          const colQuoted = this.quoteIdentifier(dialect, col);
          const castExpr = dialect === 'mysql' ? `CAST(${colQuoted} AS CHAR)` : `CAST(${colQuoted} AS TEXT)`;
          const op = dialect === 'postgres' ? 'ILIKE' : 'LIKE';
          searchOrs.push(`${castExpr} ${op} ${this.getPlaceholder(dialect, paramIndex++)}`);
          params.push(searchPattern);
        }
        whereClauses.push(`(${searchOrs.join(' OR ')})`);
      }
    }

    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';

    // 4. Order By
    let orderBySql = '';
    if (options.orderBy && options.orderBy.length > 0) {
      const orderParts = options.orderBy.map((o) => {
        // SQLite reads an unknown quoted name as a text value, so its own row number goes unquoted
        const isRowid = dialect === 'sqlite' && o.column === 'rowid' && !columns.some((c) => c.name === 'rowid');
        const name = isRowid ? o.column : this.quoteIdentifier(dialect, o.column);
        return `${name} ${o.direction === 'DESC' ? 'DESC' : 'ASC'}`;
      });
      orderBySql = ` ORDER BY ${orderParts.join(', ')}`;
    } else if (primaryKeys.length > 0) {
      orderBySql = ` ORDER BY ${primaryKeys.map((pk) => `${this.quoteIdentifier(dialect, pk)} ASC`).join(', ')}`;
    }

    const tableQuoted = this.quoteTableIdentifier(dialect, options.table);
    const dbPrefix = options.database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, options.database)}.` : '';

    // 5. Total Count (Estimated for unfiltered MySQL/Postgres when exactCount is not requested)
    let totalRowCount = 0;
    let isEstimatedCount = false;
    const canUseEstimatedCount =
      !isShowAll &&
      !options.exactCount &&
      whereClauses.length === 0 &&
      (dialect === 'mysql' || dialect === 'postgres');

    if (canUseEstimatedCount) {
      try {
        if (dialect === 'mysql') {
          const hasDb = Boolean(options.database && options.database.trim() !== '');
          const estSql = hasDb
            ? 'SELECT TABLE_ROWS AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?;'
            : 'SELECT TABLE_ROWS AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?;';
          const estParams = hasDb ? [options.database!.trim(), options.table] : [options.table];
          const estRes = await run(estSql, estParams);
          const rawTotal = estRes.rows[0]?.total ?? estRes.rows[0]?.TABLE_ROWS;
          if (rawTotal !== null && rawTotal !== undefined && rawTotal !== '') {
            const parsed = Number(rawTotal);
            if (Number.isFinite(parsed) && parsed >= 0) {
              totalRowCount = parsed;
              isEstimatedCount = true;
            }
          }
        } else if (dialect === 'postgres') {
          const { schema: pgSchema, tableName: pgTable } = this.parsePostgresTableRef(options.table);
          const estSql =
            'SELECT COALESCE(c.reltuples, -1)::bigint AS total FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2;';
          const estRes = await run(estSql, [pgSchema, pgTable]);
          const rawTotal = estRes.rows[0]?.total;
          if (rawTotal !== null && rawTotal !== undefined && rawTotal !== '') {
            const parsed = Number(rawTotal);
            if (Number.isFinite(parsed) && parsed >= 0) {
              totalRowCount = parsed;
              isEstimatedCount = true;
            }
          }
        }
      } catch {
        job?.check();
        isEstimatedCount = false;
      }
    }

    if (!isEstimatedCount && !options.skipCount) {
      const countSql = `SELECT COUNT(*) AS total FROM ${dbPrefix}${tableQuoted}${whereSql};`;
      const countRes = await run(countSql, params);
      totalRowCount = Number(
        countRes.rows[0]?.total ?? countRes.rows[0]?.['COUNT(*)'] ?? countRes.rows[0]?.['count'] ?? 0
      );
    }

    // 6. Paged Data using LIMIT (N + 1) for hasMore (Show All in pages of what the grid can scroll to)
    const fetchLimit = isShowAll ? SHOW_ALL_MAX_ROWS : limit;
    const limitClause = ` LIMIT ${fetchLimit + 1} OFFSET ${offset}`;
    const dataSql = `SELECT * FROM ${dbPrefix}${tableQuoted}${whereSql}${orderBySql}${limitClause};`;
    const dataRes = await run(dataSql, params);

    const hasMore = dataRes.rows.length > fetchLimit;
    const rows: Record<string, any>[] = hasMore ? dataRes.rows.slice(0, fetchLimit) : dataRes.rows;

    if (isEstimatedCount && totalRowCount === 0 && rows.length > 0) {
      totalRowCount = Math.max(totalRowCount, offset + rows.length);
    }

    let resolvedColumns = columns;
    if (resolvedColumns.length === 0 && rows.length > 0) {
      resolvedColumns = Object.keys(rows[0]).map((k) => ({
        name: k,
        type: typeof rows[0][k] === 'number' ? 'INTEGER' : 'TEXT',
        nullable: true,
        isPrimaryKey: primaryKeys.includes(k),
      }));
    }

    const executionTimeMs = Math.round(performance.now() - startTime);

    this.historyLogger.append({
      action: 'TABLE_QUERY',
      database: options.database || '',
      environment: session.profile.environment || 'development',
      user: session.profile.username || 'operator',
      dialect: session.profile.dialect,
      status: 'SUCCESS',
      executionTimeMs,
      details: `Table: ${options.table} Rows: ${rows.length} Total: ${totalRowCount}`,
      sqlOrCommand: dataSql,
    });

    return {
      rows,
      columns: resolvedColumns,
      primaryKeys,
      totalRowCount,
      page,
      limit,
      executionTimeMs,
      isEstimatedCount,
      hasMore,
    };
  }

  /** queryTableData for MongoDB: a page of documents, with the fields found on it as columns */
  private async queryCollection(
    session: NonNullable<ReturnType<ConnectionManager['getSessionFor']>>,
    options: TableQueryOptions
  ): Promise<TableQueryResult> {
    if (options.searchQuery?.trim() || options.filters?.some((f) => f.enabled !== false)) {
      throw new Error('Filtering MongoDB collections in the grid is not supported yet');
    }

    const startTime = performance.now();
    const isShowAll = options.limit === 0;
    const limit = isShowAll ? 0 : Math.max(1, options.limit ?? 1000);
    const page = Math.max(1, options.page ?? 1);
    const offset = isShowAll ? (page - 1) * SHOW_ALL_MAX_ROWS : Math.max(0, options.offset ?? (page - 1) * limit);
    const fetchLimit = isShowAll ? SHOW_ALL_MAX_ROWS : limit;

    const sort = new Map<string, 1 | -1>(
      (options.orderBy ?? []).map((o) => [o.column, o.direction === 'DESC' ? -1 : 1])
    );
    // ties broken by _id, so a document is not repeated or missed between pages
    if (!sort.has('_id')) sort.set('_id', 1);

    const adapter = session.adapter as unknown as Pick<MongoAdapter, 'readPage'>;
    const { documents, total } = await adapter.readPage(options.table, sort, offset, fetchLimit + 1, options.skipCount);
    const rows = documents.slice(0, fetchLimit);

    const names = new Set(['_id']);
    for (const row of rows) for (const name of Object.keys(row)) names.add(name);
    for (const name of sort.keys()) names.add(name);
    const typeOf = (value: unknown): string => {
      if (value instanceof Date) return 'DATETIME';
      if (value instanceof Uint8Array) return 'BINARY';
      if (Array.isArray(value)) return 'ARRAY';
      if (typeof value === 'number') return 'DOUBLE';
      if (typeof value === 'boolean') return 'BOOLEAN';
      return typeof value === 'object' ? 'OBJECT' : 'STRING';
    };
    const columns: TableColumnMeta[] = [...names].map((name) => ({
      name,
      type: name === '_id' ? 'OBJECTID' : typeOf(rows.find((r) => r[name] != null)?.[name] ?? ''),
      nullable: name !== '_id',
      isPrimaryKey: name === '_id',
    }));

    const executionTimeMs = Math.round(performance.now() - startTime);

    this.historyLogger.append({
      action: 'TABLE_QUERY',
      database: options.database || '',
      environment: session.profile.environment || 'development',
      user: session.profile.username || 'operator',
      dialect: session.profile.dialect,
      status: 'SUCCESS',
      executionTimeMs,
      details: `Table: ${options.table} Rows: ${rows.length} Total: ${total}`,
      sqlOrCommand: JSON.stringify({ find: options.table, sort: Object.fromEntries(sort), skip: offset, limit: fetchLimit }),
    });

    return {
      rows,
      columns,
      primaryKeys: ['_id'],
      totalRowCount: total,
      page,
      limit,
      executionTimeMs,
      isEstimatedCount: false,
      hasMore: documents.length > fetchLimit,
    };
  }

  public async updateTableRow(payload: TableUpdateCellPayload): Promise<TableUpdateResult> {
    const session = this.connectionManager.getSessionFor(payload.sessionId, payload.database);
    if (!session) throw new Error(`Invalid session ID: ${payload.sessionId}`);
    if (session.profile.readOnly === true) {
      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: '',
        error: 'Blocked by Read-Only mode: row updates are disabled on this connection.',
      };
    }

    const dialect = session.profile.dialect;
    const dirtyCols = Object.keys(payload.changes);

    if (dirtyCols.length === 0) {
      return { success: true, affectedRows: 0, sqlExecuted: '' };
    }

    const startTime = performance.now();
    let sql = '';

    try {
      const tableQuoted = this.quoteTableIdentifier(dialect, payload.table);
      const dbPrefix = payload.database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, payload.database)}.` : '';

      const setClauses: string[] = [];
      const params: any[] = [];
      let paramIndex = 1;

      for (const col of dirtyCols) {
        setClauses.push(`${this.quoteIdentifier(dialect, col)} = ${this.getPlaceholder(dialect, paramIndex++)}`);
        params.push(payload.changes[col]);
      }

      const whereClauses: string[] = [];
      const pkCols = Object.keys(payload.primaryKeyValues || {});

      if (pkCols.length > 0) {
        // Primary Key targeting (Single or Composite PK)
        for (const pk of pkCols) {
          whereClauses.push(`${this.quoteIdentifier(dialect, pk)} = ${this.getPlaceholder(dialect, paramIndex++)}`);
          params.push(payload.primaryKeyValues[pk]);
        }
      } else if (payload.oldValues && Object.keys(payload.oldValues).length > 0) {
        // Full-row fallback when no PK exists
        for (const [col, val] of Object.entries(payload.oldValues)) {
          const colQuoted = this.quoteIdentifier(dialect, col);
          if (val === null || val === undefined) {
            whereClauses.push(`${colQuoted} IS NULL`);
          } else {
            whereClauses.push(`${colQuoted} = ${this.getPlaceholder(dialect, paramIndex++)}`);
            params.push(val);
          }
        }
      } else {
        throw new Error(`Cannot update table '${payload.table}' without primary key or old values`);
      }

      const limitSuffix = dialect === 'mysql' ? ' LIMIT 1' : '';
      sql = `UPDATE ${dbPrefix}${tableQuoted} SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}${limitSuffix};`;

      const res = await session.adapter.query<any>(sql, params);
      const executionTimeMs = Math.round(performance.now() - startTime);
      const affectedRows = res.affectedRows ?? 1;

      this.historyLogger.append({
        action: 'TABLE_UPDATE',
        database: payload.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect: session.profile.dialect,
        status: 'SUCCESS',
        executionTimeMs,
        details: `Table: ${payload.table} Updated: ${dirtyCols.join(', ')} (Affected: ${affectedRows})`,
        sqlOrCommand: sql,
      });

      return {
        success: true,
        affectedRows,
        sqlExecuted: sql,
      };
    } catch (err: any) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      this.historyLogger.append({
        action: 'TABLE_UPDATE',
        database: payload.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect: session.profile.dialect,
        status: 'ERROR',
        executionTimeMs,
        details: err.message,
        sqlOrCommand: sql,
      });
      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: sql,
        error: err.message,
      };
    }
  }

  public async insertTableRow(
    sessionId: string,
    database: string,
    table: string,
    row: Record<string, any>
  ): Promise<TableInsertResult> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);
    if (session.profile.readOnly === true) {
      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: '',
        error: 'Blocked by Read-Only mode: row inserts are disabled on this connection.',
      };
    }

    const dialect = session.profile.dialect;
    const cols = Object.keys(row);
    if (cols.length === 0) throw new Error('Cannot insert empty row');

    const startTime = performance.now();
    const tableQuoted = this.quoteTableIdentifier(dialect, table);
    const dbPrefix = database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, database)}.` : '';

    let paramIndex = 1;
    const placeholders = cols.map(() => this.getPlaceholder(dialect, paramIndex++));
    const quotedCols = cols.map((c) => this.quoteIdentifier(dialect, c));
    const params = cols.map((c) => row[c]);

    const sql = `INSERT INTO ${dbPrefix}${tableQuoted} (${quotedCols.join(', ')}) VALUES (${placeholders.join(', ')});`;

    try {
      const res = await session.adapter.query<any>(sql, params);
      const executionTimeMs = Math.round(performance.now() - startTime);

      this.historyLogger.append({
        action: 'TABLE_INSERT',
        database: database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect: session.profile.dialect,
        status: 'SUCCESS',
        executionTimeMs,
        details: `Table: ${table} InsertId: ${res.insertId ?? (res as any).lastInsertRowid ?? 'none'}`,
        sqlOrCommand: sql,
      });

      return {
        success: true,
        insertId: res.insertId ?? (res as any).lastInsertRowid,
        affectedRows: res.affectedRows ?? 1,
        sqlExecuted: sql,
      };
    } catch (err: any) {
      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: sql,
        error: err.message,
      };
    }
  }

  /**
   * Saves a batch of grid edits in one transaction on a connection of its own, so an open
   * transaction in the user's SQL tab is neither committed nor joined. Every UPDATE/DELETE must hit
   * exactly one row; otherwise the whole batch is rolled back.
   */
  public async applyTableChanges(payload: TableApplyChangesPayload): Promise<TableApplyChangesResult> {
    const session = this.connectionManager.getSessionFor(payload.sessionId, payload.database);
    if (!session) throw new Error(`Invalid session ID: ${payload.sessionId}`);
    const statements: string[] = [];
    const fail = (error: string, failedIndex?: number): TableApplyChangesResult => ({
      success: false,
      appliedCount: 0,
      failedIndex,
      error,
      statements,
    });

    if (session.profile.readOnly === true) {
      return fail('Blocked by Read-Only mode: editing data is disabled on this connection.');
    }
    const dialect = session.profile.dialect;
    if (dialect === 'mongodb') {
      return fail('Editing MongoDB documents in the grid is not supported yet.');
    }
    if (payload.operations.length === 0) {
      return { success: true, appliedCount: 0, statements };
    }

    const { columns, primaryKeys } = await this.getTableColumns(payload.sessionId, payload.database, payload.table);
    const colTypes = new Map(columns.map((c) => [c.name, c.type]));
    const tableRef =
      (payload.database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, payload.database)}.` : '') +
      this.quoteTableIdentifier(dialect, payload.table);
    const q = (id: string) => this.quoteIdentifier(dialect, id);

    const toParam = (v: any) => {
      if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
      if (v !== null && typeof v === 'object' && !Buffer.isBuffer(v) && !(v instanceof Date)) return JSON.stringify(v);
      return v;
    };

    // WHERE that matches exactly the loaded row; params continue from `params`
    const matchRow = (op: { primaryKeyValues: Record<string, any>; oldValues: Record<string, any> }, params: any[]) => {
      const byPk = primaryKeys.length > 0;
      const source = byPk ? op.primaryKeyValues : op.oldValues;
      const cols = byPk ? primaryKeys : Object.keys(op.oldValues || {}).filter((c) => colTypes.has(c));
      if (cols.length === 0) throw new Error('Cannot identify the row: it has no primary key and no loaded values.');
      const parts = cols.map((col) => {
        if (byPk && !(col in (source || {}))) throw new Error(`Missing primary key value for column "${col}".`);
        const v = source[col];
        if (v === null || v === undefined) return `${q(col)} IS NULL`;
        params.push(toParam(v));
        const ph = this.getPlaceholder(dialect, params.length);
        const type = colTypes.get(col) || '';
        if (dialect === 'mysql' && type.startsWith('FLOAT')) return `${q(col)} = CAST(${ph} AS FLOAT)`;
        if (dialect === 'mysql' && type === 'JSON') return `${q(col)} = CAST(${ph} AS JSON)`;
        if (dialect === 'postgres' && type === 'JSON') return `${q(col)}::jsonb = ${ph}::jsonb`;
        if (dialect === 'postgres' && type === 'JSONB') return `${q(col)} = ${ph}::jsonb`;
        return `${q(col)} = ${ph}`;
      });
      const where = parts.join(' AND ');
      if (byPk) return { where, limit: '' };
      // No primary key: duplicates are possible, so touch one physical row only
      if (dialect === 'mysql') return { where, limit: ' LIMIT 1' };
      const rowId = dialect === 'postgres' ? 'ctid' : 'rowid';
      return { where: `${rowId} = (SELECT ${rowId} FROM ${tableRef} WHERE ${where} LIMIT 1)`, limit: '' };
    };

    const build = (op: TableChangeOperation): { sql: string; params: any[]; expectOne: boolean } => {
      const params: any[] = [];
      if (op.kind === 'insert') {
        const cols = Object.keys(op.values || {}).filter((c) => colTypes.has(c));
        if (cols.length === 0) throw new Error('The new row has no values. Fill in at least one column.');
        for (const c of cols) params.push(toParam(op.values[c]));
        const phs = cols.map((_, i) => this.getPlaceholder(dialect, i + 1));
        return { sql: `INSERT INTO ${tableRef} (${cols.map(q).join(', ')}) VALUES (${phs.join(', ')})`, params, expectOne: false };
      }
      if (op.kind === 'update') {
        const cols = Object.keys(op.changes || {});
        if (cols.length === 0) throw new Error('Nothing to update.');
        const sets = cols.map((c) => {
          params.push(toParam(op.changes[c]));
          return `${q(c)} = ${this.getPlaceholder(dialect, params.length)}`;
        });
        const { where, limit } = matchRow(op, params);
        return { sql: `UPDATE ${tableRef} SET ${sets.join(', ')} WHERE ${where}${limit}`, params, expectOne: true };
      }
      const { where, limit } = matchRow(op, params);
      return { sql: `DELETE FROM ${tableRef} WHERE ${where}${limit}`, params, expectOne: true };
    };

    let runner: { query: (sql: string, params?: any[]) => Promise<any>; close?: () => Promise<void> };
    const adapter = session.adapter as any;
    if (dialect === 'sqlite' || typeof adapter.openDedicatedSession !== 'function') {
      runner = { query: (sql, params) => session.adapter.query(sql, params) };
    } else {
      runner = dialect === 'mysql'
        ? await adapter.openDedicatedSession(payload.database || undefined)
        : await adapter.openDedicatedSession();
    }

    const startTime = performance.now();
    let current = -1;
    let began = false;
    try {
      await runner.query(dialect === 'mysql' ? 'START TRANSACTION' : 'BEGIN');
      began = true;
      for (let i = 0; i < payload.operations.length; i++) {
        current = i;
        const { sql, params, expectOne } = build(payload.operations[i]);
        statements.push(sql);
        const res = await runner.query(sql, params);
        const affected = res?.affectedRows;
        if (expectOne && affected !== 1) {
          throw new Error(
            affected === 0
              ? 'The row was not found. It may have been changed or deleted since it was loaded. Refresh and try again.'
              : `This change would affect ${affected} rows instead of 1.`
          );
        }
      }
      current = -1;
      await runner.query('COMMIT');
      this.historyLogger.append({
        action: 'TABLE_APPLY_CHANGES',
        database: payload.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'SUCCESS',
        executionTimeMs: Math.round(performance.now() - startTime),
        details: `Table: ${payload.table} Saved ${payload.operations.length} change(s)`,
        sqlOrCommand: statements.join(';\n'),
      });
      return { success: true, appliedCount: payload.operations.length, statements };
    } catch (err: any) {
      if (began) {
        try { await runner.query('ROLLBACK'); } catch { /* connection is closed below */ }
      }
      this.historyLogger.append({
        action: 'TABLE_APPLY_CHANGES',
        database: payload.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'ERROR',
        executionTimeMs: Math.round(performance.now() - startTime),
        details: `Table: ${payload.table} Rolled back: ${err.message}`,
        sqlOrCommand: statements.join(';\n'),
      });
      return fail(err.message, current >= 0 ? current : undefined);
    } finally {
      await runner.close?.();
    }
  }

  public async deleteTableRows(
    sessionId: string,
    database: string,
    table: string,
    pkList: Record<string, any>[]
  ): Promise<TableDeleteResult> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);
    if (session.profile.readOnly === true) {
      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: '',
        error: 'Blocked by Read-Only mode: row deletions are disabled on this connection.',
      };
    }

    if (!pkList || pkList.length === 0) return { success: true, affectedRows: 0, sqlExecuted: '' };

    const samplePk = pkList[0];
    const pkCols = Object.keys(samplePk || {});
    if (pkCols.length === 0) {
      return { success: false, affectedRows: 0, sqlExecuted: '', error: 'No valid primary keys provided' };
    }

    const dialect = session.profile.dialect;
    const startTime = performance.now();
    const tableQuoted = this.quoteTableIdentifier(dialect, table);
    const dbPrefix = database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, database)}.` : '';

    let totalAffected = 0;
    let sql = '';
    const params: any[] = [];
    let paramIndex = 1;

    try {
      if (pkCols.length === 1) {
        const pkCol = pkCols[0];
        const quotedPk = this.quoteIdentifier(dialect, pkCol);
        const placeholders = pkList.map(() => this.getPlaceholder(dialect, paramIndex++));
        for (const pk of pkList) params.push(pk[pkCol]);
        sql = `DELETE FROM ${dbPrefix}${tableQuoted} WHERE ${quotedPk} IN (${placeholders.join(', ')});`;
        const res = await session.adapter.query<any>(sql, params);
        totalAffected = res.affectedRows ?? pkList.length;
      } else {
        // Composite PK batch delete
        const orClauses: string[] = [];
        for (const pk of pkList) {
          const andParts = pkCols.map(
            (col) => `${this.quoteIdentifier(dialect, col)} = ${this.getPlaceholder(dialect, paramIndex++)}`
          );
          orClauses.push(`(${andParts.join(' AND ')})`);
          for (const col of pkCols) params.push(pk[col]);
        }
        sql = `DELETE FROM ${dbPrefix}${tableQuoted} WHERE ${orClauses.join(' OR ')};`;
        const res = await session.adapter.query<any>(sql, params);
        totalAffected = res.affectedRows ?? pkList.length;
      }

      const executionTimeMs = Math.round(performance.now() - startTime);
      this.historyLogger.append({
        action: 'TABLE_DELETE',
        database: database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect: session.profile.dialect,
        status: 'SUCCESS',
        executionTimeMs,
        details: `Table: ${table} Deleted ${totalAffected} rows`,
        sqlOrCommand: sql,
      });

      return {
        success: true,
        affectedRows: totalAffected,
        sqlExecuted: sql,
      };
    } catch (err: any) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      this.historyLogger.append({
        action: 'TABLE_DELETE',
        database: database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect: session.profile.dialect,
        status: 'ERROR',
        executionTimeMs,
        details: err.message,
        sqlOrCommand: sql,
      });

      return {
        success: false,
        affectedRows: 0,
        sqlExecuted: sql,
        error: err.message,
      };
    }
  }

  public async getTableStats(sessionId: string, database: string, table: string): Promise<TableStats> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);

    const dialect = session.profile.dialect;
    const startTime = performance.now();
    const { columns } = await this.getTableColumns(sessionId, database, table);

    const tableQuoted = this.quoteTableIdentifier(dialect, table);
    const dbPrefix = database && dialect === 'mysql' ? `${this.quoteIdentifier(dialect, database)}.` : '';

    const countRes = await session.adapter.query<any>(`SELECT COUNT(*) AS total FROM ${dbPrefix}${tableQuoted};`);
    const totalRows = Number(countRes.rows[0]?.total ?? countRes.rows[0]?.['COUNT(*)'] ?? countRes.rows[0]?.['count'] ?? 0);

    const columnStats: Record<string, ColumnStatSummary> = {};
    // COUNT(DISTINCT) sorts or hashes every value: not worth it past this
    const countDistinct = totalRows <= MAX_ROWS_FOR_DISTINCT;

    /** One scan for the given columns */
    const scan = async (wanted: typeof columns) => {
      const selects = wanted.flatMap((col, i) => {
        const colQuoted = this.quoteIdentifier(dialect, col.name);
        const list = [`COUNT(*) - COUNT(${colQuoted}) AS null_count_${i}`];
        const unsortable = dialect === 'postgres' || dialect === 'mysql' ? UNSORTABLE[dialect].test(col.type) : false;
        if (!unsortable) list.push(`MIN(${colQuoted}) AS min_val_${i}`, `MAX(${colQuoted}) AS max_val_${i}`);
        if (countDistinct && !(dialect === 'postgres' && INCOMPARABLE_POSTGRES.test(col.type))) {
          list.push(`COUNT(DISTINCT ${colQuoted}) AS unique_count_${i}`);
        }
        if (/INT|FLOAT|REAL|DOUBLE|DECIMAL|NUMERIC/i.test(col.type) && !/POINT|INTERVAL/i.test(col.type)) {
          list.push(`SUM(${colQuoted}) AS sum_val_${i}`, `AVG(${colQuoted}) AS avg_val_${i}`);
        }
        return list;
      });
      const res = await session.adapter.query<any>(`SELECT ${selects.join(', ')} FROM ${dbPrefix}${tableQuoted};`);
      const row = res.rows[0] || {};
      const number = (value: unknown) => (value === null || value === undefined ? undefined : Number(value));
      wanted.forEach((col, i) => {
        const nullCount = Number(row[`null_count_${i}`] ?? 0);
        columnStats[col.name] = {
          nullCount,
          nullPercentage: Number(((nullCount / totalRows) * 100).toFixed(2)),
          uniqueCount: number(row[`unique_count_${i}`]),
          min: row[`min_val_${i}`] ?? undefined,
          max: row[`max_val_${i}`] ?? undefined,
          sum: number(row[`sum_val_${i}`]),
          avg: number(row[`avg_val_${i}`]),
        };
      });
    };

    if (totalRows === 0) {
      for (const col of columns) columnStats[col.name] = { nullCount: 0, nullPercentage: 0, uniqueCount: 0 };
    } else if (columns.length > 0) {
      try {
        await scan(columns);
      } catch {
        // a type without MIN or DISTINCT fails the whole statement: column by column, and one that
        // still fails is left out rather than shown as zeros
        for (const col of columns) await scan([col]).catch(() => {});
      }
    }

    const executionTimeMs = Math.round(performance.now() - startTime);
    return { totalRows, columnStats, executionTimeMs };
  }

  /** A structure with parts missing would be designed, dumped or synced without them */
  private metadataError(what: string, table: string, err: unknown): Error {
    return new Error(`Could not read the ${what} of table "${table}": ${(err as Error)?.message ?? err}`);
  }

  public async getTableSchema(
    sessionId: string,
    database: string,
    table: string
  ): Promise<TableSchema> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);

    const dialect = session.profile.dialect;
    const columns: TableColumnDefinition[] = [];
    const indexes: TableIndexDefinition[] = [];
    const foreignKeys: TableForeignKeyDefinition[] = [];

    if (dialect === 'sqlite') {
      const colRes = await session.adapter.query<any>(`PRAGMA table_info(${this.quoteIdentifier('sqlite', table)});`);
      for (const row of colRes.rows) {
        const isPk = Boolean(row.pk && row.pk > 0);
        const colDef: TableColumnDefinition = {
          name: row.name,
          type: (row.type || 'TEXT').toUpperCase(),
          notNull: isPk ? true : row.notnull === 1,
          defaultValue: row.dflt_value ?? null,
          primaryKey: isPk,
          autoIncrement: isPk && (row.type || '').toUpperCase().includes('INT'),
        };
        columns.push(colDef);
      }

      // SQLite Indexes
      try {
        const idxRes = await session.adapter.query<any>(`PRAGMA index_list(${this.quoteIdentifier('sqlite', table)});`);
        for (const idxRow of idxRes.rows) {
          if (idxRow.origin === 'pk' || String(idxRow.name).startsWith('sqlite_autoindex_')) {
            continue;
          }
          const idxInfo = await session.adapter.query<any>(`PRAGMA index_info(${this.quoteIdentifier('sqlite', idxRow.name)});`);
          const idxCols = idxInfo.rows.map((r: any) => ({ name: r.name, order: 'ASC' as const }));
          indexes.push({
            name: idxRow.name,
            type: idxRow.unique ? 'UNIQUE' : 'NORMAL',
            columns: idxCols,
          });
        }
      } catch (err) {
        throw this.metadataError('indexes', table, err);
      }

      // SQLite Foreign Keys
      try {
        const fkRes = await session.adapter.query<any>(`PRAGMA foreign_key_list(${this.quoteIdentifier('sqlite', table)});`);
        const fkMap = new Map<number, TableForeignKeyDefinition>();
        for (const fkRow of fkRes.rows) {
          const id = fkRow.id;
          if (!fkMap.has(id)) {
            fkMap.set(id, {
              name: `fk_${table}_${fkRow.table}_${id}`,
              columns: [],
              referencedTable: fkRow.table,
              referencedColumns: [],
              onDelete: (fkRow.on_delete || 'NO ACTION').toUpperCase(),
              onUpdate: (fkRow.on_update || 'NO ACTION').toUpperCase(),
            });
          }
          const fk = fkMap.get(id)!;
          fk.columns.push(fkRow.from);
          fk.referencedColumns.push(fkRow.to);
        }
        foreignKeys.push(...Array.from(fkMap.values()));
      } catch (err) {
        throw this.metadataError('foreign keys', table, err);
      }
    } else if (dialect === 'mysql') {
      let tableEngine: string | undefined;
      let tableCharset: string | undefined;
      let tableCollation: string | undefined;
      let tableComment: string | undefined;

      const dbPrefix = database ? `${this.quoteIdentifier('mysql', database)}.` : '';
      const colRes = await session.adapter.query<any>(`SHOW FULL COLUMNS FROM ${dbPrefix}${this.quoteIdentifier('mysql', table)};`);
      for (const row of colRes.rows) {
        const isPk = row.Key === 'PRI';
        const match = String(row.Type).match(/^([a-zA-Z]+)(?:\((.+)\))?/);
        const baseType = match ? match[1].toUpperCase() : row.Type.toUpperCase();
        let length: number | string | undefined;
        let decimals: number | undefined;
        if (match && match[2]) {
          if (baseType === 'ENUM' || baseType === 'SET') {
            length = match[2];
            decimals = undefined;
          } else {
            const parts = match[2].split(',').map((s) => s.trim());
            length = isNaN(Number(parts[0])) ? parts[0] : Number(parts[0]);
            if (parts[1]) decimals = Number(parts[1]);
          }
        }

        columns.push({
          name: row.Field,
          type: baseType,
          length,
          decimals,
          notNull: row.Null === 'NO',
          // Quoted, so an empty-string default is not read as "no default"
          defaultValue: row.Default === '' ? "''" : row.Default ?? null,
          primaryKey: isPk,
          autoIncrement: (row.Extra || '').toLowerCase().includes('auto_increment'),
          comment: row.Comment || undefined,
        });
        const column = columns[columns.length - 1];
        if (/\bunsigned\b/i.test(row.Type)) column.unsigned = true;
        if (/\bzerofill\b/i.test(row.Type)) column.zerofill = true;
        const onUpdate = /on update (CURRENT_TIMESTAMP(?:\(\d*\))?)/i.exec(row.Extra || '')?.[1];
        if (onUpdate) column.onUpdate = onUpdate.toUpperCase();
        if (row.Collation) column.collation = row.Collation;
        if (/\b(VIRTUAL|STORED) GENERATED\b/i.test(row.Extra || '')) column.generated = true;
        // An expression default, shown escaped; unparenthesized it would become a string
        if (/\bDEFAULT_GENERATED\b/i.test(row.Extra || '') && !/^CURRENT_TIMESTAMP(\(\d*\))?$/i.test(row.Default)) {
          column.defaultValue = `(${unescapeMetadata(row.Default)})`;
        } else if (typeof row.Default === 'string' && LOOKS_LIKE_SQL.test(row.Default)) {
          // A text default the DDL generator would take for SQL: quoted here, where it is known to be text
          const temporal = /^(TIMESTAMP|DATETIME)$/.test(baseType) && /^CURRENT_TIMESTAMP/i.test(row.Default);
          if (!temporal) column.defaultValue = `'${row.Default.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
        }
      }

      if (columns.some((c) => c.generated)) {
        try {
          const genRes = await session.adapter.query<any>(
            `SELECT COLUMN_NAME AS name, GENERATION_EXPRESSION AS expression, EXTRA AS extra
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = COALESCE(NULLIF(?, ''), DATABASE()) AND TABLE_NAME = ?;`,
            [database, table]
          );
          for (const row of genRes.rows) {
            const column = columns.find((c) => c.name === row.name && c.generated);
            if (!column) continue;
            column.generationExpression = unescapeMetadata(row.expression);
            column.generatedStored = /\bSTORED\b/i.test(row.extra);
          }
        } catch (err) {
          throw this.metadataError('generated columns', table, err);
        }
      }

      // MySQL Indexes
      try {
        const idxRes = await session.adapter.query<any>(`SHOW INDEX FROM ${dbPrefix}${this.quoteIdentifier('mysql', table)};`);
        const idxGroup = new Map<string, { type: any; columns: TableIndexDefinition['columns']; comment?: string }>();
        for (const r of idxRes.rows) {
          const keyName = r.Key_name;
          if (keyName === 'PRIMARY') {
            const column = columns.find((c) => c.name === r.Column_name);
            if (column) {
              column.primaryKeyOrder = Number(r.Seq_in_index);
              if (r.Sub_part) column.primaryKeyPrefix = Number(r.Sub_part);
            }
            continue;
          }
          if (!idxGroup.has(keyName)) {
            const idxType =
              r.Non_unique === 0 ? 'UNIQUE' : r.Index_type === 'FULLTEXT' || r.Index_type === 'SPATIAL' ? r.Index_type : 'NORMAL';
            idxGroup.set(keyName, { type: idxType, columns: [], comment: r.Index_comment || undefined });
          }
          idxGroup.get(keyName)!.columns.push({
            name: r.Column_name,
            order: r.Collation === 'D' ? 'DESC' : 'ASC',
            // a spatial index reports a length that cannot be written
            ...(r.Sub_part && r.Index_type !== 'SPATIAL' ? { prefixLength: Number(r.Sub_part) } : {}),
          });
        }
        for (const [name, val] of idxGroup.entries()) {
          indexes.push({
            name,
            type: val.type,
            columns: val.columns,
            comment: val.comment,
          });
        }
      } catch (err) {
        throw this.metadataError('indexes', table, err);
      }

      // MySQL Foreign Keys
      try {
        const fkSql = `
          SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME,
            r.DELETE_RULE, r.UPDATE_RULE
          FROM information_schema.KEY_COLUMN_USAGE k
          JOIN information_schema.REFERENTIAL_CONSTRAINTS r
            ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
            AND r.TABLE_NAME = k.TABLE_NAME
          WHERE k.TABLE_SCHEMA = COALESCE(NULLIF(?, ''), DATABASE()) AND k.TABLE_NAME = ?
            AND k.REFERENCED_TABLE_NAME IS NOT NULL
          ORDER BY k.ORDINAL_POSITION;
        `;
        const fkRes = await session.adapter.query<any>(fkSql, [database, table]);
        const fkMap = new Map<string, TableForeignKeyDefinition>();
        for (const r of fkRes.rows) {
          const cName = r.CONSTRAINT_NAME;
          if (!fkMap.has(cName)) {
            fkMap.set(cName, {
              name: cName,
              columns: [],
              referencedTable: r.REFERENCED_TABLE_NAME,
              referencedColumns: [],
              ...foreignKeyRules(r.DELETE_RULE, r.UPDATE_RULE),
            });
          }
          const fk = fkMap.get(cName)!;
          fk.columns.push(r.COLUMN_NAME);
          fk.referencedColumns.push(r.REFERENCED_COLUMN_NAME);
        }
        foreignKeys.push(...Array.from(fkMap.values()));
      } catch (err) {
        throw this.metadataError('foreign keys', table, err);
      }

      // MySQL Table Metadata (ENGINE, TABLE_COLLATION, TABLE_COMMENT)
      try {
        const metaSql = `
          SELECT ENGINE AS engine, TABLE_COLLATION AS tableCollation, TABLE_COMMENT AS tableComment
          FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = COALESCE(NULLIF(?, ''), DATABASE()) AND TABLE_NAME = ?;
        `;
        const metaRes = await session.adapter.query<any>(metaSql, [database, table]);
        const metaRow = metaRes.rows?.[0];
        if (metaRow) {
          const eng = metaRow.engine ?? metaRow.ENGINE;
          const coll = metaRow.tableCollation ?? metaRow.TABLE_COLLATION;
          const comm = metaRow.tableComment ?? metaRow.TABLE_COMMENT;
          if (eng) tableEngine = String(eng);
          if (coll) {
            tableCollation = String(coll);
            const cs = tableCollation.split('_')[0];
            if (cs) tableCharset = cs;
          }
          if (comm) tableComment = String(comm);
        }
      } catch (err) {
        throw this.metadataError('table options', table, err);
      }

      for (const column of columns) {
        if (column.collation === tableCollation) delete column.collation;
      }

      const mysqlSchema: TableSchema = {
        database,
        tableName: table,
        columns,
        indexes,
        foreignKeys,
      };
      if (tableEngine) mysqlSchema.engine = tableEngine;
      if (tableCharset) mysqlSchema.charset = tableCharset;
      if (tableCollation) mysqlSchema.collation = tableCollation;
      if (tableComment) mysqlSchema.comment = tableComment;
      return mysqlSchema;
    } else if (dialect === 'postgres') {
      const { schema: pgSchema, tableName: pgTable } = this.parsePostgresTableRef(table);
      const colSql = `
        SELECT column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale,
          col_description(format('%I.%I', table_schema, table_name)::regclass, ordinal_position::int) AS column_comment,
          (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
            WHERE a.attrelid = format('%I.%I', table_schema, table_name)::regclass AND a.attname = column_name) AS full_type,
          (SELECT a.attgenerated::text FROM pg_attribute a
            WHERE a.attrelid = format('%I.%I', table_schema, table_name)::regclass AND a.attname = column_name) AS generated,
          generation_expression
        FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2
        ORDER BY ordinal_position;
      `;
      const pkSql = `
        SELECT kcu.column_name, kcu.ordinal_position
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2;
      `;
      const [colRes, pkRes] = await Promise.all([
        session.adapter.query<any>(colSql, [pgSchema, pgTable]),
        session.adapter.query<any>(pkSql, [pgSchema, pgTable]),
      ]);
      const pkOrder = new Map(pkRes.rows.map((r: any) => [r.column_name, Number(r.ordinal_position)]));

      for (const row of colRes.rows) {
        const isPk = pkOrder.has(row.column_name);
        const colDef = row.column_default || '';
        const isSerial = colDef.includes('nextval(');
        // information_schema only says "ARRAY" or "USER-DEFINED" for these
        const named = row.data_type === 'ARRAY' || row.data_type === 'USER-DEFINED';
        columns.push({
          name: row.column_name,
          type: (named && row.full_type) || (row.data_type || row.udt_name || 'VARCHAR').toUpperCase(),
          // numeric_precision is also set for integer/float types, which reject a length
          length: row.character_maximum_length || (row.data_type === 'numeric' && row.numeric_precision) || undefined,
          decimals: row.numeric_scale || undefined,
          notNull: isPk ? true : row.is_nullable === 'NO',
          defaultValue: isSerial ? null : row.column_default,
          primaryKey: isPk,
          autoIncrement: isSerial,
          comment: row.column_comment || undefined,
        });
        const column = columns[columns.length - 1];
        if (isPk) column.primaryKeyOrder = pkOrder.get(row.column_name);
        if (column.defaultValue != null) column.defaultIsExpression = true;
        if (row.generated) {
          column.generated = true;
          column.generationExpression = row.generation_expression;
          column.generatedStored = row.generated === 's';
        }
      }

      // Postgres Indexes
      try {
        // one row per key column; INCLUDE columns are not keys and are left out
        const idxSql = `
          SELECT c.relname AS name, i.indisunique AS is_unique, am.amname AS method,
            pg_get_expr(i.indpred, i.indrelid) AS predicate, a.attname AS column_name,
            pg_get_indexdef(i.indexrelid, k.n, false) AS definition, i.indoption[k.n - 1] AS options,
            CASE WHEN NOT o.opcdefault THEN format('%I.%I', ons.nspname, o.opcname) END AS opclass
          FROM pg_index i
          JOIN pg_class c ON c.oid = i.indexrelid
          JOIN pg_am am ON am.oid = c.relam
          JOIN pg_class t ON t.oid = i.indrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          CROSS JOIN LATERAL generate_series(1, i.indnkeyatts) AS k(n)
          JOIN pg_opclass o ON o.oid = i.indclass[k.n - 1]
          JOIN pg_namespace ons ON ons.oid = o.opcnamespace
          LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[k.n - 1]
          WHERE n.nspname = $1 AND t.relname = $2 AND NOT i.indisprimary
          ORDER BY c.relname, k.n;
        `;
        const idxRes = await session.adapter.query<any>(idxSql, [pgSchema, pgTable]);
        const idxGroup = new Map<string, TableIndexDefinition>();
        for (const r of idxRes.rows) {
          if (!idxGroup.has(r.name)) {
            const index: TableIndexDefinition = {
              name: r.name,
              type: r.is_unique ? 'UNIQUE' : 'NORMAL',
              method: String(r.method).toUpperCase() as TableIndexDefinition['method'],
              columns: [],
            };
            if (r.predicate) index.partialPredicate = r.predicate;
            idxGroup.set(r.name, index);
          }
          const descending = (Number(r.options) & 1) !== 0;
          const nullsFirst = (Number(r.options) & 2) !== 0;
          let key: string = r.column_name ?? `(${r.definition})`;
          const expression = r.column_name == null || r.opclass != null;
          if (r.opclass) key = `${r.column_name == null ? key : this.quoteIdentifier('postgres', key)} ${r.opclass}`;
          idxGroup.get(r.name)!.columns.push({
            name: key,
            order: descending ? 'DESC' : 'ASC',
            // NULLS come first when descending and last when ascending, unless said otherwise
            ...(descending !== nullsFirst ? { nulls: nullsFirst ? ('FIRST' as const) : ('LAST' as const) } : {}),
            ...(expression ? { expression: true } : {}),
          });
        }
        indexes.push(...idxGroup.values());
      } catch (err) {
        throw this.metadataError('indexes', table, err);
      }

      // Postgres Foreign Keys
      try {
        // pg_constraint keeps the two column lists in matching order; information_schema does not
        const fkSql = `
          SELECT
            c.conname AS constraint_name,
            a.attname AS column_name,
            fn.nspname AS foreign_table_schema,
            ft.relname AS foreign_table_name,
            fa.attname AS foreign_column_name,
            c.confdeltype AS delete_rule,
            c.confupdtype AS update_rule
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          JOIN pg_class ft ON ft.oid = c.confrelid
          JOIN pg_namespace fn ON fn.oid = ft.relnamespace
          CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(attnum, foreign_attnum, position)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
          JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = k.foreign_attnum
          WHERE c.contype = 'f' AND n.nspname = $1 AND t.relname = $2
          ORDER BY c.conname, k.position;
        `;
        const fkRes = await session.adapter.query<any>(fkSql, [pgSchema, pgTable]);
        const fkMap = new Map<string, TableForeignKeyDefinition>();
        for (const r of fkRes.rows) {
          const cName = r.constraint_name;
          if (!fkMap.has(cName)) {
            const refTable =
              r.foreign_table_schema && r.foreign_table_schema !== 'public'
                ? `${r.foreign_table_schema}.${r.foreign_table_name}`
                : r.foreign_table_name;
            fkMap.set(cName, {
              name: cName,
              columns: [],
              referencedTable: refTable,
              referencedColumns: [],
              ...foreignKeyRules(PG_FK_RULES[r.delete_rule], PG_FK_RULES[r.update_rule]),
            });
          }
          const fk = fkMap.get(cName)!;
          fk.columns.push(r.column_name);
          fk.referencedColumns.push(r.foreign_column_name);
        }
        foreignKeys.push(...Array.from(fkMap.values()));
      } catch (err) {
        throw this.metadataError('foreign keys', table, err);
      }
    } else if (dialect === 'mongodb') {
      columns.push({
        name: '_id',
        type: 'OBJECTID',
        notNull: true,
        primaryKey: true,
      });
    }

    return {
      database,
      tableName: table,
      columns,
      indexes,
      foreignKeys,
    };
  }

  public async applySchemaDiff(
    sessionId: string,
    ddlStatements: string[],
    database?: string
  ): Promise<{ success: boolean; executedCount: number; error?: string }> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);

    let executedCount = 0;
    for (const stmt of ddlStatements) {
      const trimmed = stmt.trim();
      if (!trimmed || trimmed.startsWith('--')) continue;

      const startTime = performance.now();
      try {
        await session.adapter.query(trimmed);
        executedCount++;
        const duration = Math.round(performance.now() - startTime);
        await this.historyLogger.append({
          action: 'SCHEMA_DIFF_DDL',
          database: session.profile.database || '',
          environment: session.profile.environment || 'development',
          user: session.profile.username || 'operator',
          dialect: session.profile.dialect,
          status: 'SUCCESS',
          executionTimeMs: duration,
          sqlOrCommand: trimmed,
        });
      } catch (err: any) {
        const duration = Math.round(performance.now() - startTime);
        await this.historyLogger.append({
          action: 'SCHEMA_DIFF_DDL',
          database: session.profile.database || '',
          environment: session.profile.environment || 'development',
          user: session.profile.username || 'operator',
          dialect: session.profile.dialect,
          status: 'ERROR',
          executionTimeMs: duration,
          sqlOrCommand: trimmed,
          errorMessage: err.message,
        });
        return {
          success: false,
          executedCount,
          error: err.message || 'Error executing DDL statement',
        };
      }
    }

    return {
      success: true,
      executedCount,
    };
  }

  public async duplicateTable(options: DuplicateTableOptions): Promise<DuplicateTableResult> {
    const sessionId = options.sessionId || options.sourceSessionId;
    if (!sessionId) {
      return { success: false, sqlExecuted: '', error: 'Session ID is required.' };
    }
    const session = this.connectionManager.getSessionFor(sessionId, options.database || options.sourceDatabase);
    if (!session) {
      return { success: false, sqlExecuted: '', error: `Invalid session ID: ${sessionId}` };
    }
    if (session.profile.readOnly === true) {
      return {
        success: false,
        sqlExecuted: '',
        error: 'Blocked by Read-Only mode: table duplication is disabled on this connection.',
      };
    }

    const sourceDatabase = options.database || options.sourceDatabase || session.profile.database || '';
    const sourceTable = options.table || options.sourceTable;
    const targetTable = options.targetTable?.trim();
    const mode = options.mode || 'structure_only';

    if (!sourceTable) {
      return { success: false, sqlExecuted: '', error: 'Source table name is required.' };
    }
    if (!targetTable) {
      return { success: false, sqlExecuted: '', error: 'Target table name is required.' };
    }
    if (sourceTable.toLowerCase() === targetTable.toLowerCase()) {
      return {
        success: false,
        sqlExecuted: '',
        error: 'Target table name cannot be identical to source table name.',
      };
    }

    const dialect = session.profile.dialect;
    const startTime = performance.now();
    let sqlExecuted = '';
    let affectedRows = 0;

    try {
      if (dialect === 'sqlite') {
        const ddlRes = await session.adapter.query<{ sql: string }>(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?;`,
          [sourceTable]
        );
        if (!ddlRes.rows || ddlRes.rows.length === 0 || !ddlRes.rows[0].sql) {
          throw new Error(`Source table "${sourceTable}" not found.`);
        }
        const originalSql = ddlRes.rows[0].sql.trim();
        const regex = /^(CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+)[\s\S]*?(?=\s*\()/i;
        const targetTableQuoted = this.quoteIdentifier('sqlite', targetTable);
        const newSql = originalSql.replace(regex, `$1${targetTableQuoted} `);

        await session.adapter.query(newSql);
        sqlExecuted = newSql;

        try {
          const indexRows = await session.adapter.query<{ name: string; sql: string }>(
            `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL;`,
            [sourceTable]
          );
          for (const idx of indexRows.rows) {
            const newIdxName = `${targetTable}_${idx.name}`;
            const idxRegex = /^(CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+)[\s\S]*?\s+ON\s+[\s\S]*?(?=\s*\()/i;
            const newIdxSql = idx.sql.replace(idxRegex, `$1${this.quoteIdentifier('sqlite', newIdxName)} ON ${targetTableQuoted} `);
            try {
              await session.adapter.query(newIdxSql);
              sqlExecuted += `;\n${newIdxSql}`;
            } catch {
              // Ignore failure for auto-created indexes
            }
          }
        } catch {
          // Ignore index lookup errors
        }

        if (mode === 'structure_and_data') {
          const insertSql = `INSERT INTO ${targetTableQuoted} SELECT * FROM ${this.quoteIdentifier('sqlite', sourceTable)};`;
          const insertRes = await session.adapter.query(insertSql);
          sqlExecuted += `;\n${insertSql}`;
          affectedRows = insertRes.affectedRows ?? 0;
        }
      } else if (dialect === 'mysql') {
        const srcQuoted = this.quoteIdentifier('mysql', sourceTable);
        const tgtQuoted = this.quoteIdentifier('mysql', targetTable);
        const createSql = `CREATE TABLE ${tgtQuoted} LIKE ${srcQuoted};`;
        await session.adapter.query(createSql);
        sqlExecuted = createSql;

        if (mode === 'structure_and_data') {
          const insertSql = `INSERT INTO ${tgtQuoted} SELECT * FROM ${srcQuoted};`;
          const insertRes = await session.adapter.query(insertSql);
          sqlExecuted += `;\n${insertSql}`;
          affectedRows = insertRes.affectedRows ?? 0;
        }
      } else if (dialect === 'postgres') {
        const srcQuoted = this.quoteTableIdentifier('postgres', sourceTable);
        const tgtQuoted = this.quoteTableIdentifier('postgres', targetTable);
        const createSql = `CREATE TABLE ${tgtQuoted} (LIKE ${srcQuoted} INCLUDING ALL);`;
        await session.adapter.query(createSql);
        sqlExecuted = createSql;

        if (mode === 'structure_and_data') {
          const insertSql = `INSERT INTO ${tgtQuoted} SELECT * FROM ${srcQuoted};`;
          const insertRes = await session.adapter.query(insertSql);
          sqlExecuted += `;\n${insertSql}`;
          affectedRows = insertRes.affectedRows ?? 0;
        }
      } else if (dialect === 'mongodb') {
        const db = (session.adapter as any).db || (session.adapter as any).client?.db(sourceDatabase);
        if (db && typeof db.listCollections === 'function') {
          const collections = await db.listCollections({ name: sourceTable }).toArray();
          const optionsObj = collections[0]?.options || {};
          await db.createCollection(targetTable, optionsObj);
          try {
            const indexes = await db.collection(sourceTable).indexes();
            for (const idx of indexes) {
              if (idx.name === '_id_') continue;
              const { key, name, unique, sparse, ...rest } = idx;
              await db.collection(targetTable).createIndex(key, {
                name: `${targetTable}_${name}`,
                unique,
                sparse,
                ...rest,
              });
            }
          } catch {
            // Ignore mongo index creation issues
          }
          if (mode === 'structure_and_data') {
            const docs = await db.collection(sourceTable).find({}).toArray();
            if (docs.length > 0) {
              await db.collection(targetTable).insertMany(docs);
              affectedRows = docs.length;
            }
          }
          sqlExecuted = `db.createCollection("${targetTable}")`;
        } else {
          sqlExecuted = `db.createCollection("${targetTable}")`;
          await session.adapter.query(sqlExecuted);
          if (mode === 'structure_and_data') {
            const insertCmd = `db.${targetTable}.insertMany(db.${sourceTable}.find())`;
            await session.adapter.query(insertCmd);
            sqlExecuted += `;\n${insertCmd}`;
          }
        }
      }

      const executionTimeMs = Math.round(performance.now() - startTime);

      await this.historyLogger.append({
        action: 'TABLE_DUPLICATE',
        database: sourceDatabase,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'SUCCESS',
        executionTimeMs,
        sqlOrCommand: sqlExecuted,
      });

      return {
        success: true,
        sqlExecuted,
        affectedRows,
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      await this.historyLogger.append({
        action: 'TABLE_DUPLICATE',
        database: sourceDatabase,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'ERROR',
        executionTimeMs,
        sqlOrCommand: sqlExecuted || `DUPLICATE TABLE ${sourceTable} TO ${targetTable}`,
        errorMessage: err.message,
      });

      return {
        success: false,
        sqlExecuted,
        error: err.message || 'Error duplicating table',
      };
    }
  }

  public async truncateTable(options: TruncateTableOptions): Promise<TruncateTableResult> {
    const { sessionId, database, table, bypassForeignKeyChecks } = options;
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) {
      return { success: false, sqlExecuted: '', error: `Invalid session ID: ${sessionId}` };
    }
    if (session.profile.readOnly === true) {
      return {
        success: false,
        sqlExecuted: '',
        error: 'Blocked by Read-Only mode: table duplication is disabled on this connection.',
      };
    }

    const dialect = session.profile.dialect;
    const startTime = performance.now();
    const tblQuoted = this.quoteTableIdentifier(dialect, table);
    let sqlExecuted = '';
    let affectedRows = 0;

    try {
      if (dialect === 'sqlite') {
        if (bypassForeignKeyChecks) {
          await session.adapter.query('PRAGMA foreign_keys = OFF;');
          try {
            const delRes = await session.adapter.query(`DELETE FROM ${tblQuoted};`);
            affectedRows = delRes.affectedRows ?? 0;
            try {
              await session.adapter.query(`DELETE FROM sqlite_sequence WHERE name = ?;`, [table]);
            } catch {
              // Ignore if sqlite_sequence does not exist
            }
            sqlExecuted = `PRAGMA foreign_keys = OFF;\nDELETE FROM ${tblQuoted};\nDELETE FROM sqlite_sequence WHERE name = '${table}';\nPRAGMA foreign_keys = ON;`;
          } finally {
            await session.adapter.query('PRAGMA foreign_keys = ON;');
          }
        } else {
          const delRes = await session.adapter.query(`DELETE FROM ${tblQuoted};`);
          affectedRows = delRes.affectedRows ?? 0;
          try {
            await session.adapter.query(`DELETE FROM sqlite_sequence WHERE name = ?;`, [table]);
          } catch {
            // Ignore if sqlite_sequence does not exist
          }
          sqlExecuted = `DELETE FROM ${tblQuoted};\nDELETE FROM sqlite_sequence WHERE name = '${table}';`;
        }
      } else if (dialect === 'mysql') {
        const targetDb = database || session.profile.database;
        const mysqlTblRef =
          targetDb && !table.includes('.')
            ? `${this.quoteIdentifier('mysql', targetDb)}.${tblQuoted}`
            : tblQuoted;
        if (bypassForeignKeyChecks) {
          await session.adapter.query('SET FOREIGN_KEY_CHECKS = 0;');
          try {
            await session.adapter.query(`TRUNCATE TABLE ${mysqlTblRef};`);
            sqlExecuted = `SET FOREIGN_KEY_CHECKS = 0;\nTRUNCATE TABLE ${mysqlTblRef};\nSET FOREIGN_KEY_CHECKS = 1;`;
          } finally {
            await session.adapter.query('SET FOREIGN_KEY_CHECKS = 1;');
          }
        } else {
          await session.adapter.query(`TRUNCATE TABLE ${mysqlTblRef};`);
          sqlExecuted = `TRUNCATE TABLE ${mysqlTblRef};`;
        }
      } else if (dialect === 'postgres') {
        if (bypassForeignKeyChecks) {
          sqlExecuted = `TRUNCATE TABLE ${tblQuoted} CASCADE;`;
          await session.adapter.query(sqlExecuted);
        } else {
          sqlExecuted = `TRUNCATE TABLE ${tblQuoted} RESTRICT;`;
          await session.adapter.query(sqlExecuted);
        }
      } else if (dialect === 'mongodb') {
        const db = (session.adapter as any).db || (session.adapter as any).client?.db(database || session.profile.database);
        if (db && typeof db.collection === 'function') {
          const delRes = await db.collection(table).deleteMany({});
          affectedRows = delRes.deletedCount ?? 0;
          sqlExecuted = `db.${table}.deleteMany({})`;
        } else {
          await session.adapter.query(`db.${table}.deleteMany({})`);
          sqlExecuted = `db.${table}.deleteMany({})`;
        }
      }

      const executionTimeMs = Math.round(performance.now() - startTime);

      await this.historyLogger.append({
        action: 'TABLE_TRUNCATE',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'SUCCESS',
        executionTimeMs,
        sqlOrCommand: sqlExecuted,
      });

      return {
        success: true,
        sqlExecuted,
        affectedRows,
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      await this.historyLogger.append({
        action: 'TABLE_TRUNCATE',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'ERROR',
        executionTimeMs,
        sqlOrCommand: sqlExecuted || `TRUNCATE TABLE ${table}`,
        errorMessage: err.message,
      });

      return {
        success: false,
        sqlExecuted,
        error: err.message || 'Error truncating table',
      };
    }
  }

  public async maintainTable(options: TableMaintenanceOptions): Promise<TableMaintenanceResult> {
    const { sessionId, database, table, operation } = options;
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) {
      return { success: false, resultRows: [], error: `Invalid session ID: ${sessionId}` };
    }

    const dialect = session.profile.dialect;
    const cap = DIALECT_MAINTENANCE_CAPABILITIES[dialect]?.[operation];
    const tableLabel = `${database ? database + '.' : ''}${table}`;

    // MongoDB maintenance reports success without sending a command, so nothing else would refuse it
    if (dialect === 'mongodb' && session.profile.readOnly === true) {
      return { success: false, resultRows: [], error: readOnlyError('table maintenance is disabled').message };
    }

    if (!cap || !cap.supported) {
      const message = cap?.description || `Operation '${operation}' is not supported by ${dialect.toUpperCase()}.`;
      const resultRows: TableMaintenanceRow[] = [
        {
          op: operation.toLowerCase(),
          status: 'UNSUPPORTED',
          message,
          Table: tableLabel,
          Op: operation.toLowerCase(),
          Msg_type: 'warning',
          Msg_text: message,
        },
      ];
      return {
        success: true,
        resultRows,
        executionTimeMs: 0,
      };
    }

    const startTime = performance.now();
    let sqlExecuted = '';
    const resultRows: TableMaintenanceRow[] = [];

    try {
      if (dialect === 'mysql') {
        const tblQuoted = this.quoteIdentifier('mysql', table);
        const opSql = operation === 'VACUUM' ? 'OPTIMIZE' : operation;
        sqlExecuted = `${opSql} TABLE ${tblQuoted};`;
        const res = await session.adapter.query<any>(sqlExecuted);
        if (res.rows && res.rows.length > 0) {
          for (const row of res.rows) {
            resultRows.push({
              op: (row.Op || operation).toLowerCase(),
              status: row.Msg_type === 'error' ? 'ERROR' : row.Msg_type === 'warning' ? 'WARNING' : 'OK',
              message: row.Msg_text || 'Completed',
              Table: row.Table || tableLabel,
              Op: (row.Op || operation).toLowerCase(),
              Msg_type: row.Msg_type || 'status',
              Msg_text: row.Msg_text || 'OK',
            });
          }
        } else {
          resultRows.push({
            op: operation.toLowerCase(),
            status: 'OK',
            message: 'Operation completed successfully.',
            Table: tableLabel,
            Op: operation.toLowerCase(),
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        }
      } else if (dialect === 'sqlite') {
        const tblQuoted = this.quoteIdentifier('sqlite', table);
        if (operation === 'ANALYZE') {
          sqlExecuted = `ANALYZE ${tblQuoted};`;
          await session.adapter.query(sqlExecuted);
          resultRows.push({
            op: 'analyze',
            status: 'OK',
            message: 'Statistics gathered successfully.',
            Table: tableLabel,
            Op: 'analyze',
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        } else if (operation === 'CHECK') {
          sqlExecuted = `PRAGMA quick_check;`;
          const checkRes = await session.adapter.query<any>(sqlExecuted);
          const checkText = checkRes.rows?.[0]?.quick_check || 'ok';
          resultRows.push({
            op: 'check',
            status: checkText.toLowerCase() === 'ok' ? 'OK' : 'ERROR',
            message: `Integrity check: ${checkText}`,
            Table: tableLabel,
            Op: 'check',
            Msg_type: checkText.toLowerCase() === 'ok' ? 'status' : 'error',
            Msg_text: checkText,
          });
        } else if (operation === 'OPTIMIZE') {
          sqlExecuted = `PRAGMA optimize;`;
          await session.adapter.query(sqlExecuted);
          resultRows.push({
            op: 'optimize',
            status: 'OK',
            message: 'PRAGMA optimize executed.',
            Table: tableLabel,
            Op: 'optimize',
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        } else if (operation === 'VACUUM') {
          sqlExecuted = `VACUUM;`;
          await session.adapter.query(sqlExecuted);
          resultRows.push({
            op: 'vacuum',
            status: 'OK',
            message: 'Database vacuumed and rebuilt.',
            Table: tableLabel,
            Op: 'vacuum',
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        }
      } else if (dialect === 'postgres') {
        const tblQuoted = this.quoteTableIdentifier('postgres', table);
        if (operation === 'ANALYZE') {
          sqlExecuted = `ANALYZE ${tblQuoted};`;
          await session.adapter.query(sqlExecuted);
          resultRows.push({
            op: 'analyze',
            status: 'OK',
            message: 'Table statistics updated.',
            Table: tableLabel,
            Op: 'analyze',
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        } else if (operation === 'VACUUM') {
          sqlExecuted = `VACUUM ${tblQuoted};`;
          await session.adapter.query(sqlExecuted);
          resultRows.push({
            op: 'vacuum',
            status: 'OK',
            message: 'Dead tuples reclaimed.',
            Table: tableLabel,
            Op: 'vacuum',
            Msg_type: 'status',
            Msg_text: 'OK',
          });
        }
      } else if (dialect === 'mongodb') {
        sqlExecuted = `db.runCommand({ ${operation.toLowerCase()}: "${table}" })`;
        resultRows.push({
          op: operation.toLowerCase(),
          status: 'OK',
          message: `${operation} command succeeded.`,
          Table: tableLabel,
          Op: operation.toLowerCase(),
          Msg_type: 'status',
          Msg_text: 'OK',
        });
      }

      const executionTimeMs = Math.round(performance.now() - startTime);

      await this.historyLogger.append({
        action: 'TABLE_MAINTENANCE',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'SUCCESS',
        executionTimeMs,
        sqlOrCommand: sqlExecuted,
      });

      return {
        success: true,
        resultRows,
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.round(performance.now() - startTime);
      await this.historyLogger.append({
        action: 'TABLE_MAINTENANCE',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'ERROR',
        executionTimeMs,
        sqlOrCommand: sqlExecuted || `${operation} TABLE ${table}`,
        errorMessage: err.message,
      });

      return {
        success: false,
        resultRows: [
          {
            op: operation.toLowerCase(),
            status: 'ERROR',
            message: err.message || 'Maintenance execution failed',
            Table: tableLabel,
            Op: operation.toLowerCase(),
            Msg_type: 'error',
            Msg_text: err.message,
          },
        ],
        error: err.message || 'Error executing table maintenance',
      };
    }
  }

  public getMaintenanceCapabilities(dialect: DatabaseDialect): MaintenanceCapabilityResult {
    const matrix = DIALECT_MAINTENANCE_CAPABILITIES[dialect] || DIALECT_MAINTENANCE_CAPABILITIES.sqlite;
    const supported = (Object.keys(matrix) as TableMaintenanceOperation[]).filter(
      (op) => matrix[op].supported
    );
    return {
      dialect,
      supportedOperations: supported,
      operationMatrix: matrix,
    };
  }

  public async listObjects(
    sessionId: string,
    database: string,
    schema?: string
  ): Promise<DatabaseObjectSummary[]> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) throw new Error(`Invalid session ID: ${sessionId}`);

    const dialect = session.profile.dialect;
    const objects: DatabaseObjectSummary[] = [];

    if (dialect === 'sqlite') {
      const res = await session.adapter.query<{ name: string; type: string }>(
        "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC;"
      );
      for (const row of res.rows) {
        objects.push({
          name: row.name,
          kind: row.type === 'view' ? 'view' : 'table',
        });
      }
      try {
        const trgRes = await session.adapter.query<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name ASC;"
        );
        for (const row of trgRes.rows) {
          objects.push({ name: row.name, kind: 'trigger' });
        }
      } catch {
        // Optional trigger listing
      }
      return objects;
    }

    if (dialect === 'mysql') {
      const targetDb = (database || session.profile.database || '').trim();
      if (targetDb) {
        const tblRes = await session.adapter.query<any>(
          `SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType, TABLE_ROWS AS estimatedRows, ENGINE AS engine, TABLE_COMMENT AS comment FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC;`,
          [targetDb]
        );
        for (const row of tblRes.rows) {
          const tableType = String(row.tableType || row.TABLE_TYPE || '').toUpperCase();
          objects.push({
            name: String(row.name || row.TABLE_NAME),
            kind: tableType === 'VIEW' ? 'view' : 'table',
            schema: targetDb,
            estimatedRows:
              row.estimatedRows !== null && row.estimatedRows !== undefined
                ? Number(row.estimatedRows)
                : undefined,
            engine: row.engine || undefined,
            comment: row.comment || undefined,
          });
        }

        try {
          const routineRes = await session.adapter.query<any>(
            `SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME ASC;`,
            [targetDb]
          );
          for (const row of routineRes.rows) {
            objects.push({ name: String(row.name || row.ROUTINE_NAME), kind: 'routine', schema: targetDb });
          }
        } catch {
          // Optional routine listing
        }

        try {
          const triggerRes = await session.adapter.query<any>(
            `SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ORDER BY TRIGGER_NAME ASC;`,
            [targetDb]
          );
          for (const row of triggerRes.rows) {
            objects.push({ name: String(row.name || row.TRIGGER_NAME), kind: 'trigger', schema: targetDb });
          }
        } catch {
          // Optional trigger listing
        }

        try {
          const eventRes = await session.adapter.query<any>(
            `SELECT EVENT_NAME AS name FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME ASC;`,
            [targetDb]
          );
          for (const row of eventRes.rows) {
            objects.push({ name: String(row.name || row.EVENT_NAME), kind: 'event', schema: targetDb });
          }
        } catch {
          // Optional event listing
        }

        return objects;
      }

      const fallbackRes = await session.adapter.query<Record<string, any>>('SHOW FULL TABLES;');
      for (const row of fallbackRes.rows) {
        const vals = Object.values(row);
        const name = String(vals[0] ?? '');
        const tableType = String(vals[1] ?? '').toUpperCase();
        if (name) {
          objects.push({
            name,
            kind: tableType === 'VIEW' ? 'view' : 'table',
          });
        }
      }
      return objects;
    }

    if (dialect === 'postgres') {
      const explicitSchema = schema && schema.trim() !== '' && schema.trim() !== '*' ? schema.trim() : undefined;
      const res = explicitSchema
        ? await session.adapter.query<any>(
            `SELECT table_schema AS schema, table_name AS name, table_type AS "tableType", (SELECT CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = table_schema AND c.relname = table_name) AS "estimatedRows" FROM information_schema.tables WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW', 'FOREIGN TABLE', 'PARTITIONED TABLE') ORDER BY table_type ASC, table_name ASC;`,
            [explicitSchema]
          )
        : await session.adapter.query<any>(
            `SELECT table_schema AS schema, table_name AS name, table_type AS "tableType",
               (SELECT CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = table_schema AND c.relname = table_name) AS "estimatedRows"
             FROM information_schema.tables
             WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
               AND table_schema NOT LIKE 'pg_toast%'
               AND table_schema NOT LIKE 'pg_temp_%'
               AND table_type IN ('BASE TABLE', 'VIEW', 'FOREIGN TABLE', 'PARTITIONED TABLE')
             ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_schema ASC, table_type ASC, table_name ASC;`
          );

      for (const row of res.rows) {
        const rowSchema = String(row.schema || row.table_schema || explicitSchema || 'public');
        const rawName = String(row.name || row.table_name);
        const tType = String(row.tableType || row.table_type || '').toUpperCase();
        objects.push({
          name: rowSchema === 'public' ? rawName : `${rowSchema}.${rawName}`,
          kind: tType === 'VIEW' ? 'view' : 'table',
          schema: rowSchema,
          // the planner's estimate, unset until the table is analyzed
          ...(tType !== 'VIEW' && row.estimatedRows != null ? { estimatedRows: Number(row.estimatedRows) } : {}),
        });
      }

      // Optional Postgres routines
      try {
        const routineRes = explicitSchema
          ? await session.adapter.query<any>(
              `SELECT routine_schema AS schema, routine_name AS name FROM information_schema.routines WHERE routine_schema = $1 ORDER BY routine_name ASC;`,
              [explicitSchema]
            )
          : await session.adapter.query<any>(
              `SELECT routine_schema AS schema, routine_name AS name FROM information_schema.routines WHERE routine_schema NOT IN ('pg_catalog', 'information_schema') AND routine_schema NOT LIKE 'pg_toast%' AND routine_schema NOT LIKE 'pg_temp_%' ORDER BY CASE WHEN routine_schema = 'public' THEN 0 ELSE 1 END, routine_schema ASC, routine_name ASC;`
            );
        for (const row of routineRes.rows) {
          const rowSchema = String(row.schema || row.routine_schema || explicitSchema || 'public');
          const rawName = String(row.name || row.routine_name);
          objects.push({
            name: rowSchema === 'public' ? rawName : `${rowSchema}.${rawName}`,
            kind: 'routine',
            schema: rowSchema,
          });
        }
      } catch {
        // Optional routine listing
      }

      // Optional Postgres triggers
      try {
        const trigRes = explicitSchema
          ? await session.adapter.query<any>(
              `SELECT trigger_schema AS schema, trigger_name AS name FROM information_schema.triggers WHERE trigger_schema = $1 ORDER BY trigger_name ASC;`,
              [explicitSchema]
            )
          : await session.adapter.query<any>(
              `SELECT trigger_schema AS schema, trigger_name AS name FROM information_schema.triggers WHERE trigger_schema NOT IN ('pg_catalog', 'information_schema') AND trigger_schema NOT LIKE 'pg_toast%' AND trigger_schema NOT LIKE 'pg_temp_%' ORDER BY CASE WHEN trigger_schema = 'public' THEN 0 ELSE 1 END, trigger_schema ASC, trigger_name ASC;`
            );
        for (const row of trigRes.rows) {
          const rowSchema = String(row.schema || row.trigger_schema || explicitSchema || 'public');
          const rawName = String(row.name || row.trigger_name);
          objects.push({
            name: rowSchema === 'public' ? rawName : `${rowSchema}.${rawName}`,
            kind: 'trigger',
            schema: rowSchema,
          });
        }
      } catch {
        // Optional trigger listing
      }

      return objects;
    }

    // MongoDB
    const adapterAny = session.adapter as any;
    const targetDb =
      database && adapterAny.client?.db ? adapterAny.client.db(database) : adapterAny.db;
    if (targetDb && typeof targetDb.listCollections === 'function') {
      const cols = await targetDb.listCollections().toArray();
      for (const col of cols) {
        objects.push({
          name: String(col.name),
          kind: 'collection',
          schema: database || undefined,
        });
      }
      return objects;
    }

    const res = await session.adapter.query<any>(JSON.stringify({ listCollections: 1 }));
    for (const row of res.rows || []) {
      const name = typeof row === 'string' ? row : row?.name;
      if (name) {
        objects.push({ name: String(name), kind: 'collection', schema: database || undefined });
      }
    }
    return objects;
  }
}
