/**
 * F4: the Table Designer must not lose an edit silently. Edits that make no SQL (column order, a
 * SQLite comment) and text typed in the trigger form are unsaved work, and Apply says when it left
 * something out.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';

const schema = () => ({
  database: 'main',
  tableName: 'alpha',
  columns: [
    { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true },
    { name: 'title', type: 'TEXT', notNull: false, primaryKey: false },
  ],
  indexes: [],
  foreignKeys: [],
});

let apply: ReturnType<typeof vi.spyOn>;
let setTabDirty: ReturnType<typeof vi.fn<(tabId: string, isDirty: boolean) => void>>;
let save: () => Promise<boolean>;

beforeEach(() => {
  apply = vi
    .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
    .mockResolvedValue({ success: true, executedCount: 1 } as any);
  setTabDirty = vi.fn<(tabId: string, isDirty: boolean) => void>();
});
afterEach(() => vi.restoreAllMocks());

async function open(dialect = 'sqlite', initial: object = schema()) {
  const tab = { id: 't', title: 'Design: alpha', type: 'designer', data: { sessionId: 's1', dialect, table: 'alpha' } };
  await act(async () => {
    render(
      <TableSchemaDesigner
        tab={tab as any}
        initialSchema={initial as any}
        setTabDirty={setTabDirty}
        // what "Save" in the close prompt runs
        registerTabSaver={(_id, run) => ((save = run), () => {})}
      />
    );
  });
}
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const type = (testId: string, value: string) =>
  act(async () => void fireEvent.change(screen.getByTestId(testId), { target: { value } }));
const moveUp = () => act(async () => void fireEvent.click(screen.getAllByTitle('Move Up')[1]));
const dirty = () => setTabDirty.mock.lastCall?.[1];
const closeAndSave = async () => {
  let saved!: boolean;
  await act(async () => void (saved = await save()));
  return saved;
};
const message = () => screen.getByTestId('designer-status-msg');

describe.each([
  ['column order (MySQL)', 'mysql', moveUp, 'column order'],
  ['column order (PostgreSQL)', 'postgres', moveUp, 'column order'],
  ['column order (SQLite)', 'sqlite', moveUp, 'column order'],
  ['a SQLite comment', 'sqlite', () => type('col-comment-1', 'shown'), "column 'title'"],
])('An edit that makes no SQL: %s', (_label, dialect, edit, what) => {
  it('is unsaved, and Save keeps the tab and says what was left out', async () => {
    await open(dialect);
    await edit();
    expect(dirty()).toBe(true);
    expect(screen.getByTestId('designer-save-btn')).toBeEnabled();
    expect(await closeAndSave()).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(message()).toHaveTextContent(what);
  });
});

describe('An Apply that can only do part of the edits', () => {
  it.each([
    ['a reorder', 'mysql', moveUp, 'Not applied: column order'],
    ['a SQLite comment', 'sqlite', () => type('col-comment-1', 'shown'), "Not applied: changes to column 'title'"],
    ['a SQLite type change', 'sqlite', () => type('col-type-1', 'BLOB'), "Not applied: changes to column 'title'"],
  ])('applies the new column and stays unsaved for %s', async (_label, dialect, edit, what) => {
    await open(dialect);
    await edit();
    await click('add-column-btn');
    expect(await closeAndSave()).toBe(false);
    expect((apply.mock.calls[0][1] as string[]).join()).toContain('ADD COLUMN');
    expect(message()).toHaveTextContent(what);
    expect(dirty()).toBe(true);
    // the added column is in the database now: a second Apply does not add it again
    await click('designer-save-btn');
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not count PostgreSQL auto increment as applied with the comment beside it', async () => {
    await open('postgres');
    await click('col-autoinc-1');
    await type('col-comment-1', 'shown');
    expect(await closeAndSave()).toBe(false);
    expect(message()).toHaveTextContent("Not applied: changes to column 'title'");
    expect(dirty()).toBe(true);
  });

  it('does not count a deleted PRIMARY index row as applied', async () => {
    await open('mysql', { ...schema(), indexes: [{ name: 'PRIMARY', type: 'PRIMARY', columns: [{ name: 'id' }] }] });
    await click('tab-indexes');
    await click('idx-delete-0');
    await click('tab-fields');
    await type('col-comment-1', 'shown');
    expect(await closeAndSave()).toBe(false);
    expect(message()).toHaveTextContent('Not applied: index changes');
    expect(dirty()).toBe(true);
  });

  it.each([
    ['primary key', async () => { await click('col-pk-2'); await type('col-default-2', '0'); }, "changes to column 'col_3' (primary key)"],
    ['auto increment', () => click('col-autoinc-2'), "changes to column 'col_3' (auto increment)"],
    ['length', () => type('col-length-2', '9'), "changes to column 'col_3' (length)"],
    ['FULLTEXT', async () => {
      await click('tab-indexes');
      await click('add-index-btn');
      await type('idx-type-0', 'FULLTEXT');
    }, "index changes ('idx_col_1' type)"],
  ])('SQLite: does not count the %s of something new as applied', async (_label, edit, what) => {
    await open();
    await click('add-column-btn');
    await edit();
    expect(await closeAndSave()).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(message()).toHaveTextContent(`Not applied: ${what}`);
    expect(dirty()).toBe(true);
    // what could be done is done: a second Apply runs nothing
    expect(await closeAndSave()).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(message()).toHaveTextContent(what);
  });

  it('SQLite: an index changed to FULLTEXT is not rebuilt as the same index', async () => {
    await open('sqlite', { ...schema(), indexes: [{ name: 'ix', type: 'NORMAL', columns: [{ name: 'title', order: 'ASC' }] }] });
    await click('tab-indexes');
    await type('idx-type-0', 'FULLTEXT');
    expect(await closeAndSave()).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(message()).toHaveTextContent("index changes ('ix' type)");
  });

  it('names the part of a column that was left out', async () => {
    await open('postgres');
    await click('col-autoinc-1');
    await type('col-comment-1', 'shown');
    await closeAndSave();
    expect(message()).toHaveTextContent("Not applied: changes to column 'title' (auto increment)");
  });

  it('SQLite: a table created from the template is saved, its key and auto increment included', async () => {
    const tab = { id: 't', title: 'new_table', type: 'designer', data: { sessionId: 's1', dialect: 'sqlite', database: 'main' } };
    await act(async () => void render(
      <TableSchemaDesigner tab={tab as any} setTabDirty={setTabDirty} registerTabSaver={(_id, run) => ((save = run), () => {})} />
    ));
    expect(await closeAndSave()).toBe(true);
    expect(dirty()).toBe(false);
  });

  it('is saved when everything went through', async () => {
    await open('mysql');
    await type('col-comment-1', 'shown');
    expect(await closeAndSave()).toBe(true);
    expect(dirty()).toBe(false);
  });

  it('is clean again once a typed comment is cleared', async () => {
    await open();
    await type('col-comment-1', 'x');
    expect(dirty()).toBe(true);
    await type('col-comment-1', '');
    expect(dirty()).toBe(false);
  });
});

describe('The trigger form', () => {
  const draft = async () => {
    await click('tab-triggers');
    await type('designer-trigger-name', 'trg_audit');
    await type('designer-trigger-body', 'BEGIN SELECT 1; END');
  };
  const body = () => screen.getByTestId('designer-trigger-body') as HTMLTextAreaElement;

  it('is unsaved work and survives a sub-tab switch', async () => {
    await open();
    await draft();
    expect(dirty()).toBe(true);
    await click('tab-fields');
    await click('tab-triggers');
    expect(body().value).toBe('BEGIN SELECT 1; END');
  });

  it('keeps the tab on Save, showing the form and why', async () => {
    await open();
    await draft();
    await click('tab-fields');
    expect(await closeAndSave()).toBe(false);
    expect(message()).toHaveTextContent('Trigger not applied');
    expect(body().value).toBe('BEGIN SELECT 1; END');
  });

  it('is saved after Apply Trigger, and after Revert', async () => {
    vi.spyOn(window.unwalldbApi.objects, 'applyTrigger').mockResolvedValue({ success: true, sqlExecuted: 'x' } as any);
    await open();
    await draft();
    await click('designer-trigger-apply-btn');
    expect(dirty()).toBe(false);
    await type('designer-trigger-body', 'BEGIN SELECT 2; END');
    expect(dirty()).toBe(true);
    await click('designer-revert-btn');
    expect(dirty()).toBe(false);
    expect(body().value).toBe('BEGIN SELECT 1; END');
  });

  it('is not unsaved work when a trigger is only opened for editing', async () => {
    vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({
      success: true,
      results: [{ rows: [{ name: 'trg_a', sql: 'CREATE TRIGGER trg_a AFTER INSERT ON alpha BEGIN SELECT 1; END' }] }],
    } as any);
    await open();
    await click('tab-triggers');
    await click('designer-trigger-edit-trg_a');
    expect(body().value).toContain('BEGIN');
    expect(dirty()).toBe(false);
    await type('designer-trigger-body', 'BEGIN SELECT 2; END');
    expect(dirty()).toBe(true);
  });

  describe('Edit on a trigger', () => {
    const openWithTriggers = async () => {
      vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({
        results: [{ rows: ['trg_a', 'trg_b'].map((name) => ({ name, sql: `CREATE TRIGGER ${name} AFTER INSERT ON alpha BEGIN SELECT '${name}'; END` })) }],
      } as any);
      await open();
      await click('tab-triggers');
    };
    const name = () => (screen.getByTestId('designer-trigger-name') as HTMLInputElement).value;

    it.each(['trg_a', 'trg_b'])('asks before %s replaces unsaved changes; Cancel keeps them', async (next) => {
      await openWithTriggers();
      await click('designer-trigger-edit-trg_a');
      await type('designer-trigger-body', 'BEGIN SELECT 42; END');
      await click(`designer-trigger-edit-${next}`);
      expect(screen.getByTestId('confirm-dialog')).toHaveTextContent(next);
      expect(body().value).toBe('BEGIN SELECT 42; END');

      await click('confirm-dialog-cancel');
      expect(screen.queryByTestId('confirm-dialog')).toBeNull();
      expect(body().value).toBe('BEGIN SELECT 42; END');
      expect(dirty()).toBe(true);

      await click(`designer-trigger-edit-${next}`);
      await click('confirm-dialog-ok');
      expect(screen.queryByTestId('confirm-dialog')).toBeNull();
      expect(name()).toBe(next);
      expect(body().value).toContain(next);
      expect(dirty()).toBe(false);
    });

    it('does not ask when nothing was changed', async () => {
      await openWithTriggers();
      await click('designer-trigger-edit-trg_a');
      await click('designer-trigger-edit-trg_b');
      expect(screen.queryByTestId('confirm-dialog')).toBeNull();
      expect(name()).toBe('trg_b');
    });
  });
});
