import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { VirtualDataGrid, generateStagedSql } from '../../src/renderer/components/grid/VirtualDataGrid';
import { GridContextMenu } from '../../src/renderer/components/grid/GridContextMenu';
import { InspectorDrawer } from '../../src/renderer/components/grid/InspectorDrawer';
import { FindBar } from '../../src/renderer/components/grid/FindBar';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { StagedRowState, TableColumnMeta } from '../../src/shared/types/table';

const bytes = () => new Uint8Array([1, 171]);

const columns: TableColumnMeta[] = [
  { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
  { name: 'payload', type: 'VARBINARY(16)', nullable: true, isPrimaryKey: false },
  { name: 'note', type: 'TEXT', nullable: true, isPrimaryKey: false },
];

const BINARY_TITLE = 'Binary data cannot be edited in the grid';

let writeText: ReturnType<typeof vi.fn>;
const sizes = ['clientHeight', 'offsetHeight'] as const;
const originals = sizes.map((p) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, p));

beforeEach(() => {
  sizes.forEach((p) => Object.defineProperty(HTMLElement.prototype, p, { configurable: true, value: 800 }));
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  sizes.forEach((p, i) => originals[i] && Object.defineProperty(HTMLElement.prototype, p, originals[i]!));
});

const grid = (rows: Record<string, any>[], cols = columns) =>
  render(
    <WorkspaceProvider>
      <VirtualDataGrid
        tab={{ id: 't', title: 'files', type: 'table', environment: 'dev', isDirty: false, data: { tableName: 'files', dialect: 'mysql' } }}
        initialRows={rows}
        initialColumns={cols}
      />
    </WorkspaceProvider>
  );

const cell = (row: number, col: string) => screen.getByTestId(`data-cell-${row}-${col}`);
const editor = () => screen.queryByTestId('cell-editor-input');

function contextMenu(columnName: string, row: Record<string, any>, cols = columns) {
  cleanup();
  render(
    <GridContextMenu
      position={{ x: 0, y: 0, rowIndex: 0, columnName, cellValue: row[columnName], row }}
      onClose={() => {}}
      tableName="files"
      dialect="mysql"
      columns={cols}
    />
  );
}

const copied = (menuId: string, row: Record<string, any>, columnName = 'payload') => {
  contextMenu(columnName, row);
  fireEvent.click(screen.getByTestId(menuId));
  return writeText.mock.calls.at(-1)![0];
};

describe('binary cells are read-only', () => {
  it('does not open the editor or stage anything on double-click', () => {
    grid([{ id: 1, payload: bytes(), note: 'a' }]);
    fireEvent.doubleClick(cell(0, 'payload'));
    expect(editor()).not.toBeInTheDocument();
    expect(screen.queryByTestId('sql-preview-footer')).not.toBeInTheDocument();
    expect(cell(0, 'payload')).toHaveAttribute('title', BINARY_TITLE);
    // other columns still edit
    fireEvent.doubleClick(cell(0, 'note'));
    expect(editor()).toBeInTheDocument();
  });

  it('names a binary key in hex when Apply fails, and sends the bytes themselves', async () => {
    const applyTableChanges = vi.fn(async () => ({ success: false, failedIndex: 0, error: 'boom', appliedCount: 0 }));
    const api = (window as any).unwalldbApi;
    (window as any).unwalldbApi = { ...api, table: { ...api.table, applyTableChanges } };
    grid([{ id: bytes(), payload: null, note: 'a' }]);
    fireEvent.doubleClick(cell(0, 'note'));
    fireEvent.change(editor()!, { target: { value: 'b' } });
    fireEvent.keyDown(editor()!, { key: 'Enter' });
    await act(async () => {
      fireEvent.click(screen.getByTestId('sql-preview-apply-btn'));
    });
    expect(screen.getByTestId('sql-preview-apply-error')).toHaveTextContent('Row id = 01ab: boom');
    expect((applyTableChanges.mock.calls[0] as any)[0].operations[0].primaryKeyValues.id).toEqual(bytes());
  });

  it('keeps a NULL cell of a binary column type, and bytes of an unknown type, read-only', () => {
    const types = ['BLOB', 'tinyblob', 'MEDIUMBLOB', 'longblob', 'binary(16)', 'varbinary(8)', 'bytea'];
    const cols: TableColumnMeta[] = [...types, 'TEXT'].map((type, i) => ({
      name: `c${i}`,
      type,
      nullable: true,
      isPrimaryKey: false,
    }));
    grid([Object.fromEntries(cols.map((c, i) => [c.name, i === types.length ? bytes() : null]))], cols);
    for (const c of cols) {
      fireEvent.doubleClick(cell(0, c.name));
      expect(editor(), c.type).not.toBeInTheDocument();
    }
  });

  it('starts a new row in a column that can be typed into', () => {
    grid([], [columns[0], columns[1], columns[2]]);
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    expect(cell(0, 'note').querySelector('input')).not.toBeNull();
    expect(cell(0, 'payload').querySelector('input')).toBeNull();
  });

  it('disables the menu items that would write text over bytes, but not Set to NULL', () => {
    for (const value of [bytes(), null]) {
      contextMenu('payload', { id: 1, payload: value, note: 'a' });
      expect(screen.getByTestId('menu-set-empty')).toBeDisabled();
      expect(screen.getByTestId('menu-generate-uuid')).toBeDisabled();
      expect(screen.getByTestId('menu-set-null')).toBeEnabled();
    }
    contextMenu('note', { id: 1, payload: bytes(), note: 'a' });
    expect(screen.getByTestId('menu-set-empty')).toBeEnabled();
  });
});

describe('binary text is hex everywhere', () => {
  const row = { id: 1, payload: bytes(), note: 'a' };

  it('Row Details shows and copies hex', () => {
    render(<InspectorDrawer isOpen onClose={() => {}} selectedCell={{ rowIndex: 0, column: columns[1], value: bytes() }} />);
    expect(screen.getByTestId('inspector-text-content')).toHaveValue('01ab');
  });

  it('Row Details does not read digit-only hex as a number', () => {
    const value = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x90, 0x12, 0x34, 0x56, 0x78, 0x90]);
    render(<InspectorDrawer isOpen onClose={() => {}} selectedCell={{ rowIndex: 0, column: columns[1], value }} />);
    fireEvent.click(screen.getByText('JSON'));
    expect(screen.getByTestId('inspector-json-content').textContent).toBe('12345678901234567890');
  });

  it('Find matches the hex text', () => {
    const onHighlight = vi.fn();
    render(<FindBar isOpen onClose={() => {}} rows={[row]} columns={columns} onScrollToRow={() => {}} onHighlightMatch={onHighlight} />);
    fireEvent.change(screen.getByTestId('find-input'), { target: { value: '01AB' } });
    expect(onHighlight).toHaveBeenLastCalledWith(
      expect.objectContaining({ columnName: 'payload', value: '01ab' }),
      '01AB',
      false
    );
  });

  it('Copy Cell / TSV / CSV copy hex', () => {
    expect(copied('menu-copy-cell', row)).toBe('01ab');
    expect(copied('menu-copy-tsv', row)).toBe('1\t01ab\ta');
    expect(copied('menu-copy-csv', row)).toBe('1,01ab,a');
  });

  it('SQL editor results show and copy hex', async () => {
    const response = {
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [{ statementIndex: 0, sql: 'select', columns: [{ name: 'payload' }], rows: [{ payload: bytes() }], executionTimeMs: 1 }],
    };
    render(<QueryResultPane response={response} />);
    expect(screen.getByTestId('result-cell-0-0')).toHaveTextContent('01ab');
    fireEvent.click(screen.getByTestId('result-cell-0-0'));
    for (const [button, text] of [
      ['copy-cell-btn', '01ab'],
      ['copy-table-tsv-btn', 'payload\n01ab'],
      ['copy-table-csv-btn', 'payload\n01ab'],
      ['copy-row-btn', '{\n  "payload": "01ab"\n}'],
    ]) {
      await act(async () => {
        fireEvent.click(screen.getByTestId(button));
      });
      expect(String(writeText.mock.calls.at(-1)![0]).replace(/\r/g, ''), button).toBe(text);
    }
  });
});

describe('binary values in spreadsheet export', () => {
  it('hands the writer hex, truncated as hex rather than as JSON', async () => {
    const exportResult = vi.fn(async () => ({ success: true, rowCount: 1, filePath: 'f' }));
    const api = (window as any).unwalldbApi;
    (window as any).unwalldbApi = { ...api, export: { ...api.export, exportResult } };
    const response = {
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [
        {
          statementIndex: 0,
          sql: 'select',
          columns: [{ name: 'small' }, { name: 'big' }],
          rows: [{ small: new Uint8Array(6000).fill(171), big: new Uint8Array(20000).fill(171) }],
          executionTimeMs: 1,
        },
      ],
    };
    render(<QueryResultPane response={response} />);
    fireEvent.change(screen.getByTestId('export-format-select'), { target: { value: 'xlsx' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('export-btn'));
    });
    const [{ rows }] = exportResult.mock.calls[0] as any;
    expect(rows[0].small).toBe('ab'.repeat(6000));
    expect(rows[0].big).toBe('ab'.repeat(20000).slice(0, 32767));
  });
});

describe('binary SQL literals', () => {
  const update: StagedRowState = {
    rowKey: 'k',
    rowIndex: 0,
    primaryKeyValues: { id: bytes() },
    originalRow: { id: bytes(), note: 'a' },
    stagedCells: { note: { columnName: 'note', originalValue: 'a', currentValue: 'b', isDirty: true, updatedAt: 0 } },
    status: 'modified',
    stagedAt: 0,
  };

  it('writes a binary primary key as a literal in WHERE, per dialect', () => {
    expect(generateStagedSql('files', 'mysql', [update])).toBe("UPDATE `files` SET `note` = 'b' WHERE `id` = X'01ab';");
    expect(generateStagedSql('files', 'sqlite', [update])).toBe(`UPDATE "files" SET "note" = 'b' WHERE "id" = X'01ab';`);
    expect(generateStagedSql('files', 'postgres', [update])).toBe(
      `UPDATE "files" SET "note" = 'b' WHERE "id" = '\\x01ab'::bytea;`
    );
  });

  it('writes binary literals in Copy as INSERT', () => {
    expect(copied('menu-copy-insert', { id: 1, payload: bytes(), note: 'a' })).toBe(
      "INSERT INTO `files` (`id`, `payload`, `note`) VALUES (1, X'01ab', 'a');"
    );
  });
});
