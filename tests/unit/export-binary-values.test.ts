// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { parseXlsxBuffer } from '../../src/main/services/wizard/import-wizard-service';
import {
  ResultExporter,
  escapeCsvField,
  formatSqlValue,
  jsonSafeReplacer,
} from '../../src/main/services/export/result-exporter';
import { createSpreadsheetWriter } from '../../src/main/services/export/spreadsheet-stream-writer';
import { QueryExecutor } from '../../src/main/services/query/query-executor';

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

const bytes = () => [Buffer.from([0x01, 0xab]), new Uint8Array([0x01, 0xab])];
const xmlCells = (xml: string) => [...xml.matchAll(/<Data[^>]*>([^<]*)<\/Data>/g)].map((m) => m[1]);

describe('Binary values in exports', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-bin-'));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes Buffer and Uint8Array as hex in CSV, JSON and SQL literals', () => {
    for (const value of bytes()) {
      expect(escapeCsvField(value)).toBe('01ab');
      expect(JSON.stringify({ b: value }, jsonSafeReplacer)).toBe('{"b":"01ab"}');
      expect(formatSqlValue(value, 'mysql')).toBe("X'01ab'");
      expect(formatSqlValue(value, 'sqlite')).toBe("X'01ab'");
      expect(formatSqlValue(value, 'postgres')).toBe("'\\x01ab'");
    }
  });

  it('writes hex in the query-result XLSX/XLS generators and the streaming writer', async () => {
    const exporter = new ResultExporter();
    for (const value of bytes()) {
      const payload = { tableName: 't', columns: ['b'], rows: [{ b: value }] } as any;
      expect(parseXlsxBuffer(exporter.generateXlsx(payload))[1]).toEqual(['01ab']);
      expect(xmlCells(exporter.generateXls(payload))).toEqual(['b', '01ab']);

      for (const format of ['xlsx', 'xls'] as const) {
        const file = path.join(os.tmpdir(), `unwalldb-bin-stream-${process.pid}.${format}`);
        const handle = await fs.promises.open(file, 'w');
        const writer = await createSpreadsheetWriter(format, handle, { tableName: 't' });
        await writer.writeRows(['b'], [{ b: value }]);
        await writer.finish();
        await handle.close();
        const written = fs.readFileSync(file);
        fs.rmSync(file);
        if (format === 'xlsx') expect(parseXlsxBuffer(written)[1]).toEqual(['01ab']);
        else expect(xmlCells(written.toString('utf8'))).toEqual(['b', '01ab']);
      }
    }
  });

  it('exports a SQLite BLOB as hex from the wizard, and cuts a long one without a stray quote', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const manager = new ConnectionManager();
    await manager.profileStore.saveProfile({ id: 'bin', name: 'bin', dialect: 'sqlite', filePath: ':memory:' });
    const { sessionId } = await manager.connect('bin');
    const { adapter } = manager.getSessionFor(sessionId)!;
    await adapter.query('CREATE TABLE t (b BLOB)');
    await adapter.query("INSERT INTO t VALUES (X'01AB'), (zeroblob(20000))");
    const service = new ExportWizardService(manager);
    const long = '0'.repeat(32767);

    for (const format of ['csv', 'txt', 'xml', 'html', 'json', 'sql', 'xlsx', 'xls'] as const) {
      const filePath = path.join(dir, `out.${format}`);
      const res = await service.exportData({
        sessionId,
        format,
        tables: [{ tableName: 't' }],
        filePath,
        customLogPath: path.join(dir, 'LogExport.txt'),
      });
      expect(res.errors).toEqual([]);
      if (format === 'xlsx') {
        const cells = parseXlsxBuffer(fs.readFileSync(filePath));
        expect(cells[1]).toEqual(['01ab']);
        expect(cells[2][0]).toBe(long);
      } else {
        const text = fs.readFileSync(filePath, 'utf8');
        expect(text, format).toContain('01ab');
        expect(text, format).not.toContain('&quot;01ab');
        expect(text, format).not.toContain('"Buffer"');
        expect(text, format).not.toContain('"0": 1');
        expect(text, format).not.toContain('{""0"":1');
        if (format === 'xls') expect(xmlCells(text)).toContain(long);
      }
    }
    await manager.disconnect(sessionId);
  });

  it('cuts a long BLOB without a stray quote in a query-result XLSX export', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const manager = new ConnectionManager();
    await manager.profileStore.saveProfile({ id: 'binq', name: 'binq', dialect: 'sqlite', filePath: ':memory:' });
    const { sessionId } = await manager.connect('binq');
    const filePath = path.join(dir, 'q.xlsx');
    const res = await new QueryExecutor(manager).exportQueryResult({
      sessionId,
      sql: 'SELECT zeroblob(20000) AS b',
      format: 'xlsx',
      tableName: 't',
      filePath,
    });
    await manager.disconnect(sessionId);
    expect(res.truncatedCells).toBe(1);
    expect(parseXlsxBuffer(fs.readFileSync(filePath))[1]).toEqual(['0'.repeat(32767)]);
  });
});
