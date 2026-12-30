// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: Phase 2 Streaming Export/Import Wizard & Chunked Data Sync', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let exportService: ExportWizardService;
  let importService: ImportWizardService;
  let syncService: StructureDataSyncService;
  let sourceSessionId: string;
  let targetSessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-phase2-stream-'));
    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({
      logDirectory: path.join(tempDir, 'logs'),
      logFileName: 'LogHistory.txt',
    });
    tableManager = new TableManager(connectionManager, historyLogger);
    exportService = new ExportWizardService(connectionManager, historyLogger);
    importService = new ImportWizardService(connectionManager, historyLogger);
    syncService = new StructureDataSyncService(connectionManager, tableManager, historyLogger);

    const srcProfile: ConnectionProfile = {
      id: 'p2-src-sqlite',
      name: 'Phase 2 Source SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    const tgtProfile: ConnectionProfile = {
      id: 'p2-tgt-sqlite',
      name: 'Phase 2 Target SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(srcProfile);
    await connectionManager.saveProfile(tgtProfile);

    sourceSessionId = (await connectionManager.connect(srcProfile.id)).sessionId;
    targetSessionId = (await connectionManager.connect(tgtProfile.id)).sessionId;
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  describe('ExportWizardService chunked streaming', () => {
    beforeEach(async () => {
      const session = connectionManager.getSession(sourceSessionId)!;
      await session.adapter.query(
        'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, qty INTEGER);'
      );
      const values = Array.from({ length: 7 }, (_, i) => `(${i + 1}, 'Item ${i + 1}', ${i === 0 ? 0 : i * 10})`).join(', ');
      await session.adapter.query(`INSERT INTO items (id, name, qty) VALUES ${values};`);
    });

    it('streams DB-backed CSV export in chunks and writes valid BOM + rows', async () => {
      const session = connectionManager.getSession(sourceSessionId)!;
      const streamSpy = vi.spyOn(session.adapter as any, 'streamQuery');
      const outPath = path.join(tempDir, 'items.csv');

      const res = await exportService.exportData({
        sessionId: sourceSessionId,
        format: 'csv',
        tables: [{ tableName: 'items', selectedColumns: ['id', 'name', 'qty'] }],
        filePath: outPath,
        chunkSize: 3,
        blankIfZero: true,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });

      expect(res.success).toBe(true);
      expect(res.totalRowsExported).toBe(7);
      expect(res.filesCreated).toEqual([outPath]);

      expect(streamSpy.mock.calls.map((call) => [call[0], (call[2] as any).batchSize])).toEqual([
        ['SELECT "id", "name", "qty" FROM "items"', 3],
      ]);

      const content = fs.readFileSync(outPath, 'utf8');
      expect(content.startsWith('\uFEFFid,name,qty\r\n')).toBe(true);
      const lines = content.slice(1).trim().split('\r\n');
      expect(lines.length).toBe(8); // header + 7 rows
      expect(lines[1]).toBe('1,Item 1,'); // blankIfZero applied on qty=0
      expect(lines[7]).toBe('7,Item 7,60');
    });

    it('streams DB-backed JSON (array & records) and SQL exports in chunks with valid output', async () => {
      const jsonPath = path.join(tempDir, 'items.json');
      const jsonRes = await exportService.exportData({
        sessionId: sourceSessionId,
        format: 'json',
        jsonStyle: 'records',
        tables: [{ tableName: 'items' }],
        filePath: jsonPath,
        chunkSize: 2,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });
      expect(jsonRes.success).toBe(true);
      expect(jsonRes.totalRowsExported).toBe(7);
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      expect(Array.isArray(parsed.RECORDS)).toBe(true);
      expect(parsed.RECORDS).toHaveLength(7);
      expect(parsed.RECORDS[6]).toEqual({ id: 7, name: 'Item 7', qty: 60 });

      const sqlPath = path.join(tempDir, 'items.sql');
      const sqlRes = await exportService.exportData({
        sessionId: sourceSessionId,
        format: 'sql',
        tables: [{ tableName: 'items' }],
        filePath: sqlPath,
        chunkSize: 4,
        customLogPath: path.join(tempDir, 'LogExport.txt'),
      });
      expect(sqlRes.success).toBe(true);
      expect(sqlRes.totalRowsExported).toBe(7);
      const sqlContent = fs.readFileSync(sqlPath, 'utf8');
      expect((sqlContent.match(/INSERT INTO "items"/g) || []).length).toBe(2);
      expect(sqlContent).toContain("(7, 'Item 7', 60);");
    });
  });

  describe('ImportWizardService bounded preview & streaming CSV import', () => {
    it('reads at most 256KB in previewImport for large CSV files instead of readFile', async () => {
      const largeCsvPath = path.join(tempDir, 'large_preview.csv');
      const lines = ['id,payload'];
      const pad = 'x'.repeat(200);
      for (let i = 1; i <= 2000; i++) {
        lines.push(`${i},${pad}_${i}`);
      }
      fs.writeFileSync(largeCsvPath, lines.join('\n'), 'utf8'); // > 400KB
      expect(fs.statSync(largeCsvPath).size).toBeGreaterThan(256 * 1024);

      const readFileSpy = vi.spyOn(fs.promises, 'readFile');
      const openSpy = vi.spyOn(fs.promises, 'open');

      const preview = await importService.previewImport({
        filePath: largeCsvPath,
        format: 'csv',
      });

      expect(preview.success).toBe(true);
      expect(preview.sourceFields).toEqual(['id', 'payload']);
      expect(preview.sampleRows.length).toBe(50);
      expect(preview.totalRowsDetected).toBeLessThan(2000);
      expect(openSpy).toHaveBeenCalledWith(largeCsvPath, 'r');
      expect(readFileSpy).not.toHaveBeenCalled();
    });

    it('streams CSV import via createReadStream across multiple batches with BOM, escaped quotes, and embedded newlines', async () => {
      const session = connectionManager.getSession(targetSessionId)!;
      await session.adapter.query(
        'CREATE TABLE contacts (id INTEGER PRIMARY KEY, name TEXT, notes TEXT);'
      );

      const csvPath = path.join(tempDir, 'contacts.csv');
      const csvBody =
        '\uFEFFid,name,notes\r\n' +
        '1,"Alice ""A""", "Line 1\nLine 2"\r\n'.replace(', "', ',"') +
        '2,Bob,"Simple note"\r\n' +
        '3,Charlie,"Another, comma"\r\n' +
        '4,Diana,"End"\r\n' +
        '5,Evan,"Final"';
      fs.writeFileSync(csvPath, csvBody, 'utf8');

      const readFileSpy = vi.spyOn(fs.promises, 'readFile');
      const openSpy = vi.spyOn(fs.promises, 'open');
      const querySpy = vi.spyOn(session.adapter, 'query');

      const result = await importService.importData({
        sessionId: targetSessionId,
        filePath: csvPath,
        format: 'csv',
        targetTable: 'contacts',
        mode: 'append',
        batchSize: 2,
        useExtendedInsert: true,
        mappings: [
          { sourceField: 'id', targetField: 'id', dataType: 'INTEGER', isPrimaryKey: true },
          { sourceField: 'name', targetField: 'name', dataType: 'TEXT' },
          { sourceField: 'notes', targetField: 'notes', dataType: 'TEXT' },
        ],
        customLogPath: path.join(tempDir, 'LogImport.txt'),
      });

      expect(result.success).toBe(true);
      expect(result.processed).toBe(5);
      expect(result.added).toBe(5);
      expect(readFileSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();

      const batchInserts = querySpy.mock.calls
        .map((c) => String(c[0]))
        .filter((sql) => sql.startsWith('INSERT INTO "contacts"'));
      expect(batchInserts.length).toBe(3); // 2 + 2 + 1

      const dbRows = await session.adapter.query<any>('SELECT * FROM contacts ORDER BY id ASC;');
      expect(dbRows.rows).toHaveLength(5);
      expect(dbRows.rows[0]).toEqual({ id: 1, name: 'Alice "A"', notes: 'Line 1\nLine 2' });
      expect(dbRows.rows[2]).toEqual({ id: 3, name: 'Charlie', notes: 'Another, comma' });
    });
  });

  describe('StructureDataSyncService chunked merge-diff & maxDiffs truncation', () => {
    beforeEach(async () => {
      const src = connectionManager.getSession(sourceSessionId)!;
      const tgt = connectionManager.getSession(targetSessionId)!;

      await src.adapter.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);');
      await tgt.adapter.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);');

      // Source: 1..6 (3 modified, 5 & 6 inserts)
      await src.adapter.query(
        "INSERT INTO users (id, name) VALUES (1, 'A'), (2, 'B'), (3, 'C_new'), (4, 'D'), (5, 'E'), (6, 'F');"
      );
      // Target: 1,2,3,4,7 (3 old, 7 delete)
      await tgt.adapter.query(
        "INSERT INTO users (id, name) VALUES (1, 'A'), (2, 'B'), (3, 'C_old'), (4, 'D'), (7, 'G');"
      );
    });

    it('compares sorted PK chunks from one ordered cursor per side', async () => {
      const src = connectionManager.getSession(sourceSessionId)!;
      const tgt = connectionManager.getSession(targetSessionId)!;
      // both sessions may share the adapter class, so each instance is watched
      const srcSpy = vi.spyOn(src.adapter as any, 'streamQuery');
      const tgtSpy = vi.spyOn(tgt.adapter as any, 'streamQuery');

      const diff = await syncService.compareData({
        sourceSessionId,
        sourceDatabase: '',
        targetSessionId,
        targetDatabase: '',
        tableName: 'users',
        chunkSize: 2,
      });

      expect(diff.success).toBe(true);
      expect(diff.truncated).toBe(false);
      expect(diff.identicalCount).toBe(3); // 1, 2, 4
      expect(diff.updateCount).toBe(1); // 3
      expect(diff.insertCount).toBe(2); // 5, 6
      expect(diff.deleteCount).toBe(1); // 7
      expect(diff.syncSqlStatements.length).toBe(4);

      for (const spy of [srcSpy, tgtSpy]) {
        const selects = spy.mock.calls.map((call) => String(call[0]));
        expect(selects).toHaveLength(1);
        expect(selects[0]).toMatch(/ORDER BY "id" ASC$/);
      }
    });

    it('caps rowDiffs & syncSqlStatements at maxDiffs and sets truncated=true while keeping accurate counts', async () => {
      const diff = await syncService.compareData({
        sourceSessionId,
        sourceDatabase: '',
        targetSessionId,
        targetDatabase: '',
        tableName: 'users',
        chunkSize: 2,
        maxDiffs: 3,
      });

      expect(diff.success).toBe(true);
      expect(diff.truncated).toBe(true);
      expect(diff.rowDiffs.length).toBe(3);
      expect(diff.syncSqlStatements.length).toBeLessThanOrEqual(3);
      // Counts remain accurate across all chunks
      expect(diff.identicalCount).toBe(3);
      expect(diff.updateCount).toBe(1);
      expect(diff.insertCount).toBe(2);
      expect(diff.deleteCount).toBe(1);
    });
  });
});
