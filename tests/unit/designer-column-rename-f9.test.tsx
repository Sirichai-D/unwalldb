/**
 * F9: renaming a column in the Table Designer is a RENAME COLUMN, never a DROP plus an ADD.
 * The last suite applies to a real server in UNWALLDB_TEST_MYSQL_URL; it creates and drops
 * the table `unwalldb_r5_rename` in unwalldb_stress_tmp.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.restoreAllMocks());

const schema = (table: string) => ({
  database: 'main',
  tableName: table,
  columns: [
    { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
    { name: 'title', type: 'TEXT', notNull: false, primaryKey: false },
  ],
  indexes: [],
  foreignKeys: [],
});

const tab = (dialect: string, table: string, database = 'main', sessionId = 's1') =>
  ({
    id: `designer_${table}`,
    title: `Design: ${table}`,
    type: 'designer',
    environment: 'dev',
    isDirty: false,
    database,
    data: { sessionId, database, dialect, table },
  }) as any;

const type = (testId: string, value: string) =>
  act(async () => void fireEvent.change(screen.getByTestId(testId), { target: { value } }));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));

async function open(dialect: string) {
  vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockResolvedValue(schema('alpha') as any);
  const apply = vi
    .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
    .mockResolvedValue({ success: true, executedCount: 1 } as any);
  const setTabDirty = vi.fn();
  await act(async () => {
    render(<TableSchemaDesigner tab={tab(dialect, 'alpha')} setTabDirty={setTabDirty} />);
  });
  await screen.findByTestId('col-name-1');
  return { apply, setTabDirty, sql: (i = 0) => (apply.mock.calls[i][1] as string[]).join('\n') };
}

describe.each(['mysql', 'postgres', 'sqlite'])('Column rename in the designer (%s)', (dialect) => {
  it('renames, from the name in the database however it was typed', async () => {
    const { apply, sql } = await open(dialect);
    await type('col-name-1', 'head');
    await type('col-name-1', 'headline');
    await click('designer-save-btn');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(sql()).toMatch(/RENAME COLUMN .title. TO .headline./);
    expect(sql()).not.toMatch(/DROP|ADD/);
  });

  it('has nothing to apply once renamed back', async () => {
    const { setTabDirty } = await open(dialect);
    await type('col-name-1', 'headline');
    await type('col-name-1', 'title');
    expect(screen.getByTestId('designer-save-btn')).toBeDisabled();
    expect(setTabDirty).toHaveBeenLastCalledWith('designer_alpha', false);
  });

  it('renames from the applied name the second time, and a new column is only added', async () => {
    const { apply, sql, setTabDirty } = await open(dialect);
    await type('col-name-1', 'headline');
    await click('designer-save-btn');
    expect(setTabDirty).toHaveBeenLastCalledWith('designer_alpha', false);
    await type('col-name-1', 'caption');
    await click('add-column-btn');
    await type('col-name-2', 'extra');
    await click('designer-save-btn');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(sql(1)).toMatch(/RENAME COLUMN .headline. TO .caption./);
    expect(sql(1)).toMatch(/ADD COLUMN .extra./);
    expect(sql(1)).not.toMatch(/DROP|RENAME COLUMN .col_3./);
  });
});

/** A table with a key, an index on `title` and a self-referencing foreign key */
const keyed = (): any => {
  const col = (name: string, more = {}) => ({ name, previousName: name, type: 'INTEGER', notNull: false, primaryKey: false, ...more });
  return {
    database: 'main',
    tableName: 'alpha',
    columns: [col('id', { notNull: true, primaryKey: true, autoIncrement: true }), col('title'), col('parent')],
    indexes: [{ name: 'ix_title', type: 'NORMAL', columns: [{ name: 'title', order: 'ASC' }] }],
    foreignKeys: [{ name: 'fk_parent', columns: ['parent'], referencedTable: 'alpha', referencedColumns: ['id'] }],
  };
};

describe.each(['mysql', 'postgres', 'sqlite'] as const)('Keys and indexes on a renamed column (%s)', (dialect) => {
  const diff = (edit: (s: any) => void) => {
    const current = keyed();
    edit(current);
    return generateTableDDLDiff(dialect, keyed(), current).statements;
  };

  it('renaming the key, an indexed column and a foreign key column is only the renames', () => {
    const statements = diff((s) => {
      s.columns[0].name = 'user_id';
      s.columns[1].name = 'headline';
      s.columns[2].name = 'boss';
      s.indexes[0].columns[0].name = 'headline';
      s.foreignKeys[0] = { ...s.foreignKeys[0], columns: ['boss'], referencedColumns: ['user_id'] };
    });
    expect(statements).toHaveLength(3);
    for (const s of statements) expect(s).toContain('RENAME COLUMN');
  });

  it('adds a column that takes the old name, after the rename', () => {
    const statements = diff((s) => {
      s.columns[1].name = 'headline';
      s.indexes[0].columns[0].name = 'headline';
      s.columns.push({ name: 'title', type: 'INTEGER', notNull: false, primaryKey: false });
    });
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('RENAME COLUMN');
    expect(statements[1]).toMatch(/ADD COLUMN .title./);
  });

  it('rebuilds an index that was changed along with the rename, under the new name', () => {
    const sql = diff((s) => {
      s.columns[1].name = 'headline';
      s.indexes[0] = { ...s.indexes[0], type: 'UNIQUE', columns: [{ name: 'headline', order: 'ASC' }] };
    }).join('\n');
    expect(sql).toMatch(/UNIQUE[\s\S]*.headline./);
    expect(sql).not.toMatch(/\(.title./);
  });
});

describe('Indexes in the designer follow a column rename', () => {
  const indexed = { ...schema('alpha'), indexes: [{ name: 'ix_title', type: 'NORMAL', columns: [{ name: 'title', order: 'ASC' }] }] };
  const openIndexed = async () => {
    const apply = vi
      .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
      .mockResolvedValue({ success: true, executedCount: 1 } as any);
    render(<TableSchemaDesigner tab={tab('mysql', 'alpha')} initialSchema={indexed as any} />);
    return apply;
  };

  it('leaves an untouched index alone, and shows the new name in it', async () => {
    const apply = await openIndexed();
    // on the way the name is empty, then equal to the other column's
    for (const value of ['', 'id', 'idx', 'headline']) await type('col-name-1', value);
    await click('tab-indexes');
    expect(screen.getByTestId('idx-cols-0')).toHaveValue('headline');
    await click('designer-save-btn');
    expect(apply.mock.calls[0][1]).toEqual(['ALTER TABLE `alpha` RENAME COLUMN `title` TO `headline`;']);
  });

  it.each([
    ['swaps two names', async () => {
      await type('col-name-0', 'title');
      await type('col-name-1', 'id');
    }],
    ['drops a column and renames another to its name', async () => {
      await click('col-delete-0');
      await type('col-name-0', 'id');
    }],
  ])('runs nothing when one Apply %s', async (_label, edit) => {
    const apply = await openIndexed();
    await edit();
    await click('designer-save-btn');
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('apply in two steps');
  });
});

const URL_ = process.env.UNWALLDB_TEST_MYSQL_URL;
const DB = 'unwalldb_stress_tmp';
const T = 'unwalldb_r5_rename';

describe.skipIf(!URL_)('Column rename applied to MySQL', () => {
  async function onServer(columns: string, work: (run: (sql: string) => Promise<any>, sessionId: string) => Promise<void>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-f9-'));
    const manager = new ConnectionManager();
    const u = new URL(URL_!);
    await manager.saveProfile({
      id: 'r5-f9',
      name: 'r5-f9',
      dialect: 'mysql',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: DB,
    });
    const sessionId = (await manager.connect('r5-f9')).sessionId;
    const run = (sql: string) => manager.getSession(sessionId)!.adapter.query<any>(sql);
    try {
      await run(`DROP TABLE IF EXISTS ${DB}.${T}`);
      await run(`CREATE TABLE ${DB}.${T} (${columns})`);

      const tables = new TableManager(manager);
      vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockImplementation((s, d, t) =>
        tables.getTableSchema(s, d, t)
      );
      vi.spyOn(window.unwalldbApi.designer, 'applySchemaDiff').mockImplementation((s, sql, d) =>
        tables.applySchemaDiff(s, sql, d)
      );
      render(<TableSchemaDesigner tab={tab('mysql', T, DB, sessionId)} />);
      await screen.findByTestId('col-name-1', undefined, { timeout: 10_000 });
      await work(run, sessionId);
    } finally {
      await run(`DROP TABLE IF EXISTS ${DB}.${T}`).catch(() => undefined);
      await manager.disconnectAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const applied = async () => {
    await click('designer-save-btn');
    await waitFor(() => expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('successfully'), {
      timeout: 10_000,
    });
  };

  it('keeps the data of the renamed column', async () => {
    await onServer('id INT PRIMARY KEY, title VARCHAR(50)', async (run) => {
      await run(`INSERT INTO ${DB}.${T} VALUES (1, 'kept'), (2, 'also kept')`);
      await type('col-name-1', 'headline');
      await applied();
      const res = await run(`SELECT headline FROM ${DB}.${T} ORDER BY id`);
      expect(res.rows).toEqual([{ headline: 'kept' }, { headline: 'also kept' }]);
    });
  });

  it('renames an AUTO_INCREMENT key, and adds a column under an old name', async () => {
    await onServer('id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(50), INDEX ix_title (title)', async (run) => {
      await run(`INSERT INTO ${DB}.${T} (title) VALUES ('kept')`);
      await type('col-name-0', 'user_id');
      await type('col-name-1', 'headline');
      await click('add-column-btn');
      await type('col-name-2', 'title');
      await applied();
      await run(`INSERT INTO ${DB}.${T} (headline) VALUES ('next')`);
      const res = await run(`SELECT user_id, headline, title FROM ${DB}.${T} ORDER BY user_id`);
      expect(res.rows).toEqual([
        { user_id: 1, headline: 'kept', title: null },
        { user_id: 2, headline: 'next', title: null },
      ]);
    });
  });

  it('rebuilds an index changed in the same Apply as the rename', async () => {
    await onServer('id INT PRIMARY KEY, title VARCHAR(50), INDEX ix_title (title)', async (run) => {
      await type('col-name-1', 'headline');
      await click('tab-indexes');
      await act(async () => void fireEvent.change(screen.getByTestId('idx-type-0'), { target: { value: 'UNIQUE' } }));
      await applied();
      const res = await run(`SHOW INDEX FROM ${DB}.${T} WHERE Key_name = 'ix_title'`);
      expect(res.rows.map((r: any) => [r.Column_name, Number(r.Non_unique)])).toEqual([['headline', 0]]);
    });
  });
});
