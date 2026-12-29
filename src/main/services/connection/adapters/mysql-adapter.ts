import * as fs from 'node:fs';
import mysql, { ConnectionOptions, Pool, PoolConnection, ResultSetHeader } from 'mysql2/promise';
import { BaseAdapter } from './base-adapter';
import { maskSql } from '../../../../shared/sql/statement-splitter';
import {
  RowBatcher,
  throwIfAborted,
  toRecord,
  uniqueColumnNames,
  type DedicatedAdapter,
  type UtcSession,
} from './stream-utils';
import type {
  ConnectionProfile,
  DatabaseDialect,
  QueryResult,
  ServerInfo,
  StreamBatchHandler,
  StreamQueryOptions,
} from '@shared/types/connection';

const TRANSIENT_MYSQL_ERROR_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'ECONNRESET',
  'ETIMEDOUT',
  'CONNECTION_LOST',
  'EPIPE',
]);

function isTransientMySQLError(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  if (TRANSIENT_MYSQL_ERROR_CODES.has(code)) return true;
  const msg = String(err?.message || '');
  return /Connection lost|ECONNRESET|PROTOCOL_CONNECTION_LOST/i.test(msg);
}

/** In the status the server sends with each OK reply */
const SERVER_STATUS_IN_TRANS = 1;

const LOST_MESSAGE =
  'The connection to the server was lost; the open transaction was rolled back. Uncommitted changes were not saved.';
const UNKNOWN_OUTCOME_MESSAGE =
  'The connection to the server was lost during COMMIT; it may or may not have been applied. Check the data before running it again.';

/** Backs up the Read-Only allowlist, which cannot see what a called function does */
const READ_ONLY_SESSION = 'SET SESSION TRANSACTION READ ONLY';

/** What a statement does to the session, for deciding what a lost connection means for it */
function classifyStatement(sql: string): { read: boolean; use: boolean; kind?: 'begin' | 'commit' | 'rollback'; autocommit?: boolean } {
  const code = maskSql(sql || '', 'mysql').trim().toUpperCase();
  // May be replayed on a new connection: SELECT ... INTO and EXPLAIN ANALYZE of a write change things
  const read =
    /^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|USE)\b/.test(code) &&
    !/\bINTO\b/.test(code) &&
    !(/\bANALYZE\b/.test(code) && /\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(code));
  const use = /^USE\b/.test(code);
  if (/^(BEGIN|START\s+TRANSACTION|XA\s+(START|BEGIN))\b/.test(code)) return { read, use, kind: 'begin' };
  // ROLLBACK TO SAVEPOINT keeps the transaction, and so does AND CHAIN
  if (/^(XA\s+)?COMMIT\b/.test(code)) return { read, use, kind: /\bAND\s+CHAIN\b/.test(code) ? 'begin' : 'commit' };
  if (/^(XA\s+)?ROLLBACK\b(?!(\s+WORK)?\s+TO\b)/.test(code)) {
    return { read, use, kind: /\bAND\s+CHAIN\b/.test(code) ? 'begin' : 'rollback' };
  }
  const set = /^SET\b/.test(code) ? /\bAUTOCOMMIT\s*:?=\s*(0|1|OFF|ON|FALSE|TRUE)\b/.exec(code) : null;
  return set ? { read, use, autocommit: /^(1|ON|TRUE)$/.test(set[1]) } : { read, use };
}

/** Several statements can carry one queryId */
interface WaitingStatement {
  queryId: string;
  cancelled?: boolean;
}

export class MySQLAdapter extends BaseAdapter {
  public readonly dialect: DatabaseDialect = 'mysql';
  private pool: Pool | null = null;
  private sessionConnection: PoolConnection | null = null;
  /** Resolved at connect (tunnel port, SSL, password, value types), for openDedicated() */
  private connectionOptions: ConnectionOptions = {};
  /** The shared connection holding an open transaction or autocommit=0, which die with it */
  private stateConn: PoolConnection | null = null;
  private inTransaction = false;
  private autocommitOff = false;
  /** Such a connection was lost, and no COMMIT or ROLLBACK has been told yet */
  private lost = false;
  /** Statements on the shared connection take turns, see inTurn() */
  private turn: Promise<unknown> = Promise.resolve();
  private activeDatabase: string | undefined;
  private activeQueryThreads = new Map<string, number>();
  /** Statements with a queryId that have not reached the shared connection yet: cancelled, they never do */
  private waiting = new Set<WaitingStatement>();
  /** KILLs the server has not answered yet, by queryId */
  private kills = new Map<string, Promise<boolean>>();
  private serverVariables: Record<string, any> = {};
  private serverVersionString: string = '8.0.0';

  private attachConnectionErrorListener(conn: PoolConnection): void {
    (conn as any).on?.('error', (err: any) => {
      if (this.sessionConnection === conn) {
        this.sessionConnection = null;
      }
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
    });
  }

  /** mysql2's `timeout` only stops waiting: the server has to be told to stop the statement */
  private async killOnTimeout(err: any, threadId: number | null | undefined): Promise<void> {
    if (err?.code !== 'PROTOCOL_SEQUENCE_TIMEOUT' || !threadId) return;
    await this.pool?.query('KILL QUERY ?', [threadId]).catch(() => {});
  }

  private async ensureSessionConnection(): Promise<PoolConnection> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    if (!this.sessionConnection) {
      const conn = await this.pool.getConnection();
      this.attachConnectionErrorListener(conn);
      if (this.activeDatabase && this.activeDatabase.trim() !== '') {
        const escapedDb = this.activeDatabase.trim().replace(/`/g, '``');
        await conn.query(`USE \`${escapedDb}\`;`);
      }
      this.sessionConnection = conn;
    }
    return this.sessionConnection;
  }

  private discardSessionConnection(conn: PoolConnection | null): void {
    if (conn) {
      try {
        (conn as any).destroy?.();
      } catch {
        try {
          conn.release();
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    if (this.sessionConnection === conn) {
      this.sessionConnection = null;
    }
  }

  public async connect(profile: ConnectionProfile, password?: string): Promise<void> {
    if (!profile.host || profile.host.trim() === '') {
      throw new Error('Host cannot be empty');
    }

    this.setStatus('CONNECTING');
    this.currentProfile = profile;
    this.activeDatabase = profile.database || undefined;
    this.forgetSessionState();
    this.lost = false;

    const resolvedPassword = password ?? profile.password;

    const options: ConnectionOptions = {
      host: profile.host.trim(),
      port: Number(profile.port) || 3306,
      user: profile.username || 'root',
      password: resolvedPassword,
      database: profile.database || undefined,
      connectTimeout: profile.connectionTimeoutMs || 10000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      supportBigNumbers: true,
      bigNumberStrings: true,
      // DATE/DATETIME/TIMESTAMP stay the text the server sends: no time zone shift, microseconds kept
      dateStrings: true,
      // MySQL 8 without TLS needs the server's key to check the password; mysql2 3.24 fetched it without asking
      allowPublicKeyRetrieval: true,
    };

    if (profile.ssl?.enabled) {
      const sslOpts: any = {
        rejectUnauthorized: profile.ssl.rejectUnauthorized ?? true,
      };
      if (profile.ssl.caFile && fs.existsSync(profile.ssl.caFile)) {
        sslOpts.ca = fs.readFileSync(profile.ssl.caFile, 'utf8');
      }
      if (profile.ssl.certFile && fs.existsSync(profile.ssl.certFile)) {
        sslOpts.cert = fs.readFileSync(profile.ssl.certFile, 'utf8');
      }
      if (profile.ssl.keyFile && fs.existsSync(profile.ssl.keyFile)) {
        sslOpts.key = fs.readFileSync(profile.ssl.keyFile, 'utf8');
      }
      options.ssl = sslOpts;
    }

    this.connectionOptions = options;

    try {
      this.pool = mysql.createPool({ ...options, waitForConnections: true, connectionLimit: 8, queueLimit: 0 });

      (this.pool as any).on?.('error', (err: any) => {
        this.setStatus('ERROR', err.message);
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      });

      // Once per new connection, ahead of whatever its borrower sends
      if (profile.readOnly) {
        (this.pool as any).on?.('connection', (conn: any) => conn.query(READ_ONLY_SESSION, () => {}));
      }

      this.sessionConnection = await this.pool.getConnection();
      this.attachConnectionErrorListener(this.sessionConnection);

      this.setStatus('CONNECTED');

      // Bootstrap post-connect discovery on pinned session connection
      await this.discoverMetadata(this.sessionConnection);

      if (profile.keepaliveIntervalSec && profile.keepaliveIntervalSec > 0) {
        this.startKeepalive(profile.keepaliveIntervalSec);
      }
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this.discardSessionConnection(this.sessionConnection);
      if (this.pool) {
        try {
          await this.pool.end();
        } catch {}
        this.pool = null;
      }
      throw err;
    }
  }

  private async discoverMetadata(conn: PoolConnection): Promise<void> {
    try {
      const [varRows] = await conn.query(
        "SHOW VARIABLES WHERE Variable_name IN ('version', 'character_set_database', 'collation_database', 'lower_case_table_names', 'profiling')"
      );
      if (Array.isArray(varRows)) {
        for (const row of varRows as any[]) {
          this.serverVariables[row.Variable_name] = row.Value;
        }
      }

      if (this.serverVariables.version) {
        this.serverVersionString = this.serverVariables.version;
      } else {
        const [verRows] = await conn.query('SELECT VERSION() AS ver');
        if (Array.isArray(verRows) && verRows[0]) {
          this.serverVersionString = (verRows[0] as any).ver || '8.0.0';
        }
      }
    } catch {
      // Fallback if metadata queries fail
      this.serverVersionString = '8.0.0';
    }
  }

  public async disconnect(): Promise<void> {
    this.stopKeepalive();
    this.activeQueryThreads.clear();
    this.forgetSessionState();
    this.lost = false;

    if (this.sessionConnection || this.pool) {
      this.setStatus('DISCONNECTING');
    }

    if (this.sessionConnection) {
      const conn = this.sessionConnection;
      this.sessionConnection = null;
      try {
        conn.release();
      } catch {
        try {
          (conn as any).destroy?.();
        } catch {
          // Ignore
        }
      }
    }

    if (this.pool) {
      const poolRef = this.pool;
      this.pool = null;
      try {
        await poolRef.end();
      } catch {
        // Ignore
      }
    }

    this.setStatus('DISCONNECTED');
  }

  public async ping(): Promise<boolean> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    try {
      await this.pool.query('SELECT 1;');
      return true;
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      throw err;
    }
  }

  private formatQueryResult<T>(rows: any, fields: any, startTime: number): QueryResult<T> {
    const executionTimeMs = Math.round(performance.now() - startTime);

    const toFields = (list: any) =>
      Array.isArray(list) ? list.map((f: any) => ({ name: f.name, type: String(f.columnType) })) : undefined;

    // CALL: one entry per result set, then the header. The first set is the result, the rest follow it
    let moreResultSets: QueryResult<T>['moreResultSets'];
    if (Array.isArray(fields) && fields.some(Array.isArray)) {
      const sets = fields.flatMap((f: any, i: number) => (Array.isArray(f) ? [i] : []));
      moreResultSets = sets.slice(1).map((i: number) => ({ rows: rows[i] as T[], fields: toFields(fields[i]) }));
      rows = rows[sets[0]];
      fields = fields[sets[0]];
    }

    if (Array.isArray(rows)) {
      return {
        rows: rows as T[],
        fields: toFields(fields),
        affectedRows: rows.length,
        executionTimeMs,
        ...(moreResultSets?.length ? { moreResultSets } : {}),
      };
    }

    // Mutation results (OkPacket / ResultSetHeader)
    const header = rows as any;
    return {
      rows: [],
      affectedRows: header.affectedRows ?? 0,
      insertId: header.insertId,
      executionTimeMs,
    };
  }

  private trackActiveDatabaseIfUse(sql: string): void {
    const useMatch = sql.match(/^\s*USE\s+(?:`([^`]+)`|([a-zA-Z0-9_$-]+))\s*;?\s*$/i);
    if (useMatch) {
      const nextDb = (useMatch[1] || useMatch[2] || '').replace(/``/g, '`').trim();
      if (nextDb) {
        this.activeDatabase = nextDb;
      }
    }
  }

  public async query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>> {
    return this.queryWithCancelToken<T>(sql, params);
  }

  public async queryWithCancelToken<T = any>(
    sql: string,
    params?: any[],
    queryId?: string
  ): Promise<QueryResult<T>> {
    return this.inTurn((waiting) => this.runShared<T>(sql, params, waiting), queryId);
  }

  /** `sql` in `database`: nothing else runs between the `USE` and it, and it does not run if the `USE` fails */
  public async queryInDatabase<T = any>(
    database: string,
    sql: string,
    params?: any[],
    queryId?: string
  ): Promise<QueryResult<T>> {
    return this.inTurn(async (waiting) => {
      await this.runShared(`USE \`${database.replace(/`/g, '``')}\``);
      return this.runShared<T>(sql, params, waiting);
    }, queryId);
  }

  private inTurn<T>(work: (waiting?: WaitingStatement) => Promise<T>, queryId?: string): Promise<T> {
    const waiting = queryId ? { queryId } : undefined;
    if (waiting) this.waiting.add(waiting);
    const result = this.turn.then(() => work(waiting)).finally(() => waiting && this.waiting.delete(waiting));
    this.turn = result.catch(() => {});
    return result;
  }

  private forgetSessionState(): void {
    this.stateConn = null;
    this.inTransaction = this.autocommitOff = false;
  }

  /** The connection may be gone before any statement fails: its error listener drops it silently */
  private noticeLoss(): void {
    if (this.stateConn && this.stateConn !== this.sessionConnection) {
      this.lost = true;
      this.forgetSessionState();
    }
  }

  /** Follows BEGIN / COMMIT / ROLLBACK / SET autocommit that the server has accepted */
  private trackSessionState(statement: ReturnType<typeof classifyStatement>, conn: PoolConnection): void {
    if (statement.kind) this.inTransaction = statement.kind === 'begin';
    if (statement.autocommit !== undefined) {
      // Turning autocommit on commits only if it was off
      if (statement.autocommit && this.autocommitOff) this.inTransaction = false;
      this.autocommitOff = !statement.autocommit;
    }
    this.stateConn = this.inTransaction || this.autocommitOff ? conn : null;
  }

  private async runShared<T>(sql: string, params?: any[], waiting?: WaitingStatement): Promise<QueryResult<T>> {
    const queryId = waiting?.queryId;
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }

    const statement = classifyStatement(sql);
    const ending = statement.kind === 'commit' || statement.kind === 'rollback';
    this.noticeLoss();
    // Reads go on; anything else would run outside the transaction its sender still believes in
    if (this.lost && !statement.read) {
      if (statement.kind === 'begin') {
        this.lost = false;
      } else {
        if (ending) this.lost = false;
        throw new Error(LOST_MESSAGE);
      }
    }

    const startTime = performance.now();
    let conn = await this.ensureSessionConnection();
    if (waiting) this.waiting.delete(waiting);
    if (waiting?.cancelled) throw new Error('Query cancelled');

    const executeOnConn = async (targetConn: PoolConnection): Promise<QueryResult<T>> => {
      const threadId = (targetConn as any).threadId;
      if (queryId && typeof threadId === 'number' && threadId > 0) {
        this.activeQueryThreads.set(queryId, threadId);
      }
      try {
        const queryTimeoutMs = this.currentProfile?.queryTimeoutMs;
        const [rows, fields] =
          queryTimeoutMs && queryTimeoutMs > 0
            ? await targetConn.query({ sql, values: params, timeout: queryTimeoutMs } as any)
            : await targetConn.query(sql, params);
        this.trackActiveDatabaseIfUse(sql);
        this.trackSessionState(statement, targetConn);
        return this.formatQueryResult<T>(rows, fields, startTime);
      } catch (err) {
        await this.killOnTimeout(err, threadId);
        throw err;
      } finally {
        if (queryId) {
          this.activeQueryThreads.delete(queryId);
          // a KILL still on its way would hit the next statement on this connection
          await this.kills.get(queryId);
        }
      }
    };

    try {
      return await executeOnConn(conn);
    } catch (err: any) {
      if (isTransientMySQLError(err)) {
        this.discardSessionConnection(conn);
        this.noticeLoss();
        if (ending) {
          // Told now, whatever was pending
          this.lost = false;
          throw new Error(statement.kind === 'commit' ? UNKNOWN_OUTCOME_MESSAGE : LOST_MESSAGE);
        }
        // USE only goes ahead of another statement: replay it and let that one be judged
        if (this.lost && !statement.use) throw new Error(LOST_MESSAGE);
        if (statement.read && this.pool) {
          conn = await this.ensureSessionConnection();
          return await executeOnConn(conn);
        }
      }
      throw err;
    }
  }

  public async openUtcSession(database?: string): Promise<UtcSession> {
    return this.openDedicatedSession(database, "SET time_zone = '+00:00'");
  }

  /** A connection of its own, destroyed on close, so nothing set on it reaches another query */
  public async openDedicatedSession(database?: string, setup?: string): Promise<UtcSession> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    const conn = await this.pool.getConnection();
    // Errors surface through the query that hits them
    (conn as any).on?.('error', () => {});
    const close = async () => (conn as any).destroy();
    try {
      if (setup) await conn.query(setup);
      const db = database?.trim() || this.activeDatabase?.trim();
      if (db) await conn.query(`USE \`${db.replace(/`/g, '``')}\``);
    } catch (err) {
      await close();
      throw err;
    }
    return {
      close,
      query: async <T = any>(sql: string, params?: any[]) => {
        const startTime = performance.now();
        const timeout = this.currentProfile?.queryTimeoutMs;
        const [rows, fields] =
          timeout && timeout > 0
            ? await conn.query({ sql, values: params, timeout } as any)
            : await conn.query(sql, params);
        return this.formatQueryResult<T>(rows, fields, startTime);
      },
    };
  }

  /** A standalone connection, not from the pool, with the session time zone left alone */
  public async openDedicated(database?: string): Promise<DedicatedAdapter> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    const conn = await mysql.createConnection({
      ...this.connectionOptions,
      database: database?.trim() || this.connectionOptions.database,
    });
    const threadId = conn.threadId!;
    let closed = false;
    let running = 0;
    // mysql2 never settles the statement in flight when the socket is destroyed
    let abandon!: (err: Error) => void;
    const abandoned = new Promise<never>((_, reject) => (abandon = reject));
    abandoned.catch(() => {});
    (conn as any).on('error', () => (closed = true));
    // A server that rejects it is still covered by the allowlist
    if (this.currentProfile?.readOnly) await conn.query(READ_ONLY_SESSION).catch(() => {});

    const run = async <T = any>(sql: string, params?: any[], queryId?: string): Promise<QueryResult<T>> => {
      if (closed) throw new Error('MySQL dedicated connection is closed');
      const startTime = performance.now();
      const timeout = this.currentProfile?.queryTimeoutMs;
      running++;
      if (queryId) this.activeQueryThreads.set(queryId, threadId);
      try {
        const [rows, fields] = await Promise.race([
          timeout && timeout > 0
            ? conn.query({ sql, values: params, timeout } as any)
            : conn.query(sql, params),
          abandoned,
        ]);
        return this.formatQueryResult<T>(rows, fields, startTime);
      } catch (err) {
        if (isTransientMySQLError(err)) closed = true;
        await this.killOnTimeout(err, threadId);
        throw err;
      } finally {
        running--;
        if (queryId) this.activeQueryThreads.delete(queryId);
      }
    };

    // Not destroyed on a cancel as in streamQuery(): the tab's transaction lives on this connection,
    // so the statement is killed and the rest of its rows are read and dropped
    const consume = async (sql: string, onBatch: StreamBatchHandler, options: StreamQueryOptions) => {
      const batcher = new RowBatcher(onBatch, options.batchSize, options.signal);
      const query = (conn as any).connection.query({ sql, values: options.params, rowsAsArray: true });
      query.on('error', () => {});
      const stream = query.stream();
      stream.on('fields', (fields: any[] | undefined) => {
        if (fields) batcher.columns = uniqueColumnNames(fields.map((f) => f.name));
      });
      let failure: unknown;
      let kill: Promise<unknown> | undefined;
      try {
        for await (const row of stream) {
          if (failure) continue;
          try {
            throwIfAborted(options.signal);
            if (Array.isArray(row)) await batcher.push(toRecord(batcher.columns, row));
          } catch (err) {
            failure = err;
            kill = this.pool?.query('KILL QUERY ?', [threadId]).catch(() => {});
          }
        }
        await kill;
        if (failure) throw failure;
        throwIfAborted(options.signal);
        await batcher.finish();
      } catch (err) {
        if (isTransientMySQLError(err)) closed = true;
        throw failure ?? err;
      }
    };

    return {
      dialect: this.dialect,
      streamQuery: async (sql, onBatch, options = {}) => {
        if (closed) throw new Error('MySQL dedicated connection is closed');
        throwIfAborted(options.signal);
        const { queryId } = options;
        running++;
        if (queryId) this.activeQueryThreads.set(queryId, threadId);
        try {
          await Promise.race([consume(sql, onBatch, options), abandoned]);
        } finally {
          running--;
          if (queryId) this.activeQueryThreads.delete(queryId);
        }
      },
      query: <T = any>(sql: string, params?: any[]) => run<T>(sql, params),
      queryWithCancelToken: run,
      cancelQuery: (queryId) => this.cancelQuery(queryId),
      hasOpenTransaction: async () => {
        if (closed || running > 0) return false;
        // does nothing, starts no transaction, and is answered with the server's status
        const [reply] = await Promise.race([conn.query<ResultSetHeader>('DO 0'), abandoned]);
        return (reply.serverStatus & SERVER_STATUS_IN_TRANS) !== 0;
      },
      get closed() {
        return closed;
      },
      close: async () => {
        closed = true;
        // first: a killed SLEEP() and the like answers with a normal result
        abandon(new Error('MySQL dedicated connection was closed'));
        // a destroyed socket alone leaves the statement running, holding its locks
        if (running > 0) await this.pool?.query('KILL QUERY ?', [threadId]).catch(() => {});
        conn.destroy();
      },
    };
  }

  /**
   * Streams on a dedicated pool connection, so other tabs are not blocked. The connection is
   * destroyed afterwards: releasing a half-read one would drain the remaining rows.
   */
  public async streamQuery(
    sql: string,
    onBatch: StreamBatchHandler,
    options: StreamQueryOptions = {}
  ): Promise<void> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    const { queryId, signal } = options;
    const conn = await this.pool.getConnection();
    const ignore = () => {};
    let onAbort: (() => void) | undefined;
    try {
      (conn as any).on?.('error', ignore);
      const database = options.database?.trim() || this.activeDatabase?.trim();
      if (database) {
        await conn.query(`USE \`${database.replace(/`/g, '``')}\`;`);
      }
      const threadId = (conn as any).threadId;
      if (queryId && typeof threadId === 'number' && threadId > 0) {
        this.activeQueryThreads.set(queryId, threadId);
      }
      throwIfAborted(signal);

      const batcher = new RowBatcher(onBatch, options.batchSize, signal);
      const query = (conn as any).connection.query({ sql, values: options.params, rowsAsArray: true });
      // A late KILL / socket error after we stop listening must not crash the process
      query.on('error', ignore);
      const stream = query.stream();
      stream.on('fields', (fields: any[] | undefined) => {
        if (fields) batcher.columns = uniqueColumnNames(fields.map((f) => f.name));
      });
      onAbort = () => stream.destroy(new Error('Query cancelled'));
      signal?.addEventListener('abort', onAbort, { once: true });

      for await (const row of stream) {
        // Statements without a result set yield an OK packet instead of a row array
        if (Array.isArray(row)) await batcher.push(toRecord(batcher.columns, row));
      }
      await batcher.finish();
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (queryId) this.activeQueryThreads.delete(queryId);
      (conn as any).destroy();
    }
  }

  public async cancelQuery(queryId: string): Promise<boolean> {
    let stopped = false;
    for (const statement of this.waiting) {
      if (statement.queryId === queryId) stopped = statement.cancelled = true;
    }
    const threadId = this.activeQueryThreads.get(queryId);
    if (!threadId || !this.pool) {
      return stopped;
    }
    const kill = this.pool.query('KILL QUERY ?', [threadId]).then(() => true, () => false);
    this.kills.set(queryId, kill);
    try {
      return (await kill) || stopped;
    } finally {
      this.kills.delete(queryId);
    }
  }

  public async listDatabases(): Promise<string[]> {
    if (!this.pool) {
      throw new Error('MySQL connection is not open');
    }
    const [rows] = await this.pool.query('SHOW DATABASES;');
    if (!Array.isArray(rows)) return [];
    return (rows as any[]).map((r) => r.Database || Object.values(r)[0]);
  }

  public async getServerInfo(): Promise<ServerInfo> {
    return {
      version: this.serverVersionString,
      dialect: this.dialect,
      currentDatabase: this.activeDatabase || this.currentProfile?.database,
      serverVariables: { ...this.serverVariables },
    };
  }
}
