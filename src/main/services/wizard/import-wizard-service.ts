import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { dialog, BrowserWindow } from 'electron';
import type {
  WizardImportFormat,
  ImportFieldMapping,
  ImportPreviewOptions,
  ImportPreviewResult,
  ImportWizardOptions,
  ImportWizardResult,
  ImportColumnType,
  ImportDateOrder,
} from '../../../shared/types/import-export-wizard';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { ConnectionManager, ActiveSession } from '../connection/connection-manager';
import { SQLiteAdapter } from '../connection/adapters/sqlite-adapter';
import { HistoryLogger } from '../logger/history-logger';
import { rotateLog } from '../logger/log-file';
import {
  quoteIdentifier,
  quoteTableName,
  formatSqlValue,
  readServerZone,
  instantTextToWall,
} from '../export/result-exporter';
import { readOnlyError } from '../connection/read-only-guard';
import type { JobControlAction, JobControlResult } from '../../../shared/types/dump-transfer';
import { CancellableJob } from './cancellable-job';
import { excelDateFormats, excelSerialToIso, type ExcelDateKind } from './excel-dates';
import { isCompoundFile, pickSheet, readBiffWorkbook, type SheetGrid } from './xls-biff-reader';

export const UTF8_BOM = '\uFEFF';
const DEFAULT_SAMPLE_LIMIT = 50;
const DEFAULT_BATCH_SIZE = 100;
const PREVIEW_MAX_BYTES = 256 * 1024;
const STREAM_HIGH_WATER_MARK = 64 * 1024;

interface ParsedDataset {
  /** Excel files only: every worksheet, and the one that was read */
  sheets?: string[];
  sheet?: string;
  sourceFields: string[];
  inferredColumns: { name: string; type: ImportColumnType }[];
  rows: Record<string, any>[];
}

/**
 * Decodes XML character references and standard entities.
 */
export function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Strips UTF-8 BOM from string if present.
 */
export function stripUtf8Bom(text: string): string {
  return text.startsWith(UTF8_BOM) ? text.slice(1) : text;
}

/**
 * Parses RFC 4180 delimited text (CSV / TXT) supporting quoted fields, escaped quotes, and embedded newlines.
 */
export function parseDelimitedText(text: string, delimiter = ','): string[][] {
  const clean = stripUtf8Bom(text);
  if (clean.length === 0) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  const delimLen = delimiter.length;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      continue;
    }

    if (delimLen > 0 && clean.startsWith(delimiter, i)) {
      currentRow.push(currentField);
      currentField = '';
      i += delimLen - 1;
      continue;
    }

    if (ch === '\r') {
      if (clean[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      continue;
    }

    if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      continue;
    }

    currentField += ch;
  }

  // Push final field/row if non-empty or if line ended with delimiter
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

/**
 * Parses fixed-width TXT lines according to column lengths.
 */
export function parseFixedWidthText(text: string, lengths: number[]): string[][] {
  const clean = stripUtf8Bom(text);
  if (!clean || lengths.length === 0) return [];

  const lines = clean.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines.map((line) => {
    const cells: string[] = [];
    let pos = 0;
    for (const len of lengths) {
      cells.push(line.slice(pos, pos + len).trim());
      pos += len;
    }
    return cells;
  });
}

/**
 * Extracts files from a PKZip archive Buffer using Central Directory (or Local File Header fallback).
 */
export function extractZipEntries(zipBuffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();

  // Locate End of Central Directory (0x06054b50) scanning backwards
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset !== -1) {
    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
    let ptr = cdOffset;

    for (let idx = 0; idx < totalEntries && ptr + 46 <= zipBuffer.length; idx++) {
      if (zipBuffer.readUInt32LE(ptr) !== 0x02014b50) break;

      const compressionMethod = zipBuffer.readUInt16LE(ptr + 10);
      const compressedSize = zipBuffer.readUInt32LE(ptr + 20);
      const nameLen = zipBuffer.readUInt16LE(ptr + 28);
      const extraLen = zipBuffer.readUInt16LE(ptr + 30);
      const commentLen = zipBuffer.readUInt16LE(ptr + 32);
      const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);
      const name = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');

      ptr += 46 + nameLen + extraLen + commentLen;

      if (localHeaderOffset + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(localHeaderOffset) === 0x04034b50) {
        const lhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
        const lhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const compressedData = zipBuffer.subarray(dataStart, dataStart + compressedSize);

        if (compressionMethod === 0) {
          entries.set(name, Buffer.from(compressedData));
        } else if (compressionMethod === 8) {
          entries.set(name, zlib.inflateRawSync(compressedData));
        }
      }
    }
    return entries;
  }

  // Fallback: walk Local File Headers sequentially
  let offset = 0;
  while (offset + 30 <= zipBuffer.length && zipBuffer.readUInt32LE(offset) === 0x04034b50) {
    const compressionMethod = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const nameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const name = zipBuffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compressedData = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      entries.set(name, Buffer.from(compressedData));
    } else if (compressionMethod === 8) {
      entries.set(name, zlib.inflateRawSync(compressedData));
    }
    offset = dataStart + compressedSize;
  }

  return entries;
}

/**
 * Converts Excel column letters (e.g. "A", "AA") to 0-based column index.
 */
function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/**
 * Parses XML attributes from an attribute string into a lowercase/original key map.
 */
function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrText)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/** The date kind of each cell style, indexed by a cell's `s` attribute */
function readXlsxDateStyles(stylesXml: string): (ExcelDateKind | undefined)[] {
  const numFmts = /<numFmts\b[^>]*>([\s\S]*?)<\/numFmts>/.exec(stylesXml)?.[1] ?? '';
  const custom = [...numFmts.matchAll(/<numFmt\b([^>]*)>/g)].map((match): [number, string] => {
    const attrs = parseXmlAttributes(match[1]);
    return [Number(attrs.numFmtId), attrs.formatCode ?? ''];
  });
  const kinds = excelDateFormats(custom);
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
  return [...cellXfs.matchAll(/<xf\b([^>]*)>/g)].map((match) =>
    kinds.get(Number(parseXmlAttributes(match[1]).numFmtId))
  );
}

/**
 * Parses OpenXML .xlsx Buffer into 2D cell array (supports sharedStrings, inlineStr, numeric, boolean, date).
 */
export function parseXlsxBuffer(buffer: Buffer, sheetName?: string): string[][] {
  return readXlsxWorkbook(buffer, sheetName).grid;
}

/** The worksheets in tab order, each with its part in the archive; empty when the archive does not say */
function listXlsxSheets(entries: Map<string, Buffer>): { name: string; part: string }[] {
  const text = (part: string) => entries.get(part)?.toString('utf8') ?? '';
  const targets = new Map<string, string>();
  for (const match of text('xl/_rels/workbook.xml.rels').matchAll(/<(?:\w+:)?Relationship\b([^>]*?)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    const target = attrs.Target ?? '';
    targets.set(attrs.Id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
  }
  const sheets: { name: string; part: string }[] = [];
  for (const match of text('xl/workbook.xml').matchAll(/<(?:\w+:)?sheet\b([^>]*?)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    const part = targets.get(attrs['r:id']);
    // Chart sheets have no rows
    if (attrs.name && part && part.includes('worksheets/') && entries.has(part)) {
      sheets.push({ name: attrs.name, part });
    }
  }
  return sheets;
}

function readXlsxWorkbook(buffer: Buffer, sheetName?: string): SheetGrid {
  const entries = extractZipEntries(buffer);
  const listed = listXlsxSheets(entries);
  const names = listed.map((s) => s.name);
  // An archive that lists no sheets is read as one unnamed sheet
  const chosen = listed.length > 0 ? listed[pickSheet(names, sheetName)] : undefined;

  // 1. Parse xl/sharedStrings.xml if present
  const sharedStrings: string[] = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const siBody = siMatch[1];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let combined = '';
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(siBody)) !== null) {
        combined += decodeXmlEntities(tMatch[1]);
      }
      sharedStrings.push(combined);
    }
  }

  // 2. The chosen worksheet, else xl/worksheets/sheet1.xml
  let sheetBuf = entries.get(chosen?.part ?? 'xl/worksheets/sheet1.xml');
  if (!sheetBuf) {
    for (const [name, buf] of entries.entries()) {
      if (name.startsWith('xl/worksheets/sheet') && name.endsWith('.xml')) {
        sheetBuf = buf;
        break;
      }
    }
  }
  if (!sheetBuf) {
    throw new Error('No worksheet XML found inside .xlsx archive');
  }

  // A date is stored as a number; only its style says it is one
  const dateStyles = readXlsxDateStyles(entries.get('xl/styles.xml')?.toString('utf8') ?? '');
  const date1904 = /<workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true)["']/.test(
    entries.get('xl/workbook.xml')?.toString('utf8') ?? ''
  );

  const sheetXml = sheetBuf.toString('utf8');
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let seqCol = 0;

    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1]);
      const body = cellMatch[2] || '';

      let colIdx = seqCol;
      if (attrs.r) {
        const refMatch = /^([A-Z]+)\d+$/i.exec(attrs.r);
        if (refMatch) {
          colIdx = columnLettersToIndex(refMatch[1].toUpperCase());
        }
      }
      seqCol = colIdx + 1;

      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }

      const cellType = attrs.t || '';
      let value = '';

      if (cellType === 'inlineStr') {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(body)) !== null) {
          value += decodeXmlEntities(tMatch[1]);
        }
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vMatch) {
          const rawVal = decodeXmlEntities(vMatch[1]);
          if (cellType === 's') {
            value = sharedStrings[Number(rawVal)] ?? '';
          } else if (cellType === 'b') {
            value = rawVal === '1' || rawVal.toLowerCase() === 'true' ? 'true' : 'false';
          } else {
            const kind = cellType === '' || cellType === 'n' ? dateStyles[Number(attrs.s ?? 0)] : undefined;
            value = kind ? excelSerialToIso(rawVal, kind, date1904) : rawVal;
          }
        }
      }

      rowCells[colIdx] = value;
    }

    rows.push(rowCells);
  }

  return { sheets: names, sheet: chosen?.name ?? '', grid: rows };
}

/**
 * Parses SpreadsheetML 2003 .xls XML into 2D cell array.
 */
export function parseXlsSpreadsheetMl(text: string, sheetName?: string): string[][] {
  return readSpreadsheetMl(text, sheetName).grid;
}

function readSpreadsheetMl(text: string, sheetName?: string): SheetGrid {
  const clean = stripUtf8Bom(text);
  const worksheets = [...clean.matchAll(/<Worksheet\b([^>]*)>([\s\S]*?)<\/Worksheet>/gi)];
  const names = worksheets.map((m, i) => parseXmlAttributes(m[1])['ss:Name'] ?? `Sheet${i + 1}`);
  const index = worksheets.length > 0 ? pickSheet(names, sheetName) : 0;
  const scope = worksheets.length > 0 ? worksheets[index][2] : clean;

  const rows: string[][] = [];
  const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(scope)) !== null) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let seqCol = 0;

    const cellRegex = /<Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Cell>)/gi;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1]);
      const body = cellMatch[2] || '';

      let colIdx = seqCol;
      const ssIndex = attrs['ss:Index'] || attrs['Index'];
      if (ssIndex) {
        const parsedIdx = parseInt(ssIndex, 10);
        if (!Number.isNaN(parsedIdx) && parsedIdx >= 1) {
          colIdx = parsedIdx - 1;
        }
      }
      seqCol = colIdx + 1;

      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }

      const dataMatch = /<Data\b[^>]*>([\s\S]*?)<\/Data>/i.exec(body);
      rowCells[colIdx] = dataMatch ? decodeXmlEntities(dataMatch[1]) : '';
    }

    rows.push(rowCells);
  }

  return { sheets: names, sheet: names[index] ?? '', grid: rows };
}

/**
 * Parses JSON text (top-level array or `{ RECORDS: [...] }`) into row objects.
 */
export function parseJsonRecords(text: string): { rows: Record<string, any>[]; rawGrid?: any[][] } {
  const clean = stripUtf8Bom(text).trim();
  if (!clean) return { rows: [] };

  const parsed = JSON.parse(clean);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray(parsed.RECORDS)
      ? parsed.RECORDS
      : null;

  if (!list) {
    throw new Error('JSON must be an array of records or an object with a RECORDS array');
  }

  if (list.length === 0) {
    return { rows: [] };
  }

  if (Array.isArray(list[0])) {
    return { rows: [], rawGrid: list as any[][] };
  }

  const rows = list.map((item: any) => (item && typeof item === 'object' ? { ...item } : { value: item }));
  return { rows };
}

/**
 * Parses XML text into row objects (supports both `<RECORD a="1"/>` attributes and `<RECORD><a>1</a></RECORD>` child tags).
 */
export function parseXmlRecords(
  text: string,
  xmlRowTag?: string,
  xmlAttributesAsFields = true
): Record<string, any>[] {
  const clean = stripUtf8Bom(text);
  // Strip XML declaration and comments
  const withoutProlog = clean
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  if (!withoutProlog) return [];

  let tag = xmlRowTag?.trim();
  if (!tag) {
    if (/<RECORD\b/i.test(withoutProlog)) {
      tag = 'RECORD';
    } else if (/<row\b/i.test(withoutProlog)) {
      tag = 'row';
    } else {
      // Detect first child element inside root element
      const rootMatch = /<([A-Za-z0-9_:-]+)\b[^>]*>([\s\S]*)<\/\1>/.exec(withoutProlog);
      const inner = rootMatch ? rootMatch[2] : withoutProlog;
      const childMatch = /<([A-Za-z0-9_:-]+)\b/.exec(inner);
      tag = childMatch ? childMatch[1] : 'RECORD';
    }
  }

  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rowRegex = new RegExp(`<${escapedTag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${escapedTag}>)`, 'g');

  const rows: Record<string, any>[] = [];
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(withoutProlog)) !== null) {
    const attrText = match[1] || '';
    const body = match[2] || '';
    const record: Record<string, any> = {};

    if (xmlAttributesAsFields && attrText.trim()) {
      const attrs = parseXmlAttributes(attrText);
      Object.assign(record, attrs);
    }

    if (body.trim()) {
      const childRegex = /<([A-Za-z0-9_:-]+)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/g;
      let childMatch: RegExpExecArray | null;
      while ((childMatch = childRegex.exec(body)) !== null) {
        const fieldName = childMatch[1];
        const rawVal = childMatch[2];
        record[fieldName] = rawVal === undefined ? '' : decodeXmlEntities(rawVal);
      }
    }

    rows.push(record);
  }

  return rows;
}

const TIME_PART = '(?:(?: +|T)(?<h>\\d{1,2})(?<t>[:.])(?<min>\\d{2})(?:\\k<t>(?<s>\\d{2})(?<f>\\.\\d+)?)?)?';
const YEAR_FIRST_RE = new RegExp(`^(?<y>\\d{4})(?<d>[/.-])(?<m>\\d{1,2})\\k<d>(?<day>\\d{1,2})${TIME_PART}$`);
const YEAR_LAST_RE = new RegExp(`^(?<a>\\d{1,2})(?<d>[/.-])(?<b>\\d{1,2})\\k<d>(?<y>\\d{4})${TIME_PART}$`);

/** The value as ISO 'YYYY-MM-DD[ HH:MM:SS[.f]]', or unchanged when it is not a real date in this order */
function toIsoDate(value: string, order: ImportDateOrder): string {
  let parts = YEAR_FIRST_RE.exec(value)?.groups;
  let month = Number(parts?.m);
  let day = Number(parts?.day);
  if (!parts && order !== 'YMD') {
    parts = YEAR_LAST_RE.exec(value)?.groups;
    month = Number(order === 'DMY' ? parts?.b : parts?.a);
    day = Number(order === 'DMY' ? parts?.a : parts?.b);
  }
  if (!parts) return value;

  const year = Number(parts.y);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  if (month < 1 || month > 12 || day < 1 || day > days) return value;

  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${parts.y}-${pad(month)}-${pad(day)}`;
  if (parts.h === undefined) return date;

  const [hour, minute, second] = [Number(parts.h), Number(parts.min), Number(parts.s ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return value;
  return `${date} ${pad(hour)}:${pad(minute)}:${pad(second)}${parts.f ?? ''}`;
}

/** Which order the year-last dates prove; a value no order can read proves nothing */
function detectDateOrder(rows: Record<string, any>[]): { order: ImportDateOrder | null; ambiguous: boolean } {
  let found = false;
  let dmy = false;
  let mdy = false;
  for (const row of rows) {
    for (const value of Object.values(row)) {
      if (typeof value !== 'string') continue;
      const parts = YEAR_LAST_RE.exec(value)?.groups;
      if (!parts || (toIsoDate(value, 'DMY') === value && toIsoDate(value, 'MDY') === value)) continue;
      found = true;
      if (Number(parts.a) > 12) dmy = true;
      if (Number(parts.b) > 12) mdy = true;
    }
  }
  const order = dmy === mdy ? null : dmy ? 'DMY' : 'MDY';
  return { order, ambiguous: found && order === null };
}

/**
 * Cleans a single value according to emptyStringAsNull, decimalSymbol, and dateOrder.
 */
function cleanCellValue(val: any, options: ImportPreviewOptions): any {
  if (val === undefined) return options.emptyStringAsNull ? null : '';
  if (val === null) return null;

  if (typeof val === 'string') {
    if (options.emptyStringAsNull && val === '') {
      return null;
    }

    let cleaned = val;

    if (options.decimalSymbol === ',') {
      if (/^-?\d+,\d+$/.test(cleaned)) {
        cleaned = cleaned.replace(',', '.');
      } else if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(cleaned)) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      }
    }

    if (options.dateOrder && options.dateOrder !== 'auto') {
      cleaned = toIsoDate(cleaned, options.dateOrder);
    }

    return cleaned;
  }

  return val;
}

// ISO-like values without a zone suffix; anything else (Z, +07:00, 01/02/2024) stays TEXT
const DATE_PART = '\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])';
const DATE_RE = new RegExp(`^${DATE_PART}$`);
const DATETIME_RE = new RegExp(`^${DATE_PART}[ T](?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?$`);

/**
 * Infers base column types (see ImportColumnType) from row values.
 */
export function inferColumnTypes(
  fields: string[],
  rows: Record<string, any>[]
): { name: string; type: ImportColumnType }[] {
  return fields.map((name) => {
    const present = rows.map((row) => row?.[name]).filter((v) => v !== null && v !== undefined && v !== '');
    if (present.length > 0 && present.every((v) => typeof v === 'string' && (DATE_RE.test(v) || DATETIME_RE.test(v)))) {
      return { name, type: present.every((v) => DATE_RE.test(v)) ? 'DATE' : 'DATETIME' };
    }

    let hasValue = false;
    let allInt = true;
    let allReal = true;

    for (const row of rows) {
      const v = row?.[name];
      if (v === null || v === undefined || v === '') continue;
      hasValue = true;

      if (typeof v === 'number') {
        if (!Number.isFinite(v)) {
          allInt = false;
          allReal = false;
          break;
        }
        if (!Number.isInteger(v)) {
          allInt = false;
        }
      } else if (typeof v === 'string') {
        const trimmed = v.trim();
        if (/^-?\d+$/.test(trimmed)) {
          const num = Number(trimmed);
          if (!Number.isSafeInteger(num)) {
            allInt = false;
            allReal = false;
            break;
          }
        } else if (/^-?\d+\.\d+$/.test(trimmed)) {
          allInt = false;
        } else {
          allInt = false;
          allReal = false;
          break;
        }
      } else {
        allInt = false;
        allReal = false;
        break;
      }
    }

    if (!hasValue) {
      return { name, type: 'TEXT' };
    }
    if (allInt) {
      return { name, type: 'INTEGER' };
    }
    if (allReal) {
      return { name, type: 'REAL' };
    }
    return { name, type: 'TEXT' };
  });
}

/**
 * Coerces a cleaned value to match target SQL column type when inserting/updating.
 */
function coerceValueForColumn(val: any, dataType?: string): any {
  if (val === null || val === undefined) return null;
  if (!dataType || typeof val !== 'string') return val;

  const upper = dataType.toUpperCase();
  const trimmed = val.trim();
  if (trimmed === '') return val;

  if (upper.includes('INT')) {
    if (/^-?\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isSafeInteger(num)) return num;
    }
  } else if (upper.includes('REAL') || upper.includes('FLOAT') || upper.includes('DOUBLE') || upper.includes('DECIMAL') || upper.includes('NUMERIC')) {
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return num;
    }
  }

  return val;
}

/**
 * Maps generic inferred/mapping types to dialect-specific SQL column DDL types.
 */
function mapColumnTypeForDialect(
  type: string | undefined,
  dialect: DatabaseDialect,
  isPrimaryKey?: boolean,
  hasFraction?: boolean
): string {
  const upper = (type || 'TEXT').toUpperCase();
  if (dialect === 'mysql') {
    if (upper === 'DATETIME' && hasFraction) return 'DATETIME(6)';
    if (upper.includes('INT')) return 'BIGINT';
    if (upper.includes('REAL') || upper.includes('DOUBLE') || upper.includes('FLOAT')) return 'DOUBLE';
    if (upper.includes('BOOL')) return 'TINYINT(1)';
    if (isPrimaryKey && upper === 'TEXT') return 'VARCHAR(255)';
    return upper === 'TEXT' ? 'TEXT' : type!;
  }
  if (dialect === 'postgres') {
    if (upper === 'DATETIME') return 'TIMESTAMP';
    if (upper.includes('INT')) return 'BIGINT';
    if (upper.includes('REAL') || upper.includes('DOUBLE') || upper.includes('FLOAT')) return 'DOUBLE PRECISION';
    return upper;
  }
  // sqlite
  if (upper.includes('INT')) return 'INTEGER';
  if (upper.includes('REAL') || upper.includes('DOUBLE') || upper.includes('FLOAT')) return 'REAL';
  return 'TEXT';
}

/** Rewrites a file value for the target column it is going into */
type ColumnConverter = (value: any, targetField: string) => any;

const keepValue: ColumnConverter = (value) => value;

// information_schema data_type of the MySQL / PostgreSQL columns that have no blank value
const NO_BLANK_TYPE_RE = /^((tiny|small|medium|big)?int|integer|decimal|numeric|float|double|real|money|year|date|datetime|timestamp|time|interval)\b/i;

interface ImportTotals {
  processed: number;
  added: number;
  updated: number;
  deleted: number;
  errors: number;
  errorMessages: string[];
  /** Extra lines for import.log */
  notes?: string[];
}

export class ImportWizardService {
  constructor(
    private readonly connectionManager: ConnectionManager,
    private readonly historyLogger?: HistoryLogger
  ) {}

  private readonly jobs = new Set<CancellableJob>();

  /** Cancel only: a paused job would keep its transaction and locks */
  public controlJob(jobId: string, action: JobControlAction): JobControlResult {
    if (jobId !== 'import' || action !== 'cancel' || this.jobs.size === 0) return { jobId, action, applied: false };
    for (const job of this.jobs) job.cancel();
    return { jobId, action, applied: true, status: 'cancelled' };
  }

  public async previewImport(
    options: ImportPreviewOptions,
    parentWindow?: BrowserWindow | null
  ): Promise<ImportPreviewResult> {
    try {
      const isTextPreview = options.format === 'csv' || options.format === 'txt';
      const loaded = await this.loadInputBuffer(
        options,
        parentWindow,
        isTextPreview ? PREVIEW_MAX_BYTES : undefined
      );
      if (loaded.cancelled) {
        return {
          success: false,
          sourceFields: [],
          inferredColumns: [],
          sampleRows: [],
          totalRowsDetected: 0,
          error: 'Import cancelled by user',
        };
      }

      const dataset = this.parseDataset(loaded.buffer!, options);
      let detected: Pick<ImportPreviewResult, 'detectedDateOrder' | 'dateOrderAmbiguous'> = {};
      if (options.dateOrder === 'auto') {
        const { order, ambiguous } = detectDateOrder(dataset.rows);
        detected = { detectedDateOrder: order, dateOrderAmbiguous: ambiguous };
        if (order) {
          for (const row of dataset.rows) {
            for (const [key, value] of Object.entries(row)) {
              if (typeof value === 'string') row[key] = toIsoDate(value, order);
            }
          }
          dataset.inferredColumns = inferColumnTypes(dataset.sourceFields, dataset.rows);
        }
      }
      return {
        ...detected,
        success: true,
        sheets: dataset.sheets,
        sheet: dataset.sheet,
        sourceFields: dataset.sourceFields,
        inferredColumns: dataset.inferredColumns,
        sampleRows: dataset.rows.slice(0, DEFAULT_SAMPLE_LIMIT),
        totalRowsDetected: dataset.rows.length,
      };
    } catch (err: any) {
      return {
        success: false,
        sourceFields: [],
        inferredColumns: [],
        sampleRows: [],
        totalRowsDetected: 0,
        error: err.message || 'Failed to preview import file',
      };
    }
  }

  public async importData(
    options: ImportWizardOptions,
    parentWindow?: BrowserWindow | null,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<ImportWizardResult> {
    const startTime = performance.now();
    const totals: ImportTotals = { processed: 0, added: 0, updated: 0, deleted: 0, errors: 0, errorMessages: [], notes: [] };
    let restoreFailed = false;
    const job = new CancellableJob();
    this.jobs.add(job);

    try {
      const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
      if (!session) {
        return {
          success: false,
          processed: 0,
          added: 0,
          updated: 0,
          deleted: 0,
          errors: 1,
          errorMessages: [`Invalid or disconnected session: ${options.sessionId}`],
          elapsedMs: Math.round(performance.now() - startTime),
          error: `Invalid or disconnected session: ${options.sessionId}`,
        };
      }

      // Checked here: SQLite imports on an adapter of its own
      if (session.profile.readOnly === true) throw readOnlyError('importing data is disabled');

      // MySQL shares one connection whose current database can be another one: name the table's database
      if (session.profile.dialect === 'mysql' && options.database && !options.targetTable.includes('.')) {
        options = { ...options, targetTable: `${options.database}.${options.targetTable}` };
      }

      const activeMappings = (options.mappings || []).filter(
        (m) => !m.skip && m.targetField && m.targetField.trim() !== ''
      );

      if (activeMappings.length === 0) {
        throw new Error('No active field mappings provided');
      }

      const pkMappings = activeMappings.filter((m) => m.isPrimaryKey);
      if (
        (options.mode === 'update' ||
          options.mode === 'append_update' ||
          options.mode === 'append_no_update' ||
          options.mode === 'delete') &&
        pkMappings.length === 0
      ) {
        throw new Error(`Primary key mapping is required for '${options.mode}' import mode`);
      }

      const dialect = session.profile.dialect;
      const hasInlineContent = options.rawContent !== undefined && options.rawContent !== null;

      // Streaming CSV path when importing from filePath without inline rawContent
      if (options.format === 'csv' && !hasInlineContent) {
        const resolvedPath = await this.resolveInputFilePath(options, parentWindow);
        if (!resolvedPath) {
          return {
            success: false,
            processed: 0,
            added: 0,
            updated: 0,
            deleted: 0,
            errors: 0,
            errorMessages: [],
            elapsedMs: Math.round(performance.now() - startTime),
            cancelled: true,
          };
        }

        restoreFailed = await this.onOwnConnection(session, options, (own) =>
          this.executeStreamingCsvImport(own, resolvedPath, options, activeMappings, pkMappings, totals, job, onProgress)
        );
      } else {
        const loaded = await this.loadInputBuffer(options, parentWindow);
        if (loaded.cancelled) {
          return {
            success: false,
            processed: 0,
            added: 0,
            updated: 0,
            deleted: 0,
            errors: 0,
            errorMessages: [],
            elapsedMs: Math.round(performance.now() - startTime),
            cancelled: true,
          };
        }

        const dataset = this.parseDataset(loaded.buffer!, options);
        const inferredMap = new Map(dataset.inferredColumns.map((c) => [c.name, c.type]));
        onProgress?.({
          percent: 10,
          processed: 0,
          total: dataset.rows.length,
          message: `Parsed ${dataset.rows.length} row(s), importing...`,
        });

        // parsing is synchronous: a Cancel clicked meanwhile is read here
        await job.checkpoint(true);

        if (dialect === 'mongodb') {
          await this.executeMongoImport(session, options, dataset.rows, activeMappings, pkMappings, totals, job);
        } else {
          restoreFailed = await this.onOwnConnection(session, options, (own) =>
            this.runSqlImport(own, options, totals, job, async (prepare) => {
              // 1. Optional CREATE TABLE IF NOT EXISTS
              const blankAsNull = options.createTargetTable
                ? await this.createTargetTableIfNotExists(own, options.targetTable, activeMappings, inferredMap, dataset.rows, job)
                : new Set<string>();

              const convert = await this.offsetConverter(own, options.targetTable, activeMappings);

              // 2. FK checks off and, for Replace all, the transaction
              const savepoints = await prepare();

              await this.executeSqlImport(own, options, dataset.rows, activeMappings, pkMappings, blankAsNull, convert, totals, savepoints, job);
            })
          );
        }
      }

      const { processed, added, updated, deleted, errors, errorMessages } = totals;
      onProgress?.({ percent: 100, processed, message: 'Import complete' });

      const elapsedMs = Math.round(performance.now() - startTime);
      const success =
        !restoreFailed && (errors === 0 || (Boolean(options.continueOnError) && errors < processed));

      await this.appendImportLog(options.customLogPath, options.targetTable, totals);

      if (this.historyLogger) {
        this.historyLogger.log({
          action: 'IMPORT_WIZARD',
          database: options.database || session.profile.database || '',
          status: success ? 'SUCCESS' : 'ERROR',
          details: `Import (${options.mode}) into ${options.targetTable}: Processed=${processed}, Added=${added}, Updated=${updated}, Deleted=${deleted}, Errors=${errors}`,
          durationMs: elapsedMs,
        }).catch(() => {});
      }

      return {
        success,
        processed,
        added,
        updated,
        deleted,
        errors,
        errorMessages,
        elapsedMs,
        error: success ? undefined : errorMessages.find((m) => !m.startsWith('Warning:')),
      };
    } catch (err: any) {
      const elapsedMs = Math.round(performance.now() - startTime);
      if (job.cancelled) {
        // SQL has put its rows back by now, so a count left here is MongoDB's
        if (options.mode === 'copy' && totals.deleted > 0) {
          totals.errorMessages.push('The old documents were already removed: MongoDB cannot roll Replace all back.');
        }
        const { notes, ...counts } = totals;
        onProgress?.({ percent: 100, processed: counts.processed, message: 'Import cancelled' });
        await this.appendImportLog(options.customLogPath, options.targetTable, {
          ...counts,
          notes: [...(notes ?? []), 'Import cancelled by user', ...counts.errorMessages],
        }).catch(() => {});
        this.historyLogger?.log({
          action: 'IMPORT_WIZARD',
          database: options.database || '',
          status: 'ERROR',
          errorMessage: 'Cancelled by user',
          details: `Import (${options.mode}) into ${options.targetTable} cancelled: Processed=${counts.processed}, Added=${counts.added}, Updated=${counts.updated}, Deleted=${counts.deleted}`,
          durationMs: elapsedMs,
        }).catch(() => {});
        return { success: false, cancelled: true, ...counts, elapsedMs };
      }
      const msg = err.message || 'Import failed';
      // a failed row is already listed with its number
      if (totals.errors === 0) totals.errorMessages.push(msg);
      totals.errors = Math.max(totals.errors, 1);
      const { processed, added, updated, deleted, errors, errorMessages } = totals;
      // The status bar only clears a job at 100%
      onProgress?.({ percent: 100, processed, message: 'Import failed' });

      await this.appendImportLog(options.customLogPath, options.targetTable, totals).catch(() => {});

      return {
        success: false,
        processed,
        added,
        updated,
        deleted,
        errors,
        errorMessages,
        elapsedMs,
        error: msg,
      };
    } finally {
      this.jobs.delete(job);
    }
  }

  private async resolveInputFilePath(
    options: ImportPreviewOptions,
    parentWindow?: BrowserWindow | null
  ): Promise<string | undefined> {
    const filePath = options.filePath?.trim();
    if (filePath) return filePath;

    const result = await dialog.showOpenDialog(parentWindow || (undefined as any), {
      title: `Select ${options.format.toUpperCase()} File to Import`,
      properties: ['openFile'],
      filters: this.getFormatFilters(options.format),
    });

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return undefined;
    }
    return result.filePaths[0];
  }

  private decodeTextBuffer(buffer: Buffer): string {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return buffer.subarray(2).toString('utf16le');
    }
    return stripUtf8Bom(buffer.toString('utf8'));
  }

  private async loadInputBuffer(
    options: ImportPreviewOptions,
    parentWindow?: BrowserWindow | null,
    maxBytes?: number
  ): Promise<{ buffer?: Buffer; cancelled?: boolean }> {
    if (options.rawContent !== undefined && options.rawContent !== null) {
      const buf = Buffer.isBuffer(options.rawContent)
        ? options.rawContent
        : Buffer.from(options.rawContent, 'utf8');
      return { buffer: buf };
    }

    const filePath = await this.resolveInputFilePath(options, parentWindow);
    if (!filePath) {
      return { cancelled: true };
    }

    if (maxBytes && maxBytes > 0) {
      const fileHandle = await fs.promises.open(filePath, 'r');
      try {
        const buf = Buffer.allocUnsafe(maxBytes);
        const { bytesRead } = await fileHandle.read(buf, 0, maxBytes, 0);
        let sliced = buf.subarray(0, bytesRead);
        if (bytesRead === maxBytes) {
          // Trim trailing partial line so preview sample rows and type inference stay clean
          const lastNewline = sliced.lastIndexOf(0x0a);
          if (lastNewline > 0) {
            sliced = sliced.subarray(0, lastNewline + 1);
          }
        }
        return { buffer: Buffer.from(sliced) };
      } finally {
        await fileHandle.close();
      }
    }

    const buffer = await fs.promises.readFile(filePath);
    return { buffer };
  }

  private getFormatFilters(format: WizardImportFormat): { name: string; extensions: string[] }[] {
    const map: Record<WizardImportFormat, { name: string; extensions: string[] }> = {
      csv: { name: 'CSV Files (*.csv)', extensions: ['csv'] },
      txt: { name: 'Text Files (*.txt)', extensions: ['txt'] },
      xlsx: { name: 'Excel Workbook (*.xlsx)', extensions: ['xlsx'] },
      xls: { name: 'Excel 97-2003 Workbook (*.xls)', extensions: ['xls'] },
      json: { name: 'JSON Files (*.json)', extensions: ['json'] },
      xml: { name: 'XML Files (*.xml)', extensions: ['xml'] },
    };
    return [
      map[format] || { name: `${format.toUpperCase()} Files`, extensions: [format] },
      { name: 'All Files (*.*)', extensions: ['*'] },
    ];
  }

  private parseDataset(buffer: Buffer, options: ImportPreviewOptions): ParsedDataset {
    if (options.format === 'json') {
      const text = buffer.toString('utf8');
      const { rows, rawGrid } = parseJsonRecords(text);
      if (rawGrid) {
        return this.frameTabularGrid(rawGrid, options);
      }
      return this.finalizeObjectRows(rows, options);
    }

    if (options.format === 'xml') {
      const text = buffer.toString('utf8');
      const rows = parseXmlRecords(
        text,
        options.xmlRowTag,
        options.xmlAttributesAsFields !== false
      );
      return this.finalizeObjectRows(rows, options);
    }

    if (options.format === 'xlsx' || options.format === 'xls') {
      const { grid, sheets, sheet } = this.readWorkbook(buffer, options);
      return { ...this.frameTabularGrid(grid, options), sheets, sheet };
    }

    let grid: any[][];
    if (options.format === 'txt' && options.fixedWidthLengths && options.fixedWidthLengths.length > 0) {
      grid = parseFixedWidthText(this.decodeTextBuffer(buffer), options.fixedWidthLengths);
    } else {
      const delimiter = options.delimiter ?? (options.format === 'txt' ? '\t' : ',');
      grid = parseDelimitedText(this.decodeTextBuffer(buffer), delimiter);
    }

    return this.frameTabularGrid(grid, options);
  }

  /** The content decides the reader: a workbook is often saved under the other Excel extension */
  private readWorkbook(buffer: Buffer, options: ImportPreviewOptions): SheetGrid {
    if (isCompoundFile(buffer)) return readBiffWorkbook(buffer, options.sheetName);
    const zip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
    if (options.format === 'xlsx' || zip) return readXlsxWorkbook(buffer, options.sheetName);
    const text = this.decodeTextBuffer(buffer);
    if (!/<(?:Workbook|Worksheet|Row)\b/i.test(text)) {
      throw new Error('This file is not an Excel workbook. Open it in Excel and save it as .xlsx.');
    }
    return readSpreadsheetMl(text, options.sheetName);
  }

  private frameTabularGrid(grid: any[][], options: ImportPreviewOptions): ParsedDataset {
    if (grid.length === 0) {
      return { sourceFields: [], inferredColumns: [], rows: [] };
    }

    const fieldNameRow = options.fieldNameRow ?? 1;
    const firstDataRow = options.firstDataRow ?? (fieldNameRow === 0 ? 1 : fieldNameRow + 1);
    const lastDataRow = options.lastDataRow;

    const maxCols = grid.reduce((max, row) => Math.max(max, row.length), 0);
    const sourceFields: string[] = [];
    const seen = new Set<string>();

    if (fieldNameRow === 0) {
      for (let c = 0; c < maxCols; c++) {
        sourceFields.push(`col_${c + 1}`);
      }
    } else {
      const headerRow = grid[fieldNameRow - 1] || [];
      const colCount = Math.max(maxCols, headerRow.length);
      for (let c = 0; c < colCount; c++) {
        let name = headerRow[c] !== undefined && headerRow[c] !== null ? String(headerRow[c]).trim() : '';
        if (!name) name = `col_${c + 1}`;
        let uniqueName = name;
        let suffix = 2;
        while (seen.has(uniqueName)) {
          uniqueName = `${name}_${suffix++}`;
        }
        seen.add(uniqueName);
        sourceFields.push(uniqueName);
      }
    }

    const startIdx = Math.max(0, firstDataRow - 1);
    const endIdx = lastDataRow !== undefined ? Math.min(grid.length, lastDataRow) : grid.length;
    const rows: Record<string, any>[] = [];

    for (let r = startIdx; r < endIdx; r++) {
      const rawRow = grid[r];
      if (!rawRow) continue;
      // Skip completely empty trailing/blank lines
      if (rawRow.length === 1 && rawRow[0] === '' && sourceFields.length > 1) continue;

      const obj: Record<string, any> = {};
      for (let c = 0; c < sourceFields.length; c++) {
        obj[sourceFields[c]] = cleanCellValue(rawRow[c], options);
      }
      rows.push(obj);
    }

    const inferredColumns = inferColumnTypes(sourceFields, rows);
    return { sourceFields, inferredColumns, rows };
  }

  private finalizeObjectRows(rawRows: Record<string, any>[], options: ImportPreviewOptions): ParsedDataset {
    const keySet = new Set<string>();
    for (const row of rawRows) {
      for (const key of Object.keys(row)) {
        keySet.add(key);
      }
    }
    const sourceFields = Array.from(keySet);

    const startIdx = options.firstDataRow && options.firstDataRow > 1 ? options.firstDataRow - 1 : 0;
    const endIdx = options.lastDataRow !== undefined ? Math.min(rawRows.length, options.lastDataRow) : rawRows.length;

    const rows: Record<string, any>[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      const raw = rawRows[i];
      const cleaned: Record<string, any> = {};
      for (const field of sourceFields) {
        cleaned[field] = cleanCellValue(raw[field], options);
      }
      rows.push(cleaned);
    }

    const inferredColumns = inferColumnTypes(sourceFields, rows);
    return { sourceFields, inferredColumns, rows };
  }

  private async createTargetTableIfNotExists(
    session: ActiveSession,
    targetTable: string,
    mappings: ImportFieldMapping[],
    inferredMap: Map<string, ImportColumnType>,
    rows: Record<string, any>[],
    job: CancellableJob
  ): Promise<Set<string>> {
    const dialect = session.profile.dialect;
    // Asked before CREATE TABLE IF NOT EXISTS, which does not say whether it created anything
    const existed =
      (dialect === 'mysql' || dialect === 'postgres') && (await this.tableExists(session, targetTable));
    const dateColumns = new Set<string>();
    const quotedTable = quoteTableName(targetTable, dialect);
    const pkCols = mappings.filter((m) => m.isPrimaryKey).map((m) => quoteIdentifier(m.targetField, dialect));

    const colDefs = mappings.map((m) => {
      const rawType = m.dataType || inferredMap.get(m.sourceField) || 'TEXT';
      const hasFraction = rows.some((row) => /:\d{2}\.\d+$/.test(String(row[m.sourceField] ?? '').trim()));
      const sqlType = mapColumnTypeForDialect(rawType, dialect, m.isPrimaryKey, hasFraction);
      if (!existed && /^(DATE|DATETIME|TIMESTAMP)\b/i.test(sqlType)) dateColumns.add(m.targetField);
      return `${quoteIdentifier(m.targetField, dialect)} ${sqlType}`;
    });

    if (pkCols.length > 0) {
      colDefs.push(`PRIMARY KEY (${pkCols.join(', ')})`);
    }

    const ddl = `CREATE TABLE IF NOT EXISTS ${quotedTable} (${colDefs.join(', ')})`;
    await job.query(session.adapter, ddl);
    return dateColumns;
  }

  /** MySQL / PostgreSQL only; an unqualified name is looked up where CREATE TABLE would put it */
  private async tableExists(session: ActiveSession, targetTable: string): Promise<boolean> {
    const dialect = session.profile.dialect;
    const res = await session.adapter.query(
      `SELECT 1 FROM information_schema.tables WHERE ${this.schemaFilter(targetTable, dialect)}`
    );
    return res.rows.length > 0;
  }

  private schemaFilter(targetTable: string, dialect: DatabaseDialect): string {
    const parts = targetTable.split('.').map((part) => part.trim());
    const table = parts.pop()!;
    const schema = parts.pop();
    const current = dialect === 'mysql' ? 'DATABASE()' : 'current_schema()';
    return `table_schema = ${schema ? formatSqlValue(schema, dialect) : current} AND table_name = ${formatSqlValue(table, dialect)}`;
  }

  /**
   * A value with `Z` or a UTC offset going into a column without a zone becomes the wall clock of
   * the server's zone, as in Data Transfer. MySQL rejects the offset and PostgreSQL drops it unread.
   * A blank going into a date/time or number column becomes NULL: strict servers reject ''.
   */
  private async offsetConverter(
    session: ActiveSession,
    targetTable: string,
    mappings: ImportFieldMapping[]
  ): Promise<ColumnConverter> {
    const dialect = session.profile.dialect;
    if (dialect !== 'mysql' && dialect !== 'postgres') return keepValue;

    // PostgreSQL: the INSERT searches the whole search_path, not only current_schema()
    let where = this.schemaFilter(targetTable, dialect);
    if (dialect === 'postgres') {
      const table = targetTable.split('.').pop()!.trim();
      const relation = formatSqlValue(quoteTableName(targetTable, dialect), dialect);
      where = `table_schema = (SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(${relation})) AND table_name = ${formatSqlValue(table, dialect)}`;
    }
    const res = await session.adapter.query(
      `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE ${where}`
    );
    // MySQL TIMESTAMP is included: its text is read in the session's zone
    const zoneless = dialect === 'mysql' ? /^(date|datetime|timestamp)$/i : /^(date|timestamp without time zone)$/i;
    const key = (name: string) => (dialect === 'mysql' ? name.toLowerCase() : name);
    const types = new Map<string, string>(
      res.rows
        .filter((row: any) => zoneless.test(String(row.type)))
        .map((row: any) => [key(String(row.name)), String(row.type).toLowerCase()])
    );
    const noBlank = new Set<string>(
      res.rows
        .filter((row: any) => NO_BLANK_TYPE_RE.test(String(row.type)))
        .map((row: any) => key(String(row.name)))
    );
    const zoned = mappings.some((m) => types.has(key(m.targetField)));
    if (!zoned && !mappings.some((m) => noBlank.has(key(m.targetField)))) return keepValue;

    const zone = zoned ? await readServerZone(session) : null;
    return (value, targetField) => {
      if (typeof value === 'string' && value.trim() === '' && noBlank.has(key(targetField))) return null;
      const type = types.get(key(targetField));
      const wall = zone && type && typeof value === 'string' ? instantTextToWall(value, zone) : null;
      if (wall === null) return value;
      return type === 'date' ? wall.slice(0, 10) : wall;
    };
  }

  private async setForeignKeyChecks(session: ActiveSession, enabled: boolean): Promise<void> {
    const dialect = session.profile.dialect;
    if (dialect === 'sqlite') {
      await session.adapter.query(`PRAGMA foreign_keys = ${enabled ? 'ON' : 'OFF'}`);
    } else if (dialect === 'mysql') {
      await session.adapter.query(`SET FOREIGN_KEY_CHECKS = ${enabled ? 1 : 0}`);
    } else if (dialect === 'postgres') {
      await session.adapter.query(`SET session_replication_role = '${enabled ? 'origin' : 'replica'}'`);
    }
  }

  /**
   * Runs `work` on a connection no other tab uses, so its transaction and settings stay with the
   * import. Returns what `work` returns.
   */
  private async onOwnConnection<T>(
    session: ActiveSession,
    options: ImportWizardOptions,
    work: (own: ActiveSession) => Promise<T>
  ): Promise<T> {
    const dialect = session.profile.dialect;
    if ((dialect === 'mysql' || dialect === 'postgres') && this.connectionManager.withDedicatedSession) {
      return this.connectionManager.withDedicatedSession(options.sessionId, options.database, work);
    }
    if (!(session.adapter instanceof SQLiteAdapter)) return work(session);
    // the import must see what the shared connection sees, so the same files are attached
    const files = (await session.adapter.query('PRAGMA database_list')).rows.filter((db: any) => db.name !== 'temp');
    // an in-memory database cannot be opened a second time
    if (files.some((db: any) => !db.file)) return work(session);

    const own = new SQLiteAdapter();
    await own.connect(session.profile);
    try {
      for (const { name, file } of files as { name: string; file: string }[]) {
        if (name === 'main') continue;
        await own.query(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS "${name.replace(/"/g, '""')}"`);
      }
      return await work({ ...session, adapter: own });
    } finally {
      await own.disconnect();
    }
  }

  /**
   * `work` calls `prepare` once, after any DDL and before its first write. That switches the FK checks
   * off if asked and, for Replace all rows, opens the transaction and clears the table; it resolves to
   * whether each write needs a savepoint. Returns true if the FK checks could not be switched back on.
   */
  private async runSqlImport(
    session: ActiveSession,
    options: ImportWizardOptions,
    totals: ImportTotals,
    job: CancellableJob,
    work: (prepare: () => Promise<boolean>) => Promise<void>
  ): Promise<boolean> {
    const dialect = session.profile.dialect;
    let checksOff = false;
    let inTransaction = false;
    let cannotRollBack = false;
    let restoreFailed = false;

    const prepare = async () => {
      if (options.disableForeignKeyChecks) {
        // without the permission to switch them off, the import runs with the checks on
        checksOff = await this.setForeignKeyChecks(session, false).then(
          () => true,
          () => false
        );
      }
      if (options.mode !== 'copy') return false;

      const quotedTable = quoteTableName(options.targetTable, dialect);
      if (dialect === 'mysql') {
        totals.notes!.push('Replace all rows uses DELETE on MySQL: AUTO_INCREMENT is not reset and DELETE triggers fire.');
        const engine = await this.checkMySqlReplace(session, options.targetTable, checksOff);
        if (engine && engine.toLowerCase() !== 'innodb') {
          cannotRollBack = true;
          const warning = `Warning: ${options.targetTable} is a ${engine} table: Replace all rows cannot be rolled back.`;
          totals.errorMessages.push(warning);
          totals.notes!.push(warning);
        }
      }
      await session.adapter.query('BEGIN');
      inTransaction = true;
      // MySQL commits a TRUNCATE at once
      if (dialect === 'postgres') {
        await job.query(session.adapter, `TRUNCATE TABLE ${quotedTable}`);
      } else {
        const res = await job.query(session.adapter, `DELETE FROM ${quotedTable}`);
        totals.deleted += res.affectedRows ?? 0;
      }
      return Boolean(options.continueOnError);
    };

    const rollBack = async () => {
      inTransaction = false;
      // a lost connection has rolled back already
      await session.adapter.query('ROLLBACK').catch(() => {});
      if (cannotRollBack) return;
      totals.added = totals.updated = totals.deleted = 0;
      totals.errorMessages.push('Replace all rows was rolled back: the table keeps its original rows.');
    };

    try {
      await work(prepare);
      if (inTransaction) {
        // the last point a cancel can still undo everything
        job.check();
        if (totals.errors > 0 && totals.errors >= totals.processed) {
          await rollBack();
        } else {
          await session.adapter.query('COMMIT');
          inTransaction = false;
        }
      }
    } catch (err) {
      if (inTransaction) await rollBack();
      throw err;
    } finally {
      if (checksOff) {
        try {
          await this.setForeignKeyChecks(session, true);
        } catch (err: any) {
          restoreFailed = true;
          totals.errorMessages.push(`Foreign key checks could not be switched back on: ${err.message}`);
        }
      }
    }
    return restoreFailed;
  }

  /**
   * DELETE, unlike the TRUNCATE it replaces, would cascade into child tables, so those are refused.
   * Returns the table's storage engine.
   */
  private async checkMySqlReplace(session: ActiveSession, targetTable: string, checksOff: boolean): Promise<string> {
    const filter = this.schemaFilter(targetTable, 'mysql');
    if (!checksOff) {
      const children = await session.adapter.query(
        `SELECT table_name AS name FROM information_schema.referential_constraints
         WHERE delete_rule IN ('CASCADE', 'SET NULL')
           AND ${filter.replace('table_schema', 'unique_constraint_schema').replace('table_name', 'referenced_table_name')}
           AND NOT (constraint_schema = unique_constraint_schema AND table_name = referenced_table_name)`
      );
      if (children.rows.length > 0) {
        const names = children.rows.map((r: any) => r.name).join(', ');
        throw new Error(
          `Replace all rows was refused: ${names} references ${targetTable} with ON DELETE CASCADE / SET NULL, so deleting the old rows would also delete or clear rows there. Turn off foreign key checks in the wizard to replace the rows and leave ${names} as it is.`
        );
      }
    }
    const res = await session.adapter.query(`SELECT engine AS engine FROM information_schema.tables WHERE ${filter}`);
    return String((res.rows[0] as any)?.engine ?? '');
  }

  private async executeStreamingCsvImport(
    session: ActiveSession,
    filePath: string,
    options: ImportWizardOptions,
    mappings: ImportFieldMapping[],
    pkMappings: ImportFieldMapping[],
    totals: ImportTotals,
    job: CancellableJob,
    onProgress?: (progress: { percent: number; processed: number; total?: number; message?: string }) => void
  ): Promise<boolean> {
    const dialect = session.profile.dialect;
    const delimiter = options.delimiter ?? ',';
    const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
    const fieldNameRow = options.fieldNameRow ?? 1;
    const firstDataRow = options.firstDataRow ?? (fieldNameRow === 0 ? 1 : fieldNameRow + 1);
    const lastDataRow = options.lastDataRow;

    let sourceFields: string[] = [];
    let rowNumber = 0;
    let tablePrepared = false;
    let blankAsNull = new Set<string>();
    let convert = keepValue;
    let savepoints = false;
    let prepare: () => Promise<boolean>;
    let batch: Record<string, any>[] = [];

    const flushBatch = async (rowsToFlush: Record<string, any>[]) => {
      if (rowsToFlush.length === 0) return;
      await job.checkpoint();

      if (!tablePrepared) {
        tablePrepared = true;
        if (dialect !== 'mongodb') {
          if (options.createTargetTable) {
            const inferred = inferColumnTypes(sourceFields, rowsToFlush);
            const inferredMap = new Map(inferred.map((c) => [c.name, c.type]));
            blankAsNull = await this.createTargetTableIfNotExists(session, options.targetTable, mappings, inferredMap, rowsToFlush, job);
          }
          convert = await this.offsetConverter(session, options.targetTable, mappings);
          savepoints = await prepare();
        } else if (options.mode === 'copy') {
          const delRes = await session.adapter.query(
            JSON.stringify({ delete: options.targetTable, deletes: [{ q: {}, limit: 0 }] })
          );
          totals.deleted += (delRes.rows?.[0] as any)?.n ?? 0;
        }
      }

      // Avoid re-running 'copy' table clear on subsequent batches
      const batchOptions: ImportWizardOptions =
        options.mode === 'copy' ? { ...options, mode: 'append' } : options;

      if (dialect === 'mongodb') {
        await this.executeMongoImport(session, batchOptions, rowsToFlush, mappings, pkMappings, totals, job);
      } else {
        await this.executeSqlImport(session, batchOptions, rowsToFlush, mappings, pkMappings, blankAsNull, convert, totals, savepoints, job);
      }
    };

    const handleParsedRow = async (rawRow: string[]) => {
      rowNumber++;
      if (lastDataRow !== undefined && rowNumber > lastDataRow) {
        return;
      }

      if (fieldNameRow > 0 && rowNumber === fieldNameRow) {
        const seen = new Set<string>();
        sourceFields = [];
        for (let c = 0; c < rawRow.length; c++) {
          let name = rawRow[c] !== undefined && rawRow[c] !== null ? String(rawRow[c]).trim() : '';
          if (!name) name = `col_${c + 1}`;
          let uniqueName = name;
          let suffix = 2;
          while (seen.has(uniqueName)) {
            uniqueName = `${name}_${suffix++}`;
          }
          seen.add(uniqueName);
          sourceFields.push(uniqueName);
        }
        return;
      }

      if (rowNumber < firstDataRow) {
        return;
      }

      if (fieldNameRow === 0 && sourceFields.length === 0) {
        for (let c = 0; c < rawRow.length; c++) {
          sourceFields.push(`col_${c + 1}`);
        }
      }

      if (rawRow.length === 1 && rawRow[0] === '' && sourceFields.length > 1) {
        return;
      }

      const obj: Record<string, any> = {};
      for (let c = 0; c < sourceFields.length; c++) {
        obj[sourceFields[c]] = cleanCellValue(rawRow[c], options);
      }
      batch.push(obj);

      if (batch.length >= batchSize) {
        const toFlush = batch;
        batch = [];
        await flushBatch(toFlush);
      }
    };

    const readFile = async () => {
      let inQuotes = false;
      let pendingQuoteInQuoted = false;
      let pendingCr = false;
      let currentField = '';
      let currentRow: string[] = [];
      let isFirstChunk = true;

      // stat before opening the stream: awaiting with an unobserved stream would leave its 'error' unhandled
      const totalBytes = onProgress ? (await fs.promises.stat(filePath)).size : 0;
      let lastProgressAt = 0;

      const stream = fs.createReadStream(filePath, {
        encoding: 'utf8',
        highWaterMark: STREAM_HIGH_WATER_MARK,
      });

      for await (const rawChunk of stream) {
        await job.checkpoint();
        const now = Date.now();
        if (onProgress && totalBytes > 0 && now - lastProgressAt >= 100) {
          lastProgressAt = now;
          onProgress({
            percent: Math.min(99, Math.round((stream.bytesRead / totalBytes) * 100)),
            processed: totals.processed,
            message: `Imported ${totals.processed.toLocaleString()} row(s)...`,
          });
        }

        let chunk = rawChunk as string;
        if (isFirstChunk) {
          isFirstChunk = false;
          chunk = stripUtf8Bom(chunk);
        }

        for (let i = 0; i < chunk.length; i++) {
          const ch = chunk[i];

          if (pendingCr) {
            pendingCr = false;
            if (ch === '\n') {
              continue;
            }
          }

          if (pendingQuoteInQuoted) {
            pendingQuoteInQuoted = false;
            if (ch === '"') {
              currentField += '"';
              continue;
            }
            inQuotes = false;
          }

          if (inQuotes) {
            if (ch === '"') {
              if (i + 1 < chunk.length) {
                if (chunk[i + 1] === '"') {
                  currentField += '"';
                  i++;
                } else {
                  inQuotes = false;
                }
              } else {
                pendingQuoteInQuoted = true;
              }
            } else {
              currentField += ch;
            }
            continue;
          }

          if (ch === '"' && currentField.length === 0) {
            inQuotes = true;
            continue;
          }

          if (delimiter.length === 1 && ch === delimiter) {
            currentRow.push(currentField);
            currentField = '';
            continue;
          } else if (delimiter.length > 1 && chunk.startsWith(delimiter, i)) {
            currentRow.push(currentField);
            currentField = '';
            i += delimiter.length - 1;
            continue;
          }

          if (ch === '\r') {
            pendingCr = true;
            currentRow.push(currentField);
            const completed = currentRow;
            currentRow = [];
            currentField = '';
            await handleParsedRow(completed);
            continue;
          }

          if (ch === '\n') {
            currentRow.push(currentField);
            const completed = currentRow;
            currentRow = [];
            currentField = '';
            await handleParsedRow(completed);
            continue;
          }

          currentField += ch;
        }
      }

      if (currentField.length > 0 || currentRow.length > 0) {
        currentRow.push(currentField);
        await handleParsedRow(currentRow);
      }

      if (batch.length > 0) {
        const toFlush = batch;
        batch = [];
        await flushBatch(toFlush);
      }
    };

    if (dialect === 'mongodb') {
      await readFile();
      return false;
    }
    return this.runSqlImport(session, options, totals, job, (start) => {
      prepare = start;
      return readFile();
    });
  }

  private async executeSqlImport(
    session: ActiveSession,
    options: ImportWizardOptions,
    rows: Record<string, any>[],
    mappings: ImportFieldMapping[],
    pkMappings: ImportFieldMapping[],
    blankAsNull: Set<string>,
    convert: ColumnConverter,
    totals: ImportTotals,
    savepoints: boolean,
    job: CancellableJob
  ): Promise<void> {
    const dialect = session.profile.dialect;
    const quotedTable = quoteTableName(options.targetTable, dialect);
    const targetCols = mappings.map((m) => quoteIdentifier(m.targetField, dialect));
    const nonPkMappings = mappings.filter((m) => !m.isPrimaryKey);

    // A statement that fails inside the transaction must not take the others with it
    let transactionLost = false;
    const insert = async (sql: string) => {
      if (!savepoints) return job.query(session.adapter, sql);
      await session.adapter.query('SAVEPOINT unwalldb_row');
      try {
        await job.query(session.adapter, sql);
      } catch (err) {
        await session.adapter.query('ROLLBACK TO SAVEPOINT unwalldb_row').catch(() => {
          // e.g. a MySQL deadlock: later rows would be committed one by one
          transactionLost = true;
        });
        throw err;
      }
      await session.adapter.query('RELEASE SAVEPOINT unwalldb_row');
    };

    // A blank cell in a date/time column this import created is NULL; `convert` does the same for existing columns
    const valueFor = (row: Record<string, any>, m: ImportFieldMapping) => {
      const val = coerceValueForColumn(convert(row[m.sourceField], m.targetField), m.dataType);
      return blankAsNull.has(m.targetField) && typeof val === 'string' && val.trim() === '' ? null : val;
    };

    const extractRowValues = (row: Record<string, any>, list: ImportFieldMapping[]) =>
      list.map((m) => formatSqlValue(valueFor(row, m), dialect));

    const buildWhereClause = (row: Record<string, any>) =>
      pkMappings
        .map((pk) => {
          const val = valueFor(row, pk);
          const col = quoteIdentifier(pk.targetField, dialect);
          if (val === null || val === undefined) {
            return `${col} IS NULL`;
          }
          return `${col} = ${formatSqlValue(val, dialect)}`;
        })
        .join(' AND ');

    // Batch extended insert for 'append' or 'copy' when enabled
    if ((options.mode === 'append' || options.mode === 'copy') && options.useExtendedInsert) {
      const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
      for (let i = 0; i < rows.length; i += batchSize) {
        await job.checkpoint();
        const chunk = rows.slice(i, i + batchSize);
        const valueTuples = chunk.map((row) => `(${extractRowValues(row, mappings).join(', ')})`);
        const sql = `INSERT INTO ${quotedTable} (${targetCols.join(', ')}) VALUES ${valueTuples.join(', ')}`;

        try {
          await insert(sql);
          totals.processed += chunk.length;
          totals.added += chunk.length;
        } catch (batchErr: any) {
          if (job.cancelled || !options.continueOnError || transactionLost) {
            throw batchErr;
          }
          // Fallback to row-by-row to isolate failing rows
          for (const row of chunk) {
            await job.checkpoint();
            totals.processed++;
            try {
              const singleSql = `INSERT INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${extractRowValues(row, mappings).join(', ')})`;
              await insert(singleSql);
              totals.added++;
            } catch (rowErr: any) {
              if (job.cancelled) {
                totals.processed--;
                throw rowErr;
              }
              totals.errors++;
              totals.errorMessages.push(`Row ${totals.processed}: ${rowErr.message || 'Insert failed'}`);
              if (transactionLost) throw rowErr;
            }
          }
        }
      }

      return;
    }

    // Row-by-row execution for all modes
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      await job.checkpoint();
      totals.processed++;

      try {
        if (options.mode === 'append' || options.mode === 'copy') {
          const vals = extractRowValues(row, mappings);
          const sql = `INSERT INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${vals.join(', ')})`;
          await insert(sql);
          totals.added++;
        } else if (options.mode === 'update') {
          if (nonPkMappings.length === 0) continue;
          const setClause = nonPkMappings
            .map((m) => `${quoteIdentifier(m.targetField, dialect)} = ${formatSqlValue(valueFor(row, m), dialect)}`)
            .join(', ');
          const sql = `UPDATE ${quotedTable} SET ${setClause} WHERE ${buildWhereClause(row)}`;
          const res = await job.query(session.adapter, sql);
          if ((res.affectedRows ?? 0) > 0) {
            totals.updated += res.affectedRows ?? 1;
          }
        } else if (options.mode === 'append_update') {
          const where = buildWhereClause(row);
          const existsRes = await job.query(session.adapter, `SELECT 1 FROM ${quotedTable} WHERE ${where} LIMIT 1`);
          if (existsRes.rows && existsRes.rows.length > 0) {
            if (nonPkMappings.length > 0) {
              const setClause = nonPkMappings
                .map((m) => `${quoteIdentifier(m.targetField, dialect)} = ${formatSqlValue(valueFor(row, m), dialect)}`)
                .join(', ');
              const updateSql = `UPDATE ${quotedTable} SET ${setClause} WHERE ${where}`;
              await job.query(session.adapter, updateSql);
              totals.updated++;
            }
          } else {
            const vals = extractRowValues(row, mappings);
            const insertSql = `INSERT INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${vals.join(', ')})`;
            await job.query(session.adapter, insertSql);
            totals.added++;
          }
        } else if (options.mode === 'append_no_update') {
          const vals = extractRowValues(row, mappings);
          let sql: string;
          if (dialect === 'sqlite') {
            sql = `INSERT OR IGNORE INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${vals.join(', ')})`;
          } else if (dialect === 'mysql') {
            sql = `INSERT IGNORE INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${vals.join(', ')})`;
          } else {
            const pkCols = pkMappings.map((pk) => quoteIdentifier(pk.targetField, dialect)).join(', ');
            sql = `INSERT INTO ${quotedTable} (${targetCols.join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT (${pkCols}) DO NOTHING`;
          }
          const res = await job.query(session.adapter, sql);
          if ((res.affectedRows ?? 0) > 0) {
            totals.added += res.affectedRows ?? 1;
          }
        } else if (options.mode === 'delete') {
          const sql = `DELETE FROM ${quotedTable} WHERE ${buildWhereClause(row)}`;
          const res = await job.query(session.adapter, sql);
          if ((res.affectedRows ?? 0) > 0) {
            totals.deleted += res.affectedRows ?? 1;
          }
        }
      } catch (rowErr: any) {
        if (job.cancelled) {
          totals.processed--;
          throw rowErr;
        }
        totals.errors++;
        totals.errorMessages.push(`Row ${totals.processed}: ${rowErr.message || 'Execution error'}`);
        if (!options.continueOnError || transactionLost) {
          throw rowErr;
        }
      }
    }
  }

  private async executeMongoImport(
    session: ActiveSession,
    options: ImportWizardOptions,
    rows: Record<string, any>[],
    mappings: ImportFieldMapping[],
    pkMappings: ImportFieldMapping[],
    totals: ImportTotals,
    job: CancellableJob
  ): Promise<void> {
    const collection = options.targetTable;

    // A collection keeps what it is sent: true/false in a file must not land as text in a boolean field
    const toValue = (val: any, dataType?: string) =>
      dataType === 'BOOLEAN' && /^\s*(true|false)\s*$/i.test(String(val))
        ? String(val).trim().toLowerCase() === 'true'
        : coerceValueForColumn(val, dataType);

    const buildDoc = (row: Record<string, any>) => {
      const doc: Record<string, any> = {};
      for (const m of mappings) {
        doc[m.targetField] = toValue(row[m.sourceField], m.dataType);
      }
      return doc;
    };

    const buildFilter = (row: Record<string, any>) => {
      const filter: Record<string, any> = {};
      for (const pk of pkMappings) {
        filter[pk.targetField] = toValue(row[pk.sourceField], pk.dataType);
      }
      return filter;
    };

    // A file gives _id as text, which matches no ObjectId: Append/Update would add every row a second time
    if (options.mode !== 'append' && options.mode !== 'copy' && pkMappings.some((m) => m.targetField === '_id')) {
      const res = await session.adapter.query(
        JSON.stringify({ find: collection, filter: { _id: { $type: 'objectId' } }, limit: 1 })
      );
      if ((res.rows?.[0] as any)?.cursor?.firstBatch?.length) {
        throw new Error('This collection has ObjectId _id values, which a file cannot match yet. Choose another Key field.');
      }
    }

    if (options.mode === 'copy') {
      const delRes = await session.adapter.query(
        JSON.stringify({ delete: collection, deletes: [{ q: {}, limit: 0 }] })
      );
      totals.deleted += (delRes.rows?.[0] as any)?.n ?? 0;
    }

    for (const row of rows) {
      await job.checkpoint();
      totals.processed++;
      try {
        if (options.mode === 'append' || options.mode === 'copy') {
          await session.adapter.query(JSON.stringify({ insert: collection, documents: [buildDoc(row)] }));
          totals.added++;
        } else if (options.mode === 'update') {
          const res = await session.adapter.query(
            JSON.stringify({
              update: collection,
              updates: [{ q: buildFilter(row), u: { $set: buildDoc(row) }, upsert: false }],
            })
          );
          if (((res.rows?.[0] as any)?.nModified ?? (res.rows?.[0] as any)?.n ?? 0) > 0) {
            totals.updated++;
          }
        } else if (options.mode === 'append_update') {
          const res = await session.adapter.query(
            JSON.stringify({
              update: collection,
              updates: [{ q: buildFilter(row), u: { $set: buildDoc(row) }, upsert: true }],
            })
          );
          if ((res.rows?.[0] as any)?.upserted) {
            totals.added++;
          } else {
            totals.updated++;
          }
        } else if (options.mode === 'append_no_update') {
          const findRes = await session.adapter.query(
            JSON.stringify({ find: collection, filter: buildFilter(row), limit: 1 })
          );
          const batch = (findRes.rows?.[0] as any)?.cursor?.firstBatch ?? [];
          if (batch.length === 0) {
            await session.adapter.query(JSON.stringify({ insert: collection, documents: [buildDoc(row)] }));
            totals.added++;
          }
        } else if (options.mode === 'delete') {
          const res = await session.adapter.query(
            JSON.stringify({ delete: collection, deletes: [{ q: buildFilter(row), limit: 0 }] })
          );
          totals.deleted += (res.rows?.[0] as any)?.n ?? 0;
        }
      } catch (err: any) {
        totals.errors++;
        totals.errorMessages.push(`Row ${totals.processed}: ${err.message || 'MongoDB import error'}`);
        if (!options.continueOnError) {
          throw err;
        }
      }
    }
  }

  private async appendImportLog(
    customLogPath: string | undefined,
    targetTable: string,
    stats: Omit<ImportTotals, 'errorMessages'>
  ): Promise<void> {
    const logPath = customLogPath?.trim()
      ? path.resolve(customLogPath)
      : path.join((this.historyLogger || HistoryLogger.getInstance()).getLogDirectory(), 'import.log');

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    const line = `[${ts}] [INFO] Import [${targetTable}] finished: Processed:${stats.processed}, Added:${stats.added}, Updated:${stats.updated}, Deleted:${stats.deleted}, Errors:${stats.errors}\n${(stats.notes ?? []).map((note) => `[${ts}] [INFO] ${note}\n`).join('')}`;

    await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
    rotateLog(logPath);
    await fs.promises.appendFile(logPath, line, 'utf8');
  }
}
