/** 1.6: indexes and foreign keys follow a column that is renamed before it is applied. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';

const alpha = {
  database: 'main',
  tableName: 'alpha',
  columns: [{ name: 'id', type: 'INTEGER', notNull: true, primaryKey: true }],
  indexes: [],
  foreignKeys: [],
};
let apply: ReturnType<typeof vi.spyOn>;
let applied: ReturnType<typeof vi.fn>;
let dirty: boolean | undefined;

beforeEach(() => {
  apply = vi.spyOn(window.unwalldbApi.designer, 'applySchemaDiff').mockResolvedValue({ success: true, executedCount: 1 } as any);
  applied = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

const open = (initial?: object, dialect = 'mysql') =>
  act(async () => void render(
    <TableSchemaDesigner
      tab={{ id: 't', title: 'x', type: 'designer', database: 'main', data: { sessionId: 's', dialect, database: 'main', ...(initial && { table: 'alpha' }) } } as any}
      initialSchema={initial as any}
      setTabDirty={(_id, d) => (dirty = d)}
      onApplied={applied as any}
    />
  ));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const type = (testId: string, ...values: string[]) =>
  act(async () => values.forEach((value) => fireEvent.change(screen.getByTestId(testId), { target: { value } })));
const addColumn = async (row: number, name: string) => {
  await click('tab-fields');
  await click('add-column-btn');
  await type(`col-name-${row}`, name);
};
const addIndex = async (row: number, columns: string) => {
  await click('tab-indexes');
  await click('add-index-btn');
  await type(`idx-cols-${row}`, columns);
};
const rename = async (row: number, ...names: string[]) => {
  await click('tab-fields');
  for (const name of names) await type(`col-name-${row}`, name);
};
const indexColumns = async (row: number) => {
  await click('tab-indexes');
  return (screen.getByTestId(`idx-cols-${row}`) as HTMLInputElement).value;
};
const applySql = async () => {
  await click('designer-save-btn');
  return (apply.mock.lastCall![1] as string[]).join('\n');
};

describe('A column renamed before it is applied', () => {
  it('takes its index and foreign key along', async () => {
    await open(alpha);
    await addColumn(1, 'col_a');
    await addIndex(0, 'col_a, id');
    await click('tab-foreign-keys');
    await click('add-fk-btn');
    await type('fk-local-cols-0', 'col_a');
    await rename(1, 'col_', '', 'c', 'code');

    const sql = await applySql();
    expect(sql).not.toContain('col_a');
    expect(sql).toMatch(/INDEX .*\(`code`.*, `id`/);
    expect(sql).toContain('FOREIGN KEY (`code`)');
  });

  it('keeps two new columns apart while one is typed through the name of the other', async () => {
    await open(alpha);
    await addColumn(1, 'x');
    await addColumn(2, 'b');
    await addIndex(0, 'x');
    await addIndex(1, 'b');
    await rename(2, 'x', 'xy');
    expect(await indexColumns(0)).toBe('x');
    expect(await indexColumns(1)).toBe('xy');
  });

  it('works in a table that is not created yet, also for its self reference after the table is named', async () => {
    await open();
    await addIndex(1, 'name');
    await click('tab-foreign-keys');
    await click('add-fk-btn');
    await type('fk-local-cols-0', 'name');
    await type('fk-ref-table-0', (screen.getByTestId('designer-table-name') as HTMLInputElement).value);
    await type('fk-ref-cols-0', 'id');
    await rename(1, 'label');
    await type('designer-table-name', 'things');

    const sql = await applySql();
    expect(sql).not.toContain('`name`');
    expect(sql).toMatch(/KEY `idx_col_2` \(`label`/);
    expect(sql).toMatch(/FOREIGN KEY \(`label`\) REFERENCES `[^`]+` \(`id`\)/);
  });

  it('that is deleted leaves its last name in the index', async () => {
    await open(alpha);
    await addColumn(1, 'col_a');
    await addIndex(0, 'col_a');
    await rename(1, 'code');
    await click('col-delete-1');
    expect(await indexColumns(0)).toBe('code');
  });

  it('can be renamed again after Apply, as a rename', async () => {
    await open(alpha);
    await addColumn(1, 'code');
    await addIndex(0, 'code');
    await applySql();
    await rename(1, 'label');
    expect(await indexColumns(0)).toBe('label');
    expect(await applySql()).toMatch(/^ALTER TABLE `alpha` RENAME COLUMN `code` TO `label`;?$/);
  });

  it('has a hidden key that is no change of its own and leaves the designer nowhere', async () => {
    await open();
    expect(dirty).toBe(false);
    await addColumn(3, 'extra');
    expect(dirty).toBe(true);
    await click('col-delete-3');
    expect(dirty).toBe(false);

    await addColumn(3, 'extra');
    await addIndex(1, 'extra');
    const sql = await applySql();
    expect(dirty).toBe(false);
    const schema = applied.mock.lastCall![0];
    const known = ['name', 'type', 'length', 'notNull', 'primaryKey', 'autoIncrement', 'defaultValue', 'comment'];
    expect(schema.columns.flatMap((c: object) => Object.keys(c)).filter((k: string) => !known.includes(k))).toEqual([]);
    expect(JSON.stringify(schema) + sql).not.toMatch(/\\u0000|\0/);
  });
});
