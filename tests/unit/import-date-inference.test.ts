// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ImportWizardService, inferColumnTypes } from '../../src/main/services/wizard/import-wizard-service';
import type { DatabaseDialect } from '../../src/shared/types/connection';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

const infer = (...values: any[]) => inferColumnTypes(['c'], values.map((c) => ({ c })))[0].type;

/** Import against a stub session that records the SQL; no database is involved. */
async function capture(dialect: DatabaseDialect, format: 'csv' | 'json', rawContent: string, filePath?: string, tableExists = false, createTargetTable = true) {
  const sql: string[] = [];
  const session = {
    profile: { dialect },
    adapter: {
      query: async (q: string) => {
        sql.push(q);
        // Like a server: a table created by this import is found afterwards
        const found = q.includes('information_schema.tables') && (tableExists || sql.some((s) => s.startsWith('CREATE TABLE')));
        return { rows: found ? [{ '1': 1 }] : [], affectedRows: 1 };
      },
    },
  };
  const service = new ImportWizardService({ getSessionFor: () => session } as any);
  const preview = await service.previewImport({ format, rawContent });
  const res = await service.importData({
    sessionId: 's',
    targetTable: 't',
    format,
    // A CSV file without rawContent takes the streaming path
    ...(filePath ? { filePath } : { rawContent }),
    mode: 'append',
    createTargetTable,
    // Same as the wizard UI: every mapping carries the previewed type
    mappings: preview.inferredColumns.map((c) => ({ sourceField: c.name, targetField: c.name, dataType: c.type })),
  });
  expect(res.errorMessages).toEqual([]);
  const checks = sql.filter((q) => q.includes('information_schema.tables')).length;
  return { checks, ddl: sql.find((q) => q.startsWith('CREATE TABLE'))!, inserts: sql.filter((q) => q.startsWith('INSERT')).join('\n') };
}

const CSV = 'd,dt,frac,zone,slash\n2024-01-31,2024-01-31 10:20,2024-01-31T10:20:30.5,2024-01-31T10:20:30Z,01/02/2024\n,,,,\n';

describe('Import date/time type inference', () => {
  it('recognises DATE and DATETIME, and leaves zoned, ambiguous and invalid values as TEXT', () => {
    expect(infer('2024-01-31', '', null, '2024-12-01')).toBe('DATE');
    expect(infer('2024-01-31 10:20', '2024-01-31T10:20:30', '2024-01-31 10:20:30.123456')).toBe('DATETIME');
    expect(infer('2024-01-31', '2024-01-31 10:20:30')).toBe('DATETIME');
    for (const bad of ['2024-01-31T10:20:30Z', '2024-01-31 10:20:30+07:00', '01/02/2024', '2024-13-01', '2024-01-32', '2024-01-31 24:00', 'N/A']) {
      expect(infer('2024-01-31', bad), bad).toBe('TEXT');
    }
    expect(infer('2024', '2025')).toBe('INTEGER');
    expect(infer('1.5', '2')).toBe('REAL');
  });

  it('creates MySQL DATE/DATETIME(6) columns, inserts blanks as NULL and keeps the T', async () => {
    const { ddl, inserts } = await capture('mysql', 'csv', CSV);
    expect(ddl).toContain('`d` DATE, `dt` DATETIME, `frac` DATETIME(6), `zone` TEXT, `slash` TEXT');
    expect(inserts).toContain("'2024-01-31T10:20:30.5'");
    expect(inserts).toContain("(NULL, NULL, NULL, '', '')");
  });

  it('takes the fraction into account for JSON imports', async () => {
    const { ddl } = await capture('mysql', 'json', '[{"a":"2024-01-31T10:20:30.25","b":"2024-01-31 10:20:30"}]');
    expect(ddl).toContain('`a` DATETIME(6), `b` DATETIME)');
  });

  it('applies the same rules when a CSV is streamed from a file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-dates-'));
    try {
      const file = path.join(dir, 'in.csv');
      fs.writeFileSync(file, CSV);
      const { ddl, inserts } = await capture('mysql', 'csv', CSV, file);
      expect(ddl).toContain('`d` DATE, `dt` DATETIME, `frac` DATETIME(6), `zone` TEXT, `slash` TEXT');
      expect(inserts).toContain("'2024-01-31T10:20:30.5'");
      expect(inserts).toContain("(NULL, NULL, NULL, '', '')");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates PostgreSQL DATE/TIMESTAMP columns', async () => {
    const { ddl, inserts } = await capture('postgres', 'csv', CSV);
    expect(ddl).toContain('"d" DATE, "dt" TIMESTAMP, "frac" TIMESTAMP, "zone" TEXT, "slash" TEXT');
    expect(inserts).toContain("(NULL, NULL, NULL, '', '')");
  });

  it.each(['mysql', 'postgres'] as const)('keeps empty strings as they are in an existing %s table', async (dialect) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-dates-'));
    try {
      const file = path.join(dir, 'in.csv');
      fs.writeFileSync(file, CSV);
      for (const filePath of [undefined, file]) {
        for (const createTargetTable of [true, false]) {
          const { inserts, checks } = await capture(dialect, 'csv', CSV, filePath, true, createTargetTable);
          expect(inserts).toContain("('', '', '', '', '')");
          expect(inserts).toContain("'2024-01-31T10:20:30.5'");
          expect(checks).toBe(createTargetTable ? 1 : 0);
        }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports into SQLite as TEXT columns with the values unchanged', async () => {
    const manager = new ConnectionManager();
    await manager.profileStore.saveProfile({ id: 'dates', name: 'dates', dialect: 'sqlite', filePath: ':memory:' });
    const { sessionId } = await manager.connect('dates');
    const service = new ImportWizardService(manager);
    const rawContent = 'd,at\n2024-01-31,2024-01-31T10:20:30.5\n';
    const preview = await service.previewImport({ format: 'csv', rawContent });
    expect(preview.inferredColumns.map((c) => c.type)).toEqual(['DATE', 'DATETIME']);
    const res = await service.importData({
      sessionId,
      targetTable: 't',
      format: 'csv',
      rawContent,
      mode: 'append',
      createTargetTable: true,
      mappings: preview.inferredColumns.map((c) => ({ sourceField: c.name, targetField: c.name, dataType: c.type })),
    });
    expect(res.added).toBe(1);
    const { adapter } = manager.getSessionFor(sessionId)!;
    expect((await adapter.query('SELECT d, at, typeof(d) AS kind FROM t')).rows).toEqual([
      { d: '2024-01-31', at: '2024-01-31T10:20:30.5', kind: 'text' },
    ]);
    await manager.disconnect(sessionId);
  });
});
