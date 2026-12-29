import { quoteIdentifier } from '../../../shared/sql/object-name';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { types } from 'node:util';
import { dialog, BrowserWindow } from 'electron';
import type { ExportFormat, ExportPayload, ExportResult } from '../../../shared/types/query';

export const UTF8_BOM = '\uFEFF';

let crc32Table: Uint32Array | null = null;

/**
 * Computes standard 32-bit CRC (CRC-32 / ISO 3309)
 */
export function computeCrc32(buf: Buffer): number {
  if (typeof (zlib as any).crc32 === 'function') {
    return (zlib as any).crc32(buf) >>> 0;
  }
  if (!crc32Table) {
    crc32Table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crc32Table[i] = c >>> 0;
    }
  }
  let crc = 0 ^ (-1);
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ crc32Table[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ (-1)) >>> 0;
}

/**
 * Resolves column names from payload.columns or unions all row keys
 */
export function resolveColumns(payload: ExportPayload): string[] {
  if (payload.columns && payload.columns.length > 0) {
    return [...payload.columns];
  }
  if (!payload.rows || payload.rows.length === 0) {
    return [];
  }
  const colSet = new Set<string>();
  for (const row of payload.rows) {
    if (row && typeof row === 'object') {
      for (const key of Object.keys(row)) {
        colSet.add(key);
      }
    }
  }
  return Array.from(colSet);
}

/**
 * Lowercase hex for Buffer / Uint8Array values (node:sqlite returns BLOBs as the latter), else null
 */
export function binaryToHex(val: unknown): string | null {
  return types.isUint8Array(val)
    ? Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('hex')
    : null;
}

/**
 * Escapes a single CSV cell according to RFC 4180
 */
export function escapeCsvField(val: any): string {
  if (val === null || val === undefined) {
    return '';
  }
  let str: string;
  if (typeof val === 'string') {
    str = val;
  } else if (typeof val === 'bigint' || typeof val === 'number' || typeof val === 'boolean') {
    str = val.toString();
  } else if (val instanceof Date) {
    str = isNaN(val.getTime()) ? '' : val.toISOString();
  } else if (types.isUint8Array(val)) {
    str = binaryToHex(val)!;
  } else if (typeof val === 'object') {
    try {
      str = JSON.stringify(val, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      str = String(val);
    }
  } else {
    str = String(val);
  }

  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Safe JSON replacer converting BigInt to string and handling Dates/Buffers
 */
export function jsonSafeReplacer(_key: string, value: any): any {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Number.isNaN(value)) {
      return null;
    }
  }
  if (types.isUint8Array(value)) {
    return binaryToHex(value);
  }
  if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
    return Buffer.from(value.data).toString('hex');
  }
  return value;
}

export { quoteIdentifier };

/**
 * Quotes schema-qualified or plain SQL table names
 */
export function quoteTableName(tableName: string, dialect?: string): string {
  return tableName
    .split('.')
    .map((part) => quoteIdentifier(part.trim(), dialect))
    .join('.');
}

/**
 * Escapes SQL string literals
 */
export function escapeSqlString(str: string, dialect?: string): string {
  if (dialect === 'mysql') {
    const escaped = str
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "''")
      .replace(/\0/g, '\\0')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
    return `'${escaped}'`;
  }
  return `'${str.replace(/'/g, "''")}'`;
}

/** Column types whose text values carry a UTC offset (PostgreSQL) */
export function isZonedType(type: string | undefined): boolean {
  return /WITH TIME ZONE|TIMESTAMPTZ|TIMETZ/i.test(type ?? '');
}

/**
 * Removes the offset from a `timestamptz`/`timetz` value for targets that reject it. Both ends use
 * this machine's time zone, so the remaining wall-clock text means the same instant.
 */
export function stripTimeZone(value: any): any {
  if (typeof value !== 'string') return value;
  return value.replace(/^((?:\d{4,}-\d\d-\d\d )?\d\d:\d\d:\d\d(?:\.\d+)?)[+-]\d\d(?::\d\d){0,2}$/, '$1');
}

/** A server's default time zone: an IANA name where known (follows DST), else its current offset */
export interface ServerZone {
  name?: string;
  offsetMinutes: number;
}

/** Reads the zone from a normal connection, i.e. the one the server's users see values in */
export async function readServerZone(session: { adapter: any; profile: { dialect: string } }): Promise<ServerZone> {
  const mysql = session.profile.dialect === 'mysql';
  const res = await session.adapter.query(
    mysql
      ? 'SELECT @@session.time_zone AS tz, TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS off'
      : "SELECT current_setting('TimeZone') AS tz, (EXTRACT(TIMEZONE FROM now()) / 60)::int AS off"
  );
  const row = res.rows?.[0] ?? {};
  let name: string | undefined;
  // "SYSTEM", "+07:00" and POSIX strings are not zone names: those use the offset
  if (/^[A-Za-z]+(\/[A-Za-z0-9_+-]+)*$/.test(row.tz ?? '') && row.tz !== 'SYSTEM') {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: row.tz });
      name = row.tz;
    } catch {
      name = undefined;
    }
  }
  const offsetMinutes = Number(row.off ?? 0);
  if (!name && mysql && row.tz === 'SYSTEM') {
    name = await systemZoneName(session).catch(() => undefined);
  }
  return { name, offsetMinutes };
}

/**
 * MySQL's SYSTEM zone follows the server machine's rules (DST included) but has no IANA name to
 * ask for. Reads the server's offset at noon UTC of every day of this year and returns a zone with
 * the same offsets; undefined when the offset never changes (one offset is then exact) or nothing matches.
 */
async function systemZoneName(session: { adapter: any }): Promise<string | undefined> {
  const start = Date.UTC(new Date().getUTCFullYear(), 0, 1, 12) / 1000;
  const res = await session.adapter.query(
    `WITH RECURSIVE d(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM d WHERE n < 365)
     SELECT n, TIMESTAMPDIFF(MINUTE, '1970-01-01 00:00:00' + INTERVAL (${start} + n * 86400) SECOND,
       FROM_UNIXTIME(${start} + n * 86400)) AS off FROM d ORDER BY n`
  );
  const probes: Array<[number, number]> = (res.rows ?? []).map((r: any) => [
    (start + Number(r.n) * 86400) * 1000,
    Number(r.off),
  ]);
  if (probes.length === 0 || probes.every(([, off]) => off === probes[0][1])) return undefined;
  const candidates: string[] = (Intl as any).supportedValuesOf?.('timeZone') ?? [];
  return candidates.find((tz) => probes.every(([at, off]) => offsetAt({ name: tz, offsetMinutes: 0 }, at) === off));
}

// Building a formatter costs far more than using one, and this runs for every converted value
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** UTC offset of the zone at a given instant */
function offsetAt(zone: ServerZone, instant: number): number {
  if (!zone.name) return zone.offsetMinutes;
  const parts = Object.fromEntries(
    formatterFor(zone.name)
      .formatToParts(instant)
      .map((p) => [p.type, Number(p.value)])
  );
  // Not Date.UTC, which reads years 0-99 as 1900-1999
  const wall = new Date(0);
  wall.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  wall.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return Math.round((wall.getTime() - instant) / 60_000);
}

/** Moves date/time text between UTC and the zone's wall clock; the fraction is kept as written */
function shiftZone(value: string, zone: ServerZone, direction: 'toWall' | 'toUtc'): string {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(\.\d+)?(?:\+00(?::00)?)?$/.exec(value);
  if (!m || m[1] === '0000' || m[2] === '00' || m[3] === '00') return value;
  const time = new Date(0);
  time.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  time.setUTCHours(Number(m[4]), Number(m[5]), Number(m[6]), 0);
  const at = time.getTime();
  const shifted =
    direction === 'toWall'
      ? at + offsetAt(zone, at) * 60_000
      : at - offsetAt(zone, at - offsetAt(zone, at) * 60_000) * 60_000;
  return new Date(shifted).toISOString().slice(0, 19).replace('T', ' ') + (m[7] ?? '');
}

const INSTANT_TEXT = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(\.\d+)?)?(Z|[+-]\d\d(?::?\d\d(?::\d\d)?)?)$/i;

/**
 * ISO date-time text with `Z` or a UTC offset as the zone's wall clock, `YYYY-MM-DD HH:MM:SS[.f]`
 * with the fraction as written; null when the text is not such a value.
 */
export function instantTextToWall(value: string, zone: ServerZone): string | null {
  const m = INSTANT_TEXT.exec(value);
  if (!m) return null;
  const [, year, month, day, hour, minute, second = '00', fraction = '', offset] = m;
  const written = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const local = Date.parse(`${written}Z`);
  // Date.parse rolls 30 February over into March, so the parts have to survive the round trip
  if (year === '0000' || Number.isNaN(local) || new Date(local).toISOString().slice(0, 19) !== written) return null;

  const digits = offset.slice(1).replace(/:/g, '');
  const [h, min, sec] = [0, 2, 4].map((i) => Number(digits.slice(i, i + 2)));
  if (h > 15 || min > 59 || sec > 59) return null;
  const sign = offset.startsWith('-') ? -1 : 1;

  const utc = new Date(local - sign * (h * 3600 + min * 60 + sec) * 1000).toISOString();
  const wall = shiftZone(utc.slice(0, 19).replace('T', ' ') + fraction, zone, 'toWall');
  // Years outside 0001-9999 cannot be written this way
  return /^(?!0000)\d{4}-\d\d-\d\d \d\d:/.test(wall) ? wall : null;
}

/** Column types holding an instant (shown in the session's time zone), and plain wall-clock ones */
function timeKind(type: string, dialect: string): 'instant' | 'wall' | null {
  if (dialect === 'mysql') return /^TIMESTAMP/i.test(type) ? 'instant' : /^DATETIME/i.test(type) ? 'wall' : null;
  if (dialect === 'postgres') {
    if (!/^TIMESTAMP/i.test(type)) return null;
    return isZonedType(type) ? 'instant' : 'wall';
  }
  return null;
}

/**
 * Converts a source value of a date/time column into what the target column should receive. Values
 * moving between servers were read in UTC. An instant going into a wall-clock column becomes the
 * wall clock of the target server's zone (and back), so the target's users see the same time.
 * `timestamptz` loses its offset outside PostgreSQL, and MySQL zero dates become NULL there.
 */
export function toTargetTemporal(
  value: any,
  source: { type?: string; dialect: string },
  target: { type?: string; dialect: string; zone?: ServerZone }
): any {
  const sourceType = source.type ?? '';
  const targetKind = timeKind(target.type ?? '', target.dialect);
  // MongoDB dates are instants whatever the inferred column type says
  if (value instanceof Date && source.dialect === 'mongodb') {
    const toDate = /^DATE$/i.test((target.type ?? '').trim());
    if (!target.zone || (targetKind !== 'wall' && !toDate) || Number.isNaN(value.getTime())) return value;
    const wall = shiftZone(value.toISOString().replace('T', ' ').replace(/(\.000)?Z$/, ''), target.zone, 'toWall');
    return toDate ? wall.slice(0, 10) : wall;
  }
  if (typeof value !== 'string' || !/^(DATE|TIME)/i.test(sourceType)) return value;
  if (target.dialect === 'postgres' && /^\d{4}-(00-\d\d|\d\d-00)/.test(value)) return null;

  const sourceKind = timeKind(sourceType, source.dialect);
  // An instant into a DATE column takes the date of the target server's wall clock, not of UTC
  if (target.zone && sourceKind === 'instant' && /^DATE$/i.test((target.type ?? '').trim())) {
    const wall = shiftZone(value, target.zone, 'toWall');
    return /^\d{4}-\d\d-\d\d \d/.test(wall) ? wall.slice(0, 10) : wall;
  }
  let result = value;
  if (target.zone && sourceKind && targetKind && sourceKind !== targetKind) {
    result = shiftZone(value, target.zone, targetKind === 'wall' ? 'toWall' : 'toUtc');
  }
  return target.dialect !== 'postgres' && isZonedType(sourceType) ? stripTimeZone(result) : result;
}

/**
 * Formats values into SQL literal tokens
 */
export function formatSqlValue(val: any, dialect?: string): string {
  if (val === null || val === undefined) {
    return 'NULL';
  }
  if (typeof val === 'boolean') {
    if (dialect === 'postgres') {
      return val ? 'TRUE' : 'FALSE';
    }
    if (dialect === 'sqlite' || dialect === 'mysql') {
      return val ? '1' : '0';
    }
    return val ? 'TRUE' : 'FALSE';
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val.toString() : 'NULL';
  }
  if (typeof val === 'bigint') {
    return val.toString();
  }
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return 'NULL';
    // Only MongoDB still yields Date objects. It is an instant: written as UTC, like the sessions
    // transfer and sync write it through (MySQL/PostgreSQL date/time values arrive as text)
    if (dialect === 'mysql' || dialect === 'postgres') {
      const utc = val.toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '');
      return `'${utc}${dialect === 'postgres' ? '+00' : ''}'`;
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    const yyyy = val.getUTCFullYear();
    const mm = pad(val.getUTCMonth() + 1);
    const dd = pad(val.getUTCDate());
    const hh = pad(val.getUTCHours());
    const mi = pad(val.getUTCMinutes());
    const ss = pad(val.getUTCSeconds());
    return `'${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}'`;
  }
  const hex = binaryToHex(val);
  if (hex !== null) {
    if (dialect === 'postgres') {
      return `'\\x${hex}'`;
    }
    return `X'${hex}'`;
  }
  if (typeof val === 'object') {
    const jsonStr = JSON.stringify(val, jsonSafeReplacer);
    return escapeSqlString(jsonStr, dialect);
  }
  return escapeSqlString(String(val), dialect);
}

/**
 * Escapes XML 1.0 control characters and XML entities
 */
export function escapeXml(unsafe: any): string {
  if (unsafe === null || unsafe === undefined) return '';
  const str = typeof unsafe !== 'string' ? String(unsafe) : unsafe;
  return str
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Bijective Base-26 conversion for Excel column indices (0 -> A, 25 -> Z, 26 -> AA)
 */
export function getColumnLetter(colIndex: number): string {
  let temp = colIndex;
  let letter = '';
  while (temp >= 0) {
    letter = String.fromCharCode((temp % 26) + 65) + letter;
    temp = Math.floor(temp / 26) - 1;
  }
  return letter;
}

/**
 * Sanitizes worksheet name to comply with Excel 31-char limit and illegal character restrictions
 */
export function sanitizeSheetName(name?: string): string {
  if (!name) return 'Sheet1';
  let clean = name.replace(/[\\/*?:[\]]/g, '_').trim();
  if (clean.length === 0) clean = 'Sheet1';
  return clean.slice(0, 31);
}

/**
 * Minimalist Zero-Dependency PKZip Archive Generator using node:zlib
 */
export function createZipArchive(files: { name: string; data: string | Buffer }[]): Buffer {
  const localHeaders: Buffer[] = [];
  const centralHeaders: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  for (const file of files) {
    const normalizedName = file.name.replace(/\\/g, '/');
    const nameBuf = Buffer.from(normalizedName, 'utf8');
    const dataBuf = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const uncompressedSize = dataBuf.length;
    const crc = computeCrc32(dataBuf);
    const compressed = zlib.deflateRawSync(dataBuf, { level: 9 });
    const compressedSize = compressed.length;

    // 1. Local File Header (30 bytes + filename)
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0); // signature
    lh.writeUInt16LE(20, 4); // version needed (2.0)
    lh.writeUInt16LE(0x0800, 6); // flags (UTF-8)
    lh.writeUInt16LE(8, 8); // compression method (deflate)
    lh.writeUInt16LE(time, 10); // mod time
    lh.writeUInt16LE(date, 12); // mod date
    lh.writeUInt32LE(crc, 14); // crc32
    lh.writeUInt32LE(compressedSize, 18); // compressed size
    lh.writeUInt32LE(uncompressedSize, 22); // uncompressed size
    lh.writeUInt16LE(nameBuf.length, 26); // name length
    lh.writeUInt16LE(0, 28); // extra field length
    nameBuf.copy(lh, 30);

    const localEntry = Buffer.concat([lh, compressed]);
    localHeaders.push(localEntry);

    // 2. Central Directory Header (46 bytes + filename)
    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0); // signature
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0x0800, 8); // flags (UTF-8)
    ch.writeUInt16LE(8, 10); // compression method (deflate)
    ch.writeUInt16LE(time, 12); // mod time
    ch.writeUInt16LE(date, 14); // mod date
    ch.writeUInt32LE(crc, 16); // crc32
    ch.writeUInt32LE(compressedSize, 20); // compressed size
    ch.writeUInt32LE(uncompressedSize, 24); // uncompressed size
    ch.writeUInt16LE(nameBuf.length, 28); // name length
    ch.writeUInt16LE(0, 30); // extra field length
    ch.writeUInt16LE(0, 32); // comment length
    ch.writeUInt16LE(0, 34); // disk start
    ch.writeUInt16LE(0, 36); // internal attributes
    ch.writeUInt32LE(0, 38); // external attributes
    ch.writeUInt32LE(offset, 42); // relative offset of local header
    nameBuf.copy(ch, 46);

    centralHeaders.push(ch);
    offset += localEntry.length;
  }

  const centralDirOffset = offset;
  const centralDirBuffer = Buffer.concat(centralHeaders);
  const centralDirSize = centralDirBuffer.length;

  // 3. End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk start
  eocd.writeUInt16LE(files.length, 8); // entries on this disk
  eocd.writeUInt16LE(files.length, 10); // total entries
  eocd.writeUInt32LE(centralDirSize, 12); // central directory size
  eocd.writeUInt32LE(centralDirOffset, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localHeaders, centralDirBuffer, eocd]);
}

/**
 * ResultExporter service: handles direct query result export to CSV, JSON, SQL, XLSX, and XLS
 */
export class ResultExporter {
  /**
   * Main export entrypoint handling path resolution, dialog prompt, formatting, and file writing.
   */
  public async exportResult(
    payload: ExportPayload,
    parentWindow?: BrowserWindow | null
  ): Promise<ExportResult> {
    try {
      let targetPath = payload.filePath;

      // 1. Native Save Dialog when filePath is not specified
      if (!targetPath || targetPath.trim() === '') {
        const filters = this.getFormatFilters(payload.format);
        const baseName = payload.tableName?.trim() || 'export';
        const defaultPath = `${baseName}.${payload.format}`;

        const dialogResult = await dialog.showSaveDialog(parentWindow || (undefined as any), {
          title: `Export to ${payload.format.toUpperCase()}`,
          defaultPath,
          filters,
        });

        if (dialogResult.canceled || !dialogResult.filePath) {
          return {
            success: false,
            cancelled: true,
          };
        }

        targetPath = dialogResult.filePath;
      }

      // 2. Generate content
      let content: string | Buffer;
      switch (payload.format) {
        case 'csv':
          content = this.generateCsv(payload);
          break;
        case 'json':
          content = this.generateJson(payload);
          break;
        case 'sql':
          content = this.generateSql(payload);
          break;
        case 'xlsx':
          content = this.generateXlsx(payload);
          break;
        case 'xls':
          content = this.generateXls(payload);
          break;
        default:
          return {
            success: false,
            error: `Unsupported export format: ${(payload as any).format}`,
          };
      }

      // 3. Ensure target directory exists (skip drive roots / existing dirs to avoid EPERM on Windows)
      const targetDir = path.dirname(targetPath);
      if (targetDir && !fs.existsSync(targetDir)) {
        await fs.promises.mkdir(targetDir, { recursive: true });
      }

      // 4. Write file content
      await fs.promises.writeFile(targetPath, content);

      // 5. Stat file for size
      const stat = await fs.promises.stat(targetPath);

      return {
        success: true,
        filePath: targetPath,
        rowCount: payload.rows ? payload.rows.length : 0,
        fileSizeBytes: stat.size,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || String(err),
      };
    }
  }

  /**
   * Alias for exportResult
   */
  public async export(
    payload: ExportPayload,
    parentWindow?: BrowserWindow | null
  ): Promise<ExportResult> {
    return this.exportResult(payload, parentWindow);
  }

  /**
   * Generates RFC 4180 CSV with UTF-8 BOM (\uFEFF)
   */
  public generateCsv(payload: ExportPayload): string {
    const columns = resolveColumns(payload);
    if (columns.length === 0 && (!payload.rows || payload.rows.length === 0)) {
      return UTF8_BOM;
    }

    const lines: string[] = [];

    // Header row
    if (columns.length > 0) {
      lines.push(columns.map(escapeCsvField).join(','));
    }

    // Data rows
    if (payload.rows) {
      for (const row of payload.rows) {
        const line = columns.map((col) => escapeCsvField(row?.[col])).join(',');
        lines.push(line);
      }
    }

    return UTF8_BOM + lines.join('\r\n') + '\r\n';
  }

  /**
   * Generates 2-space pretty printed JSON with BigInt and Date safe replacer
   */
  public generateJson(payload: ExportPayload): string {
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    return JSON.stringify(rows, jsonSafeReplacer, 2);
  }

  /**
   * Generates dialect-specific batched SQL INSERT statements
   */
  public generateSql(payload: ExportPayload): string {
    if (!payload.rows || payload.rows.length === 0) {
      return '-- No rows to export\n';
    }

    const columns = resolveColumns(payload);
    if (columns.length === 0) {
      return '-- No columns to export\n';
    }

    const dialect = payload.dialect;
    const tableName = payload.tableName?.trim() || 'exported_table';
    const quotedTable = quoteTableName(tableName, dialect);
    const quotedCols = columns.map((c) => quoteIdentifier(c, dialect)).join(', ');

    const batchSize = 500;
    const statements: string[] = [];

    for (let i = 0; i < payload.rows.length; i += batchSize) {
      const chunk = payload.rows.slice(i, i + batchSize);
      const rowStrings = chunk.map((row) => {
        const values = columns.map((col) => formatSqlValue(row?.[col], dialect));
        return `  (${values.join(', ')})`;
      });

      const stmt = `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n${rowStrings.join(',\n')};`;
      statements.push(stmt);
    }

    return statements.join('\n\n') + '\n';
  }

  /**
   * Generates Zero-Dependency OpenXML .xlsx archive using node:zlib
   */
  public generateXlsx(payload: ExportPayload): Buffer {
    const columns = resolveColumns(payload);
    const sheetName = sanitizeSheetName(payload.tableName);

    // 1. Build sheet1.xml
    const sheetRows: string[] = [];

    // Header row
    if (columns.length > 0) {
      const headerCells = columns.map((col, idx) => {
        const ref = `${getColumnLetter(idx)}1`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(col)}</t></is></c>`;
      });
      sheetRows.push(`<row r="1">${headerCells.join('')}</row>`);
    }

    // Data rows
    if (payload.rows) {
      payload.rows.forEach((row, rowIdx) => {
        const rowIndex = rowIdx + 2;
        const cells: string[] = [];

        columns.forEach((col, colIdx) => {
          const ref = `${getColumnLetter(colIdx)}${rowIndex}`;
          const val = row?.[col];

          if (val === null || val === undefined) {
            cells.push(`<c r="${ref}"/>`);
          } else if (typeof val === 'number') {
            if (Number.isFinite(val)) {
              cells.push(`<c r="${ref}" t="n"><v>${val}</v></c>`);
            } else {
              cells.push(
                `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(val))}</t></is></c>`
              );
            }
          } else if (typeof val === 'bigint') {
            cells.push(`<c r="${ref}" t="n"><v>${val.toString()}</v></c>`);
          } else if (typeof val === 'boolean') {
            cells.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
          } else if (val instanceof Date) {
            if (isNaN(val.getTime())) {
              cells.push(`<c r="${ref}"/>`);
            } else {
              cells.push(
                `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${val.toISOString()}</t></is></c>`
              );
            }
          } else {
            const str =
              binaryToHex(val) ?? (typeof val === 'object' ? JSON.stringify(val, jsonSafeReplacer) : String(val));
            cells.push(
              `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`
            );
          }
        });

        sheetRows.push(`<row r="${rowIndex}">${cells.join('')}</row>`);
      });
    }

    const sheetXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">\n` +
      `  <sheetData>\n` +
      `    ${sheetRows.join('\n    ')}\n` +
      `  </sheetData>\n` +
      `</worksheet>`;

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
      `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
      `  <Default Extension="xml" ContentType="application/xml"/>\n` +
      `  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>\n` +
      `  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>\n` +
      `</Types>`;

    const relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
      `  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n` +
      `  <sheets>\n` +
      `    <sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/>\n` +
      `  </sheets>\n` +
      `</workbook>`;

    const workbookRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
      `  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>\n` +
      `</Relationships>`;

    return createZipArchive([
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: relsXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
    ]);
  }

  /**
   * Generates XML Spreadsheet 2003 (SpreadsheetML) .xls
   */
  public generateXls(payload: ExportPayload): string {
    const columns = resolveColumns(payload);
    const sheetName = sanitizeSheetName(payload.tableName);
    const rowsXml: string[] = [];

    // Header Row
    if (columns.length > 0) {
      const headerCells = columns.map(
        (col) => `    <Cell><Data ss:Type="String">${escapeXml(col)}</Data></Cell>`
      );
      rowsXml.push(`   <Row ss:StyleID="HeaderStyle">\n${headerCells.join('\n')}\n   </Row>`);
    }

    // Data Rows
    if (payload.rows) {
      for (const row of payload.rows) {
        const cells: string[] = [];
        for (const col of columns) {
          const val = row?.[col];
          if (val === null || val === undefined) {
            cells.push(`    <Cell/>`);
          } else if (typeof val === 'number') {
            if (Number.isFinite(val)) {
              cells.push(`    <Cell><Data ss:Type="Number">${val}</Data></Cell>`);
            } else {
              cells.push(`    <Cell><Data ss:Type="String">${escapeXml(String(val))}</Data></Cell>`);
            }
          } else if (typeof val === 'bigint') {
            cells.push(`    <Cell><Data ss:Type="Number">${val.toString()}</Data></Cell>`);
          } else if (typeof val === 'boolean') {
            cells.push(`    <Cell><Data ss:Type="Boolean">${val ? 1 : 0}</Data></Cell>`);
          } else if (val instanceof Date) {
            if (isNaN(val.getTime())) {
              cells.push(`    <Cell/>`);
            } else {
              cells.push(`    <Cell><Data ss:Type="DateTime">${val.toISOString()}</Data></Cell>`);
            }
          } else if (typeof val === 'object') {
            cells.push(`    <Cell><Data ss:Type="String">${escapeXml(binaryToHex(val) ?? JSON.stringify(val, jsonSafeReplacer))}</Data></Cell>`);
          } else {
            cells.push(`    <Cell><Data ss:Type="String">${escapeXml(String(val))}</Data></Cell>`);
          }
        }
        rowsXml.push(`   <Row>\n${cells.join('\n')}\n   </Row>`);
      }
    }

    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<?mso-application progid="Excel.Sheet"?>\n` +
      `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"\n` +
      ` xmlns:o="urn:schemas-microsoft-com:office:office"\n` +
      ` xmlns:x="urn:schemas-microsoft-com:office:excel"\n` +
      ` xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"\n` +
      ` xmlns:html="http://www.w3.org/TR/REC-html40">\n` +
      ` <Styles>\n` +
      `  <Style ss:ID="Default" ss:Name="Normal">\n` +
      `   <Alignment ss:Vertical="Bottom"/>\n` +
      `   <Borders/>\n` +
      `   <Font ss:FontName="Calibri" x:Family="Swiss" ss:Size="11" ss:Color="#000000"/>\n` +
      `   <Interior/>\n` +
      `   <NumberFormat/>\n` +
      `   <Protection/>\n` +
      `  </Style>\n` +
      `  <Style ss:ID="HeaderStyle">\n` +
      `   <Font ss:FontName="Calibri" x:Family="Swiss" ss:Size="11" ss:Color="#000000" ss:Bold="1"/>\n` +
      `   <Interior ss:Color="#EFEFEF" ss:Pattern="Solid"/>\n` +
      `  </Style>\n` +
      ` </Styles>\n` +
      ` <Worksheet ss:Name="${escapeXml(sheetName)}">\n` +
      `  <Table>\n` +
      `${rowsXml.join('\n')}\n` +
      `  </Table>\n` +
      ` </Worksheet>\n` +
      `</Workbook>\n`
    );
  }

  // ==========================================================================
  // Private Utility Helpers
  // ==========================================================================

  private getFormatFilters(format: ExportFormat): { name: string; extensions: string[] }[] {
    const map: Record<ExportFormat, { name: string; extensions: string[] }> = {
      csv: { name: 'CSV Files (*.csv)', extensions: ['csv'] },
      json: { name: 'JSON Files (*.json)', extensions: ['json'] },
      sql: { name: 'SQL Files (*.sql)', extensions: ['sql'] },
      xlsx: { name: 'Excel Workbook (*.xlsx)', extensions: ['xlsx'] },
      xls: { name: 'Excel 97-2003 Workbook (*.xls)', extensions: ['xls'] },
    };
    return [
      map[format] || { name: `${format.toUpperCase()} Files`, extensions: [format] },
      { name: 'All Files (*.*)', extensions: ['*'] },
    ];
  }
}
