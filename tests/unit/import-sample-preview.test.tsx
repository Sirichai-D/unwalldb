import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { DatabaseSync } from 'node:sqlite';
import { ImportSamplePreview, type ImportSamplePreviewProps } from '../../src/renderer/components/wizards/ImportSamplePreview';
import { TableManager } from '../../src/main/services/table/table-manager';

const column = (name: string, primaryKey = false) => ({ name, type: 'TEXT', primaryKey }) as any;

describe('import preview: the row of the table', () => {
  let query: ReturnType<typeof vi.fn>;
  const props: ImportSamplePreviewProps = {
    sessionId: 's1',
    database: 'shop',
    dialect: 'postgres',
    table: 'orders',
    targetColumns: [column('id', true), column('total')],
    sourceFor: { id: 'id', total: 'amount' },
    sourceFields: ['id', 'amount', 'memo'],
    sampleRows: [{ id: '9', amount: '1.5', memo: 'x' }],
  };

  beforeEach(() => {
    query = vi.fn(async () => ({ rows: [{ id: 8, total: null }] }));
    (window as any).unwalldbApi = { ...(window as any).unwalldbApi, table: { queryTableData: query } };
  });

  const show = async (more: Partial<ImportSamplePreviewProps> = {}) => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<ImportSamplePreview {...props} {...more} />);
    });
    return view;
  };
  const cells = () => [...screen.getByTestId('imp-wiz-sample-db-row').querySelectorAll('td')].map((c) => c.textContent);

  it('lists every column of the table and follows a changed match', async () => {
    const view = await show();
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ table: 'orders', limit: 1, skipCount: true, orderBy: [{ column: 'id', direction: 'DESC' }] })
    );
    const added = () => [...screen.getByText('Add 1').closest('tr')!.querySelectorAll('td')].map((c) => c.textContent);
    expect(cells()).toEqual(['8', 'NULL']);
    expect(added()).toEqual(['9', '1.5']);
    expect(screen.getByText('← amount')).toBeVisible();
    expect(screen.queryByText('memo')).toBeNull();

    view.rerender(<ImportSamplePreview {...props} sourceFor={{ id: 'memo' }} />);
    expect(cells()).toEqual(['8', 'NULL']);
    expect(added()).toEqual(['x', '—']);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('orders by a chosen column, skipping its NULLs', async () => {
    await show();
    await act(async () => {
      fireEvent.change(screen.getByTestId('imp-wiz-sample-order'), { target: { value: 'total' } });
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ column: 'total', direction: 'DESC' }],
        filters: [{ column: 'total', operator: 'IS NOT NULL' }],
      })
    );
  });

  it('cancels a read that is still running when the import starts', async () => {
    const cancel = vi.fn(async () => ({}));
    (window as any).unwalldbApi.query = { cancel };
    query.mockImplementation(() => new Promise(() => {}));
    const view = await show();
    const { queryId } = query.mock.calls[0][0];
    await act(async () => {
      view.rerender(<ImportSamplePreview {...props} paused />);
    });
    expect(cancel).toHaveBeenCalledWith(queryId);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('names the order it really used when SQLite has no rowid', async () => {
    query.mockRejectedValueOnce(new Error('no such column: rowid'));
    await show({ dialect: 'sqlite' });
    expect(screen.getByRole('option', { name: 'Highest id', selected: true })).toBeVisible();
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ orderBy: [{ column: 'id', direction: 'DESC' }] }));
  });

  it('says so when the table is empty or cannot be read, and keeps the file rows', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const view = await show();
    expect(screen.getByText('The table has no rows yet.')).toBeVisible();
    view.unmount();
    query.mockRejectedValueOnce(new Error('denied'));
    await show();
    expect(screen.getByText('Could not read a row from the table: denied')).toBeVisible();
    expect(screen.getByText('Add 1')).toBeVisible();
  });

  it('never shows the row of a table that is no longer chosen', async () => {
    let answer!: (value: unknown) => void;
    query.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const view = await show();
    await act(async () => {
      view.rerender(<ImportSamplePreview {...props} table="other" />);
    });
    await act(async () => answer({ rows: [{ id: 'old' }] }));
    expect(cells()).toEqual(['8', 'NULL']);
  });

  it('has no table row until a table is chosen', async () => {
    await show({ table: '' });
    expect(screen.queryByTestId('imp-wiz-sample-db-row')).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it('reads the last saved row of a real SQLite table, and fails where there is no rowid', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE t (id TEXT PRIMARY KEY); INSERT INTO t VALUES ('z'), ('a');
             CREATE TABLE w (id TEXT PRIMARY KEY) WITHOUT ROWID; INSERT INTO w VALUES ('b');`);
    const adapter = {
      query: async (sql: string, params: any[] = []) => ({ rows: db.prepare(sql).all(...params) }),
    };
    const session = { profile: { dialect: 'sqlite' }, adapter };
    const manager = new TableManager(
      { getSessionFor: () => session, getSession: () => session } as any,
      { append: () => {} } as any
    );
    const lastSaved = (table: string) =>
      manager.queryTableData({
        sessionId: 's',
        database: '',
        table,
        limit: 1,
        skipCount: true,
        orderBy: [{ column: 'rowid', direction: 'DESC' }],
      });
    expect((await lastSaved('t')).rows).toEqual([{ id: 'a' }]);
    await expect(lastSaved('w')).rejects.toThrow(/rowid/);
    db.close();
  });
});
