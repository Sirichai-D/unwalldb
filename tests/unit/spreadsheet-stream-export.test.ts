// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EXPORT_SLICE_CHARS, QueryExecutor, sliceBySize } from '../../src/main/services/query/query-executor';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { ResultExporter } from '../../src/main/services/export/result-exporter';
import { createSpreadsheetWriter } from '../../src/main/services/export/spreadsheet-stream-writer';
import type { ConnectionProfile, IDatabaseAdapter } from '../../src/shared/types/connection';
import { readZip, sheetXml } from './spreadsheet-helpers';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-sheet-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function executorFor(adapter: IDatabaseAdapter, profile: ConnectionProfile): QueryExecutor {
  const session = { sessionId: 's1', profileId: profile.id, profile, adapter };
  const manager = { getSession: () => session, getSessionFor: () => session } as any;
  const logger = { logSuccess: async () => {}, logError: async () => {} } as any;
  return new QueryExecutor(manager, logger);
}

const COLUMNS = ['id', 'a<b>&"c"'];
const BATCHES: Record<string, any>[][] = [
  [
    { id: 1, 'a<b>&"c"': '<Row> </Table> \n   </Row> & "q" \u0001 ไทย' },
    { id: null, 'a<b>&"c"': undefined },
    { id: NaN, 'a<b>&"c"': 12345678901234567890n },
  ],
  [
    { id: true, 'a<b>&"c"': { n: 1n, s: '<x>' } },
    { id: Buffer.from('ab'), 'a<b>&"c"': new Date('2024-01-02T03:04:05.006Z') },
    { id: new Date('nope'), 'a<b>&"c"': '2024-01-02 03:04:05.000001' },
  ],
  [{ id: -1.5, 'a<b>&"c"': '' }],
];

async function writeStreamed(format: 'xlsx' | 'xls', columns: string[], batches: Record<string, any>[][], options = {}) {
  const file = path.join(dir, `streamed.${format}`);
  const handle = await fs.promises.open(file, 'w');
  const writer = await createSpreadsheetWriter(format, handle, { tableName: 'my/table', dialect: 'mysql', ...options });
  for (const batch of batches) await writer.writeRows(columns, batch);
  await writer.finish();
  await handle.close();
  return file;
}

describe('Streamed spreadsheets match the in-memory generators', () => {
  const exporter = new ResultExporter();
  const cases: [string, string[], Record<string, any>[][]][] = [
    ['all value types', COLUMNS, BATCHES],
    ['no rows', COLUMNS, [[]]],
    ['no columns', [], [[]]],
    ['an empty trailing batch', ['id'], [[{ id: 1 }], []]],
  ];
  const payload = (format: 'xlsx' | 'xls', columns: string[], batches: Record<string, any>[][]) => ({
    format, columns, rows: batches.flat(), tableName: 'my/table', dialect: 'mysql' as const,
  });

  it.each(cases)('XLSX: %s', async (_label, columns, batches) => {
    const expected = path.join(dir, 'expected.xlsx');
    fs.writeFileSync(expected, exporter.generateXlsx(payload('xlsx', columns, batches)));
    const actual = await writeStreamed('xlsx', columns, batches);
    const text = (file: string) => readZip(file).map((m) => [m.name, m.data.toString('utf8')]).sort();
    expect(text(actual)).toEqual(text(expected));
  });

  it.each(cases)('XLS: %s', async (_label, columns, batches) => {
    const file = await writeStreamed('xls', columns, batches);
    expect(fs.readFileSync(file, 'utf8')).toBe(exporter.generateXls(payload('xls', columns, batches)));
  });

  it('writes ZIP64 sizes for a large sheet in the layout Excel accepts', async () => {
    const many = [Array.from({ length: 3000 }, (_, i) => ({ id: i, t: `row ${i}` }))];
    const expected = sheetXml(await writeStreamed('xlsx', ['id', 't'], many));
    const zip64End = Buffer.from([0x50, 0x4b, 0x06, 0x06]);

    // Only the sheet's size passes the threshold, as with a real sheet above 4 GB
    const large = await writeStreamed('xlsx', ['id', 't'], many, { zip64Threshold: 100_000 });
    expect(sheetXml(large)).toBe(expected);
    const bytes = fs.readFileSync(large);
    expect(bytes.includes(zip64End)).toBe(false);
    const local = bytes.indexOf('xl/worksheets/sheet1.xml') - 30;
    expect(bytes.readUInt16LE(local + 6) & 0x0008).toBe(0); // no data descriptor
    expect(bytes.readUInt32LE(local + 22)).toBe(0xffffffff);
    expect(Number(bytes.readBigUInt64LE(local + 30 + 24 + 4))).toBe(Buffer.byteLength(expected));

    // Everything past the threshold, including the central directory itself
    const all = await writeStreamed('xlsx', ['id', 't'], many, { zip64Threshold: 1 });
    expect(fs.readFileSync(all).includes(zip64End)).toBe(true);
    expect(sheetXml(all)).toBe(expected);
  });
});

describe('Spreadsheet export from a real SQLite database', () => {
  const profile = { id: 'p', name: 'lite', dialect: 'sqlite', filePath: ':memory:' } as ConnectionProfile;
  let adapter: SQLiteAdapter;
  let executor: QueryExecutor;

  beforeAll(async () => {
    adapter = new SQLiteAdapter();
    await adapter.connect(profile);
    executor = executorFor(adapter, profile);
  });
  afterAll(async () => {
    await adapter.disconnect();
  });

  const numbers = (count: number) =>
    `WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ${count}) SELECT n FROM s`;
  const run = (count: number, format: 'xlsx' | 'xls') =>
    executor.exportQueryResult({ sessionId: 's1', sql: numbers(count), format, filePath: path.join(dir, `out.${format}`) });

  /** Checks that the data rows are exactly 1..count, in order. */
  function expectSequence(xml: string, pattern: RegExp, count: number): void {
    let expected = 0;
    for (const match of xml.matchAll(pattern)) {
      if (Number(match[1]) !== ++expected) throw new Error(`Expected ${expected}, found ${match[1]}`);
    }
    expect(expected).toBe(count);
  }

  it('XLSX holds 1,048,575 data rows', async () => {
    const result = await run(1_048_575, 'xlsx');
    expect(result).toMatchObject({ success: true, rowCount: 1_048_575 });
    const xml = sheetXml(result.filePath!);
    expectSequence(xml, /<c r="A\d+" t="n"><v>(\d+)<\/v>/g, 1_048_575);
    expect(xml).toContain('<row r="1048576">');
    expect(xml.endsWith('</row>\n  </sheetData>\n</worksheet>')).toBe(true);
  }, 120_000);

  it('XLSX refuses one row more and leaves nothing behind', async () => {
    const result = await run(1_048_576, 'xlsx');
    expect(result.success).toBe(false);
    expect(result.error).toContain('limited to 1,048,575 rows');
    expect(fs.readdirSync(dir)).toEqual([]);
  }, 120_000);

  it('XLS holds 65,535 data rows and refuses 65,536', async () => {
    const full = await run(65_535, 'xls');
    expect(full).toMatchObject({ success: true, rowCount: 65_535 });
    const xml = fs.readFileSync(full.filePath!, 'utf8');
    expect(xml.match(/<Row[ >]/g)?.length).toBe(65_536);
    expectSequence(xml, /<Data ss:Type="Number">(\d+)<\/Data>/g, 65_535);
    expect(xml.endsWith('</Workbook>\n')).toBe(true);
    fs.rmSync(full.filePath!);

    const over = await run(65_536, 'xls');
    expect(over.success).toBe(false);
    expect(over.error).toContain('Use XLSX or CSV');
    expect(fs.readdirSync(dir)).toEqual([]);
  }, 120_000);

  it.each(['xlsx', 'csv', 'json', 'sql'] as const)('%s writes a batch wider than one slice', async (format) => {
    // 100 rows x 400,000 characters = 40M characters: more than two EXPORT_SLICE_CHARS slices in one batch.
    // (The original failure needed >512M characters in one batch; sliceBySize below is what prevents it,
    // without allocating gigabytes in a parallel test run.)
    const sql = `WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 100) SELECT replace(hex(zeroblob(200000)), '0', 'x') AS t FROM s`;
    const result = await executor.exportQueryResult({
      sessionId: 's1', sql, format, tableName: 't', filePath: path.join(dir, `wide.${format}`),
    });
    expect(result).toMatchObject({ success: true, rowCount: 100 });
  }, 120_000);

  it('sliceBySize keeps every output string far below the V8 string limit', () => {
    const wide = 'x'.repeat(3 * 1024 * 1024);
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: i, t: wide })); // ~120M characters in one batch
    const slices = [...sliceBySize(rows)];
    expect(slices.length).toBeGreaterThan(1);
    expect(slices.flat().map((r) => r.id)).toEqual(rows.map((r) => r.id));
    for (const slice of slices) {
      const chars = slice.reduce((n, r) => n + r.t.length, 0);
      expect(chars).toBeLessThanOrEqual(EXPORT_SLICE_CHARS + wide.length);
    }
    expect([...sliceBySize([])]).toEqual([[]]);
  });

  it.each(['xlsx', 'xls', 'csv'] as const)('%s: over-long cells', async (format) => {
    // 40,000 characters, then one whose 32,767th character would split a surrogate pair
    const sql = `SELECT replace(hex(zeroblob(20000)), '0', 'x') AS a, replace(hex(zeroblob(16383)), '0', 'y') || '😀tail' AS b, 'short' AS c`;
    const file = path.join(dir, `long.${format}`);
    const result = await executor.exportQueryResult({ sessionId: 's1', sql, format, filePath: file });
    expect(result.success).toBe(true);
    const text = format === 'xlsx' ? sheetXml(file) : fs.readFileSync(file, 'utf8');
    const longest = (char: string) => Math.max(...[...text.matchAll(new RegExp(`${char}+`, 'g'))].map((m) => m[0].length));

    if (format === 'csv') {
      expect(result.truncatedCells).toBeUndefined();
      expect(longest('x')).toBe(40000);
      expect(text).toContain('😀tail');
    } else {
      expect(result.truncatedCells).toBe(2);
      expect(longest('x')).toBe(32767);
      expect(longest('y')).toBe(32766);
      expect(text).not.toContain('tail');
      expect(text).not.toContain('\uFFFD');
    }
  });

  it.each(['xlsx', 'xls'] as const)('cancelling a %s export leaves no file behind', async (format) => {
    const target = path.join(dir, `out.${format}`);
    const original = adapter.streamQuery.bind(adapter);
    let batches = 0;
    let partSize = 0;
    adapter.streamQuery = (sql, onBatch, options) =>
      original(
        sql,
        async (rows, columns) => {
          await onBatch(rows, columns);
          if (++batches === 2) {
            partSize = fs.statSync(`${target}.part`).size;
            executor.cancel('x');
          }
        },
        options
      );
    const result = await executor.exportQueryResult({
      queryId: 'x', sessionId: 's1', sql: numbers(50_000), format, filePath: target,
    });
    adapter.streamQuery = original;
    expect(result).toEqual({ success: false, cancelled: true });
    expect(partSize).toBeGreaterThan(0);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
