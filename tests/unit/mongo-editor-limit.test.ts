import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MongoAdapter } from '../../src/main/services/connection/adapters/mongo-adapter';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

/** A server cursor of `total` documents: query() sees 101 of them, iterating sees all. */
function fakeMongo(total: number) {
  const read = { count: 0, closed: false };
  let release: (() => void) | undefined;
  const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ _id: i }));
  const db = {
    command: vi.fn(async () => ({
      cursor: { id: total > 101 ? 7 : 0, firstBatch: docs(Math.min(total, 101)) },
      ok: 1,
    })),
    runCursorCommand: vi.fn((_command: any) => ({
      setBatchSize: vi.fn(),
      close: vi.fn(async () => {
        read.closed = true;
        release?.();
      }),
      async *[Symbol.asyncIterator]() {
        for (const doc of docs(total)) {
          if (read.closed) return;
          read.count++;
          yield doc;
        }
      },
    })),
  };
  const adapter = new MongoAdapter();
  (adapter as any).client = { db: () => db };
  return { adapter, db, read };
}

const dirs: string[] = [];
function executorFor(adapter: MongoAdapter) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-mongo-limit-'));
  dirs.push(dir);
  const session = { adapter, profile: { id: 'm', name: 'm', dialect: 'mongodb' } };
  const manager = { getSession: () => session, getSessionFor: () => session };
  return new QueryExecutor(manager as any, new HistoryLogger(dir));
}
const run = async (total: number, defaultRowLimit?: number, sql = '{"find":"c"}') => {
  const mongo = fakeMongo(total);
  const res = await executorFor(mongo.adapter).execute({ sessionId: 's', sql, defaultRowLimit });
  return { ...mongo, result: res.results[0], res };
};

describe('MongoDB results follow the editor row limit', () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns up to the limit, past the first batch, reading only limit + 1', async () => {
    const { result, read } = await run(5000, 1000);
    expect(result.rows).toHaveLength(1000);
    expect(result.truncated).toBe(true);
    expect(result.appliedLimit).toBe(1000);
    expect(read.count).toBe(1001);
    expect(read.closed).toBe(true);
  });

  it('returns every document with No Limit', async () => {
    const { result } = await run(2500);
    expect(result.rows).toHaveLength(2500);
    expect(result.truncated).toBeUndefined();
    expect(result.totalRowCount).toBe(2500);
  });

  it('does not mark a result that fits the limit exactly', async () => {
    const { result } = await run(1000, 1000);
    expect(result.rows).toHaveLength(1000);
    expect(result.truncated).toBeUndefined();
  });

  it('gives an aggregate the cursor option and drains it', async () => {
    const { result, db } = await run(300, 1000, '{"aggregate":"c","pipeline":[]}');
    expect(result.rows).toHaveLength(300);
    expect(db.runCursorCommand).toHaveBeenCalledWith({ aggregate: 'c', pipeline: [], cursor: {} });
  });

  it('reports a read stopped by cancel as an error, not as a short result', async () => {
    const { adapter } = fakeMongo(5000);
    const reading = adapter.queryDocuments('{"find":"c"}', 0, 'q1');
    expect(await adapter.cancelQuery('q1')).toBe(true);
    await expect(reading).rejects.toThrow('Query cancelled');
  });
});
