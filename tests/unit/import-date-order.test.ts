// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import type { ImportDateOrder } from '../../src/shared/types/import-export-wizard';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

describe('Unit: import date order', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let service: ImportWizardService;
  let sessionId: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-date-order-'));
    connectionManager = new ConnectionManager();
    service = new ImportWizardService(connectionManager);
    await connectionManager.profileStore.saveProfile({
      id: 'imp-date-order',
      name: 'Date order SQLite',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    sessionId = (await connectionManager.connect('imp-date-order')).sessionId;
  });

  afterEach(async () => {
    await connectionManager.disconnect(sessionId);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // One column 'd', one value per line
  const preview = (values: string[], dateOrder: ImportDateOrder | 'auto') =>
    service.previewImport({ format: 'csv', rawContent: ['d', ...values].join('\n'), dateOrder });
  const sample = async (values: string[], dateOrder: ImportDateOrder) =>
    (await preview(values, dateOrder)).sampleRows.map((r) => r.d);

  it('auto: a day above 12 first means DMY', async () => {
    const res = await preview(['31/12/2024', '01/02/2024'], 'auto');
    expect(res.detectedDateOrder).toBe('DMY');
    expect(res.dateOrderAmbiguous).toBe(false);
    expect(res.sampleRows.map((r) => r.d)).toEqual(['2024-12-31', '2024-02-01']);
    expect(res.inferredColumns).toEqual([{ name: 'd', type: 'DATE' }]);
  });

  it('auto: a day above 12 second means MDY', async () => {
    const res = await preview(['12/31/2024', '01/02/2024'], 'auto');
    expect(res.detectedDateOrder).toBe('MDY');
    expect(res.dateOrderAmbiguous).toBe(false);
    expect(res.sampleRows.map((r) => r.d)).toEqual(['2024-12-31', '2024-01-02']);
    expect(res.inferredColumns).toEqual([{ name: 'd', type: 'DATE' }]);
  });

  it('auto: nothing settles the order, or the values disagree', async () => {
    for (const values of [['01/02/2024'], ['31/01/2024', '01/31/2024']]) {
      const res = await preview(values, 'auto');
      expect(res.detectedDateOrder).toBe(null);
      expect(res.dateOrderAmbiguous).toBe(true);
      expect(res.sampleRows.map((r) => r.d)).toEqual(values);
      expect(res.inferredColumns).toEqual([{ name: 'd', type: 'TEXT' }]);
    }
  });

  it('auto: a value no order can read is not evidence', async () => {
    const res = await preview(['31/12/2024', '13/13/2024'], 'auto');
    expect(res.detectedDateOrder).toBe('DMY');
    expect(res.sampleRows.map((r) => r.d)).toEqual(['2024-12-31', '13/13/2024']);
  });

  it('auto: no year-last dates is not ambiguous', async () => {
    const res = await preview(['2024-12-31', 'abc'], 'auto');
    expect(res.detectedDateOrder).toBe(null);
    expect(res.dateOrderAmbiguous).toBe(false);
    expect(res.sampleRows.map((r) => r.d)).toEqual(['2024-12-31', 'abc']);
  });

  it('accepts single digits and / . - separators, and year-first values in every order', async () => {
    expect(await sample(['1/2/2024', '1.2.2024', '1-2-2024', '2024/3/4'], 'DMY')).toEqual([
      '2024-02-01', '2024-02-01', '2024-02-01', '2024-03-04',
    ]);
    expect(await sample(['1.2.2024', '2024.12.31'], 'MDY')).toEqual(['2024-01-02', '2024-12-31']);
    expect(await sample(['2024/1/2', '1/2/2024'], 'YMD')).toEqual(['2024-01-02', '1/2/2024']);
    // mixed separators stay text
    expect(await sample(['1/2.2024', '1/2/2024'], 'DMY')).toEqual(['1/2.2024', '2024-02-01']);
  });

  it('converts date and time to ISO and infers DATETIME', async () => {
    const res = await preview(['31/12/2024 14:30', '31.12.2024 14.30.05.25', '1/2/2024T9:05'], 'DMY');
    expect(res.sampleRows.map((r) => r.d)).toEqual([
      '2024-12-31 14:30:00', '2024-12-31 14:30:05.25', '2024-02-01 09:05:00',
    ]);
    expect(res.inferredColumns).toEqual([{ name: 'd', type: 'DATETIME' }]);
  });

  it('leaves impossible dates, times and 2-digit years as text', async () => {
    const bad = ['31/02/2024', '13/13/2024', '29/02/2023', '1/2/2024 24:00', '1/2/2024 10:60', '1/2/24'];
    expect(await sample([...bad, '29/02/2024'], 'DMY')).toEqual([...bad, '2024-02-29']);
    // only a preview chosen order has these fields
    expect((await preview(['31/12/2024'], 'DMY')).detectedDateOrder).toBeUndefined();
  });

  const importDates = async (table: string, dateOrder: ImportDateOrder | 'auto', fromFile: boolean) => {
    const csv = 'd\n1.2.2024\n31/12/2024 14:30\n';
    const filePath = path.join(tempDir, `${table}.csv`);
    fs.writeFileSync(filePath, csv);
    const res = await service.importData({
      sessionId,
      format: 'csv',
      ...(fromFile ? { filePath } : { rawContent: csv }),
      targetTable: table,
      createTargetTable: true,
      mode: 'append',
      mappings: [{ sourceField: 'd', targetField: 'd' }],
      dateOrder,
      customLogPath: path.join(tempDir, 'LogImport.txt'),
    });
    expect(res.errorMessages).toEqual([]);
    const rows = await connectionManager.getSession(sessionId)!.adapter.query(`SELECT d FROM ${table}`);
    return rows.rows.map((r: any) => r.d);
  };

  it('import stores ISO text from a file and from pasted text; auto converts nothing', async () => {
    const iso = ['2024-02-01', '2024-12-31 14:30:00'];
    expect(await importDates('from_file', 'DMY', true)).toEqual(iso);
    expect(await importDates('from_text', 'DMY', false)).toEqual(iso);
    expect(await importDates('unresolved', 'auto', true)).toEqual(['1.2.2024', '31/12/2024 14:30']);
  });
});
