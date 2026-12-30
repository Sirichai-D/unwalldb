import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ImportWizardModal } from '../../src/renderer/components/wizards';

const FILE = 'D:\\data\\Sales Report 2026.csv';

const preview = () => ({
  success: true,
  sourceFields: ['id', 'name'],
  inferredColumns: [
    { name: 'id', type: 'INTEGER' },
    { name: 'name', type: 'TEXT' },
  ],
  sampleRows: [
    { id: 1, name: 'Somchai' },
    { id: 2, name: null },
  ],
  totalRowsDetected: 2,
});

const done = { success: true, processed: 2, added: 2, updated: 0, deleted: 0, errors: 0, errorMessages: [], elapsedMs: 5 };

let previewImport: ReturnType<typeof vi.fn>;
let importData: ReturnType<typeof vi.fn>;

beforeEach(() => {
  previewImport = vi.fn(async () => preview());
  importData = vi.fn(async () => done);
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    wizards: { previewImport, importData },
    dialog: { ...api.dialog, pickOpenFile: vi.fn(async () => ({ canceled: false, filePath: FILE })) },
  };
  vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
    { name: 'customers', kind: 'table' },
    { name: 'orders', kind: 'table' },
    { name: 'v_sales', kind: 'view' },
  ] as any);
  vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockResolvedValue({
    columns: [
      { name: 'id', type: 'int', primaryKey: true },
      { name: 'name', type: 'varchar(50)', primaryKey: false },
      { name: 'email', type: 'varchar(100)', primaryKey: false },
    ],
  } as any);
});

const get = (id: string) => screen.getByTestId(id);
const query = (id: string) => screen.queryByTestId(id);
const blocker = () => query('imp-wiz-start-blocker')?.textContent?.trim() ?? '';
const startButton = () => get('imp-wiz-start-btn') as HTMLButtonElement;
const change = async (element: HTMLElement, value: string | number) => {
  await act(async () => {
    fireEvent.change(element, { target: { value } });
  });
};
const click = async (id: string) => {
  await act(async () => {
    fireEvent.click(get(id));
  });
};
const pressEnter = async () => {
  await act(async () => {
    fireEvent.keyDown(get('imp-wiz-filepath-input'), { key: 'Enter' });
  });
};

async function open(sessionId = 's1', initialTable?: string, database = 'shop') {
  await act(async () => {
    render(
      <ImportWizardModal isOpen={true} sessionId={sessionId} database={database} dialect="postgres" initialTable={initialTable} onClose={vi.fn()} />
    );
  });
}

const tableSelect = () => get('imp-wiz-target-table-select') as HTMLSelectElement;
const useTable = (name: string) => change(tableSelect(), name);

// A picked and previewed file, with the table to fill chosen
async function openWithFile() {
  await open();
  await click('imp-wiz-browse-btn');
  await useTable('customers');
}

function expectBlocked(text: string | RegExp) {
  if (typeof text === 'string') expect(blocker()).toBe(text);
  else expect(blocker()).toMatch(text);
  expect(startButton()).toBeDisabled();
}

function expectReady() {
  expect(blocker()).toBe('');
  expect(startButton()).toBeEnabled();
}

describe('Import wizard on one page', () => {
  it('opens on a single settings view with the target table first', async () => {
    await open();
    expect(query('imp-wiz-next-btn')).not.toBeInTheDocument();
    expect(query('imp-wiz-create-table-checkbox')).not.toBeInTheDocument();
    expect(query('imp-wiz-target-table-input')).not.toBeInTheDocument();
    expect(Array.from(document.querySelectorAll('.wiz-section-header'), (h) => h.textContent)).toEqual([
      'Target Table',
      'Source File',
      'Columns',
    ]);
    expect(screen.getByText('Choose the target table to see its columns.')).toBeInTheDocument();
    expect(query('imp-wiz-mapping-table')).not.toBeInTheDocument();
    expect(query('imp-wiz-mode-select')).not.toBeInTheDocument();
    expectBlocked('Choose a file to import.');
  });

  it('says so when no connection is open', async () => {
    await open('');
    expectBlocked('No connection is open.');
  });

  it('lists the tables of the database, not its views, under "Import Into Table"', async () => {
    await open();
    expect(screen.getByLabelText('Import Into Table')).toBe(tableSelect());
    expect(window.unwalldbApi.table.listObjects).toHaveBeenCalledWith('s1', 'shop');
    expect(Array.from(tableSelect().options, (o) => [o.value, o.textContent])).toEqual([
      ['', '-- Choose a table --'],
      ['customers', 'customers'],
      ['orders', 'orders'],
    ]);
    expect(tableSelect()).toHaveValue('');
    expect(query('imp-wiz-no-tables')).not.toBeInTheDocument();
  });

  it('preselects the table it was opened from', async () => {
    await open('s1', 'orders');
    expect(tableSelect()).toHaveValue('orders');
    expect(window.unwalldbApi.designer.getTableSchema).toHaveBeenCalledWith('s1', 'shop', 'orders');
    expect(get('imp-wiz-map-row-0')).toHaveTextContent('id');
  });

  it.each(['v_sales', 'CUSTOMERS'])('does not select "%s", which is not in the list, and asks for a table', async (name) => {
    await open('s1', name);
    await click('imp-wiz-browse-btn');
    expect(tableSelect()).toHaveValue('');
    expect(query('imp-wiz-mapping-table')).not.toBeInTheDocument();
    expect(window.unwalldbApi.designer.getTableSchema).not.toHaveBeenCalled();
    expectBlocked('Choose the target table.');
  });

  it('a database without tables says to create one first', async () => {
    vi.mocked(window.unwalldbApi.table.listObjects!).mockResolvedValue([] as any);
    await open();
    await click('imp-wiz-browse-btn');
    expect(get('imp-wiz-no-tables')).toHaveTextContent(
      'This database has no tables. Create the table first (New Table), then import into it.'
    );
    expect(tableSelect().options).toHaveLength(1);
    expectBlocked('Choose the target table.');
  });

  it('waits for the table list before Start, and says so', async () => {
    let resolveList: (v: any) => void = () => {};
    vi.mocked(window.unwalldbApi.table.listObjects!).mockReturnValue(new Promise((r) => (resolveList = r)));
    await open();
    await click('imp-wiz-browse-btn');
    expect(tableSelect()).toBeDisabled();
    expect(tableSelect().options[0]).toHaveTextContent('Loading tables…');
    expect(query('imp-wiz-no-tables')).not.toBeInTheDocument();
    expectBlocked('Loading the tables in the database…');
    await act(async () => resolveList([{ name: 'customers', kind: 'table' }]));
    expect(tableSelect()).toBeEnabled();
    expectBlocked('Choose the target table.');
    await useTable('customers');
    expectReady();
  });

  it("shows the table's columns before any preview, with the file column drop-downs disabled", async () => {
    await open();
    await useTable('customers');
    expect(get('imp-wiz-map-row-0')).toHaveTextContent('id');
    expect(get('imp-wiz-map-row-2')).toHaveTextContent('email');
    expect(query('imp-wiz-map-pk-0')).not.toBeInTheDocument(); // Add rows does not use a Key
    for (const i of [0, 1, 2]) {
      const source = get(`imp-wiz-map-source-${i}`) as HTMLSelectElement;
      expect(source).toBeDisabled();
      expect(Array.from(source.options, (o) => o.textContent)).toEqual(['(Not imported)']);
    }
    expect(get('imp-wiz-mode-select')).toBeInTheDocument();
    for (const id of ['imp-wiz-match-name-btn', 'imp-wiz-match-pos-btn', 'imp-wiz-clear-matches-btn']) {
      expect(query(id), id).not.toBeInTheDocument();
    }

    await click('imp-wiz-browse-btn');
    expect(get('imp-wiz-map-source-0')).toBeEnabled();
    expect(get('imp-wiz-map-source-0')).toHaveValue('id');
    for (const id of ['imp-wiz-match-name-btn', 'imp-wiz-match-pos-btn', 'imp-wiz-clear-matches-btn']) {
      expect(get(id)).toBeInTheDocument();
    }
  });

  it('Browse previews at once and Start fills the chosen table without creating one', async () => {
    await openWithFile();
    expect(previewImport).toHaveBeenCalledWith(expect.objectContaining({ filePath: FILE, format: 'csv' }));
    expect(get('imp-wiz-sample-rows')).toHaveTextContent('Somchai');
    expect(get('imp-wiz-sample-rows')).toHaveTextContent('NULL');
    expectReady();
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: FILE, targetTable: 'customers', createTargetTable: false, mode: 'append' })
    );
  });

  it('confirms destructive modes, again for another table', async () => {
    await openWithFile();
    expect(query('imp-wiz-destructive-confirm')).not.toBeInTheDocument();
    await change(get('imp-wiz-mode-select'), 'copy');
    expectBlocked('Tick the confirmation to run this mode.');
    await click('imp-wiz-destructive-confirm');
    expectReady();
    await useTable('orders');
    expectBlocked('Tick the confirmation to run this mode.');
    await click('imp-wiz-destructive-confirm');
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(
      expect.objectContaining({ targetTable: 'orders', createTargetTable: false, mode: 'copy' })
    );
  });

  it('a typed path is previewed by Enter or the Preview button and leaves the table choice alone', async () => {
    await open();
    await change(get('imp-wiz-filepath-input'), 'D:\\data\\customers.csv');
    expectBlocked('Click Preview to read the file.');
    await pressEnter();
    expect(previewImport).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'D:\\data\\customers.csv' }));
    expect(tableSelect()).toHaveValue('');
    expectBlocked('Choose the target table.');

    expect(get('imp-wiz-preview-btn')).toHaveTextContent('Preview');
    await click('imp-wiz-preview-btn');
    expect(previewImport).toHaveBeenCalledTimes(2);
  });

  const staleCases: [string, () => HTMLElement, string | number, string | number][] = [
    ['file path', () => get('imp-wiz-filepath-input'), 'D:\\data\\other.csv', FILE],
    ['pasted data', () => get('imp-wiz-raw-input'), 'a,b', ''],
    ['format', () => get('imp-wiz-format-select'), 'txt', 'csv'],
    ['delimiter', () => get('imp-wiz-delimiter-input'), ';', ','],
    ['field name row', () => screen.getByLabelText(/Field Name Row/), 3, 1],
    ['first data row', () => screen.getByLabelText(/First Data Row/), 4, 2],
  ];

  it.each(staleCases)('changing the %s after a preview asks for a new one', async (_name, field, next, previous) => {
    await openWithFile();
    expectReady();
    await change(field(), next);
    expectBlocked('File settings changed — click Preview again.');
    // back to what was previewed: nothing is stale
    await change(field(), previous);
    expectReady();
    await change(field(), next);
    await click('imp-wiz-preview-btn');
    expectReady();
  });

  it('the XML attribute option exists only for XML and also makes the preview stale', async () => {
    await openWithFile();
    expect(query('imp-wiz-xml-attr-checkbox')).not.toBeInTheDocument();
    await change(get('imp-wiz-format-select'), 'xml');
    expect(query('imp-wiz-delimiter-input')).not.toBeInTheDocument();
    await click('imp-wiz-preview-btn');
    expectReady();
    await click('imp-wiz-xml-attr-checkbox');
    expectBlocked('File settings changed — click Preview again.');
    await click('imp-wiz-preview-btn');
    expect(previewImport).toHaveBeenLastCalledWith(expect.objectContaining({ format: 'xml', xmlAttributesAsFields: true }));
    expectReady();
  });

  it('a failed preview says to fix the file settings', async () => {
    previewImport.mockResolvedValueOnce({ success: false, error: 'File not found', sourceFields: [], inferredColumns: [], sampleRows: [], totalRowsDetected: 0 });
    await open();
    await change(get('imp-wiz-filepath-input'), 'D:\\nope.csv');
    await pressEnter();
    expect(screen.getByText('File not found')).toBeInTheDocument();
    expectBlocked('Fix the file settings, then click Preview.');
  });

  it('puts mapping errors in the blocker', async () => {
    await openWithFile();
    await change(get('imp-wiz-mode-select'), 'update');
    expectReady(); // the id column starts as primary key
    await click('imp-wiz-map-pk-0');
    expectBlocked('Tick the Key box of the column(s) that identify a row.');
    await click('imp-wiz-map-pk-0');
    await change(get('imp-wiz-map-source-0'), '');
    expectBlocked('Key column "id" has no file column — choose one in From File Column.');
    await change(get('imp-wiz-map-source-0'), 'id');
    await change(get('imp-wiz-map-source-1'), '');
    expectBlocked('Choose a file column for at least one column to update.');
    await change(get('imp-wiz-mode-select'), 'append');
    await click('imp-wiz-clear-matches-btn');
    expectBlocked('Choose a file column for at least one table column.');
  });

  it('keeps advanced options closed by default and sends them', async () => {
    await openWithFile();
    const advanced = get('imp-wiz-advanced') as HTMLDetailsElement;
    expect(advanced.tagName).toBe('DETAILS');
    expect(advanced.open).toBe(false);
    for (const id of ['imp-wiz-raw-input', 'imp-wiz-empty-null-checkbox', 'imp-wiz-extended-insert-checkbox', 'imp-wiz-continue-error-checkbox']) {
      expect(advanced).toContainElement(get(id));
    }
    expect(advanced).toContainElement(screen.getByLabelText(/Field Name Row/));
    expect(advanced).toContainElement(screen.getByLabelText(/First Data Row/));

    await click('imp-wiz-empty-null-checkbox');
    await click('imp-wiz-extended-insert-checkbox');
    await click('imp-wiz-continue-error-checkbox');
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(
      expect.objectContaining({ emptyStringAsNull: false, useExtendedInsert: false, continueOnError: true })
    );
  });

  it('shows progress and the result, and Back to Settings keeps every setting', async () => {
    let finish!: (value: unknown) => void;
    importData.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await openWithFile();
    await change(get('imp-wiz-mode-select'), 'append_update');
    await change(get('imp-wiz-map-source-2'), 'name');
    await click('imp-wiz-start-btn');
    expect(get('imp-wiz-progress-percent')).toBeInTheDocument();
    await act(async () => finish(done));
    expect(get('imp-wiz-result-banner')).toHaveTextContent('Processed: 2');

    await click('imp-wiz-back-btn');
    expect(query('imp-wiz-result-banner')).not.toBeInTheDocument();
    expect(get('imp-wiz-filepath-input')).toHaveValue(FILE);
    expect(tableSelect()).toHaveValue('customers');
    expect(get('imp-wiz-mode-select')).toHaveValue('append_update');
    expect(get('imp-wiz-map-source-2')).toHaveValue('name');
    expectReady();
  });

  it('says when pasted data replaces the chosen file', async () => {
    await openWithFile();
    expect(query('imp-wiz-raw-note')).not.toBeInTheDocument();
    await change(get('imp-wiz-raw-input'), 'id,name\n1,a');
    expect(get('imp-wiz-raw-note')).toHaveTextContent('imported instead of the file');
  });

  it('lists the table columns, each picking a file column from a drop-down', async () => {
    await openWithFile();
    const table = get('imp-wiz-mapping-table');
    expect(table).toHaveTextContent('Table Column');
    expect(table).toHaveTextContent('From File Column');
    expect(get('imp-wiz-map-row-0')).toHaveTextContent('id');
    expect(get('imp-wiz-map-row-0')).toHaveTextContent('int');
    expect(get('imp-wiz-map-row-2')).toHaveTextContent('email');
    for (const id of ['imp-wiz-map-target-0', 'imp-wiz-map-type-0', 'imp-wiz-map-skip-0']) {
      expect(query(id), id).not.toBeInTheDocument();
    }

    const email = get('imp-wiz-map-source-2') as HTMLSelectElement;
    expect(Array.from(email.options).map((o) => o.value)).toEqual(['', 'id', 'name']);
    expect(get('imp-wiz-map-source-0')).toHaveValue('id'); // matched by name
    expect(get('imp-wiz-map-source-1')).toHaveValue('name');
    expect(email).toHaveValue('');
    expect(query('imp-wiz-map-pk-0')).not.toBeInTheDocument(); // Add rows does not use a Key
    expect(query('imp-wiz-unused-columns')).not.toBeInTheDocument();

    await change(get('imp-wiz-map-source-1'), '');
    expect(get('imp-wiz-unused-columns')).toHaveTextContent('File columns not imported: name');
    await change(email, 'name');
    expect(query('imp-wiz-unused-columns')).not.toBeInTheDocument();

    await click('imp-wiz-match-pos-btn');
    expect(get('imp-wiz-map-source-0')).toHaveValue('id');
    expect(get('imp-wiz-map-source-1')).toHaveValue('name');
    expect(get('imp-wiz-map-source-2')).toHaveValue('');
    await change(get('imp-wiz-map-source-2'), 'name');

    await click('imp-wiz-start-btn');
    expect(importData.mock.calls[0][0].mappings).toEqual([
      { sourceField: 'id', targetField: 'id', dataType: 'int', isPrimaryKey: false, skip: false },
      { sourceField: 'name', targetField: 'name', dataType: 'varchar(50)', isPrimaryKey: false, skip: false },
      { sourceField: 'name', targetField: 'email', dataType: 'varchar(100)', isPrimaryKey: false, skip: false },
    ]);
  });

  const dateSelect = () => get('imp-wiz-date-order-select') as HTMLSelectElement;
  const autoLabel = () => dateSelect().options[0].textContent;
  const AMBIGUOUS = 'Dates such as 01/02/2024 can be read two ways — choose a Date Order.';

  it('Date Order defaults to Auto and is sent to the preview as such', async () => {
    await open();
    expect(dateSelect()).toHaveValue('auto');
    expect(autoLabel()).toBe('Auto');
    expect(Array.from(dateSelect().options).map((o) => [o.value, o.textContent]).slice(1)).toEqual([
      ['DMY', 'Day/Month/Year'],
      ['MDY', 'Month/Day/Year'],
      ['YMD', 'Year-Month-Day'],
    ]);
    await click('imp-wiz-browse-btn');
    expect(previewImport).toHaveBeenCalledWith(expect.objectContaining({ dateOrder: 'auto' }));
  });

  it.each([
    ['DMY', 'Auto (Day/Month/Year)'],
    ['MDY', 'Auto (Month/Day/Year)'],
  ])('shows the detected order %s in the Auto label and imports with it', async (detected, label) => {
    previewImport.mockResolvedValue({ ...preview(), detectedDateOrder: detected });
    await openWithFile();
    expect(dateSelect()).toHaveValue('auto');
    expect(autoLabel()).toBe(label);
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(expect.objectContaining({ dateOrder: detected }));
  });

  it('imports with no date order when Auto found none and nothing is ambiguous', async () => {
    previewImport.mockResolvedValue({ ...preview(), detectedDateOrder: null, dateOrderAmbiguous: false });
    await openWithFile();
    expect(autoLabel()).toBe('Auto');
    expect(query('imp-wiz-date-order-warning')).not.toBeInTheDocument();
    await click('imp-wiz-start-btn');
    const sent = importData.mock.calls[0][0];
    expect(sent).toHaveProperty('dateOrder');
    expect(sent.dateOrder).toBeUndefined();
  });

  it('ambiguous dates block Start until a Date Order is chosen and previewed', async () => {
    previewImport.mockImplementation(async (o: any) => ({
      ...preview(),
      detectedDateOrder: null,
      dateOrderAmbiguous: o.dateOrder === 'auto',
    }));
    await openWithFile();
    expect(get('imp-wiz-date-order-warning')).toHaveTextContent(AMBIGUOUS);
    expectBlocked(AMBIGUOUS);
    // the date question comes after a stale preview and before the table choice
    await change(get('imp-wiz-delimiter-input'), ';');
    expectBlocked('File settings changed — click Preview again.');
    await change(get('imp-wiz-delimiter-input'), ',');
    expectBlocked(AMBIGUOUS);
    await useTable('');
    expectBlocked(AMBIGUOUS);
    await useTable('customers');

    await change(dateSelect(), 'DMY');
    expectBlocked('File settings changed — click Preview again.');
    await click('imp-wiz-preview-btn');
    expect(previewImport).toHaveBeenLastCalledWith(expect.objectContaining({ dateOrder: 'DMY' }));
    expect(query('imp-wiz-date-order-warning')).not.toBeInTheDocument();
    expectReady();
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(expect.objectContaining({ dateOrder: 'DMY' }));
  });

  it('Decimal Symbol is an advanced option that reaches preview and import', async () => {
    await openWithFile();
    const decimal = get('imp-wiz-decimal-select') as HTMLSelectElement;
    expect(get('imp-wiz-advanced')).toContainElement(decimal);
    expect(decimal).toHaveValue('.');
    expect(Array.from(decimal.options).map((o) => o.textContent)).toEqual(['Point ( . )', 'Comma ( , )']);
    expect(previewImport).toHaveBeenLastCalledWith(expect.objectContaining({ decimalSymbol: '.' }));

    await change(decimal, ',');
    expectBlocked('File settings changed — click Preview again.');
    await click('imp-wiz-preview-btn');
    expect(previewImport).toHaveBeenLastCalledWith(expect.objectContaining({ decimalSymbol: ',' }));
    await click('imp-wiz-start-btn');
    expect(importData).toHaveBeenCalledWith(expect.objectContaining({ decimalSymbol: ',' }));
  });

  it('previewing the same columns again keeps the file columns chosen by hand', async () => {
    await openWithFile();
    await change(get('imp-wiz-map-source-2'), 'name');
    await click('imp-wiz-preview-btn');
    expect(get('imp-wiz-map-source-2')).toHaveValue('name');

    previewImport.mockImplementationOnce(async () => ({ ...preview(), sourceFields: ['id', 'email'] }));
    await click('imp-wiz-preview-btn');
    expect(get('imp-wiz-map-source-2')).toHaveValue('email'); // other columns: matched by name again
  });

  const LOADING = 'Loading the columns of the table…';
  const summary = () => document.querySelector('.dialog-shell-target-summary')?.textContent;
  const ordersSchema = {
    columns: [
      { name: 'order_id', type: 'int', primaryKey: true },
      { name: 'name', type: 'varchar(50)', primaryKey: false },
    ],
  } as any;
  // the next getTableSchema call stays pending until the test settles it
  const holdSchema = () => {
    let resolve!: (v: any) => void;
    let reject!: (e: Error) => void;
    vi.mocked(window.unwalldbApi.designer.getTableSchema!).mockReturnValueOnce(
      new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      })
    );
    return { resolve, reject };
  };

  it("blocks Start until the chosen table's columns have loaded", async () => {
    const schema = holdSchema();
    await openWithFile();
    expectBlocked(LOADING);
    await click('imp-wiz-start-btn');
    expect(importData).not.toHaveBeenCalled();
    await act(async () => schema.resolve(ordersSchema));
    expectReady();
  });

  it("never sends one table's columns to another while the new columns load", async () => {
    await openWithFile();
    expectReady();
    const schema = holdSchema();
    await useTable('orders');
    expectBlocked(LOADING);
    expect(query('imp-wiz-map-row-0')).not.toBeInTheDocument();
    await click('imp-wiz-start-btn');
    expect(importData).not.toHaveBeenCalled();

    await act(async () => schema.resolve(ordersSchema));
    expectReady();
    await click('imp-wiz-start-btn');
    expect(importData.mock.calls[0][0].targetTable).toBe('orders');
    expect(importData.mock.calls[0][0].mappings.map((m: any) => m.targetField)).toEqual(['name']);
  });

  it('says which columns could not be read and keeps Start disabled', async () => {
    await openWithFile();
    const schema = holdSchema();
    await useTable('orders');
    await act(async () => schema.reject(new Error('permission denied')));
    expectBlocked('Could not read the columns of "orders": permission denied');
    expect(query('imp-wiz-map-row-0')).not.toBeInTheDocument();
    // another table is read afresh
    await useTable('customers');
    expectReady();
  });

  it('shows no destructive confirmation while no table is chosen', async () => {
    await openWithFile();
    await change(get('imp-wiz-mode-select'), 'copy');
    expect(get('imp-wiz-destructive-confirm')).toBeInTheDocument();
    await useTable('');
    expect(query('imp-wiz-destructive-confirm')).not.toBeInTheDocument();
    expectBlocked('Choose the target table.');
  });

  it('says why the tables could not be loaded instead of "no tables"', async () => {
    vi.mocked(window.unwalldbApi.table.listObjects!).mockRejectedValue(new Error('connection lost'));
    await open();
    expect(get('imp-wiz-tables-error')).toHaveTextContent('Could not load the tables: connection lost');
    expect(query('imp-wiz-no-tables')).not.toBeInTheDocument();
  });

  it('asks for an open database when there is none', async () => {
    await open('s1', undefined, '');
    expect(get('imp-wiz-no-database')).toHaveTextContent(
      'Open a database in the sidebar first, then start Import from it.'
    );
    expect(query('imp-wiz-no-tables')).not.toBeInTheDocument();
  });

  it('names only a chosen table in the dialog summary', async () => {
    await open('s1', 'v_sales');
    expect(summary()).toBe('Target: shop');
    await useTable('orders');
    expect(summary()).toBe('Target: shop > orders');
  });

  it('a table whose columns come back empty cannot be imported into', async () => {
    vi.mocked(window.unwalldbApi.designer.getTableSchema!).mockResolvedValue({ columns: [] } as any);
    await openWithFile();
    await change(get('imp-wiz-target-table-select'), 'customers');
    expectBlocked('The table has no columns to import into.');
  });

  it('explains the chosen mode in plain words, naming the Key columns', async () => {
    await openWithFile();
    await useTable('customers');
    expect(get('imp-wiz-mode-help')).toHaveTextContent('Each file row is added to the table as a new row.');
    await change(get('imp-wiz-mode-select'), 'update');
    expect(get('imp-wiz-mode-help')).toHaveTextContent(
      'Each file row finds the table row with the same id and changes the columns chosen below. File rows with no match are skipped.'
    );
    await click('imp-wiz-map-pk-1');
    expect(get('imp-wiz-mode-help')).toHaveTextContent('the same id + name');
    const labels = Array.from((get('imp-wiz-mode-select') as HTMLSelectElement).options, (o) => o.textContent);
    expect(labels).toEqual([
      'Add rows',
      'Update matching rows',
      'Add or update',
      'Add new rows only',
      'Delete matching rows',
      'Replace all rows',
    ]);
  });

  it('Delete uses only the Key columns and confirms in plain words', async () => {
    await openWithFile();
    await useTable('customers');
    await change(get('imp-wiz-mode-select'), 'delete');
    expect(get('imp-wiz-map-source-0')).toHaveValue('id');
    expect(get('imp-wiz-map-unused-1')).toHaveTextContent('Not used for Delete');
    expect(query('imp-wiz-map-source-1')).not.toBeInTheDocument();
    expect(query('imp-wiz-unused-columns')).not.toBeInTheDocument();
    expect(screen.getByText(/rows of "customers" whose id matches a file row will be deleted/)).toBeInTheDocument();
    expectBlocked('Tick the confirmation to run this mode.');
    await click('imp-wiz-destructive-confirm');
    await click('imp-wiz-start-btn');
    expect(importData.mock.calls[0][0].mappings).toEqual([
      { sourceField: 'id', targetField: 'id', dataType: 'int', isPrimaryKey: true, skip: false },
    ]);
  });

  it('Replace all rows says the whole table is emptied first, and modes without a Key send no key', async () => {
    await openWithFile();
    await useTable('customers');
    await click('imp-wiz-start-btn');
    expect(importData.mock.calls[0][0].mappings.every((m: any) => m.isPrimaryKey === false)).toBe(true);
    await click('imp-wiz-back-btn');
    await change(get('imp-wiz-mode-select'), 'copy');
    expect(screen.getByText(/all rows of "customers" will be deleted before the file rows are added/)).toBeInTheDocument();
  });

  it('warns when the Key is not the primary key, or the table has none', async () => {
    await openWithFile();
    await useTable('customers');
    await change(get('imp-wiz-mode-select'), 'update');
    expect(query('imp-wiz-key-warning')).not.toBeInTheDocument();
    await click('imp-wiz-map-pk-1'); // id + name still covers the primary key
    expect(query('imp-wiz-key-warning')).not.toBeInTheDocument();
    await click('imp-wiz-map-pk-0'); // name alone
    expect(get('imp-wiz-key-warning')).toHaveTextContent(
      "name is not the table's primary key (id) — every row with the same value is changed."
    );
    await change(get('imp-wiz-mode-select'), 'delete');
    expect(get('imp-wiz-key-warning')).toHaveTextContent('every row with the same value is deleted.');
  });

  it('warns that a table without a primary key needs a Key that identifies one row', async () => {
    vi.mocked(window.unwalldbApi.designer.getTableSchema!).mockResolvedValue({
      columns: [
        { name: 'id', type: 'int', primaryKey: false },
        { name: 'name', type: 'text', primaryKey: false },
      ],
    } as any);
    await openWithFile();
    await useTable('customers');
    await change(get('imp-wiz-mode-select'), 'update');
    expectBlocked('Tick the Key box of the column(s) that identify a row.');
    await click('imp-wiz-map-pk-0');
    expect(get('imp-wiz-key-warning')).toHaveTextContent('The table has no primary key — make sure id identifies a single row');
    expectReady();
  });
});

describe('Import wizard: telling the app what was written', () => {
  const run = async (result: object) => {
    importData.mockResolvedValueOnce(result);
    const onImported = vi.fn();
    await act(async () => {
      render(
        <ImportWizardModal isOpen={true} sessionId="s1" database="shop" dialect="postgres" initialTable="customers" onClose={vi.fn()} onImported={onImported} />
      );
    });
    await click('imp-wiz-browse-btn');
    await useTable('orders');
    await click('imp-wiz-start-btn');
    return onImported;
  };

  it('reports the table actually imported into', async () => {
    const onImported = await run(done);
    expect(onImported).toHaveBeenCalledWith({ sessionId: 's1', database: 'shop', table: 'orders', added: 2, deleted: 0 });
  });

  it('reports a partly failed import that wrote rows', async () => {
    expect(await run({ ...done, success: false, added: 1, errors: 1 })).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the import wrote nothing', async () => {
    expect(await run({ ...done, success: false, added: 0, errors: 1 })).not.toHaveBeenCalled();
  });
});
