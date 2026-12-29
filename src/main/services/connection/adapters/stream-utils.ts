import type { DatabaseDialect, QueryResult } from '@shared/types/connection';
import type { StreamBatchHandler, StreamQueryOptions } from '@shared/types/connection';

export const DEFAULT_STREAM_BATCH_SIZE = 5000;

/** Makes duplicate result column names distinct so no value is lost when rows become objects. */
export function uniqueColumnNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    for (let n = 1; used.has(candidate); n++) candidate = `${name}_${n}`;
    used.add(candidate);
    return candidate;
  });
}

export function toRecord(columns: string[], values: any[]): Record<string, any> {
  const record: Record<string, any> = {};
  for (let i = 0; i < columns.length; i++) record[columns[i]] = values[i];
  return record;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Query cancelled');
}

/**
 * Collects rows into batches. The handler is awaited (backpressure) and is called
 * at least once, so callers still learn the columns of an empty result.
 */
export class RowBatcher {
  public columns: string[] = [];
  private rows: Record<string, any>[] = [];
  private emitted = false;

  constructor(
    private readonly onBatch: StreamBatchHandler,
    private readonly batchSize: number = DEFAULT_STREAM_BATCH_SIZE,
    private readonly signal?: AbortSignal
  ) {}

  public async push(row: Record<string, any>): Promise<void> {
    this.rows.push(row);
    if (this.rows.length >= this.batchSize) await this.flush();
  }

  public async finish(): Promise<void> {
    if (this.rows.length > 0 || !this.emitted) await this.flush();
  }

  private async flush(): Promise<void> {
    throwIfAborted(this.signal);
    const batch = this.rows;
    this.rows = [];
    this.emitted = true;
    await this.onBatch(batch, this.columns);
    // Synchronous drivers would otherwise never let a cancel request be handled
    await new Promise<void>((resolve) => setImmediate(resolve));
    throwIfAborted(this.signal);
  }
}

/** A private connection whose time zone is UTC; closing it discards the connection */
export interface UtcSession {
  query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>>;
  close(): Promise<void>;
}

/** A standalone connection for one editor tab or job; close() destroys it */
export interface DedicatedAdapter extends UtcSession {
  readonly dialect: DatabaseDialect;
  queryWithCancelToken<T = any>(sql: string, params?: any[], queryId?: string): Promise<QueryResult<T>>;
  cancelQuery(queryId: string): Promise<boolean>;
  /** Streams without ending a transaction open on this connection */
  streamQuery(sql: string, onBatch: StreamBatchHandler, options?: StreamQueryOptions): Promise<void>;
  /**
   * Whether the server has a transaction open here. False while a statement is running: asking would
   * wait behind it. Not a statement of the user's, so it is not logged.
   */
  hasOpenTransaction(): Promise<boolean>;
  /** True after close() or once the connection is lost; it is never reopened */
  readonly closed: boolean;
}

/**
 * For jobs that move values between sessions or servers: TIMESTAMP/timestamptz text must be read
 * and written in one zone. The user's own connections keep the server's time zone. Adapters
 * without time zones (SQLite, MongoDB) get their normal session back.
 */
export async function isolateInUtc<S extends { adapter: any }>(
  session: S,
  database?: string
): Promise<{ session: S; close: () => Promise<void> }> {
  if (typeof session.adapter.openUtcSession !== 'function') {
    return { session, close: async () => {} };
  }
  const utc: UtcSession = await session.adapter.openUtcSession(database);
  return { session: { ...session, adapter: { query: utc.query } }, close: utc.close };
}
