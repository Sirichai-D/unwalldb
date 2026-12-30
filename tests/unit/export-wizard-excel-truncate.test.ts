// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { parseXlsxBuffer } from '../../src/main/services/wizard/import-wizard-service';

describe('Export wizard: Excel cell limit', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-excel-cut-'));
  afterEach(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  it('cuts cells over 32,767 characters and reports how many, for XLSX and XLS', async () => {
    const service = new ExportWizardService(new ConnectionManager());
    const rows = [{ id: 1, note: 'x'.repeat(40000), doc: { text: 'y'.repeat(40000) } }, { id: 2, note: 'short', doc: null }];
    const logPath = path.join(tempDir, 'LogExport.txt');

    for (const format of ['xlsx', 'xls'] as const) {
      const filePath = path.join(tempDir, `out.${format}`);
      const res = await service.exportData({
        sessionId: 'none',
        format,
        tables: [{ tableName: 't', rows }],
        filePath,
        customLogPath: logPath,
      });
      expect(res.errors).toEqual([]);
      expect(res.truncatedCells).toBe(2);
      const longest =
        format === 'xlsx'
          ? Math.max(...parseXlsxBuffer(fs.readFileSync(filePath)).flat().map((v) => v.length))
          : Math.max(...[...fs.readFileSync(filePath, 'utf8').matchAll(/<Data[^>]*>([^<]*)<\/Data>/g)].map((m) => m[1].replace(/&quot;/g, '"').length));
      expect(longest).toBe(32767);
    }
    expect(fs.readFileSync(logPath, 'utf8')).toContain('2 cell(s) over 32767 characters were truncated');
    expect(rows[0].note).toHaveLength(40000);
  });
});
