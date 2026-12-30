/**
 * Backup format 2: gzip of one JSON object per line, so neither writing nor restoring holds more than
 * a batch of rows:
 *   {"unwalldbBackup":2, ...header, "tables":[names]}
 *   for each table: {"table":{...}}, {"r":row}..., {"end":name,"rows":n}
 *   {"done":true,"tables":n,"rows":total}
 * Format 1, one JSON object for the whole file, is still restored.
 */
import * as fs from 'node:fs';
import * as zlib from 'node:zlib';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';

const MAGIC = '{"unwalldbBackup":2';
type Row = Record<string, any>;

export interface BackupWriter {
  /** `read` hands the table's rows over batch by batch */
  table(entry: { name: string }, read: (onBatch: (rows: Row[]) => Promise<void>) => Promise<void>): Promise<void>;
}

/** Writes beside `file` and renames at the end, so a failed backup leaves an older one as it was */
export async function writeBackup(
  file: string,
  header: Record<string, unknown>,
  body: (writer: BackupWriter) => Promise<void>
): Promise<{ tables: number; rows: number; bytes: number }> {
  const part = `${file}.part`;
  const gzip = zlib.createGzip();
  const written = pipeline(gzip, fs.createWriteStream(part));
  written.catch(() => {});
  const write = async (text: string) => {
    if (!gzip.write(text)) await Promise.race([once(gzip, 'drain'), written]);
  };
  const line = (value: unknown) => `${JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}\n`;

  let tables = 0;
  let total = 0;
  try {
    await write(line({ unwalldbBackup: 2, ...header }));
    await body({
      async table(entry, read) {
        let rows = 0;
        await write(line({ table: entry }));
        await read(async (batch) => {
          rows += batch.length;
          // one by one: a batch of large values joined would pass the longest string there is
          for (const r of batch) await write(line({ r }));
        });
        await write(line({ end: entry.name, rows }));
        tables++;
        total += rows;
      },
    });
    await write(line({ done: true, tables, rows: total }));
    gzip.end();
    await written;
    const bytes = (await fs.promises.stat(part)).size;
    await fs.promises.rename(part, file);
    return { tables, rows: total, bytes };
  } catch (err) {
    gzip.destroy();
    await written.catch(() => {});
    await fs.promises.rm(part, { force: true });
    throw err;
  }
}

/** Split on '\n' only: readline also splits on U+2028, which JSON leaves as it is inside strings */
async function* lines(file: string): AsyncGenerator<string, void, void> {
  const source = fs.createReadStream(file);
  const gunzip = zlib.createGunzip();
  source.on('error', (err) => gunzip.destroy(err));
  source.pipe(gunzip);
  gunzip.setEncoding('utf8');
  try {
    let parts: string[] = [];
    for await (const chunk of gunzip as AsyncIterable<string>) {
      let from = 0;
      for (let at = chunk.indexOf('\n'); at >= 0; at = chunk.indexOf('\n', from)) {
        parts.push(chunk.slice(from, at));
        yield parts.join('');
        parts = [];
        from = at + 1;
      }
      if (from < chunk.length) parts.push(chunk.slice(from));
    }
    if (parts.length) yield parts.join('');
  } finally {
    source.destroy();
  }
}

export async function isBackupV2(file: string): Promise<boolean> {
  const source = fs.createReadStream(file);
  const gunzip = zlib.createGunzip();
  source.on('error', (err) => gunzip.destroy(err));
  source.pipe(gunzip);
  try {
    let start = '';
    for await (const chunk of gunzip) {
      start += chunk;
      if (start.length >= MAGIC.length) break;
    }
    return start.startsWith(MAGIC);
  } finally {
    source.destroy();
  }
}

const damaged = (why: string) => new Error(`The backup file is damaged or incomplete (${why}); nothing was restored.`);

/** Reads the whole file, so that a damaged one is refused before anything is dropped */
export async function checkBackup<H, T extends { name: string }>(file: string): Promise<{ header: H; tables: T[] }> {
  let header: any;
  const tables: T[] = [];
  let open: { name: string; rows: number } | undefined;
  let total = 0;
  let done = false;
  try {
    for await (const text of lines(file)) {
      const item = JSON.parse(text);
      if (done) throw damaged('data after the end');
      if (!header) header = item;
      else if (open && item.r) open.rows++;
      else if (open && item.end === open.name && item.rows === open.rows) {
        total += open.rows;
        open = undefined;
      } else if (!open && item.table) {
        tables.push(item.table);
        open = { name: item.table.name, rows: 0 };
      } else if (!open && item.done && item.tables === tables.length && item.rows === total) done = true;
      else throw damaged('unexpected line');
    }
  } catch (err: any) {
    throw err.message.startsWith('The backup file') ? err : damaged(err.message);
  }
  const names: string[] = header?.tables ?? [];
  if (!done || names.join('\n') !== tables.map((t) => t.name).join('\n')) throw damaged('the end is missing');
  return { header, tables };
}

/** The rows of a checked file, table by table in the order they are in it */
export function readBackupRows(file: string) {
  const source = lines(file);
  const next = async () => {
    const { value, done } = await source.next();
    if (done) throw damaged('the file changed while it was being restored');
    return JSON.parse(value);
  };
  return {
    async *of(name: string, batchSize = 1000): AsyncGenerator<Row[], void, void> {
      while ((await next()).table?.name !== name);
      let batch: Row[] = [];
      for (let item = await next(); item.r; item = await next()) {
        batch.push(item.r);
        if (batch.length >= batchSize) {
          yield batch;
          batch = [];
        }
      }
      if (batch.length) yield batch;
    },
    close: async () => void (await source.return()),
  };
}
