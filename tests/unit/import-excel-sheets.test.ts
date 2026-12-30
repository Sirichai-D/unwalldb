import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { readBiffWorkbook } from '../../src/main/services/wizard/xls-biff-reader';
import { createSpreadsheetWriter } from '../../src/main/services/export/spreadsheet-stream-writer';
import type { ImportPreviewOptions } from '../../src/shared/types/import-export-wizard';

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/excel/two-sheets.xls'));
const service = new ImportWizardService({} as any);
const preview = (rawContent: Buffer, format: 'xls' | 'xlsx', more: Partial<ImportPreviewOptions> = {}) =>
  service.previewImport({ rawContent, format, ...more });

/** A BIFF record */
function rec(id: number, ...body: Buffer[]): Buffer {
  const data = Buffer.concat(body);
  const head = Buffer.alloc(4);
  head.writeUInt16LE(id, 0);
  head.writeUInt16LE(data.length, 2);
  return Buffer.concat([head, data]);
}
const u16 = (...v: number[]) => Buffer.from(v.flatMap((n) => [n & 0xff, (n >> 8) & 0xff]));
const u32 = (n: number) => u16(n & 0xffff, n >>> 16);
const f64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(n);
  return b;
};
const text = (s: string) => Buffer.concat([u16(s.length), Buffer.from([1]), Buffer.from(s, 'utf16le')]);

/** A compound file holding one stream below 4096 bytes, so it lives in the mini stream */
function compound(name: string, stream: Buffer): Buffer {
  const minis = Math.ceil(stream.length / 64);
  const bodySectors = Math.ceil((minis * 64) / 512);
  const header = Buffer.alloc(512, 0xff);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header);
  header.fill(0, 8, 76);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); // one FAT sector
  header.writeUInt32LE(1, 48); // directory
  header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(2, 60); // mini FAT
  header.writeUInt32LE(0xfffffffe, 68);

  const fat = Buffer.alloc(512, 0xff);
  [0xfffffffd, 0xfffffffe, 0xfffffffe].forEach((v, i) => fat.writeUInt32LE(v, i * 4));
  for (let i = 0; i < bodySectors; i++) {
    fat.writeUInt32LE(i === bodySectors - 1 ? 0xfffffffe : 4 + i, (3 + i) * 4);
  }
  const entry = (label: string, type: number, start: number, size: number) => {
    const b = Buffer.alloc(128);
    b.write(label, 0, 'utf16le');
    b.writeUInt16LE((label.length + 1) * 2, 64);
    b[66] = type;
    b.writeUInt32LE(start, 116);
    b.writeUInt32LE(size, 120);
    return b;
  };
  const directory = Buffer.concat([entry('Root Entry', 5, 3, minis * 64), entry(name, 2, 0, stream.length)], 512);
  const miniFat = Buffer.alloc(512, 0xff);
  for (let i = 0; i < minis; i++) miniFat.writeUInt32LE(i === minis - 1 ? 0xfffffffe : i + 1, i * 4);
  return Buffer.concat([header, fat, directory, miniFat, Buffer.concat([stream], bodySectors * 512)]);
}

/** A one-sheet BIFF8 workbook around the given cell records */
function workbook(cells: Buffer[], globals: Buffer[] = []): Buffer {
  const bof = (type: number) => rec(0x0809, u16(0x0600, type, 0, 0));
  const sheet = (offset: number) => rec(0x0085, u32(offset), Buffer.from([0, 0, 1, 0]), Buffer.from('S'));
  const head = [bof(5), ...globals];
  const size = Buffer.concat([...head, sheet(0), rec(0x000a)]).length;
  return compound('Workbook', Buffer.concat([...head, sheet(size), rec(0x000a), bof(0x10), ...cells, rec(0x000a)]));
}

describe('binary .xls (Excel 97-2003)', () => {
  it('reads values, dates, Thai text and skipped rows as the .xlsx reader writes them', () => {
    const { sheets, sheet, grid } = readBiffWorkbook(fixture);
    expect(sheets).toEqual(['Orders', 'ข้อมูลเพิ่ม']);
    expect(sheet).toBe('Orders');
    expect(grid).toEqual([
      ['id', 'name', 'qty', 'price', 'day', 'at', 'ok', 'note'],
      ['1', 'สมชาย', '-5', '6092.38', '2026-03-09', '2026-03-09 15:00:00', 'true', ''],
      ['1234567890123', '4/21/2024  00:00:00', '', '0.1'],
    ]);
  });

  it('reads the chosen sheet, with shared strings split over several records', () => {
    const { grid } = readBiffWorkbook(fixture, 'ข้อมูลเพิ่ม');
    expect(grid).toHaveLength(61);
    for (let i = 0; i < 60; i++) {
      expect(grid[i + 1][0]).toBe((i % 2 ? 'ก' : 'x').repeat(150 + i) + i);
    }
  });

  it('reads compact number records, formula results and a small stream', () => {
    const rk = (n: number, per100 = false) => u32(((n << 2) | 2 | (per100 ? 1 : 0)) >>> 0);
    const formula = (col: number, result: Buffer) => rec(0x0006, u16(0, col, 0), result, Buffer.alloc(8));
    const special = (type: number, value = 0) => Buffer.from([type, 0, value, 0, 0, 0, 0xff, 0xff]);
    const { grid } = readBiffWorkbook(
      workbook([
        rec(0x027e, u16(0, 0, 0), rk(-7)),
        rec(0x027e, u16(0, 1, 0), rk(12345, true)),
        rec(0x00bd, u16(0, 2), u16(0), rk(1), u16(0), rk(2), u16(3)),
        formula(4, f64(2.5)),
        formula(5, special(0)),
        rec(0x0207, text('ผลลัพธ์')),
        formula(6, special(1, 1)),
        formula(7, special(2, 0x2a)),
        rec(0x0205, u16(0, 8, 0), Buffer.from([0x07, 1])),
      ])
    );
    expect(grid).toEqual([['-7', '123.45', '1', '2', '2.5', 'ผลลัพธ์', 'true', '#N/A', '#DIV/0!']]);
  });

  it('honours the 1904 date system', () => {
    const cells = [rec(0x0203, u16(0, 0, 0), f64(1))];
    const globals = [rec(0x0022, u16(1)), rec(0x00e0, u16(0, 14), Buffer.alloc(16))];
    expect(readBiffWorkbook(workbook(cells, globals)).grid).toEqual([['1904-01-02']]);
  });

  it('says why a workbook cannot be read', () => {
    expect(() => readBiffWorkbook(workbook([], [rec(0x002f, u16(1))]))).toThrow(/password/);
    expect(() => readBiffWorkbook(compound('Book', Buffer.alloc(8)))).toThrow(/5\.0\/95/);
    expect(() => readBiffWorkbook(compound('Other', Buffer.alloc(8)))).toThrow(/no Excel workbook/);
    expect(() => readBiffWorkbook(fixture.subarray(0, 2000))).toThrow(/damaged/);
  });
});

describe('import preview of Excel files', () => {
  it('lists the sheets and previews the chosen one, whichever Excel extension was picked', async () => {
    for (const format of ['xls', 'xlsx'] as const) {
      const res = await preview(fixture, format, { sheetName: 'ข้อมูลเพิ่ม' });
      expect(res.sheets).toEqual(['Orders', 'ข้อมูลเพิ่ม']);
      expect(res.sheet).toBe('ข้อมูลเพิ่ม');
      expect(res.sourceFields).toEqual(['text']);
      expect(res.totalRowsDetected).toBe(60);
    }
  });

  it('fails on a missing sheet or a file that is no workbook, instead of showing other or no rows', async () => {
    expect((await preview(fixture, 'xls', { sheetName: 'Nope' })).error).toBe('Sheet "Nope" is not in this file.');
    const html = await preview(Buffer.from('<html><table><tr><td>1</td></tr></table></html>'), 'xls');
    expect(html.success).toBe(false);
    expect(html.error).toMatch(/not an Excel workbook/);
  });

  it('reads .xlsx sheets in tab order, not file order', async () => {
    const zip = (files: Record<string, string>) =>
      Buffer.concat(
        Object.entries(files).map(([name, body]) => {
          const data = Buffer.from(body);
          const header = Buffer.alloc(30);
          header.writeUInt32LE(0x04034b50, 0);
          header.writeUInt32LE(data.length, 18);
          header.writeUInt32LE(data.length, 22);
          header.writeUInt16LE(Buffer.byteLength(name), 26);
          return Buffer.concat([header, Buffer.from(name), data]);
        })
      );
    const cell = (v: string) => `<sheetData><row><c t="inlineStr"><is><t>${v}</t></is></c></row></sheetData>`;
    const file = zip({
      'xl/workbook.xml':
        '<workbook><sheets><sheet name="Second &amp; first" sheetId="2" r:id="rId2"/>' +
        '<sheet name="Chart" sheetId="3" r:id="rId3"/><sheet name="One" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>' +
        '<Relationship Id="rId3" Target="chartsheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': cell('from one'),
      'xl/worksheets/sheet2.xml': cell('from second'),
    });
    const first = await preview(file, 'xlsx', { fieldNameRow: 0 });
    expect(first.sheets).toEqual(['Second & first', 'One']);
    expect(Object.values(first.sampleRows[0])).toEqual(['from second']);
    const one = await preview(file, 'xlsx', { fieldNameRow: 0, sheetName: 'One' });
    expect(Object.values(one.sampleRows[0])).toEqual(['from one']);
  });

  it('picks a worksheet of Excel 2003 XML by name', async () => {
    const sheet = (name: string, value: string) =>
      `<Worksheet ss:Name="${name}"><Table><Row><Cell><Data ss:Type="String">${value}</Data></Cell></Row></Table></Worksheet>`;
    const file = Buffer.from(`<?xml version="1.0"?><Workbook>${sheet('one', 'a')}${sheet('two &amp; more', 'b')}</Workbook>`);
    const res = await preview(file, 'xls', { fieldNameRow: 0, sheetName: 'two & more' });
    expect(res.sheets).toEqual(['one', 'two & more']);
    expect(Object.values(res.sampleRows[0])).toEqual(['b']);
  });

  it.each(['xls', 'xlsx'] as const)('reads back the app\'s own %s export', async (format) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-sheets-'));
    try {
      const file = path.join(dir, `out.${format}`);
      const handle = await fs.promises.open(file, 'w');
      const writer = await createSpreadsheetWriter(format, handle, { tableName: 'first' });
      await writer.writeRows(['a'], [{ a: 'x' }]);
      await writer.finish();
      await handle.close();
      const res = await preview(fs.readFileSync(file), format);
      expect(res.sheets).toEqual(['first']);
      expect(res.sampleRows).toEqual([{ a: 'x' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
