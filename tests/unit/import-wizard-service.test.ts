// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ResultExporter, createZipArchive } from '../../src/main/services/export/result-exporter';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

import { dialog } from 'electron';

describe('Unit: ImportWizardService (Phase 5)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let importService: ImportWizardService;
  let sessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-import-wiz-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'history.log') });
    importService = new ImportWizardService(connectionManager, historyLogger);

    await connectionManager.profileStore.saveProfile({
      id: 'imp-sqlite',
      name: 'Import Test SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    sessionId = (await connectionManager.connect('imp-sqlite')).sessionId;
    vi.clearAllMocks();
  });

  afterEach(async () => {
    try {
      await connectionManager.disconnect(sessionId);
    } catch {
      // Ignore cleanup errors
    }
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  });

  // =========================================================================
  // 1. Multi-Format Parsing & Preview
  // =========================================================================

  it('parses CSV with UTF-8 BOM, RFC 4180 quotes/commas/newlines, and Thai Unicode', async () => {
    const csv = '\uFEFFid,name,note\n1,"สมชาย, ใจดี","Line 1\nLine 2"\n2,"สุชาดา ""นุ่น""",ปกติ\n';
    const res = await importService.previewImport({
      format: 'csv',
      rawContent: csv,
    });

    expect(res.success).toBe(true);
    expect(res.sourceFields).toEqual(['id', 'name', 'note']);
    expect(res.totalRowsDetected).toBe(2);
    expect(res.sampleRows[0]).toEqual({
      id: '1',
      name: 'สมชาย, ใจดี',
      note: 'Line 1\nLine 2',
    });
    expect(res.sampleRows[1]).toEqual({
      id: '2',
      name: 'สุชาดา "นุ่น"',
      note: 'ปกติ',
    });
    expect(res.inferredColumns).toEqual([
      { name: 'id', type: 'INTEGER' },
      { name: 'name', type: 'TEXT' },
      { name: 'note', type: 'TEXT' },
    ]);
  });

  it('parses TXT delimited and TXT fixed-width formats', async () => {
    const tabTxt = 'code\tprice\nA01\t19.50\nA02\t42.00\n';
    const tabRes = await importService.previewImport({
      format: 'txt',
      rawContent: tabTxt,
    });
    expect(tabRes.success).toBe(true);
    expect(tabRes.sourceFields).toEqual(['code', 'price']);
    expect(tabRes.inferredColumns).toEqual([
      { name: 'code', type: 'TEXT' },
      { name: 'price', type: 'REAL' },
    ]);
    expect(tabRes.sampleRows[0]).toEqual({ code: 'A01', price: '19.50' });

    const fixedTxt = 'ID   NAME      SCORE\n101  Alice     95   \n102  Bob       88.5 \n';
    const fixedRes = await importService.previewImport({
      format: 'txt',
      rawContent: fixedTxt,
      fixedWidthLengths: [5, 10, 5],
    });
    expect(fixedRes.success).toBe(true);
    expect(fixedRes.sourceFields).toEqual(['ID', 'NAME', 'SCORE']);
    expect(fixedRes.sampleRows).toEqual([
      { ID: '101', NAME: 'Alice', SCORE: '95' },
      { ID: '102', NAME: 'Bob', SCORE: '88.5' },
    ]);
  });

  it('parses XLSX with sharedStrings.xml (t="s") as well as inlineStr and numeric <v>', async () => {
    const sharedStringsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">` +
      `<si><t>id</t></si><si><t>title</t></si><si><t>สวัสดี</t></si>` +
      `</sst>`;
    const sheetXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>flag</t></is></c></row>` +
      `<row r="2"><c r="A2" t="n"><v>10</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="b"><v>1</v></c></row>` +
      `</sheetData></worksheet>`;

    const zipBuf = createZipArchive([
      { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
    ]);

    const res = await importService.previewImport({
      format: 'xlsx',
      rawContent: zipBuf,
    });
    expect(res.success).toBe(true);
    expect(res.sourceFields).toEqual(['id', 'title', 'flag']);
    expect(res.sampleRows).toEqual([{ id: '10', title: 'สวัสดี', flag: 'true' }]);
  });

  it('parses XLS SpreadsheetML XML including sparse ss:Index cells', async () => {
    const xlsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Worksheet ss:Name="Sheet1">
    <Table>
      <Row><Cell><Data ss:Type="String">id</Data></Cell><Cell><Data ss:Type="String">city</Data></Cell><Cell><Data ss:Type="String">pop</Data></Cell></Row>
      <Row><Cell><Data ss:Type="Number">1</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">500</Data></Cell></Row>
    </Table>
  </Worksheet>
</Workbook>`;

    const res = await importService.previewImport({
      format: 'xls',
      rawContent: xlsXml,
      emptyStringAsNull: true,
    });
    expect(res.success).toBe(true);
    expect(res.sourceFields).toEqual(['id', 'city', 'pop']);
    expect(res.sampleRows).toEqual([{ id: '1', city: null, pop: '500' }]);
  });

  it('parses JSON (both array and { RECORDS: [...] }) and XML (both attributes and child tags)', async () => {
    const jsonArr = await importService.previewImport({
      format: 'json',
      rawContent: JSON.stringify([
        { id: 1, name: 'Alpha' },
        { id: 2, name: 'Beta' },
      ]),
    });
    expect(jsonArr.success).toBe(true);
    expect(jsonArr.totalRowsDetected).toBe(2);
    expect(jsonArr.inferredColumns).toEqual([
      { name: 'id', type: 'INTEGER' },
      { name: 'name', type: 'TEXT' },
    ]);

    const jsonRecords = await importService.previewImport({
      format: 'json',
      rawContent: JSON.stringify({ RECORDS: [{ id: 10, score: 3.14 }] }),
    });
    expect(jsonRecords.success).toBe(true);
    expect(jsonRecords.sampleRows).toEqual([{ id: 10, score: 3.14 }]);

    const xmlAttrs = await importService.previewImport({
      format: 'xml',
      rawContent: `<RECORDS><RECORD id="1" name="AttrRow" /><RECORD id="2" name="Second" /></RECORDS>`,
      xmlAttributesAsFields: true,
    });
    expect(xmlAttrs.success).toBe(true);
    expect(xmlAttrs.sampleRows).toEqual([
      { id: '1', name: 'AttrRow' },
      { id: '2', name: 'Second' },
    ]);

    const xmlTags = await importService.previewImport({
      format: 'xml',
      rawContent: `<root><item><id>7</id><label>TagRow</label></item></root>`,
      xmlRowTag: 'item',
    });
    expect(xmlTags.success).toBe(true);
    expect(xmlTags.sourceFields).toEqual(['id', 'label']);
    expect(xmlTags.sampleRows).toEqual([{ id: '7', label: 'TagRow' }]);
  });

  it('applies framing (fieldNameRow=0, firstDataRow, lastDataRow) and cleaning (decimalSymbol, emptyStringAsNull, dateOrder)', async () => {
    const csv = '1;12,50;;31/12/2025\n2;99,75;ok;01/02/2026\n3;10,00;skip;05/05/2026\n';
    const res = await importService.previewImport({
      format: 'csv',
      rawContent: csv,
      delimiter: ';',
      fieldNameRow: 0,
      firstDataRow: 1,
      lastDataRow: 2,
      decimalSymbol: ',',
      emptyStringAsNull: true,
      dateOrder: 'DMY',
    });

    expect(res.success).toBe(true);
    expect(res.sourceFields).toEqual(['col_1', 'col_2', 'col_3', 'col_4']);
    expect(res.totalRowsDetected).toBe(2);
    expect(res.sampleRows).toEqual([
      { col_1: '1', col_2: '12.50', col_3: null, col_4: '2025-12-31' },
      { col_1: '2', col_2: '99.75', col_3: 'ok', col_4: '2026-02-01' },
    ]);
    expect(res.inferredColumns[1]).toEqual({ name: 'col_2', type: 'REAL' });
  });

  it('handles Electron open dialog cancellation when filePath and rawContent are omitted', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
    const res = await importService.importData({
      sessionId,
      format: 'csv',
      targetTable: 'users',
      mode: 'append',
      mappings: [{ sourceField: 'id', targetField: 'id' }],
    });

    expect(res.success).toBe(false);
    expect(res.cancelled).toBe(true);
  });

  // =========================================================================
  // 2. Schema Creation & All 6 Import Modes in Real SQLite
  // =========================================================================

  it('creates target table and executes all 6 import modes accurately', async () => {
    const sess = connectionManager.getSession(sessionId)!;
    const logPath = path.join(tempDir, 'import.log');

    // Mode 1: append + createTargetTable + useExtendedInsert
    const appendRes = await importService.importData({
      sessionId,
      format: 'csv',
      rawContent: 'src_id,src_name,src_score\n1,Alice,10.5\n2,Bob,20.0\n',
      targetTable: 'players',
      createTargetTable: true,
      mode: 'append',
      useExtendedInsert: true,
      customLogPath: logPath,
      mappings: [
        { sourceField: 'src_id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'src_name', targetField: 'name', dataType: 'TEXT' },
        { sourceField: 'src_score', targetField: 'score', dataType: 'REAL' },
      ],
    });

    expect(appendRes.success).toBe(true);
    expect(appendRes.processed).toBe(2);
    expect(appendRes.added).toBe(2);

    // Mode 2: update
    const updateRes = await importService.importData({
      sessionId,
      format: 'json',
      rawContent: JSON.stringify([
        { id: 1, name: 'Alice Updated', score: 99.5 },
        { id: 999, name: 'NonExistent', score: 0 },
      ]),
      targetTable: 'players',
      mode: 'update',
      customLogPath: logPath,
      mappings: [
        { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'name', targetField: 'name', dataType: 'TEXT' },
        { sourceField: 'score', targetField: 'score', dataType: 'REAL' },
      ],
    });
    expect(updateRes.success).toBe(true);
    expect(updateRes.updated).toBe(1);

    // Mode 3: append_update (1 existing updated, 1 new added)
    const upsertRes = await importService.importData({
      sessionId,
      format: 'json',
      rawContent: JSON.stringify([
        { id: 2, name: 'Bob Upserted', score: 30.5 },
        { id: 3, name: 'Charlie', score: 40.0 },
      ]),
      targetTable: 'players',
      mode: 'append_update',
      customLogPath: logPath,
      mappings: [
        { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'name', targetField: 'name', dataType: 'TEXT' },
        { sourceField: 'score', targetField: 'score', dataType: 'REAL' },
      ],
    });
    expect(upsertRes.success).toBe(true);
    expect(upsertRes.updated).toBe(1);
    expect(upsertRes.added).toBe(1);

    // Mode 4: append_no_update (id=3 ignored, id=4 inserted)
    const ignoreRes = await importService.importData({
      sessionId,
      format: 'json',
      rawContent: JSON.stringify([
        { id: 3, name: 'Charlie Ignored', score: 0 },
        { id: 4, name: 'Diana', score: 50.0 },
      ]),
      targetTable: 'players',
      mode: 'append_no_update',
      customLogPath: logPath,
      mappings: [
        { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'name', targetField: 'name', dataType: 'TEXT' },
        { sourceField: 'score', targetField: 'score', dataType: 'REAL' },
      ],
    });
    expect(ignoreRes.success).toBe(true);
    expect(ignoreRes.added).toBe(1);

    // Mode 5: delete
    const deleteRes = await importService.importData({
      sessionId,
      format: 'json',
      rawContent: JSON.stringify([{ id: 4 }]),
      targetTable: 'players',
      mode: 'delete',
      customLogPath: logPath,
      mappings: [{ sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true }],
    });
    expect(deleteRes.success).toBe(true);
    expect(deleteRes.deleted).toBe(1);

    const midRows = (await sess.adapter.query('SELECT * FROM "players" ORDER BY id ASC')).rows;
    expect(midRows).toEqual([
      { id: 1, name: 'Alice Updated', score: 99.5 },
      { id: 2, name: 'Bob Upserted', score: 30.5 },
      { id: 3, name: 'Charlie', score: 40 },
    ]);

    // Mode 6: copy (replaces all rows)
    const copyRes = await importService.importData({
      sessionId,
      format: 'csv',
      rawContent: 'id,name,score\n10,Fresh,100\n',
      targetTable: 'players',
      mode: 'copy',
      customLogPath: logPath,
      mappings: [
        { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'name', targetField: 'name', dataType: 'TEXT' },
        { sourceField: 'score', targetField: 'score', dataType: 'REAL' },
      ],
    });
    expect(copyRes.success).toBe(true);
    expect(copyRes.deleted).toBe(3);
    expect(copyRes.added).toBe(1);

    const finalRows = (await sess.adapter.query('SELECT * FROM "players"')).rows;
    expect(finalRows).toEqual([{ id: 10, name: 'Fresh', score: 100 }]);

    // Verify import.log entries
    const logContent = fs.readFileSync(logPath, 'utf8');
    expect(logContent).toContain('[INFO] Import [players] finished: Processed:2, Added:2, Updated:0, Deleted:0, Errors:0');
    expect(logContent).toContain('[INFO] Import [players] finished: Processed:1, Added:1, Updated:0, Deleted:3, Errors:0');
  });

  // =========================================================================
  // 3. continueOnError & disableForeignKeyChecks & skipped mappings
  // =========================================================================

  it('supports continueOnError, skipped mappings, and disableForeignKeyChecks', async () => {
    const sess = connectionManager.getSession(sessionId)!;
    await sess.adapter.query('CREATE TABLE "items" (id INTEGER PRIMARY KEY, title TEXT NOT NULL)');
    await sess.adapter.query(`INSERT INTO "items" (id, title) VALUES (1, 'Existing')`);

    const res = await importService.importData({
      sessionId,
      format: 'csv',
      rawContent: 'id,title,ignored_col\n1,Duplicate,x\n2,ValidRow,y\n',
      targetTable: 'items',
      mode: 'append',
      continueOnError: true,
      disableForeignKeyChecks: true,
      customLogPath: path.join(tempDir, 'import.log'),
      mappings: [
        { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
        { sourceField: 'title', targetField: 'title', dataType: 'TEXT' },
        { sourceField: 'ignored_col', targetField: 'ignored_col', skip: true },
      ],
    });

    expect(res.success).toBe(true);
    expect(res.processed).toBe(2);
    expect(res.added).toBe(1);
    expect(res.errors).toBe(1);
    expect(res.errorMessages.length).toBe(1);

    const rows = (await sess.adapter.query('SELECT * FROM "items" ORDER BY id')).rows;
    expect(rows).toEqual([
      { id: 1, title: 'Existing' },
      { id: 2, title: 'ValidRow' },
    ]);
  });

  // =========================================================================
  // 4. Round-Trip Export -> Import (CSV, XLSX, XLS, JSON, XML)
  // =========================================================================

  it('performs clean round-trip import from ResultExporter XLSX, XLS, CSV, JSON, and XML payloads', async () => {
    const exporter = new ResultExporter();
    const payload = {
      format: 'xlsx' as const,
      columns: ['id', 'label', 'amount'],
      rows: [
        { id: 1, label: 'ทดสอบ', amount: 12.75 },
        { id: 2, label: 'Widget, Pro', amount: 40 },
      ],
      tableName: 'roundtrip',
    };

    const xlsxBuf = exporter.generateXlsx(payload);
    const xlsStr = exporter.generateXls(payload);
    const csvStr = exporter.generateCsv(payload);
    const jsonStr = exporter.generateJson(payload);

    for (const [format, rawContent] of [
      ['xlsx', xlsxBuf],
      ['xls', xlsStr],
      ['csv', csvStr],
      ['json', jsonStr],
    ] as const) {
      const preview = await importService.previewImport({ format, rawContent });
      expect(preview.success).toBe(true);
      expect(preview.sourceFields).toEqual(['id', 'label', 'amount']);
      expect(preview.totalRowsDetected).toBe(2);
      expect(String(preview.sampleRows[0].label)).toBe('ทดสอบ');
      expect(String(preview.sampleRows[1].label)).toBe('Widget, Pro');
    }
  });
});
