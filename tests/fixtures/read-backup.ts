import * as fs from 'node:fs';
import * as zlib from 'node:zlib';

export const backupLines = (file: string): any[] =>
  zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

/**
 * A format 2 backup as the one object format 1 was, for tests that look into it or change it. Written
 * back with JSON.stringify it is a format 1 file.
 */
export function readBackup(file: string): any {
  const [{ unwalldbBackup: _v, tables: _names, ...header }, ...items] = backupLines(file);
  const tables: any[] = [];
  for (const item of items) {
    if (item.table) tables.push({ ...item.table, rows: [] });
    else if (item.r) tables[tables.length - 1].rows.push(item.r);
  }
  return { version: 1, ...header, tables };
}
