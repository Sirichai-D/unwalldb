/**
 * Stress test: the main process must not run out of heap
 * when a query or an "All rows" export touches ~4 million rows.
 *
 * Skipped unless UNWALLDB_STRESS_MYSQL_URL and/or UNWALLDB_STRESS_PG_URL point at a
 * throwaway database that already holds a `big_rows` table (id bigint PK, ~4M rows).
 * Run: npx vitest run tests/stress --testTimeout=900000
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import type { ConnectionProfile } from '../../src/shared/types/connection';

const HEAP_BUDGET_BYTES = 1.5 * 1024 ** 3;

type Target = { dialect: 'mysql' | 'postgres'; url?: string };
const targets: Target[] = [
  { dialect: 'mysql', url: process.env.UNWALLDB_STRESS_MYSQL_URL },
  { dialect: 'postgres', url: process.env.UNWALLDB_STRESS_PG_URL },
];

function profileFromUrl(dialect: Target['dialect'], raw: string): { profile: ConnectionProfile; password: string } {
  const u = new URL(raw);
  return {
    profile: {
      id: `stress-${dialect}-${Date.now()}`,
      name: `Stress ${dialect} ${Date.now()}`,
      dialect,
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      database: u.pathname.replace(/^\//, ''),
    },
    password: decodeURIComponent(u.password),
  };
}

/** Samples heapUsed while `fn` runs and returns the peak. */
async function measureHeap<T>(fn: () => Promise<T>): Promise<{ result: T; peakHeap: number; ms: number }> {
  globalThis.gc?.();
  let peakHeap = process.memoryUsage().heapUsed;
  const timer = setInterval(() => {
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }, 50);
  const started = Date.now();
  try {
    const result = await fn();
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    return { result, peakHeap, ms: Date.now() - started };
  } finally {
    clearInterval(timer);
  }
}

async function countDataLines(file: string): Promise<number> {
  let lines = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) lines++;
  return lines;
}

/** Inflates the worksheet as a stream and counts its rows. */
async function countSheetRows(file: string): Promise<number> {
  const handle = await fs.promises.open(file, 'r');
  const read = async (position: number, length: number) =>
    (await handle.read(Buffer.alloc(length), 0, length, position)).buffer;
  const size = (await handle.stat()).size;
  const eocd = await read(size - 22, 22);
  const directory = await read(eocd.readUInt32LE(16), eocd.readUInt32LE(12));
  // The worksheet is the last entry of the central directory
  let entry = 0;
  for (let i = 1; i < eocd.readUInt16LE(10); i++) {
    entry += 46 + directory.readUInt16LE(entry + 28) + directory.readUInt16LE(entry + 30);
  }
  const offset = directory.readUInt32LE(entry + 42);
  const local = await read(offset, 30);
  const start = offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  const compressed = directory.readUInt32LE(entry + 20);
  await handle.close();

  let rows = 0;
  let carry = '';
  const stream = fs.createReadStream(file, { start, end: start + compressed - 1 }).pipe(zlib.createInflateRaw());
  for await (const chunk of stream) {
    const text = carry + chunk.toString('latin1');
    rows += text.split('<row r=').length - 1;
    carry = text.slice(-6); // shorter than the marker, so nothing is counted twice
  }
  return rows;
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

for (const target of targets) {
  describe.skipIf(!target.url)(`[1.1] large result on ${target.dialect}`, () => {
    let cm: ConnectionManager;
    let qe: QueryExecutor;
    let sessionId: string;
    let totalRows: number;
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-stress-'));

    beforeAll(async () => {
      const { profile, password } = profileFromUrl(target.dialect, target.url!);
      cm = new ConnectionManager();
      await cm.saveProfile(profile, password);
      ({ sessionId } = await cm.connect(profile.id));
      qe = new QueryExecutor(cm);
      const res = await qe.execute({ sessionId, sql: 'SELECT COUNT(*) AS c FROM big_rows', limit: 0 });
      totalRows = Number(Object.values(res.results[0].rows[0])[0]);
      expect(totalRows).toBeGreaterThanOrEqual(1_000_000);
    });

    afterAll(async () => {
      await cm?.disconnectAll();
      fs.rmSync(outDir, { recursive: true, force: true });
    });

    it('SQL Editor default limit: SELECT * fetches only the limit and reports truncation', async () => {
      const { result, peakHeap, ms } = await measureHeap(() =>
        qe.execute({ sessionId, sql: 'SELECT * FROM big_rows', defaultRowLimit: 1000 })
      );
      const stmt = result.results[0];
      console.log(`[${target.dialect}] default limit: ${stmt.rows.length} rows, heap ${mb(peakHeap)}, ${ms} ms`);
      expect(result.success).toBe(true);
      expect(stmt.rows.length).toBe(1000);
      expect(stmt.truncated).toBe(true);
      expect(peakHeap).toBeLessThan(HEAP_BUDGET_BYTES);
    });

    it('Status-bar cap of 50,000 rows stays bounded', async () => {
      const { result, peakHeap, ms } = await measureHeap(() =>
        qe.execute({ sessionId, sql: 'SELECT * FROM big_rows', displayLimit: 50_000 })
      );
      const stmt = result.results[0];
      console.log(`[${target.dialect}] display cap: ${stmt.rows.length} rows, heap ${mb(peakHeap)}, ${ms} ms`);
      expect(result.success).toBe(true);
      expect(stmt.rows.length).toBe(50_000);
      expect(peakHeap).toBeLessThan(HEAP_BUDGET_BYTES);
    });

    it('Export All rows to CSV writes every row without loading them all', async () => {
      const filePath = path.join(outDir, `big_rows_${target.dialect}.csv`);
      const { result, peakHeap, ms } = await measureHeap(() =>
        qe.exportQueryResult(
          { sessionId, sql: 'SELECT * FROM big_rows ORDER BY id', format: 'csv', dialect: target.dialect, filePath },
          null
        )
      );
      expect(result.success, result.error).toBe(true);
      const lines = await countDataLines(filePath);
      console.log(
        `[${target.dialect}] export: ${lines - 1} rows, ${mb(fs.statSync(filePath).size)} file, heap ${mb(peakHeap)}, ${ms} ms`
      );
      expect(lines - 1).toBe(totalRows); // minus header
      expect(peakHeap).toBeLessThan(HEAP_BUDGET_BYTES);
    });

    it('Export 1,000,000 rows to XLSX stays bounded', async () => {
      const filePath = path.join(outDir, `big_rows_${target.dialect}.xlsx`);
      // Compressed buffers live outside the JS heap, so sample resident memory as well
      let peakRss = process.memoryUsage().rss;
      const rss = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 50);
      const { result, peakHeap, ms } = await measureHeap(() =>
        qe.exportQueryResult(
          { sessionId, sql: 'SELECT * FROM big_rows ORDER BY id LIMIT 1000000', format: 'xlsx', filePath },
          null
        )
      ).finally(() => clearInterval(rss));
      expect(result.success, result.error).toBe(true);
      console.log(
        `[${target.dialect}] xlsx: ${result.rowCount} rows, ${mb(result.fileSizeBytes!)} file, heap ${mb(peakHeap)}, rss ${mb(peakRss)}, ${ms} ms`
      );
      expect(await countSheetRows(filePath)).toBe(1_000_001); // plus header
      expect(peakHeap).toBeLessThan(HEAP_BUDGET_BYTES);
    });
  });
}
