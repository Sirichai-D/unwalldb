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

const NO_BLANK = {
  mysql: ['date', 'datetime', 'timestamp', 'time', 'year', 'tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'decimal', 'float', 'double'],
  postgres: [
    'date', 'timestamp without time zone', 'timestamp with time zone', 'time without time zone', 'time with time zone', 'interval',
    'smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision',
  ],
};
const KEEPS_BLANK = { mysql: ['varchar', 'text', 'enum', 'point'], postgres: ['text', 'character varying', 'point'] };

describe("Import of blank cells with 'Treat Empty Strings as NULL' off", () => {
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-import-blank-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Import against a stub session whose columns are c0, c1, ...; returns the writes. No database is involved. */
  const run = async (dialect: 'mysql' | 'postgres', types: string[], extra: Partial<ImportWizardOptions>) => {
    const sql: string[] = [];
    const session = {
      profile: { dialect: dialect as DatabaseDialect },
      adapter: {
        query: async (q: string) => {
          sql.push(q);
          if (q.includes('information_schema.columns')) return { rows: types.map((type, i) => ({ name: `c${i}`, type })) };
          if (/time_zone|TimeZone/.test(q)) return { rows: [{ tz: '+07:00', off: 420 }] };
          return { rows: [], affectedRows: 1 };
        },
      },
    };
    const res = await new ImportWizardService({ getSessionFor: () => session } as any).importData({
      sessionId: 's',
      targetTable: 't',
      format: 'csv',
      mode: 'append',
      emptyStringAsNull: false,
      mappings: types.map((_, i) => ({ sourceField: `c${i}`, targetField: `c${i}`, isPrimaryKey: i === 0 })),
      customLogPath: path.join(dir, 'LogImport.txt'),
      ...extra,
    });
    expect(res.errorMessages).toEqual([]);
    return sql.filter((q) => /^(INSERT|UPDATE)/.test(q)).join('\n');
  };

  const header = (types: string[]) => types.map((_, i) => `c${i}`).join(',');
  const tuple = (values: string[]) => `(${values.join(', ')})`;

  describe.each(['mysql', 'postgres'] as const)('%s', (dialect) => {
    const types = [...NO_BLANK[dialect], ...KEEPS_BLANK[dialect]];
    const expected = tuple([...NO_BLANK[dialect].map(() => 'NULL'), ...KEEPS_BLANK[dialect].map(() => "''")]);
    const csv = `${header(types)}\n${types.map(() => '').join(',')}\n`;

    it.each(['rawContent', 'streamed file'])('writes NULL into date/time and number columns (%s)', async (source) => {
      const filePath = path.join(dir, 'in.csv');
      fs.writeFileSync(filePath, csv);
      const writes = await run(dialect, types, source === 'rawContent' ? { rawContent: csv } : { filePath });
      expect(writes).toContain(expected);
    });
  });

  it('covers a table with numbers only, missing cells and whitespace', async () => {
    const writes = await run('mysql', ['int', 'decimal', 'int'], { rawContent: 'c0,c1,c2\n1, \n' });
    expect(writes).toContain("('1', NULL, NULL)");
  });

  it('covers a key missing from a JSON row', async () => {
    const writes = await run('postgres', ['integer', 'integer'], { format: 'json', rawContent: '[{"c0":1,"c1":2},{"c0":3}]' });
    expect(writes).toContain('(3, NULL)');
  });

  it('sets NULL in update mode', async () => {
    const writes = await run('mysql', ['int', 'date', 'varchar'], { mode: 'update', rawContent: 'c0,c1,c2\n1,,\n' });
    expect(writes).toContain("SET `c1` = NULL, `c2` = '' WHERE `c0` = '1'");
  });
});
