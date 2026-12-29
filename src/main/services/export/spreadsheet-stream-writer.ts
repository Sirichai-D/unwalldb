/**
 * Writes XLSX / XLS (SpreadsheetML 2003) batch by batch, so memory use does not grow with
 * the row count. Cell output matches ResultExporter.generateXlsx / generateXls.
 */
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import type { FileHandle } from 'node:fs/promises';
import {
  ResultExporter,
  escapeXml,
  getColumnLetter,
  jsonSafeReplacer,
  binaryToHex,
  sanitizeSheetName,
} from './result-exporter';

/** Excel sheet limits, header row included. */
export const XLSX_MAX_SHEET_ROWS = 1_048_576;
export const XLS_MAX_SHEET_ROWS = 65_536;

export interface SpreadsheetOptions {
  tableName?: string;
  dialect?: string;
  /** Size from which ZIP64 records are written. Only tests lower it. */
  zip64Threshold?: number;
}

export interface SpreadsheetWriter {
  /** The columns are taken from the first call; call it at least once, even with no rows. */
  writeRows(columns: string[], rows: Record<string, any>[]): Promise<void>;
  finish(): Promise<void>;
}

export async function createSpreadsheetWriter(
  format: 'xlsx' | 'xls',
  handle: FileHandle,
  options: SpreadsheetOptions = {}
): Promise<SpreadsheetWriter> {
  return format === 'xlsx' ? XlsxWriter.create(handle, options) : new XlsWriter(handle, options);
}

function assertRowLimit(format: 'xlsx' | 'xls', dataRows: number): void {
  const max = (format === 'xlsx' ? XLSX_MAX_SHEET_ROWS : XLS_MAX_SHEET_ROWS) - 1;
  if (dataRows <= max) return;
  const hint = format === 'xlsx' ? 'Use CSV, JSON or SQL' : 'Use XLSX or CSV';
  throw new Error(
    `${format.toUpperCase()} export is limited to ${max.toLocaleString('en-US')} rows plus the header. ${hint} for larger results.`
  );
}

class XlsWriter implements SpreadsheetWriter {
  private readonly exporter = new ResultExporter();
  private tail: string | undefined;
  private rowCount = 0;

  constructor(
    private readonly handle: FileHandle,
    private readonly options: SpreadsheetOptions
  ) {}

  public async writeRows(columns: string[], rows: Record<string, any>[]): Promise<void> {
    this.rowCount += rows.length;
    assertRowLimit('xls', this.rowCount);
    // Each batch is generated as a whole workbook; only its new rows are kept. Cell text is
    // escaped, so these markers cannot occur inside data.
    const doc = this.exporter.generateXls({
      format: 'xls',
      columns,
      rows,
      tableName: this.options.tableName,
      dialect: this.options.dialect as any,
    });
    const end = doc.lastIndexOf('\n  </Table>');
    let start = 0;
    if (this.tail !== undefined) {
      const headerEnd = columns.length ? doc.indexOf('\n   </Row>') + '\n   </Row>'.length : end;
      start = headerEnd;
    }
    this.tail = doc.slice(end);
    if (end > start) await this.handle.writeFile(doc.slice(start, end));
  }

  public async finish(): Promise<void> {
    await this.handle.writeFile(this.tail ?? '');
  }
}

const deflateRaw = promisify(zlib.deflateRaw) as (
  data: Buffer,
  options: zlib.ZlibOptions
) => Promise<Buffer>;
/** An empty final block, which terminates a deflate stream made of sync-flushed segments. */
const DEFLATE_END = Buffer.from([0x03, 0x00]);
const UTF8_FLAG = 0x0800;
/** Size of the extra field reserved in the streamed entry's local header. */
const RESERVED_EXTRA = 20;
const MAX32 = 0xffffffff;

interface ZipEntry {
  name: Buffer;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/**
 * A ZIP written front to back. The streamed entry's local header is rewritten once its sizes are
 * known: Excel rejects ZIP64 workbooks that use a data descriptor instead.
 */
class ZipStream {
  private readonly entries: ZipEntry[] = [];
  private offset = 0;
  private current: ZipEntry | undefined;
  private readonly time: number;
  private readonly date: number;

  constructor(
    private readonly handle: FileHandle,
    private readonly threshold: number = MAX32
  ) {
    const now = new Date();
    this.time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    this.date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  }

  private async write(data: Buffer): Promise<void> {
    await this.handle.writeFile(data);
    this.offset += data.length;
  }

  private localHeader(entry: ZipEntry, reserve: boolean): Buffer {
    const zip64 = reserve && (entry.size >= this.threshold || entry.compressedSize >= this.threshold);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(zip64 ? 45 : 20, 4);
    header.writeUInt16LE(UTF8_FLAG, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(this.time, 10);
    header.writeUInt16LE(this.date, 12);
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(zip64 ? MAX32 : entry.compressedSize, 18);
    header.writeUInt32LE(zip64 ? MAX32 : entry.size, 22);
    header.writeUInt16LE(entry.name.length, 26);
    header.writeUInt16LE(reserve ? RESERVED_EXTRA : 0, 28);
    if (!reserve) return Buffer.concat([header, entry.name]);

    const extra = Buffer.alloc(RESERVED_EXTRA);
    extra.writeUInt16LE(RESERVED_EXTRA - 4, 2);
    if (zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeBigUInt64LE(BigInt(entry.size), 4);
      extra.writeBigUInt64LE(BigInt(entry.compressedSize), 12);
    } else {
      // OPC "growth hint" padding, which Office itself writes and ignores
      extra.writeUInt16LE(0xa220, 0);
      extra.writeUInt16LE(0xa028, 4);
    }
    return Buffer.concat([header, entry.name, extra]);
  }

  private newEntry(name: string): ZipEntry {
    const entry = { name: Buffer.from(name, 'utf8'), crc: 0, compressedSize: 0, size: 0, offset: this.offset };
    this.entries.push(entry);
    return entry;
  }

  public async add(name: string, content: string): Promise<void> {
    const data = Buffer.from(content, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const entry = this.newEntry(name);
    entry.crc = zlib.crc32(data);
    entry.size = data.length;
    entry.compressedSize = compressed.length;
    await this.write(this.localHeader(entry, false));
    await this.write(compressed);
  }

  public async open(name: string): Promise<void> {
    this.current = this.newEntry(name);
    await this.write(this.localHeader(this.current, true));
  }

  public async append(content: string): Promise<void> {
    const entry = this.current!;
    const data = Buffer.from(content, 'utf8');
    // Each batch is compressed on its own and ends on a byte boundary, so the parts concatenate
    const compressed = await deflateRaw(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    entry.crc = zlib.crc32(data, entry.crc);
    entry.size += data.length;
    entry.compressedSize += compressed.length;
    await this.write(compressed);
  }

  public async close(): Promise<void> {
    const entry = this.current!;
    await this.write(DEFLATE_END);
    entry.compressedSize += DEFLATE_END.length;
    const header = this.localHeader(entry, true);
    await this.handle.write(header, 0, header.length, entry.offset);
    this.current = undefined;
  }

  public async end(): Promise<void> {
    const start = this.offset;
    for (const entry of this.entries) {
      // ZIP64 extra field: only the overflowed values, in this order
      const large = [entry.size, entry.compressedSize, entry.offset].map((v) => v >= this.threshold);
      const extraValues = [entry.size, entry.compressedSize, entry.offset].filter((_, i) => large[i]);
      const extra = Buffer.alloc(extraValues.length ? 4 + 8 * extraValues.length : 0);
      if (extraValues.length) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(8 * extraValues.length, 2);
        extraValues.forEach((v, i) => extra.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
      }
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(extraValues.length ? 45 : 20, 4);
      header.writeUInt16LE(extraValues.length ? 45 : 20, 6);
      header.writeUInt16LE(UTF8_FLAG, 8);
      header.writeUInt16LE(8, 10);
      header.writeUInt16LE(this.time, 12);
      header.writeUInt16LE(this.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(large[1] ? MAX32 : entry.compressedSize, 20);
      header.writeUInt32LE(large[0] ? MAX32 : entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(extra.length, 30);
      header.writeUInt32LE(large[2] ? MAX32 : entry.offset, 42);
      await this.write(Buffer.concat([header, entry.name, extra]));
    }

    const size = this.offset - start;
    // Only when the directory itself overflows: Excel rejects the record otherwise
    if (start >= this.threshold || size >= this.threshold) {
      const record = Buffer.alloc(56);
      const recordOffset = this.offset;
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeBigUInt64LE(BigInt(this.entries.length), 24);
      record.writeBigUInt64LE(BigInt(this.entries.length), 32);
      record.writeBigUInt64LE(BigInt(size), 40);
      record.writeBigUInt64LE(BigInt(start), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(recordOffset), 8);
      locator.writeUInt32LE(1, 16);
      await this.write(Buffer.concat([record, locator]));
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(size >= this.threshold ? MAX32 : size, 12);
    eocd.writeUInt32LE(start >= this.threshold ? MAX32 : start, 16);
    await this.write(eocd);
  }
}

const XML_DECLARATION = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
const PACKAGE_NS = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

function inlineString(ref: string, text: string): string {
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function xlsxCell(ref: string, val: any): string {
  if (val === null || val === undefined) return `<c r="${ref}"/>`;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? `<c r="${ref}" t="n"><v>${val}</v></c>` : inlineString(ref, escapeXml(String(val)));
  }
  if (typeof val === 'bigint') return `<c r="${ref}" t="n"><v>${val.toString()}</v></c>`;
  if (typeof val === 'boolean') return `<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? `<c r="${ref}"/>` : inlineString(ref, val.toISOString());
  }
  const str = binaryToHex(val) ?? (typeof val === 'object' ? JSON.stringify(val, jsonSafeReplacer) : String(val));
  return inlineString(ref, escapeXml(str));
}

class XlsxWriter implements SpreadsheetWriter {
  private letters: string[] | undefined;
  private rowCount = 0;
  private wroteRow = false;

  private constructor(private readonly zip: ZipStream) {}

  public static async create(handle: FileHandle, options: SpreadsheetOptions): Promise<XlsxWriter> {
    const zip = new ZipStream(handle, options.zip64Threshold);
    const override = (part: string, type: string) =>
      `  <Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>\n`;
    const relationships = (type: string, target: string) =>
      `${XML_DECLARATION}<Relationships xmlns="${PACKAGE_NS}/relationships">\n` +
      `  <Relationship Id="rId1" Type="${OFFICE_REL_NS}/${type}" Target="${target}"/>\n` +
      `</Relationships>`;

    await zip.add(
      '[Content_Types].xml',
      `${XML_DECLARATION}<Types xmlns="${PACKAGE_NS}/content-types">\n` +
        `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
        `  <Default Extension="xml" ContentType="application/xml"/>\n` +
        override('/xl/workbook.xml', 'sheet.main') +
        override('/xl/worksheets/sheet1.xml', 'worksheet') +
        `</Types>`
    );
    await zip.add('_rels/.rels', relationships('officeDocument', 'xl/workbook.xml'));
    await zip.add(
      'xl/workbook.xml',
      `${XML_DECLARATION}<workbook xmlns="${SHEET_NS}" xmlns:r="${OFFICE_REL_NS}">\n` +
        `  <sheets>\n` +
        `    <sheet name="${escapeXml(sanitizeSheetName(options.tableName))}" sheetId="1" r:id="rId1"/>\n` +
        `  </sheets>\n` +
        `</workbook>`
    );
    await zip.add('xl/_rels/workbook.xml.rels', relationships('worksheet', 'worksheets/sheet1.xml'));
    await zip.open('xl/worksheets/sheet1.xml');
    await zip.append(`${XML_DECLARATION}<worksheet xmlns="${SHEET_NS}">\n  <sheetData>\n    `);
    return new XlsxWriter(zip);
  }

  public async writeRows(columns: string[], rows: Record<string, any>[]): Promise<void> {
    assertRowLimit('xlsx', this.rowCount + rows.length);
    const xml: string[] = [];
    if (!this.letters) {
      this.letters = columns.map((_, i) => getColumnLetter(i));
      if (columns.length) {
        const cells = columns.map((name, i) => inlineString(`${this.letters![i]}1`, escapeXml(name)));
        xml.push(`<row r="1">${cells.join('')}</row>`);
      }
    }
    for (const row of rows) {
      const index = ++this.rowCount + 1;
      let cells = '';
      for (let i = 0; i < columns.length; i++) {
        cells += xlsxCell(`${this.letters[i]}${index}`, row?.[columns[i]]);
      }
      xml.push(`<row r="${index}">${cells}</row>`);
    }
    if (!xml.length) return;
    await this.zip.append((this.wroteRow ? '\n    ' : '') + xml.join('\n    '));
    this.wroteRow = true;
  }

  public async finish(): Promise<void> {
    await this.zip.append('\n  </sheetData>\n</worksheet>');
    await this.zip.close();
    await this.zip.end();
  }
}
