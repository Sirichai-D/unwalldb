// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import type { DatabaseDialect } from '../../src/shared/types/connection';
import type { ImportWizardOptions } from '../../src/shared/types/import-export-wizard';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

const TYPES = {
  mysql: { d: 'date', dt: 'datetime', ts: 'timestamp', s: 'varchar' },
  postgres: {
    d: 'date',
    ts: 'timestamp without time zone',
    tz: 'timestamp with time zone',
    ttz: 'time with time zone',
    s: 'text',
  },
};

describe('Import of values that carry a UTC offset', () => {
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-import-offset-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Import against a stub session on a +07:00 server; returns the SQL it ran. No database is involved. */
  const run = async (dialect: 'mysql' | 'postgres', row: Record<string, any>, extra: Partial<ImportWizardOptions> = {}) => {
    const sql: string[] = [];
    const session = {
      profile: { dialect: dialect as DatabaseDialect },
      adapter: {
        query: async (q: string) => {
          sql.push(q);
          if (q.includes('information_schema.columns')) {
            return { rows: Object.entries(TYPES[dialect]).map(([name, type]) => ({ name, type })) };
          }
          if (/time_zone|TimeZone/.test(q)) return { rows: [{ tz: '+07:00', off: 420 }] };
          return { rows: [], affectedRows: 1 };
        },
      },
    };
    const res = await new ImportWizardService({ getSessionFor: () => session } as any).importData({
      sessionId: 's',
      targetTable: 't',
      format: 'json',
      rawContent: JSON.stringify([row]),
      mode: 'append',
      // No dataType: the service has to ask the server what the target columns are
      mappings: Object.keys(row).map((name) => ({ sourceField: name, targetField: name, isPrimaryKey: name === 'ts' })),
      customLogPath: path.join(dir, 'LogImport.txt'),
      ...extra,
    });
    expect(res.errorMessages).toEqual([]);
    return { sql, writes: sql.filter((q) => /^(INSERT|UPDATE|DELETE)/.test(q)).join('\n') };
  };

  const zoneReads = (sql: string[]) => sql.filter((q) => /time_zone|TimeZone/.test(q)).length;

  it('writes the server wall clock into MySQL DATE, DATETIME and TIMESTAMP', async () => {
    const { writes } = await run('mysql', {
      d: '2024-01-01T20:00:00Z',
      dt: '2024-01-01T10:00:00.123+07:00',
      ts: '2024-01-01T03:00:00Z',
      s: '2024-01-01T03:00:00Z',
    });
    expect(writes).toContain("('2024-01-02', '2024-01-01 10:00:00.123', '2024-01-01 10:00:00', '2024-01-01T03:00:00Z')");
  });

  it('converts for PostgreSQL columns without a zone and leaves the zoned ones alone', async () => {
    const { writes } = await run('postgres', {
      d: '2024-01-01 20:00:00+00',
      ts: '2024-01-01 03:00:00+00',
      tz: '2024-01-01 03:00:00+00',
      ttz: '03:00:00+00',
      s: 'x',
    });
    expect(writes).toContain("('2024-01-02', '2024-01-01 10:00:00', '2024-01-01 03:00:00+00', '03:00:00+00', 'x')");
  });

  it('looks up a PostgreSQL table where the INSERT finds it, anywhere on the search_path', async () => {
    const { sql } = await run('postgres', { ts: '2024-01-01T03:00:00Z' });
    const lookup = sql.find((q) => q.includes('information_schema.columns'))!;
    expect(lookup).toContain(`to_regclass('"t"')`);
    expect(lookup).not.toContain('current_schema()');
  });

  it('leaves values without an offset as they are, Date Order conversion included', async () => {
    const { writes } = await run('mysql', { d: '31/01/2024', dt: '2024-01-01 10:00:00', ts: '' }, { dateOrder: 'DMY' });
    expect(writes).toContain("('2024-01-31', '2024-01-01 10:00:00', NULL)");
  });

  it.each(['update', 'delete'] as const)('uses the converted value to find rows in %s mode', async (mode) => {
    const { writes } = await run('mysql', { ts: '2024-01-01T03:00:00Z', s: 'x' }, { mode });
    expect(writes).toContain("WHERE `ts` = '2024-01-01 10:00:00'");
  });

  it('reads the server zone once for a CSV file imported in several batches', async () => {
    const filePath = path.join(dir, 'in.csv');
    fs.writeFileSync(filePath, 'ts\n2024-01-01T01:00:00Z\n2024-01-01T02:00:00Z\n2024-01-01T03:00:00Z\n');
    const { sql, writes } = await run('postgres', { ts: '' }, { format: 'csv', filePath, rawContent: undefined, batchSize: 1 });
    expect(writes).toContain("'2024-01-01 08:00:00'");
    expect(writes).toContain("'2024-01-01 10:00:00'");
    expect(zoneReads(sql)).toBe(1);
  });

  it('does not ask for the zone when no mapped column needs it', async () => {
    const { sql, writes } = await run('postgres', { tz: '2024-01-01T03:00:00Z', s: 'x' });
    expect(zoneReads(sql)).toBe(0);
    expect(writes).toContain("'2024-01-01T03:00:00Z'");
  });
});
