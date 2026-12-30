import * as fs from 'node:fs';
import pg from 'pg';
import { BaseAdapter } from './base-adapter';
import {
  DEFAULT_STREAM_BATCH_SIZE,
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

const { Pool } = pg;

// date, time, timestamp, timestamptz, timetz and their arrays
const DATE_TIME_OIDS = new Set([1082, 1083, 1114, 1184, 1266, 1115, 1182, 1183, 1185, 1270]);

/** Per-pool parsers (pg's global ones are untouched): date/time values stay the server's text */
const RAW_DATE_TIME_TYPES = {
  getTypeParser: (oid: number, format?: any): any =>
    DATE_TIME_OIDS.has(oid) && format !== 'binary' ? (value: string) => value : pg.types.getTypeParser(oid, format),
};

/** ISO date/time text, in the server's own time zone */
async function setUpSession(client: pg.ClientBase, readOnly?: boolean): Promise<void> {
  // A server that rejects the settings stays usable with its own defaults
  await client.query('SET DateStyle TO ISO').catch(() => {});
  // Backs up the Read-Only allowlist, which cannot see what a called function does
  if (readOnly) await client.query('SET default_transaction_read_only = on').catch(() => {});
}

export class PostgresAdapter extends BaseAdapter {
  public readonly dialect: DatabaseDialect = 'postgres';
  private pool: pg.Pool | null = null;
  private activeQueryPids = new Map<string, number>();
  /** Cancels the server has not answered yet, by queryId */
  private cancelling = new Set<string>();
  private serverVersionString: string = '16.0';
  private serverVariables: Record<string, any> = {};
  private poolMax = 10;
  private connectPassword?: string;
  /** Resolved at connect (tunnel port, SSL, password, value types), for openDedicated() */
  private clientConfig: pg.ClientConfig = {};
  /** Adapters for the other databases of this server, see forDatabase() */
  private children = new Map<string, PostgresAdapter>();
  /** Set on a child until its pool is open */
  private ready: Promise<void> | null = null;

  public async connect(profile: ConnectionProfile, password?: string): Promise<void> {
    if (!profile.host || profile.host.trim() === '') {
      throw new Error('Host cannot be empty');
    }

    this.setStatus('CONNECTING');
    this.currentProfile = profile;

    const resolvedPassword = password ?? profile.password;
    this.connectPassword = resolvedPassword;
    const defaultDatabase = profile.database && profile.database.trim() !== '' ? profile.database : 'postgres';

    const poolConfig: pg.PoolConfig = {
      host: profile.host,
      port: profile.port || 5432,
      user: profile.username || 'postgres',
      password: resolvedPassword,
      database: defaultDatabase,
      connectionTimeoutMillis: profile.connectionTimeoutMs || 10000,
      max: this.poolMax,
      types: RAW_DATE_TIME_TYPES,
      // Awaited on each new client before it is handed out
      onConnect: (client: pg.ClientBase) => setUpSession(client, profile.readOnly),
      ...(profile.queryTimeoutMs && profile.queryTimeoutMs > 0
        ? { statement_timeout: profile.queryTimeoutMs }
        : {}),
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
      poolConfig.ssl = sslOpts;
    } else {
      poolConfig.ssl = false;
    }

    const { max: _max, onConnect: _onConnect, ...clientConfig } = poolConfig;
    this.clientConfig = clientConfig;

    try {
      this.pool = new Pool(poolConfig);

      this.pool.on('error', (err: Error) => {
        this.setStatus('ERROR', err.message);
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      });

      // Verify connection by checking out a client
      const client = await this.pool.connect();
      try {
        await this.discoverMetadata(client);
      } finally {
        client.release();
      }

      this.setStatus('CONNECTED');

      if (profile.keepaliveIntervalSec && profile.keepaliveIntervalSec > 0) {
        this.startKeepalive(profile.keepaliveIntervalSec);
      }
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      if (this.pool) {
        try {
          await this.pool.end();
        } catch {}
        this.pool = null;
      }
      throw err;
    }
  }

  private async discoverMetadata(client: pg.PoolClient): Promise<void> {
    try {
      const verRes = await client.query('SELECT version();');
      if (verRes.rows[0]?.version) {
        this.serverVersionString = verRes.rows[0].version;
      }

      const encRes = await client.query(
        "SELECT current_setting('server_encoding') AS server_encoding, current_setting('client_encoding') AS client_encoding;"
      );
      if (encRes.rows[0]) {
        this.serverVariables.server_encoding = encRes.rows[0].server_encoding;
        this.serverVariables.client_encoding = encRes.rows[0].client_encoding;
      }
    } catch {
      this.serverVersionString = '16.0';
    }
  }

  /** The database this adapter's own pool is connected to */
  public get connectedDatabase(): string {
    const db = this.currentProfile?.database;
    return db && db.trim() !== '' ? db : 'postgres';
  }

  /**
   * A PostgreSQL connection only sees the database it was opened on. For any other database this
   * hands out an adapter of its own (same server, credentials and tunnel), opened on first use and
   * closed with this one.
   */
  public forDatabase(database?: string): PostgresAdapter {
    if (!database || !this.currentProfile || database === this.connectedDatabase) return this;
    let child = this.children.get(database);
    if (!child) {
      const created = new PostgresAdapter();
      created.poolMax = 3;
      // A child's failure is reported by its own queries, not as this session's status
      created.on('error', () => {});
      created.ready = created
        .connect({ ...this.currentProfile, database, keepaliveIntervalSec: 0 }, this.connectPassword)
        .catch((err) => {
          this.children.delete(database);
          throw err;
        });
      created.ready.catch(() => {});
      this.children.set(database, created);
      child = created;
    }
    return child;
  }

  /** Closes the connection to `database` opened by forDatabase(), if any */
  public async releaseDatabase(database: string): Promise<void> {
    const child = this.children.get(database);
    if (!child) return;
    this.children.delete(database);
    await child.disconnect().catch(() => {});
  }

  private async whenReady(): Promise<void> {
    if (this.ready) await this.ready;
  }

  public async disconnect(): Promise<void> {
    const children = [...this.children.values()];
    this.children.clear();
    await Promise.all(children.map((c) => c.disconnect().catch(() => {})));
    this.stopKeepalive();
    this.activeQueryPids.clear();
    if (this.pool) {
      this.setStatus('DISCONNECTING');
      try {
        await this.pool.end();
      } catch {
        // Safe pool shutdown
      }
      this.pool = null;
    }
    this.setStatus('DISCONNECTED');
  }

  public async ping(): Promise<boolean> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }
    try {
      await this.pool.query('SELECT 1;');
      return true;
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      this.emit('error', err);
      throw err;
    }
  }

  public async query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }

    const startTime = performance.now();
    const result = await this.pool.query<any>(sql, params);
    const executionTimeMs = Math.round(performance.now() - startTime);

    return {
      rows: result.rows as T[],
      fields: result.fields?.map((f) => ({ name: f.name, type: String(f.dataTypeID) })),
      affectedRows: result.rowCount ?? undefined,
      executionTimeMs,
    };
  }

  public async queryWithCancelToken<T = any>(
    sql: string,
    params?: any[],
    queryId?: string
  ): Promise<QueryResult<T>> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }

    const client = await this.pool.connect();
    const pid = (client as any).processID;
    if (queryId && typeof pid === 'number' && pid > 0) {
      this.activeQueryPids.set(queryId, pid);
    }

    try {
      const startTime = performance.now();
      const result = await client.query<any>(sql, params);
      const executionTimeMs = Math.round(performance.now() - startTime);

      return {
        rows: result.rows as T[],
        fields: result.fields?.map((f) => ({ name: f.name, type: String(f.dataTypeID) })),
        affectedRows: result.rowCount ?? undefined,
        executionTimeMs,
      };
    } finally {
      if (queryId) {
        this.activeQueryPids.delete(queryId);
      }
      // a cancel still on its way would hit the next statement on this client: end it instead. Waiting
      // for the cancel could deadlock, as it needs a client of the pool too
      client.release(queryId !== undefined && this.cancelling.has(queryId));
    }
  }

  public async openUtcSession(): Promise<UtcSession> {
    return this.openDedicatedSession("SET TIME ZONE 'UTC'");
  }

  /** A client of its own, destroyed on close, so nothing set on it reaches another query */
  public async openDedicatedSession(setup?: string): Promise<UtcSession> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }
    const client = await this.pool.connect();
    client.on('error', () => {});
    // Never returned to the pool
    const close = async () => client.release(true);
    try {
      if (setup) await client.query(setup);
    } catch (err) {
      await close();
      throw err;
    }
    return {
      close,
      query: async <T = any>(sql: string, params?: any[]) => {
        const startTime = performance.now();
        const result = await client.query<any>(sql, params);
        return {
          rows: result.rows as T[],
          fields: result.fields?.map((f) => ({ name: f.name, type: String(f.dataTypeID) })),
          affectedRows: result.rowCount ?? undefined,
          executionTimeMs: Math.round(performance.now() - startTime),
        };
      },
    };
  }

  /** A standalone client, not from the pool, on `database` or the profile's */
  public async openDedicated(database?: string): Promise<DedicatedAdapter> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }
    const client = new pg.Client({ ...this.clientConfig, database: database?.trim() || this.connectedDatabase });
    let closed = false;
    let running = 0;
    client.on('error', () => (closed = true));
    client.on('end', () => (closed = true));
    await client.connect();
    await setUpSession(client, this.currentProfile?.readOnly);
    const pid: number = (client as any).processID;

    const run = async <T = any>(sql: string, params?: any[], queryId?: string): Promise<QueryResult<T>> => {
      if (closed) throw new Error('PostgreSQL dedicated connection is closed');
      const startTime = performance.now();
      running++;
      if (queryId) this.activeQueryPids.set(queryId, pid);
      try {
        const result = await client.query<any>(sql, params);
        return {
          rows: result.rows as T[],
          fields: result.fields?.map((f) => ({ name: f.name, type: String(f.dataTypeID) })),
          affectedRows: result.rowCount ?? undefined,
          executionTimeMs: Math.round(performance.now() - startTime),
        };
      } catch (err: any) {
        // the server ends the connection right after this; 'end' arrives later
        if (err?.code === '57P01') closed = true;
        throw err;
      } finally {
        running--;
        if (queryId) this.activeQueryPids.delete(queryId);
      }
    };

    return {
      dialect: this.dialect,
      streamQuery: async (sql, onBatch, options = {}) => {
        if (closed) throw new Error('PostgreSQL dedicated connection is closed');
        const { queryId } = options;
        running++;
        if (queryId) this.activeQueryPids.set(queryId, pid);
        try {
          // never COMMIT a transaction the user opened: inside one, a savepoint stands in
          const open = () =>
            client.query('SAVEPOINT unwalldb_export').then(
              () => ({
                commit: 'RELEASE SAVEPOINT unwalldb_export',
                rollback: 'ROLLBACK TO SAVEPOINT unwalldb_export; RELEASE SAVEPOINT unwalldb_export',
              }),
              async (err) => {
                // only "no transaction is open"; a cancel here must not end the user's transaction
                if (err?.code !== '25P01') throw err;
                await client.query('BEGIN');
                return { commit: 'COMMIT', rollback: 'ROLLBACK' };
              }
            );
          await this.readCursor(client, sql, onBatch, options, open, () => (closed = true));
        } finally {
          running--;
          if (queryId) this.activeQueryPids.delete(queryId);
        }
      },
      query: <T = any>(sql: string, params?: any[]) => run<T>(sql, params),
      queryWithCancelToken: run,
      cancelQuery: (queryId) => this.cancelQuery(queryId),
      // sent by the server after every statement; E is a failed transaction, open until it is ended
      hasOpenTransaction: async () => !closed && running === 0 && ['T', 'E'].includes(client.getTransactionStatus() ?? ''),
      get closed() {
        return closed;
      },
      close: async () => {
        closed = true;
        // the server does not notice a closed socket while a statement is running
        if (running > 0) await this.pool?.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => {});
        await client.end().catch(() => {});
      },
    };
  }

  /** Reads through a server-side cursor on a reserved client. */
  public async streamQuery(
    sql: string,
    onBatch: StreamBatchHandler,
    options: StreamQueryOptions = {}
  ): Promise<void> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }
    const { queryId, signal } = options;
    const client = await this.pool.connect();
    const ignore = () => {};
    // The client sits idle while a batch is written; an error then must not be unhandled
    client.on('error', ignore);
    const pid = (client as any).processID;
    if (queryId && typeof pid === 'number' && pid > 0) {
      this.activeQueryPids.set(queryId, pid);
    }

    let broken = false;
    try {
      await this.readCursor(
        client,
        sql,
        onBatch,
        options,
        async () => {
          await client.query('BEGIN');
          return { commit: 'COMMIT', rollback: 'ROLLBACK' };
        },
        () => (broken = true)
      );
    } finally {
      if (queryId) this.activeQueryPids.delete(queryId);
      client.removeListener('error', ignore);
      // After a cancel, pg_cancel_backend may still be on its way to this backend: never reuse it
      client.release(broken || Boolean(signal?.aborted));
    }
  }

  private async readCursor(
    client: pg.ClientBase,
    sql: string,
    onBatch: StreamBatchHandler,
    options: StreamQueryOptions,
    /** Opens the block the cursor lives in and says how to end it */
    open: () => Promise<{ commit: string; rollback: string }>,
    onRollbackFailed: () => void
  ): Promise<void> {
    const { signal } = options;
    const batchSize = options.batchSize || DEFAULT_STREAM_BATCH_SIZE;
    const batcher = new RowBatcher(onBatch, batchSize, signal);
    const read = async (text: string, values?: any[]): Promise<number> => {
      throwIfAborted(signal);
      const result: any = await client.query({ text, values, rowMode: 'array' });
      batcher.columns = uniqueColumnNames((result.fields || []).map((f: any) => f.name));
      for (const row of result.rows) await batcher.push(toRecord(batcher.columns, row));
      return result.rows.length;
    };

    let block: { commit: string; rollback: string } | undefined;
    try {
      // Cursors only accept row-returning queries; SHOW / EXPLAIN run directly
      if (/^[\s(]*(SELECT|WITH|VALUES|TABLE)\b/i.test(sql)) {
        block = await open();
        await client.query(`DECLARE unwalldb_stream NO SCROLL CURSOR FOR\n${sql}`, options.params);
        while ((await read(`FETCH FORWARD ${batchSize} FROM unwalldb_stream`)) === batchSize);
        await client.query('CLOSE unwalldb_stream');
        await client.query(block.commit);
        block = undefined;
      } else {
        await read(sql, options.params);
      }
      await batcher.finish();
    } finally {
      if (block) await client.query(block.rollback).catch(onRollbackFailed);
    }
  }

  public async cancelQuery(queryId: string): Promise<boolean> {
    const pid = this.activeQueryPids.get(queryId);
    if (!pid || !this.pool) {
      for (const child of this.children.values()) {
        if (await child.cancelQuery(queryId)) return true;
      }
      return false;
    }
    this.cancelling.add(queryId);
    try {
      const res = await this.pool.query('SELECT pg_cancel_backend($1) AS cancelled', [pid]);
      return Boolean(res.rows?.[0]?.cancelled);
    } catch {
      return false;
    } finally {
      this.cancelling.delete(queryId);
    }
  }

  public async listDatabases(): Promise<string[]> {
    await this.whenReady();
    if (!this.pool) {
      throw new Error('PostgreSQL connection is not open');
    }
    const result = await this.pool.query(
      'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;'
    );
    return result.rows.map((r: any) => r.datname);
  }

  public async getServerInfo(): Promise<ServerInfo> {
    return {
      version: this.serverVersionString,
      dialect: this.dialect,
      currentDatabase: this.currentProfile?.database || 'postgres',
      serverVariables: { ...this.serverVariables },
    };
  }
}
