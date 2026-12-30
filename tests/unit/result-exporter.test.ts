// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as zlib from 'node:zlib';
import {
  ResultExporter,
  UTF8_BOM,
  computeCrc32,
  resolveColumns,
  escapeCsvField,
  jsonSafeReplacer,
  quoteIdentifier,
  quoteTableName,
  formatSqlValue,
  escapeXml,
  getColumnLetter,
  sanitizeSheetName,
  createZipArchive,
} from '../../src/main/services/export/result-exporter';
import type { ExportPayload } from '../../src/shared/types/query';

// Mock electron dialog for headless unit testing
vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

import { dialog } from 'electron';

describe('Unit: ResultExporter Service & Generators', () => {
  let exporter: ResultExporter;
  let tempDir: string;

  beforeEach(() => {
    exporter = new ResultExporter();
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-export-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    vi.clearAllMocks();
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  });

  // ==========================================================================
  // 1. Helper Functions Unit Tests
  // ==========================================================================
  describe('1. Helper Utilities', () => {
    it('resolveColumns prioritizes payload.columns over rows keys', () => {
      const payload: ExportPayload = {
        format: 'csv',
        columns: ['colA', 'colB'],
        rows: [{ x: 1, y: 2 }],
      };
      expect(resolveColumns(payload)).toEqual(['colA', 'colB']);
    });

    it('resolveColumns extracts union of keys across all sparse rows', () => {
      const payload: ExportPayload = {
        format: 'csv',
        rows: [{ a: 1 }, { b: 2, c: 3 }, { a: 4, d: 5 }],
      };
      expect(resolveColumns(payload)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('resolveColumns handles empty rows and columns', () => {
      expect(resolveColumns({ format: 'csv', rows: [] })).toEqual([]);
    });

    it('getColumnLetter performs bijective base-26 conversion', () => {
      expect(getColumnLetter(0)).toBe('A');
      expect(getColumnLetter(25)).toBe('Z');
      expect(getColumnLetter(26)).toBe('AA');
      expect(getColumnLetter(27)).toBe('AB');
      expect(getColumnLetter(51)).toBe('AZ');
      expect(getColumnLetter(52)).toBe('BA');
      expect(getColumnLetter(701)).toBe('ZZ');
      expect(getColumnLetter(702)).toBe('AAA');
    });

    it('sanitizeSheetName limits to 31 chars and strips forbidden characters', () => {
      expect(sanitizeSheetName('')).toBe('Sheet1');
      expect(sanitizeSheetName(undefined)).toBe('Sheet1');
      expect(sanitizeSheetName('Data/With:Forbidden*Chars?[]\\')).toBe(
        'Data_With_Forbidden_Chars____'
      );
      expect(sanitizeSheetName('A'.repeat(50))).toBe('A'.repeat(31));
    });

    it('escapeXml escapes 5 XML entities and control characters', () => {
      expect(escapeXml('A & B < C > "D" \'E\'')).toBe(
        'A &amp; B &lt; C &gt; &quot;D&quot; &apos;E&apos;'
      );
      expect(escapeXml('hello\x00world\x07!')).toBe('helloworld!');
      expect(escapeXml(null)).toBe('');
      expect(escapeXml(undefined)).toBe('');
      expect(escapeXml(123)).toBe('123');
    });

    it('computeCrc32 calculates correct CRC-32 checksum', () => {
      const testBuf = Buffer.from('123456789', 'utf8');
      // Standard CRC-32 for "123456789" is 0xCBF43926 (3421780262)
      expect(computeCrc32(testBuf)).toBe(0xcbf43926);
    });

    it('escapeCsvField escapes strings with commas, quotes, and newlines', () => {
      expect(escapeCsvField('hello')).toBe('hello');
      expect(escapeCsvField('hello,world')).toBe('"hello,world"');
      expect(escapeCsvField('he said "hi"')).toBe('"he said ""hi"""');
      expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
      expect(escapeCsvField(null)).toBe('');
      expect(escapeCsvField(undefined)).toBe('');
      expect(escapeCsvField(123n)).toBe('123');
    });

    it('jsonSafeReplacer converts BigInt and safely replaces Dates and Buffers', () => {
      expect(jsonSafeReplacer('k', 1234567890123456789n)).toBe('1234567890123456789');
      const d = new Date('2026-11-13T00:00:00.000Z');
      expect(jsonSafeReplacer('k', d)).toBe('2026-11-13T00:00:00.000Z');
      expect(jsonSafeReplacer('k', NaN)).toBeNull();
      expect(jsonSafeReplacer('k', Infinity)).toBeNull();
      const buf = Buffer.from('abc');
      expect(jsonSafeReplacer('k', buf)).toBe('616263');
    });

    it('quoteIdentifier and quoteTableName handle MySQL and ANSI dialects', () => {
      expect(quoteIdentifier('col', 'mysql')).toBe('`col`');
      expect(quoteIdentifier('col`name', 'mysql')).toBe('`col``name`');
      expect(quoteIdentifier('col', 'postgres')).toBe('"col"');
      expect(quoteIdentifier('col"name', 'postgres')).toBe('"col""name"');

      expect(quoteTableName('db.table', 'mysql')).toBe('`db`.`table`');
      expect(quoteTableName('public.table', 'postgres')).toBe('"public"."table"');
    });

    it('formatSqlValue formats types properly for SQL statements', () => {
      expect(formatSqlValue(null)).toBe('NULL');
      expect(formatSqlValue(undefined)).toBe('NULL');
      expect(formatSqlValue(true, 'postgres')).toBe('TRUE');
      expect(formatSqlValue(false, 'postgres')).toBe('FALSE');
      expect(formatSqlValue(true, 'mysql')).toBe('1');
      expect(formatSqlValue(false, 'sqlite')).toBe('0');
      expect(formatSqlValue(123)).toBe('123');
      expect(formatSqlValue(123456789n)).toBe('123456789');
      expect(formatSqlValue("It's fine")).toBe("'It''s fine'");
      expect(formatSqlValue('C:\\path', 'mysql')).toBe("'C:\\\\path'");
    });
  });

  // ==========================================================================
  // 2. CSV Format Tests
  // ==========================================================================
  describe('2. CSV Format Generation', () => {
    it('prepends UTF-8 BOM (\\uFEFF) at character index 0 and outputs exact EF BB BF bytes', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(csv.charCodeAt(0)).toBe(0xfeff);
      expect(csv.startsWith(UTF8_BOM)).toBe(true);

      const buf = Buffer.from(csv, 'utf8');
      expect(buf[0]).toBe(0xef);
      expect(buf[1]).toBe(0xbb);
      expect(buf[2]).toBe(0xbf);
    });

    it('formats with CRLF (\\r\\n) line endings and ends with CRLF', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [
          { id: 1, name: 'Alice' },
          { id: 2, name: 'Bob' },
        ],
      });
      const lines = csv.replace(UTF8_BOM, '').split('\r\n');
      expect(lines[0]).toBe('id,name');
      expect(lines[1]).toBe('1,Alice');
      expect(lines[2]).toBe('2,Bob');
      expect(lines[3]).toBe(''); // Trailing CRLF
    });

    it('escapes fields with commas, double quotes, and newlines per RFC 4180', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [
          {
            comma: 'Hello, world',
            quote: 'He said "Hello"',
            newline: 'Line 1\nLine 2',
            crlf: 'Line 1\r\nLine 2',
            normal: 'plain',
          },
        ],
      });

      expect(csv).toContain('"Hello, world"');
      expect(csv).toContain('"He said ""Hello"""');
      expect(csv).toContain('"Line 1\nLine 2"');
      expect(csv).toContain('"Line 1\r\nLine 2"');
      expect(csv).toContain('plain');
    });

    it('handles null, undefined, BigInt, Date, and objects in CSV', () => {
      const d = new Date('2026-11-13T08:00:00.000Z');
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [
          {
            n: null,
            u: undefined,
            big: 9007199254740993n,
            date: d,
            obj: { key: 'val' },
          },
        ],
      });

      expect(csv).toContain(',,9007199254740993,2026-11-13T08:00:00.000Z,"{""key"":""val""}"');
    });

    it('preserves Thai and Unicode characters faithfully without corruption', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [{ id: 1, name: 'สมชาย', note: 'ทดสอบภาษาไทยและอีโมจิ 🚀' }],
      });
      expect(csv).toContain('สมชาย');
      expect(csv).toContain('ทดสอบภาษาไทยและอีโมจิ 🚀');
    });

    it('handles empty rows with explicit columns returning header only', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        columns: ['col1', 'col2'],
        rows: [],
      });
      expect(csv).toBe(`${UTF8_BOM}col1,col2\r\n`);
    });

    it('handles completely empty payload returning UTF-8 BOM only', () => {
      const csv = exporter.generateCsv({
        format: 'csv',
        rows: [],
      });
      expect(csv).toBe(UTF8_BOM);
    });
  });

  // ==========================================================================
  // 3. JSON Format Tests
  // ==========================================================================
  describe('3. JSON Format Generation', () => {
    it('produces 2-space pretty printed JSON', () => {
      const json = exporter.generateJson({
        format: 'json',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(json).toBe('[\n  {\n    "id": 1,\n    "name": "Alice"\n  }\n]');
    });

    it('safely serializes BigInt values without throwing TypeError', () => {
      const json = exporter.generateJson({
        format: 'json',
        rows: [
          {
            id: 1n,
            snowflake: 9007199254740993n,
            uint64: 18446744073709551615n,
          },
        ],
      });
      expect(json).toContain('"snowflake": "9007199254740993"');
      expect(json).toContain('"uint64": "18446744073709551615"');
    });

    it('safely serializes Date, NaN, Infinity, and Buffer objects', () => {
      const d = new Date('2026-11-13T10:00:00.000Z');
      const buf = Buffer.from('hello', 'utf8');
      const json = exporter.generateJson({
        format: 'json',
        rows: [
          {
            created_at: d,
            invalid_date: new Date('invalid'),
            not_a_num: NaN,
            inf: Infinity,
            raw_buf: buf,
          },
        ],
      });
      const parsed = JSON.parse(json);
      expect(parsed[0].created_at).toBe('2026-11-13T10:00:00.000Z');
      expect(parsed[0].invalid_date).toBeNull();
      expect(parsed[0].not_a_num).toBeNull();
      expect(parsed[0].inf).toBeNull();
      expect(parsed[0].raw_buf).toBe(buf.toString('hex'));
    });

    it('handles empty rows array returning "[]"', () => {
      const json = exporter.generateJson({
        format: 'json',
        rows: [],
      });
      expect(json).toBe('[]');
    });
  });

  // ==========================================================================
  // 4. SQL INSERT Format Tests
  // ==========================================================================
  describe('4. SQL INSERT Format Generation', () => {
    it('uses backticks for MySQL identifiers', () => {
      const sql = exporter.generateSql({
        format: 'sql',
        dialect: 'mysql',
        tableName: 'db.users',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(sql).toContain('INSERT INTO `db`.`users` (`id`, `name`) VALUES');
    });

    it('uses double quotes for PostgreSQL & SQLite identifiers', () => {
      const pgSql = exporter.generateSql({
        format: 'sql',
        dialect: 'postgres',
        tableName: 'public.users',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(pgSql).toContain('INSERT INTO "public"."users" ("id", "name") VALUES');

      const sqliteSql = exporter.generateSql({
        format: 'sql',
        dialect: 'sqlite',
        tableName: 'users',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(sqliteSql).toContain('INSERT INTO "users" ("id", "name") VALUES');
    });

    it('escapes single quotes by doubling them in strings', () => {
      const sql = exporter.generateSql({
        format: 'sql',
        rows: [{ name: "O'Reilly", quote: "It's a 'quoted' test" }],
      });
      expect(sql).toContain("'O''Reilly'");
      expect(sql).toContain("'It''s a ''quoted'' test'");
    });

    it('escapes backslashes in MySQL dialect', () => {
      const sql = exporter.generateSql({
        format: 'sql',
        dialect: 'mysql',
        rows: [{ path: 'C:\\Users\\test' }],
      });
      expect(sql).toContain("'C:\\\\Users\\\\test'");
    });

    it('formats booleans correctly per dialect', () => {
      const pgSql = exporter.generateSql({
        format: 'sql',
        dialect: 'postgres',
        rows: [{ active: true, disabled: false }],
      });
      expect(pgSql).toContain('TRUE, FALSE');

      const mysqlSql = exporter.generateSql({
        format: 'sql',
        dialect: 'mysql',
        rows: [{ active: true, disabled: false }],
      });
      expect(mysqlSql).toContain('1, 0');

      const sqliteSql = exporter.generateSql({
        format: 'sql',
        dialect: 'sqlite',
        rows: [{ active: true, disabled: false }],
      });
      expect(sqliteSql).toContain('1, 0');
    });

    it('formats NULLs, BigInts, numbers, Dates, and JSON objects in SQL values', () => {
      const d = new Date(Date.UTC(2026, 10, 13, 8, 30, 0));
      const sql = exporter.generateSql({
        format: 'sql',
        rows: [
          {
            a: null,
            b: undefined,
            c: 123.45,
            d: 9007199254740993n,
            e: d,
            f: { meta: 'val' },
          },
        ],
      });

      expect(sql).toContain('NULL, NULL, 123.45, 9007199254740993');
      expect(sql).toContain("'2026-11-13 08:30:00'");
      expect(sql).toContain('\'{"meta":"val"}\'');
    });

    it('batches INSERT statements when row count exceeds 500', () => {
      const rows = Array.from({ length: 1205 }, (_, i) => ({
        id: i + 1,
        code: `CODE_${i + 1}`,
      }));
      const sql = exporter.generateSql({
        format: 'sql',
        tableName: 'batch_test',
        rows,
      });

      const insertMatches = sql.match(/INSERT INTO/g) || [];
      expect(insertMatches.length).toBe(3); // 500 + 500 + 205
      expect(sql.endsWith(';\n')).toBe(true);
    });

    it('returns comment when rows or columns are empty', () => {
      expect(exporter.generateSql({ format: 'sql', rows: [] })).toBe(
        '-- No rows to export\n'
      );
      expect(exporter.generateSql({ format: 'sql', rows: [{}], columns: [] })).toBe(
        '-- No columns to export\n'
      );
    });
  });

  // ==========================================================================
  // 5. XLSX Format Tests (Zero-Dependency OpenXML PKZip)
  // ==========================================================================
  describe('5. Zero-Dependency XLSX OpenXML Generation', () => {
    it('generates a valid PKZip binary buffer starting with PK\\x03\\x04 with valid LFH, CDH, and EOCD', () => {
      const buf = exporter.generateXlsx({
        format: 'xlsx',
        rows: [{ id: 1, name: 'Alice' }],
      });
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.slice(0, 4).toString('binary')).toBe('PK\x03\x04');

      // Local File Header Signature: 0x04034b50
      expect(buf.readUInt32LE(0)).toBe(0x04034b50);

      // Verify EOCD signature (0x06054b50) is present at the end
      const eocdSig = buf.readUInt32LE(buf.length - 22);
      expect(eocdSig).toBe(0x06054b50);

      // Verify EOCD indicates 5 files
      const totalEntries = buf.readUInt16LE(buf.length - 12);
      expect(totalEntries).toBe(5);
    });

    it('contains all 5 minimal OpenXML files with valid XML content', () => {
      const buf = exporter.generateXlsx({
        format: 'xlsx',
        tableName: 'CustomReport',
        rows: [
          {
            id: 101,
            name: 'Special & <Tag>',
            price: 19.99,
            active: true,
            big: 9007199254740995n,
            date: new Date('2026-11-13T08:00:00.000Z'),
            empty: null,
          },
        ],
      });

      // Parse zip in-memory using deflate raw entries
      const files: Record<string, string> = {};
      let offset = 0;
      while (offset < buf.length) {
        const sig = buf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break; // Not a local file header
        const method = buf.readUInt16LE(offset + 8);
        const compSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const name = buf.toString('utf8', offset + 30, offset + 30 + nameLen);
        const dataStart = offset + 30 + nameLen + extraLen;
        const compData = buf.slice(dataStart, dataStart + compSize);
        const raw = method === 8 ? zlib.inflateRawSync(compData) : compData;
        files[name] = raw.toString('utf8');
        offset = dataStart + compSize;
      }

      // Check for the 5 required files
      expect(files['[Content_Types].xml']).toBeDefined();
      expect(files['_rels/.rels']).toBeDefined();
      expect(files['xl/workbook.xml']).toBeDefined();
      expect(files['xl/_rels/workbook.xml.rels']).toBeDefined();
      expect(files['xl/worksheets/sheet1.xml']).toBeDefined();

      // Check workbook sheet name
      expect(files['xl/workbook.xml']).toContain('name="CustomReport"');

      // Check sheet1 content and cell types
      const sheetXml = files['xl/worksheets/sheet1.xml'];
      // Header row
      expect(sheetXml).toContain('<c r="A1" t="inlineStr"><is><t xml:space="preserve">id</t></is></c>');
      // Data row: number
      expect(sheetXml).toContain('<c r="A2" t="n"><v>101</v></c>');
      // Data row: escaped text
      expect(sheetXml).toContain(
        '<c r="B2" t="inlineStr"><is><t xml:space="preserve">Special &amp; &lt;Tag&gt;</t></is></c>'
      );
      // Data row: float
      expect(sheetXml).toContain('<c r="C2" t="n"><v>19.99</v></c>');
      // Data row: boolean
      expect(sheetXml).toContain('<c r="D2" t="b"><v>1</v></c>');
      // Data row: bigint as numeric cell
      expect(sheetXml).toContain('<c r="E2" t="n"><v>9007199254740995</v></c>');
      // Data row: Date
      expect(sheetXml).toContain('2026-11-13T08:00:00.000Z');
      // Data row: empty null cell
      expect(sheetXml).toContain('<c r="G2"/>');
    });

    it('creates zip archive using createZipArchive correctly', () => {
      const zip = createZipArchive([
        { name: 'test.txt', data: 'Hello World' },
        { name: 'nested/sub.txt', data: Buffer.from('Binary data') },
      ]);
      expect(zip.slice(0, 4).toString('binary')).toBe('PK\x03\x04');
    });

    it('handles invalid Date without throwing and outputs empty cell in XLSX', () => {
      const buf = exporter.generateXlsx({
        format: 'xlsx',
        rows: [{ id: 1, badDate: new Date('invalid') }],
      });

      const files: Record<string, string> = {};
      let offset = 0;
      while (offset < buf.length) {
        const sig = buf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;
        const method = buf.readUInt16LE(offset + 8);
        const compSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const name = buf.toString('utf8', offset + 30, offset + 30 + nameLen);
        const dataStart = offset + 30 + nameLen + extraLen;
        const compData = buf.slice(dataStart, dataStart + compSize);
        const raw = method === 8 ? zlib.inflateRawSync(compData) : compData;
        files[name] = raw.toString('utf8');
        offset = dataStart + compSize;
      }

      expect(files['xl/worksheets/sheet1.xml']).toContain('<c r="B2"/>');
    });

    it('preserves Thai Unicode and Emoji characters faithfully inside XLSX with valid CRC-32', () => {
      const buf = exporter.generateXlsx({
        format: 'xlsx',
        tableName: 'ข้อมูลไทย',
        rows: [{ title: 'สวัสดีภาษาไทย 🚀', detail: 'ทดสอบ Unicode 100%' }],
      });

      let offset = 0;
      let sheetXml = '';
      while (offset < buf.length) {
        const sig = buf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;
        const method = buf.readUInt16LE(offset + 8);
        const expectedCrc = buf.readUInt32LE(offset + 14);
        const compSize = buf.readUInt32LE(offset + 18);
        const uncompSize = buf.readUInt32LE(offset + 22);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const name = buf.toString('utf8', offset + 30, offset + 30 + nameLen);
        const dataStart = offset + 30 + nameLen + extraLen;
        const compData = buf.slice(dataStart, dataStart + compSize);
        const raw = method === 8 ? zlib.inflateRawSync(compData) : compData;
        expect(raw.length).toBe(uncompSize);
        expect(computeCrc32(raw)).toBe(expectedCrc);
        if (name === 'xl/worksheets/sheet1.xml') {
          sheetXml = raw.toString('utf8');
        }
        offset = dataStart + compSize;
      }

      expect(sheetXml).toContain('สวัสดีภาษาไทย 🚀');
      expect(sheetXml).toContain('ทดสอบ Unicode 100%');
    });
  });

  // ==========================================================================
  // 6. XLS Format Tests (XML Spreadsheet 2003 / SpreadsheetML)
  // ==========================================================================
  describe('6. XLS XML Spreadsheet 2003 Generation', () => {
    it('produces valid SpreadsheetML with Excel application PI and namespace', () => {
      const xls = exporter.generateXls({
        format: 'xls',
        rows: [{ id: 1, name: 'Item 1' }],
      });
      expect(xls).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xls).toContain('<?mso-application progid="Excel.Sheet"?>');
      expect(xls).toContain('<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"');
      expect(xls).toContain('<Worksheet ss:Name="Sheet1">');
      expect(xls).toContain('</Workbook>');
    });

    it('assigns correct ss:Type attributes for String, Number, Boolean, and DateTime', () => {
      const d = new Date('2026-11-13T08:00:00.000Z');
      const xls = exporter.generateXls({
        format: 'xls',
        rows: [
          {
            num: 42,
            flt: 3.14,
            big: 9007199254740993n,
            str: 'Special & <Safe>',
            bool: true,
            date: d,
            nil: null,
          },
        ],
      });

      expect(xls).toContain('<Cell><Data ss:Type="Number">42</Data></Cell>');
      expect(xls).toContain('<Cell><Data ss:Type="Number">3.14</Data></Cell>');
      expect(xls).toContain('<Cell><Data ss:Type="Number">9007199254740993</Data></Cell>');
      expect(xls).toContain(
        '<Cell><Data ss:Type="String">Special &amp; &lt;Safe&gt;</Data></Cell>'
      );
      expect(xls).toContain('<Cell><Data ss:Type="Boolean">1</Data></Cell>');
      expect(xls).toContain(
        '<Cell><Data ss:Type="DateTime">2026-11-13T08:00:00.000Z</Data></Cell>'
      );
      expect(xls).toContain('<Cell/>');
    });

    it('uses custom tableName for worksheet name', () => {
      const xls = exporter.generateXls({
        format: 'xls',
        tableName: 'MyReport',
        rows: [{ a: 1 }],
      });
      expect(xls).toContain('<Worksheet ss:Name="MyReport">');
    });

    it('handles invalid Date and preserves Thai Unicode/Emoji in XLS', () => {
      const xls = exporter.generateXls({
        format: 'xls',
        tableName: 'รายงาน',
        rows: [{ badDate: new Date('invalid'), text: 'สวัสดีภาษาไทย 🎉' }],
      });
      expect(xls).toContain('<Worksheet ss:Name="รายงาน">');
      expect(xls).toContain('<Cell/>');
      expect(xls).toContain('<Cell><Data ss:Type="String">สวัสดีภาษาไทย 🎉</Data></Cell>');
    });
  });

  // ==========================================================================
  // 7. Save Dialog & File Writing Flow Tests
  // ==========================================================================
  describe('7. File Writing & Dialog Flow', () => {
    it('writes directly to filePath when provided without invoking showSaveDialog', async () => {
      const target = path.join(tempDir, 'direct_output.csv');
      const result = await exporter.exportResult({
        format: 'csv',
        rows: [{ id: 1, name: 'Direct' }],
        filePath: target,
      });

      expect(dialog.showSaveDialog).not.toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(result.filePath).toBe(target);
      expect(result.rowCount).toBe(1);
      expect(result.fileSizeBytes).toBeGreaterThan(0);
      expect(fs.existsSync(target)).toBe(true);

      const content = fs.readFileSync(target, 'utf8');
      expect(content).toContain('id,name');
      expect(content).toContain('1,Direct');
    });

    it('writes binary XLSX directly to filePath', async () => {
      const target = path.join(tempDir, 'direct_output.xlsx');
      const result = await exporter.exportResult({
        format: 'xlsx',
        rows: [{ id: 1, name: 'Excel' }],
        filePath: target,
      });

      expect(result.success).toBe(true);
      expect(fs.existsSync(target)).toBe(true);
      const buf = fs.readFileSync(target);
      expect(buf.slice(0, 4).toString('binary')).toBe('PK\x03\x04');
    });

    it('invokes dialog.showSaveDialog when filePath is omitted with format-specific filters', async () => {
      const formats: ('csv' | 'json' | 'sql' | 'xlsx' | 'xls')[] = ['csv', 'json', 'sql', 'xlsx', 'xls'];

      for (const fmt of formats) {
        const target = path.join(tempDir, `dialog_saved.${fmt}`);
        (dialog.showSaveDialog as any).mockResolvedValueOnce({
          canceled: false,
          filePath: target,
        });

        const result = await exporter.exportResult({
          format: fmt,
          tableName: 'test_table',
          rows: [{ id: 1, val: 'ok' }],
        });

        expect(dialog.showSaveDialog).toHaveBeenCalledWith(
          undefined,
          expect.objectContaining({
            title: `Export to ${fmt.toUpperCase()}`,
            defaultPath: `test_table.${fmt}`,
            filters: expect.arrayContaining([
              expect.objectContaining({ extensions: [fmt] }),
            ]),
          })
        );
        expect(result.success).toBe(true);
        expect(fs.existsSync(target)).toBe(true);
      }
    });

    it('returns cancelled: true when user cancels save dialog', async () => {
      (dialog.showSaveDialog as any).mockResolvedValueOnce({
        canceled: true,
        filePath: undefined,
      });

      const result = await exporter.exportResult({
        format: 'sql',
        rows: [{ id: 1 }],
      });

      expect(result.success).toBe(false);
      expect(result.cancelled).toBe(true);
      expect(result.filePath).toBeUndefined();
    });

    it('creates missing nested parent directories automatically before writing', async () => {
      const nestedTarget = path.join(
        tempDir,
        'nested',
        'subfolder',
        'deep',
        'export.xls'
      );
      const result = await exporter.exportResult({
        format: 'xls',
        rows: [{ id: 1, status: 'ok' }],
        filePath: nestedTarget,
      });

      expect(result.success).toBe(true);
      expect(fs.existsSync(nestedTarget)).toBe(true);
    });

    it('handles unsupported format returning success: false with error', async () => {
      const result = await exporter.exportResult({
        format: 'unsupported_format' as any,
        rows: [{ id: 1 }],
        filePath: path.join(tempDir, 'out.txt'),
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Unsupported export format');
    });

    it('catches file system errors returning success: false with error message', async () => {
      // Create a file where a directory is expected to cause ENOTDIR / EEXIST
      const blockingFile = path.join(tempDir, 'blocking_file.txt');
      fs.writeFileSync(blockingFile, 'blocking content');
      const invalidPath = path.join(blockingFile, 'sub', 'file.csv');

      const result = await exporter.exportResult({
        format: 'csv',
        rows: [{ id: 1 }],
        filePath: invalidPath,
      });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('supports export() alias method', async () => {
      const target = path.join(tempDir, 'alias_output.csv');
      const result = await exporter.export({
        format: 'csv',
        rows: [{ id: 1, name: 'Alias' }],
        filePath: target,
      });

      expect(result.success).toBe(true);
      expect(fs.existsSync(target)).toBe(true);
    });
  });
});
