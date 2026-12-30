/** G1: suggestions at the cursor that know the dialect, the statement and its tables */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import {
  buildSqlSuggestions,
  getSqlAutocompleteContext,
  sqlFunctions,
} from '../../src/renderer/components/query/sql-autocomplete';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { DatabaseDialect } from '../../src/shared/types/connection';
import {
  getValue,
  insert,
  openList,
  press,
  select,
  selectedSuggestion,
  settle,
  sqlEditor,
  suggestions,
  type,
} from '../helpers/sql-editor';

afterEach(() => vi.restoreAllMocks());

const columns: Record<string, string[]> = {
  customers: ['id', 'full_name'],
  orders: ['order_id', 'total'],
  big: ['big_col'],
  bigger: ['bigger_col'],
};

async function renderPane(tables = ['customers', 'orders'], dialect: DatabaseDialect = 'mysql') {
  vi.spyOn(window.unwalldbApi.table, 'listObjects' as any).mockResolvedValue(
    tables.map((name) => ({ name, kind: 'table' }))
  );
  const schema = vi
    .spyOn(window.unwalldbApi.designer, 'getTableSchema' as any)
    .mockImplementation(async (...args: any[]) => ({
      columns: (columns[args[2]] ?? []).map((name) => ({ name })),
    }));
  const tab = {
    id: 'g1',
    title: 'Query',
    type: 'query',
    connectionId: 'sess-1',
    database: 'db_a',
    environment: 'dev',
    isDirty: false,
    data: { dialect },
  } as unknown as WorkspaceTab;
  await act(async () => {
    render(<SQLEditorPane tab={tab} initialSql="" />);
  });
  return schema;
}

const ctrlSpace = () => act(() => void press({ key: ' ', code: 'Space', ctrlKey: true }));
const asked = (schema: Awaited<ReturnType<typeof renderPane>>, table: string) =>
  schema.mock.calls.filter((c) => c[2] === table).length;

describe('G1 functions by dialect', () => {
  const labels = (dialect: DatabaseDialect) => sqlFunctions(dialect).map((f) => f.label);

  it('offers PostgreSQL its own functions and none of MySQL’s', () => {
    for (const mysqlOnly of ['IFNULL', 'DATE_FORMAT', 'CURDATE', 'GROUP_CONCAT']) {
      expect(labels('mysql')).toContain(mysqlOnly);
      expect(labels('postgres').map((l) => l.toUpperCase())).not.toContain(mysqlOnly);
    }
    expect(labels('postgres')).toEqual(expect.arrayContaining(['string_agg', 'to_char', 'date_trunc', 'jsonb_agg', 'now']));
    expect(labels('sqlite')).toEqual(expect.arrayContaining(['strftime', 'group_concat', 'ifnull']));
    expect(labels('sqlite').map((l) => l.toUpperCase())).not.toContain('NOW');
  });

  it('follows the dialect of the tab', async () => {
    await renderPane([], 'postgres');
    type('SELECT string_a');
    expect((await openList())[0]).toBe('string_agg');
    type('SELECT ifn');
    await settle();
    expect(suggestions()).toEqual([]);
  });

  it('offers a MongoDB tab its collections only', async () => {
    await renderPane(['users'], 'mongodb');
    ctrlSpace();
    expect(await openList()).toEqual(['users']);
    // its commands name the collection in a string
    type('{"find":"us');
    expect(await openList()).toEqual(['users']);
  });
});

describe('G1 order by clause', () => {
  it('starts a statement with keywords', async () => {
    await renderPane();
    ctrlSpace();
    expect((await openList()).slice(0, 4)).toEqual(['SELECT', 'INSERT INTO', 'UPDATE', 'DELETE FROM']);
  });

  it.each(['SELECT * FROM customers WHERE ', 'SELECT * FROM customers ORDER BY ', 'SELECT * FROM customers GROUP BY '])(
    'puts the columns of the statement’s tables first: %s',
    async (sql) => {
      await renderPane();
      type(sql);
      ctrlSpace();
      expect((await openList()).slice(0, 3)).toEqual(['id', 'full_name', 'customers']);
    }
  );

  it('looks at the statement around the cursor only', async () => {
    await renderPane();
    type("SELECT * FROM orders;\nSELECT ';' FROM customers WHERE ");
    ctrlSpace();
    expect((await openList()).slice(0, 3)).toEqual(['id', 'full_name', 'customers']);

    // the FROM after the cursor counts, the finished statement before it does not
    type('SELECT * FROM orders;\nSELECT  FROM customers');
    select(29);
    ctrlSpace();
    expect((await openList()).slice(0, 2)).toEqual(['id', 'full_name']);

    type('SELECT * FROM orders;\n');
    ctrlSpace();
    expect((await openList())[0]).toBe('SELECT');
  });

  it('limits columns to 50 and the rest to 12', () => {
    const many = Array.from({ length: 80 }, (_, i) => `c${i}`);
    const items = buildSqlSuggestions(
      getSqlAutocompleteContext('SELECT  FROM wide', 7),
      { tables: ['wide'], views: [], columnsByTable: { wide: many } },
      'mysql',
      true
    );
    expect(items.filter((i) => i.kind === 'column')).toHaveLength(50);
    expect(items.filter((i) => i.kind !== 'column')).toHaveLength(12);
  });
});

describe('G1 where no list belongs', () => {
  it.each(['-- cust', "SELECT 'sel", '/* sel', "SELECT '", 'SELECT 1 # sel'])('stays closed in %s', async (sql) => {
    await renderPane();
    type(sql);
    await settle();
    expect(suggestions()).toEqual([]);
    ctrlSpace();
    await settle();
    expect(suggestions()).toEqual([]);
  });

  it('opens again after the string is closed', async () => {
    await renderPane();
    type("SELECT * FROM customers WHERE full_name = 'x'");
    ctrlSpace();
    expect((await openList()).length).toBeGreaterThan(0);
  });
});

describe('G1 the rest of the columns', () => {
  it('keeps other tables’ columns, after everything from the statement', async () => {
    await renderPane();
    type('SELECT total FROM customers WHERE tot');
    expect(await openList()).toContain('total');
    type('SELECT * FROM customers WHERE ');
    ctrlSpace();
    expect((await openList()).slice(0, 2)).toEqual(['id', 'full_name']);
  });

  it('loads and offers the columns of an updated table after SET', async () => {
    await renderPane([...Array.from({ length: 15 }, (_, i) => `t${i}`), 'big']);
    type('UPDATE big SET ');
    ctrlSpace();
    expect((await openList())[0]).toBe('big_col');
  });
});

describe('G1 a very long statement', () => {
  it('still offers tables from its last lines', async () => {
    await renderPane();
    type(`SELECT ${'1, '.repeat(11_000)}1 FROM `);
    expect(await openList()).toEqual(['customers', 'orders']);
  });
});

describe('G1 aliases', () => {
  it('gives the columns of the table an alias stands for', async () => {
    await renderPane();
    type('SELECT  FROM customers c JOIN orders AS o ON 1');
    select(7);
    insert('c');
    insert('.');
    expect(await openList()).toEqual(['id', 'full_name']);

    type('SELECT  FROM `customers` c, orders o');
    select(7);
    insert('o.');
    expect(await openList()).toEqual(['order_id', 'total']);
  });
});

describe('G1 columns loaded when a statement needs them', () => {
  // the first 15 are loaded with the list
  const tables = [...Array.from({ length: 15 }, (_, i) => `t${i}`), 'big', 'bigger'];

  it('loads a table past the first 15 once, and not a name still being typed', async () => {
    const schema = await renderPane(tables);
    expect(asked(schema, 'big')).toBe(0);

    type('SELECT * FROM big');
    await openList();
    expect(asked(schema, 'big')).toBe(0);
    insert('ger');
    insert(' b WHERE b.');
    expect(await openList()).toEqual(['bigger_col']);
    insert('b');
    await openList();

    expect(asked(schema, 'bigger')).toBe(1);
    expect(asked(schema, 'big')).toBe(0);
  });

  it('does not retry a load that failed', async () => {
    const schema = await renderPane(tables);
    schema.mockRejectedValue(new Error('denied'));
    type('SELECT * FROM big WHERE ');
    ctrlSpace();
    await openList();
    insert('b');
    await settle();
    insert('i');
    await settle();

    expect(asked(schema, 'big')).toBe(1);
  });

  it('drops columns that arrive after the database changed', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['db_a', 'db_b']);
    const schema = await renderPane(tables);
    let late!: (value: unknown) => void;
    schema.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    type('SELECT * FROM big b WHERE b.');
    await settle();

    const option = await screen.findByRole('option', { name: 'db_b' });
    await act(async () => void fireEvent.change(option.closest('select')!, { target: { value: 'db_b' } }));
    await act(async () => late({ columns: [{ name: 'from_db_a' }] }));
    type('SELECT * FROM big b WHERE b.');

    expect(await openList()).toEqual(['big_col']);
    expect(asked(schema, 'big')).toBe(2);
  });
});

describe('G1 keys and snippets', () => {
  it('closes the list on Escape and then lets Tab type spaces', async () => {
    await renderPane();
    type('SEL');
    await openList();
    expect(selectedSuggestion()).toBe('SELECT');
    act(() => void press({ key: 'Escape', keyCode: 27 }));
    expect(suggestions()).toEqual([]);
    act(() => void press({ key: 'Tab', keyCode: 9 }));
    expect(getValue()).toBe('SEL  ');
  });

  it('takes the highlighted suggestion with Enter, without the arrows', async () => {
    await renderPane();
    type('WHE');
    await openList();
    expect(selectedSuggestion()).toBe('WHERE');
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('WHERE');
  });

  it('starts a new line on Enter when the word is already typed out in full', async () => {
    await renderPane();
    type('select');
    await openList();
    expect(selectedSuggestion()).toBe('SELECT');
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('select\n');
  });

  it.each([
    ['nothing typed yet', 'SELECT * FROM '],
    ['a table alias', 'SELECT * FROM customers c'],
    ['a table alias after JOIN', 'SELECT * FROM orders o JOIN customers cu'],
    ['a name after AS', 'SELECT id AS to'],
    ['a column alias without AS', 'SELECT id total'],
    ['an alias after a function', 'SELECT count(*) cu'],
  ])('starts a new line on Enter after %s', async (_case, sql) => {
    await renderPane();
    type(sql);
    await settle();
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe(`${sql}\n`);
  });

  it('still offers the keywords that can follow a table name', async () => {
    await renderPane();
    type('SELECT * FROM customers wh');
    expect(await openList()).toEqual(['WHERE']);
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('SELECT * FROM customers WHERE');
  });

  it('takes a suggestion with Enter after the arrows, also with nothing typed', async () => {
    await renderPane();
    type('SELECT * FROM ');
    expect(await openList()).toEqual(['customers', 'orders']);
    act(() => void press({ key: 'ArrowDown', keyCode: 40 }));
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('SELECT * FROM orders');
  });

  it('starts a new line on Enter once the list is closed', async () => {
    await renderPane();
    type('SEL');
    await openList();
    act(() => void press({ key: 'Escape', keyCode: 27 }));
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('SEL\n');
  });

  it('moves through the fields of a snippet with Tab and Shift+Tab', async () => {
    await renderPane();
    type('sel');
    const list = await openList();
    for (let i = 0; i < list.indexOf('SELECT … FROM … WHERE'); i++) {
      act(() => void press({ key: 'ArrowDown', keyCode: 40 }));
    }
    act(() => void press({ key: 'Enter', keyCode: 13 }));
    expect(getValue()).toBe('SELECT columns\nFROM table\nWHERE condition;');
    const selected = () => {
      const { from, to } = sqlEditor().state.selection.main;
      return getValue().slice(from, to);
    };
    expect(selected()).toBe('columns');

    insert('cust');
    // an open list takes the first Tab, the snippet the next
    expect((await openList())[0]).toBe('customers');
    act(() => void press({ key: 'Tab', keyCode: 9 }));
    expect(getValue()).toContain('SELECT customers\n');
    act(() => void press({ key: 'Tab', keyCode: 9 }));
    expect(selected()).toBe('table');
    act(() => void press({ key: 'Tab', keyCode: 9, shiftKey: true }));
    expect(selected()).toBe('customers');
    act(() => void press({ key: 'Tab', keyCode: 9 }));
    act(() => void press({ key: 'Tab', keyCode: 9 }));
    expect(selected()).toBe('condition');
  });

  it('offers CASE WHEN inside an expression', async () => {
    await renderPane();
    type('SELECT case');
    expect(await openList()).toContain('CASE WHEN … END');
  });
});
