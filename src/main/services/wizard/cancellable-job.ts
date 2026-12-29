import * as crypto from 'node:crypto';

export class JobCancelled extends Error {
  constructor() {
    super('Cancelled by user');
  }
}

/** One running wizard job: the cancel flag, and the statement to stop when it is set */
export class CancellableJob {
  public cancelled = false;
  private running?: { adapter: any; queryId: string };
  private killing?: Promise<unknown>;
  private lastYield = Date.now();

  public cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    if (this.running) {
      this.killing = Promise.resolve(this.running.adapter.cancelQuery?.(this.running.queryId)).catch(() => {});
    }
  }

  public check(): void {
    if (this.cancelled) throw new JobCancelled();
  }

  /**
   * check() that first lets the cancel message in, at most every 50 ms unless `now`: SQLite
   * statements never leave the event loop.
   */
  public async checkpoint(now = false): Promise<void> {
    if (now || Date.now() - this.lastYield >= 50) {
      await new Promise((resolve) => setImmediate(resolve));
      this.lastYield = Date.now();
    }
    this.check();
  }

  /** Runs a statement that cancel() stops. Never for COMMIT, ROLLBACK or restoring settings. */
  public async run<T>(adapter: any, work: (queryId: string) => Promise<T>): Promise<T> {
    this.check();
    const queryId = crypto.randomUUID();
    // a stream's handler runs statements of its own: the stream is the one to stop again afterwards
    const outer = this.running;
    this.running = { adapter, queryId };
    try {
      return await work(queryId);
    } catch (err) {
      this.check();
      throw err;
    } finally {
      this.running = outer;
      // so that a late KILL cannot hit the ROLLBACK that follows
      await this.killing;
    }
  }

  public query(adapter: any, sql: string, params?: any[]): Promise<any> {
    return this.run(adapter, (queryId) =>
      adapter.queryWithCancelToken ? adapter.queryWithCancelToken(sql, params, queryId) : adapter.query(sql, params)
    );
  }
}
