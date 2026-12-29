import { describe, it, expect } from 'vitest';
import { ImportWizardService, parseXlsxBuffer } from '../../src/main/services/wizard/import-wizard-service';

/** A zip of stored (uncompressed) entries, which is all the parser needs */
function zip(files: Record<string, string>): Buffer {
  return Buffer.concat(
    Object.entries(files).map(([name, text]) => {
      const data = Buffer.from(text);
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt32LE(data.length, 18);
      header.writeUInt32LE(data.length, 22);
      header.writeUInt16LE(Buffer.byteLength(name), 26);
      return Buffer.concat([header, Buffer.from(name), data]);
    })
  );
}

const styles = `<styleSheet><numFmts>
  <numFmt numFmtId="164" formatCode="m/d/yyyy\\ h:mm:ss"/>
  <numFmt numFmtId="165" formatCode="[$-107041E]d mmmm bbbb;@"/>
  <numFmt numFmtId="166" formatCode="0.00 &quot;days&quot;"/>
  <numFmt numFmtId="167" formatCode="[h]:mm"/>
  </numFmts>
  <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>
  <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="165"/>
  <xf numFmtId="166"/><xf numFmtId="167"/><xf numFmtId="20"/></cellXfs></styleSheet>`;

function read(cells: [style: number, value: string, type?: string][], extra: Record<string, string> = {}): string[] {
  const row = cells
    .map(([s, v, t]) => `<c s="${s}"${t ? ` t="${t}"` : ''}><v>${v}</v></c>`)
    .join('');
  return parseXlsxBuffer(
    zip({
      'xl/styles.xml': styles,
      'xl/sharedStrings.xml': '<sst><si><t>text</t></si></sst>',
      'xl/worksheets/sheet1.xml': `<sheetData><row>${row}</row></sheetData>`,
      ...extra,
    })
  )[0];
}

describe('xlsx date cells', () => {
  it('turns a serial with a date style into ISO text', () => {
    expect(
      read([
        [1, '46090.625'],
        [2, '46090'],
        [3, '46090'],
        [4, '46090'],
        [2, '46090.5'],
        [7, '0.625'],
        [1, '46090.624999999'],
      ])
    ).toEqual([
      '2026-03-09 15:00:00',
      '2026-03-09',
      '2026-03-09 00:00:00',
      '2026-03-09',
      '2026-03-09 12:00:00',
      '15:00:00',
      '2026-03-09 15:00:00',
    ]);
  });

  it('leaves other numbers and text alone', () => {
    expect(read([[0, '46090.625'], [5, '46090'], [6, '1.5'], [2, '0', 's'], [2, 'n/a', 'str'], [2, '-1']])).toEqual([
      '46090.625',
      '46090',
      '1.5',
      'text',
      'n/a',
      '-1',
    ]);
  });

  it('handles the 1900 and 1904 date systems', () => {
    expect(read([[2, '59'], [2, '61']])).toEqual(['1900-02-28', '1900-03-01']);
    expect(read([[2, '44628']], { 'xl/workbook.xml': '<workbook><workbookPr date1904="1"/></workbook>' })).toEqual([
      '2026-03-09',
    ]);
  });
});

describe('date text with more than one space before the time', () => {
  it('is normalised like any other', async () => {
    const service = new ImportWizardService({} as any);
    const res = await service.previewImport({
      format: 'csv',
      rawContent: 'at\n12/29/2026  15:00:00\n',
      dateOrder: 'auto',
    });
    expect(res.sampleRows).toEqual([{ at: '2026-12-29 15:00:00' }]);
  });
});
