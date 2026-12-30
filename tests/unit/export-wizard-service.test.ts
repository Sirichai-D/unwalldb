// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as zlib from 'node:zlib';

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
import {
  ExportWizardService,
  applyTimestampToFilename,
  formatTimestampToken,
} from '../../src/main/services/wizard/export-wizard-service';
import { UTF8_BOM } from '../../src/main/services/export/result-exporter';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

/**
 * Minimal PKZip Local File Header reader for verifying multi-sheet .xlsx archives.
 */
function unzipEntries(buf: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buf.toString('utf8', nameStart, nameStart + nameLen);
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compressedSize;
    const rawSlice = buf.subarray(dataStart, dataEnd);
    const content =
      method === 8 ? zlib.inflateRawSync(rawSlice).toString('utf8') : rawSlice.toString('utf8');
    entries[name] = content;
    offset = dataEnd;
  }
  return entries;
}

describe('Unit: ExportWizardService (7 Formats, Multi-Table, Zero-Dep)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let exportService: ExportWizardService;
  let sqliteSessionId: string;
  let logPath: string;

  const sampleUsers = [
    { id: 1, name: 'สมชาย ใจดี', balance: 0, active: true },
    { id: 2, name: 'Alice, "Bob"', balance: 150.5, active: false },
  ];
  const sampleOrders = [
    { order_id: 101, item: 'กาแฟเย็น', qty: 2 },
    { order_id: 102, item: 'Tea', qty: 0 },
  ];

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-exp-wiz-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    logPath = path.join(tempDir, 'logs', 'export.log');
    vi.clearAllMocks();

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'history.log') });
    exportService = new ExportWizardService(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'mem-sqlite-exp-wiz',
      name: 'Memory SQLite Export',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.profileStore.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sqliteSessionId = connResult.sessionId;
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it('exports CSV with UTF-8 BOM, RFC 4180 escaping, Thai Unicode, column projection, blankIfZero, and export.log', async () => {
    const outPath = path.join(tempDir, 'users.csv');
    const res = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'csv',
      tables: [{ tableName: 'users', selectedColumns: ['name', 'balance'], rows: sampleUsers }],
      filePath: outPath,
      blankIfZero: true,
      customLogPath: logPath,
    });

    expect(res.success).toBe(true);
    expect(res.filesCreated).toEqual([outPath]);
    expect(res.totalRowsExported).toBe(2);
    expect(res.tablesExported).toBe(1);

    const content = fs.readFileSync(outPath, 'utf8');
    expect(content.startsWith(UTF8_BOM)).toBe(true);
    expect(content).toContain('name,balance');
    expect(content).toContain('สมชาย ใจดี,'); // 0 became ''
    expect(content).toContain('"Alice, ""Bob""",150.5');

    const logContent = fs.readFileSync(logPath, 'utf8');
    expect(logContent).toMatch(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[INFO\] Exported \[users\] to .*users\.csv/);
  });

  it('exports TXT in both delimited and fixed-width modes', async () => {
    const delimPath = path.join(tempDir, 'users_delim.txt');
    const res1 = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'txt',
      delimiter: '|',
      tables: [{ tableName: 'users', selectedColumns: ['id', 'name'], rows: sampleUsers }],
      filePath: delimPath,
      customLogPath: logPath,
    });
    expect(res1.success).toBe(true);
    const delimText = fs.readFileSync(delimPath, 'utf8');
    expect(delimText).toContain('id|name');
    expect(delimText).toContain('1|สมชาย ใจดี');

    const fixedPath = path.join(tempDir, 'users_fixed.txt');
    const res2 = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'txt',
      fixedWidth: true,
      fixedWidthPadding: 2,
      tables: [{ tableName: 'users', selectedColumns: ['id', 'balance'], rows: sampleUsers }],
      filePath: fixedPath,
      customLogPath: logPath,
    });
    expect(res2.success).toBe(true);
    const fixedLines = fs.readFileSync(fixedPath, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    expect(fixedLines.length).toBe(3);
    // All lines should have uniform padded length
    expect(fixedLines[0].length).toBe(fixedLines[1].length);
    expect(fixedLines[1].length).toBe(fixedLines[2].length);
  });

  it('exports multi-sheet .xlsx workbook (combineIntoSingleFile) and verifies PKZip XML entries', async () => {
    const outPath = path.join(tempDir, 'multi.xlsx');
    const res = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'xlsx',
      combineIntoSingleFile: true,
      tables: [
        { tableName: 'users', rows: sampleUsers },
        { tableName: 'orders', rows: sampleOrders },
      ],
      filePath: outPath,
      customLogPath: logPath,
    });

    expect(res.success).toBe(true);
    expect(res.tablesExported).toBe(2);
    expect(res.totalRowsExported).toBe(4);

    const entries = unzipEntries(fs.readFileSync(outPath));
    expect(entries['[Content_Types].xml']).toContain('/xl/worksheets/sheet1.xml');
    expect(entries['[Content_Types].xml']).toContain('/xl/worksheets/sheet2.xml');
    expect(entries['xl/workbook.xml']).toContain('name="users"');
    expect(entries['xl/workbook.xml']).toContain('name="orders"');
    expect(entries['xl/_rels/workbook.xml.rels']).toContain('worksheets/sheet1.xml');
    expect(entries['xl/_rels/workbook.xml.rels']).toContain('worksheets/sheet2.xml');
    expect(entries['xl/worksheets/sheet1.xml']).toContain('สมชาย ใจดี');
    expect(entries['xl/worksheets/sheet2.xml']).toContain('กาแฟเย็น');
  });

  it('exports multi-sheet .xls SpreadsheetML workbook', async () => {
    const outPath = path.join(tempDir, 'multi.xls');
    const res = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'xls',
      combineIntoSingleFile: true,
      tables: [
        { tableName: 'users', rows: sampleUsers },
        { tableName: 'orders', rows: sampleOrders },
      ],
      filePath: outPath,
      customLogPath: logPath,
    });

    expect(res.success).toBe(true);
    const xml = fs.readFileSync(outPath, 'utf8');
    expect(xml).toContain('<Worksheet ss:Name="users">');
    expect(xml).toContain('<Worksheet ss:Name="orders">');
    expect(xml).toContain('สมชาย ใจดี');
    expect(xml).toContain('กาแฟเย็น');
  });

  it('exports JSON in both array and RECORDS styles (BigInt/Date safe)', async () => {
    const arrPath = path.join(tempDir, 'arr.json');
    await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'json',
      jsonStyle: 'array',
      tables: [{ tableName: 'events', rows: [{ id: BigInt(999), name: 'Launch' }] }],
      filePath: arrPath,
      customLogPath: logPath,
    });
    expect(JSON.parse(fs.readFileSync(arrPath, 'utf8'))).toEqual([{ id: '999', name: 'Launch' }]);

    const recPath = path.join(tempDir, 'rec.json');
    await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'json',
      jsonStyle: 'records',
      tables: [{ tableName: 'orders', rows: sampleOrders }],
      filePath: recPath,
      customLogPath: logPath,
    });
    const parsedRec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
    expect(parsedRec).toHaveProperty('RECORDS');
    expect(parsedRec.RECORDS.length).toBe(2);
  });

  it('exports XML in both attributes and child-tags styles', async () => {
    const attrPath = path.join(tempDir, 'attr.xml');
    await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'xml',
      xmlStyle: 'attributes',
      tables: [{ tableName: 'orders', rows: sampleOrders }],
      filePath: attrPath,
      customLogPath: logPath,
    });
    const attrXml = fs.readFileSync(attrPath, 'utf8');
    expect(attrXml).toContain('<RECORD order_id="101" item="กาแฟเย็น" qty="2"/>');

    const tagPath = path.join(tempDir, 'tags.xml');
    await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'xml',
      xmlStyle: 'tags',
      tables: [{ tableName: 'orders', rows: sampleOrders }],
      filePath: tagPath,
      customLogPath: logPath,
    });
    const tagXml = fs.readFileSync(tagPath, 'utf8');
    expect(tagXml).toContain('<order_id>101</order_id>');
    expect(tagXml).toContain('<item>กาแฟเย็น</item>');
  });

  it('exports HTML and dialect-aware SQL INSERTs from a real SQLite table', async () => {
    const session = connectionManager.getSession(sqliteSessionId)!;
    await session.adapter.query('CREATE TABLE products (id INTEGER, title TEXT, price REAL);');
    await session.adapter.query("INSERT INTO products VALUES (1, 'สมุดโน้ต', 45.5);");

    const outDir = path.join(tempDir, 'multi_out');
    const htmlRes = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'html',
      tables: [{ tableName: 'products' }],
      outputDir: outDir,
      customLogPath: logPath,
    });
    expect(htmlRes.success).toBe(true);
    const html = fs.readFileSync(htmlRes.filesCreated[0], 'utf8');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<td>สมุดโน้ต</td>');

    const sqlRes = await exportService.exportData({
      sessionId: sqliteSessionId,
      dialect: 'mysql',
      format: 'sql',
      tables: [{ tableName: 'products' }],
      outputDir: outDir,
      customLogPath: logPath,
    });
    expect(sqlRes.success).toBe(true);
    const sql = fs.readFileSync(sqlRes.filesCreated[0], 'utf8');
    expect(sql).toContain('INSERT INTO `products` (`id`, `title`, `price`) VALUES');
    expect(sql).toContain("(1, 'สมุดโน้ต', 45.5)");
  });

  it('applies timestamp formats to filenames and handles dialog cancellation', async () => {
    const fixedDate = new Date(2026, 10, 16, 9, 5, 3); // 2026-11-16 09:05:03
    expect(formatTimestampToken('YYYYMMDD', fixedDate)).toBe('20261116');
    expect(formatTimestampToken('YYYYMMDDHHNNSS', fixedDate)).toBe('20261116090503');
    expect(formatTimestampToken('YYYY-MM-DD', fixedDate)).toBe('2026-11-16');
    expect(formatTimestampToken('YYYY-MM-DD-HHNNSS', fixedDate)).toBe('2026-11-16-090503');
    expect(applyTimestampToFilename('/tmp/users.csv', 'YYYYMMDD', fixedDate)).toBe(
      path.join('/tmp', 'users_20261116.csv')
    );

    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true } as any);
    const cancelRes = await exportService.exportData({
      sessionId: sqliteSessionId,
      format: 'csv',
      tables: [{ tableName: 'users', rows: sampleUsers }],
    });
    expect(cancelRes.success).toBe(false);
    expect(cancelRes.cancelled).toBe(true);
  });
});
