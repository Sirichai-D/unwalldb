// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { buildFilterWhere } from '../../src/main/services/table/filter-sql';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Export with the grid filter (Filtered Rows)', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let exportService: ExportWizardService;
  let sessionId: string;

  beforeEach(async () => {
    tempDir = path.join(os.tmpdir(), `unwalldb-exp-scope-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.mkdirSync(tempDir, { recursive: true });
    connectionManager = new ConnectionManager();
    const historyLogger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    exportService = new ExportWizardService(connectionManager, historyLogger);
    const profile: ConnectionProfile = {
      id: 'mem-sqlite-exp-scope',
      name: 'Memory SQLite Export Scope',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.profileStore.saveProfile(profile);
    sessionId = (await connectionManager.connect(profile.id)).sessionId;
    const session = connectionManager.getSessionFor(sessionId)!;
    await session.adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, qty INTEGER);');
    for (let i = 1; i <= 10; i++) {
      await session.adapter.query('INSERT INTO items (id, name, qty) VALUES (?, ?, ?);', [i, `item${i}`, i % 3]);
    }
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    ConnectionManager.resetInstance();
    HistoryLogger.resetInstance();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const dataLines = (file: string) =>
    fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '').trim().split(/\r?\n/).slice(1);

  it('streams only the matching rows to CSV, in the grid sort order, with chunks smaller than the result', async () => {
    const out = path.join(tempDir, 'items.csv');
    const res = await exportService.exportData({
      sessionId,
      format: 'csv',
      chunkSize: 2,
      tables: [
        {
          tableName: 'items',
          filters: [{ column: 'qty', operator: '=', value: 1 }],
          orderBy: [{ column: 'id', direction: 'DESC' }],
        },
      ],
      filePath: out,
    });
    expect(res.success).toBe(true);
    expect(res.totalRowsExported).toBe(4);
    expect(dataLines(out)).toEqual(['10,item10,1', '7,item7,1', '4,item4,1', '1,item1,1']);
  });

  it('applies the filter on the non-streaming path (HTML)', async () => {
    const out = path.join(tempDir, 'items.html');
    const res = await exportService.exportData({
      sessionId,
      format: 'html',
      tables: [{ tableName: 'items', filters: [{ column: 'name', operator: 'LIKE', value: 'item1' }] }],
      filePath: out,
    });
    expect(res.success).toBe(true);
    // item1 and item10
    expect(res.totalRowsExported).toBe(2);
  });

  it('ignores disabled filter rules, like the grid does', async () => {
    const out = path.join(tempDir, 'all.csv');
    const res = await exportService.exportData({
      sessionId,
      format: 'csv',
      tables: [{ tableName: 'items', filters: [{ column: 'qty', operator: '=', value: 1, enabled: false }] }],
      filePath: out,
    });
    expect(res.totalRowsExported).toBe(10);
  });

  it('builds the same SQL the grid used before (placeholders per dialect)', () => {
    expect(buildFilterWhere('postgres', [{ column: 'a', operator: 'IN', value: '1, 2' }, { column: 'b', operator: 'LIKE', value: 'x' }])).toEqual({
      clauses: ['"a" IN ($1, $2)', '"b" ILIKE $3'],
      params: ['1', '2', '%x%'],
      nextIndex: 4,
    });
    expect(buildFilterWhere('mysql', [{ column: 'a`b', operator: '=', value: null }, { column: 'c', operator: 'DROP' as any, value: 1 }])).toEqual({
      clauses: ['`a``b` IS NULL'],
      params: [],
      nextIndex: 1,
    });
  });
});
