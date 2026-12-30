/** Excel stores a date as a number; only the cell's number format says it is one */

export type ExcelDateKind = 'date' | 'datetime' | 'time';

// Built-in number format ids that are dates or times; 71-81 are the Thai ones. Elapsed-time ids stay numbers.
const BUILTIN_DATE_FORMATS: [ExcelDateKind, number[]][] = [
  ['date', [14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58, 71, 72, 73, 74, 81]],
  ['datetime', [22, 77]],
  ['time', [18, 19, 20, 21, 45, 47, 75, 76, 78, 80]],
];

/** What a custom number format shows; undefined for a plain or elapsed-time number */
function excelDateKind(formatCode: string): ExcelDateKind | undefined {
  // Only the first section counts; quoted, escaped and [bracketed] text is not a date token
  const code = formatCode.replace(/"[^"]*"|\\.|[_*]./g, '').split(';')[0];
  if (/\[(h+|m+|s+)\]/i.test(code)) return undefined;
  const tokens = code.replace(/\[[^\]]*\]/g, '').replace(/general/gi, '');
  const time = /[hs]/i.test(tokens);
  // `b` is the Buddhist year; `m` alone is a month
  if (/[ydb]/i.test(tokens) || (!time && /m/i.test(tokens))) return time ? 'datetime' : 'date';
  return time ? 'time' : undefined;
}

/** Number format id to date kind: the built-in ids, then the workbook's own formats */
export function excelDateFormats(custom: Iterable<[number, string]>): Map<number, ExcelDateKind | undefined> {
  const kinds = new Map<number, ExcelDateKind | undefined>();
  for (const [kind, ids] of BUILTIN_DATE_FORMATS) {
    for (const id of ids) kinds.set(id, kind);
  }
  for (const [id, code] of custom) kinds.set(id, excelDateKind(code));
  return kinds;
}

/** An Excel date serial as ISO text; anything out of range stays as written */
export function excelSerialToIso(raw: string, kind: ExcelDateKind, date1904: boolean): string {
  const serial = Number(raw);
  if (raw.trim() === '' || !(serial >= 0 && serial < 2958466)) return raw;
  // Whole seconds, unless the cell really holds a fraction of one
  let ms = Math.round(serial * 86400000);
  if (Math.abs(ms - Math.round(ms / 1000) * 1000) <= 1) ms = Math.round(ms / 1000) * 1000;
  // Excel counts a 29 Feb 1900 that never was, so earlier serials are one day off
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
  const iso = new Date(epoch + ms).toISOString();
  const time = iso.slice(11, 23).replace(/\.000$/, '');
  if (kind === 'time' && serial < 1) return time;
  const date = iso.slice(0, 10);
  return kind === 'date' && ms % 86400000 === 0 ? date : `${date} ${time}`;
}
