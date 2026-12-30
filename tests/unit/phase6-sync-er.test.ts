// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';

vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

import { dialog } from 'electron';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { ErDictionaryProfilingService } from '../../src/main/services/modeling/er-dictionary-profiling-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ResultExporter } from '../../src/main/services/export/result-exporter';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: Phase 6 Structure/Data Sync, ER Diagram, Data Dictionary & Column Profiling', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let tableManager: TableManager;
  let resultExporter: ResultExporter;
  let historyLogger: HistoryLogger;
  let syncService: StructureDataSyncService;
  let modelingService: ErDictionaryProfilingService;
  let sourceSessionId: string;
  let targetSessionId: string;

  beforeEach(async () => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-phase6-sync-er-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    vi.clearAllMocks();

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    tableManager = new TableManager(connectionManager, historyLogger);
    resultExporter = new ResultExporter();
    syncService = new StructureDataSyncService(connectionManager, tableManager, historyLogger);
    modelingService = new ErDictionaryProfilingService(
      connectionManager,
      tableManager,
      resultExporter,
      historyLogger
    );

    const srcProfile: ConnectionProfile = {
      id: 'src-sqlite-p6',
      name: 'Source SQLite',
      dialect: 'sqlite',
      filePath: path.join(tempDir, 'source.db'),
    };
    const tgtProfile: ConnectionProfile = {
      id: 'tgt-sqlite-p6',
      name: 'Target SQLite',
      dialect: 'sqlite',
      filePath: path.join(tempDir, 'target.db'),
    };
    await connectionManager.profileStore.saveProfile(srcProfile);
    await connectionManager.profileStore.saveProfile(tgtProfile);

    sourceSessionId = (await connectionManager.connect(srcProfile.id)).sessionId;
    targetSessionId = (await connectionManager.connect(tgtProfile.id)).sessionId;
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

  it('compares and syncs table structures across two SQLite databases until identical', async () => {
    const srcAdapter = connectionManager.getSession(sourceSessionId)!.adapter;
    const tgtAdapter = connectionManager.getSession(targetSessionId)!.adapter;

    await srcAdapter.query('CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT);');
    await srcAdapter.query('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);');
    await srcAdapter.query('CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL, notes TEXT);');

    await tgtAdapter.query('CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT);');
    await tgtAdapter.query('CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL);');
    await tgtAdapter.query('CREATE TABLE legacy (id INTEGER PRIMARY KEY);');

    const diff1 = await syncService.compareStructure({
      sourceSessionId,
      sourceDatabase: 'main',
      targetSessionId,
      targetDatabase: 'main',
      includeDropTargetOnly: true,
    });

    expect(diff1.success).toBe(true);
    const byName = new Map(diff1.items.map((i) => [i.tableName, i]));
    expect(byName.get('settings')?.status).toBe('identical');
    expect(byName.get('users')?.status).toBe('source_only');
    expect(byName.get('orders')?.status).toBe('modified');
    expect(byName.get('legacy')?.status).toBe('target_only');
    expect(diff1.totalDdlStatements.length).toBeGreaterThan(0);

    const execRes = await syncService.executeStructureSync({
      targetSessionId,
      targetDatabase: 'main',
      ddlStatements: diff1.totalDdlStatements,
    });
    expect(execRes.success).toBe(true);
    expect(execRes.executedStatements).toBeGreaterThan(0);

    const diff2 = await syncService.compareStructure({
      sourceSessionId,
      sourceDatabase: 'main',
      targetSessionId,
      targetDatabase: 'main',
      includeDropTargetOnly: true,
    });
    expect(diff2.success).toBe(true);
    expect(diff2.items.every((i) => i.status === 'identical')).toBe(true);
    expect(diff2.totalDdlStatements).toEqual([]);
  });

  it('compares row data (insert/update/delete/identical + cellDiffs) and syncs in a transaction', async () => {
    const srcAdapter = connectionManager.getSession(sourceSessionId)!.adapter;
    const tgtAdapter = connectionManager.getSession(targetSessionId)!.adapter;

    const ddl = 'CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, price REAL);';
    await srcAdapter.query(ddl);
    await tgtAdapter.query(ddl);

    await srcAdapter.query("INSERT INTO products VALUES (1, 'Same', 10), (2, 'Updated', 25), (3, 'New', 30);");
    await tgtAdapter.query("INSERT INTO products VALUES (1, 'Same', 10), (2, 'Old', 20), (4, 'Removed', 40);");

    const cmp1 = await syncService.compareData({
      sourceSessionId,
      sourceDatabase: 'main',
      targetSessionId,
      targetDatabase: 'main',
      tableName: 'products',
    });

    expect(cmp1.success).toBe(true);
    expect(cmp1.primaryKeys).toEqual(['id']);
    expect(cmp1.identicalCount).toBe(1);
    expect(cmp1.updateCount).toBe(1);
    expect(cmp1.insertCount).toBe(1);
    expect(cmp1.deleteCount).toBe(1);

    const updateItem = cmp1.rowDiffs.find((d) => d.action === 'update');
    expect(updateItem?.cellDiffs).toEqual([
      { column: 'name', sourceValue: 'Updated', targetValue: 'Old' },
      { column: 'price', sourceValue: 25, targetValue: 20 },
    ]);

    const syncRes = await syncService.executeDataSync({
      targetSessionId,
      targetDatabase: 'main',
      tableName: 'products',
      sqlStatements: cmp1.syncSqlStatements,
      useTransaction: true,
    });
    expect(syncRes.success).toBe(true);
    expect(syncRes.appliedStatements).toBe(3);

    const cmp2 = await syncService.compareData({
      sourceSessionId,
      sourceDatabase: 'main',
      targetSessionId,
      targetDatabase: 'main',
      tableName: 'products',
    });
    expect(cmp2.insertCount).toBe(0);
    expect(cmp2.updateCount).toBe(0);
    expect(cmp2.deleteCount).toBe(0);
    expect(cmp2.identicalCount).toBe(3);
  });

  it('builds ER Diagram with PK/FK badges, 1:1 / 1:N edges, and non-overlapping auto-layout', async () => {
    const srcAdapter = connectionManager.getSession(sourceSessionId)!.adapter;
    await srcAdapter.query(`
      CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
      CREATE TABLE profiles (
        customer_id INTEGER PRIMARY KEY,
        bio TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        customer_id INTEGER NOT NULL,
        amount REAL,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);

    const model = await modelingService.buildERDiagram(sourceSessionId, 'main');
    expect(model.success).toBe(true);
    expect(model.dialect).toBe('sqlite');
    expect(model.nodes.length).toBe(3);
    expect(model.edges.length).toBe(2);

    const profileEdge = model.edges.find((e) => e.sourceTable === 'profiles');
    const orderEdge = model.edges.find((e) => e.sourceTable === 'orders');
    expect(profileEdge?.relationType).toBe('1:1');
    expect(orderEdge?.relationType).toBe('1:N');

    const ordersNode = model.nodes.find((n) => n.tableName === 'orders')!;
    expect(ordersNode.columns.find((c) => c.name === 'id')?.isPrimaryKey).toBe(true);
    expect(ordersNode.columns.find((c) => c.name === 'customer_id')?.isForeignKey).toBe(true);
    expect(model.ddlScript).toContain('CREATE TABLE');

    // Verify non-overlapping positions
    const coords = new Set(model.nodes.map((n) => `${n.x},${n.y}`));
    expect(coords.size).toBe(3);
  });

  it('exports Data Dictionary in HTML, Markdown, and XLSX formats and handles dialog cancel', async () => {
    const srcAdapter = connectionManager.getSession(sourceSessionId)!.adapter;
    await srcAdapter.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);');

    const mdPath = path.join(tempDir, 'dict.md');
    const mdRes = await modelingService.exportDataDictionary({
      sessionId: sourceSessionId,
      database: 'main',
      format: 'markdown',
      filePath: mdPath,
      title: 'My Dictionary',
    });
    expect(mdRes.success).toBe(true);
    expect(mdRes.tableCount).toBe(1);
    expect(fs.readFileSync(mdPath, 'utf8')).toContain('# My Dictionary');
    expect(mdRes.contentPreview).toContain('## Table: `users`');

    const htmlPath = path.join(tempDir, 'dict.html');
    const htmlRes = await modelingService.exportDataDictionary({
      sessionId: sourceSessionId,
      database: 'main',
      format: 'html',
      filePath: htmlPath,
    });
    expect(htmlRes.success).toBe(true);
    expect(fs.readFileSync(htmlPath, 'utf8')).toContain('<!DOCTYPE html>');

    const xlsxPath = path.join(tempDir, 'dict.xlsx');
    const xlsxRes = await modelingService.exportDataDictionary({
      sessionId: sourceSessionId,
      database: 'main',
      format: 'xlsx',
      filePath: xlsxPath,
    });
    expect(xlsxRes.success).toBe(true);
    const xlsxBuf = fs.readFileSync(xlsxPath);
    expect(xlsxBuf.readUInt32LE(0)).toBe(0x04034b50); // PKZip signature

    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true } as any);
    const cancelRes = await modelingService.exportDataDictionary({
      sessionId: sourceSessionId,
      database: 'main',
      format: 'markdown',
    });
    expect(cancelRes.success).toBe(false);
    expect(cancelRes.cancelled).toBe(true);
  });

  it('profiles numeric and Thai text columns accurately (null %, unique %, duplicates, min/max/sum/avg, topValues)', async () => {
    const srcAdapter = connectionManager.getSession(sourceSessionId)!.adapter;
    await srcAdapter.query('CREATE TABLE survey (id INTEGER PRIMARY KEY, score INTEGER, city TEXT);');
    await srcAdapter.query(`
      INSERT INTO survey (score, city) VALUES
        (10, 'กรุงเทพ'),
        (20, 'กรุงเทพ'),
        (20, 'เชียงใหม่'),
        (NULL, 'กรุงเทพ'),
        (30, NULL);
    `);

    const scoreProfile = await modelingService.profileColumn({
      sessionId: sourceSessionId,
      database: 'main',
      table: 'survey',
      column: 'score',
      topN: 5,
    });
    expect(scoreProfile.success).toBe(true);
    expect(scoreProfile.totalRows).toBe(5);
    expect(scoreProfile.nullCount).toBe(1);
    expect(scoreProfile.nullPercentage).toBe(20);
    expect(scoreProfile.uniqueCount).toBe(3);
    expect(scoreProfile.uniquePercentage).toBe(60);
    expect(scoreProfile.duplicateCount).toBe(1);
    expect(scoreProfile.min).toBe(10);
    expect(scoreProfile.max).toBe(30);
    expect(scoreProfile.sum).toBe(80);
    expect(scoreProfile.avg).toBe(20);
    expect(scoreProfile.topValues[0]).toEqual({ value: '20', count: 2, percentage: 40 });

    const cityProfile = await modelingService.profileColumn({
      sessionId: sourceSessionId,
      database: 'main',
      table: 'survey',
      column: 'city',
      topN: 5,
    });
    expect(cityProfile.success).toBe(true);
    expect(cityProfile.sum).toBeUndefined();
    expect(cityProfile.avg).toBeUndefined();
    expect(cityProfile.topValues[0]).toEqual({ value: 'กรุงเทพ', count: 3, percentage: 60 });
  });
});
