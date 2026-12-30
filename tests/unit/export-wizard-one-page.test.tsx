import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { ExportWizardModal } from '../../src/renderer/components/wizards';

describe('Export wizard on one page', () => {
  let exportData: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    exportData = vi.fn(async (opts: any) => ({
      success: true,
      filesCreated: ['x'],
      totalRowsExported: 1,
      tablesExported: opts.tables.length,
      errors: [],
      elapsedMs: 1,
    }));
    (window as any).unwalldbApi = { ...(window as any).unwalldbApi, wizards: { exportData } };
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue(
      ['customers', 'orders'].map((name) => ({ name, kind: 'table' }) as any)
    );
  });

  const open = async (props: Record<string, any> = {}) => {
    await act(async () => {
      render(<ExportWizardModal isOpen={true} sessionId="s1" database="shop" dialect="postgres" onClose={vi.fn()} {...props} />);
    });
  };
  const withoutColumns = (tables: any[]) => tables.map(({ selectedColumns: _c, ...rest }) => rest);
  const start = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId('exp-wiz-start-btn'));
    });
    return exportData.mock.calls[0]?.[0];
  };

  it('opened without tables, selects every table and exports them into a folder in one click', async () => {
    await open();
    expect(screen.getByTestId('exp-wiz-start-btn')).toHaveTextContent('Export 2 Table(s)');
    expect(screen.getByTestId('exp-wiz-outputdir-input').closest('.wiz-field')).toBeVisible();
    expect(screen.getByTestId('exp-wiz-filepath-input').closest('.wiz-field')).not.toBeVisible();

    fireEvent.change(screen.getByTestId('exp-wiz-outputdir-input'), { target: { value: 'D:\\out' } });
    const arg = await start();
    expect(arg).toEqual(
      expect.objectContaining({
        database: 'shop',
        outputDir: 'D:\\out',
        filePath: undefined,
      })
    );
    expect(arg.tables.map((t: any) => t.tableName)).toEqual(['customers', 'orders']);
  });

  it('one table, or tables put in one file, asks for a file instead of a folder', async () => {
    await open({ initialTable: 'orders' });
    expect(screen.getByTestId('exp-wiz-filepath-input').closest('.wiz-field')).toBeVisible();
    expect(screen.getByTestId('exp-wiz-combine-checkbox').closest('label')).not.toBeVisible();

    fireEvent.click(within(screen.getByTestId('exp-wiz-tables-box')).getByText('Select All'));
    expect(screen.getByTestId('exp-wiz-filepath-input').closest('.wiz-field')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('exp-wiz-combine-checkbox'));
    fireEvent.change(screen.getByTestId('exp-wiz-filepath-input'), { target: { value: 'D:\\all.xlsx' } });
    const arg = await start();
    expect(arg).toEqual(expect.objectContaining({ combineIntoSingleFile: true, filePath: 'D:\\all.xlsx', outputDir: undefined }));
  });

  it('cannot start with no table selected', async () => {
    await open();
    fireEvent.click(within(screen.getByTestId('exp-wiz-tables-box')).getByText('Clear'));
    expect(screen.getByTestId('exp-wiz-start-btn')).toBeDisabled();
    expect(screen.getByTestId('exp-wiz-start-blocker')).toHaveTextContent('Select at least one table');
  });

  it('opened from the grid for the current page, sends those rows for that table only', async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    await open({ initialTable: 'orders', initialScope: 'current_page', initialScopeData: { rows } });
    expect(screen.getByTestId('exp-wiz-scope-note')).toHaveTextContent('Only the 2 row(s) on the current page of orders');
    fireEvent.click(within(screen.getByTestId('exp-wiz-tables-box')).getByText('Select All'));
    fireEvent.change(screen.getByTestId('exp-wiz-outputdir-input'), { target: { value: 'D:\\out' } });
    const arg = await start();
    expect(withoutColumns(arg.tables)).toEqual([{ tableName: 'customers' }, { tableName: 'orders', rows }]);
  });

  it('opened from the grid for filtered rows, sends the filter and sort instead of rows', async () => {
    const filters = [{ column: 'status', operator: '=', value: 'paid' }];
    const orderBy = [{ column: 'id', direction: 'DESC' }];
    await open({ initialTable: 'orders', initialScope: 'filtered', initialScopeData: { filters, orderBy } });
    expect(screen.getByTestId('exp-wiz-scope-note')).toHaveTextContent('match the grid filter');
    const arg = await start();
    expect(withoutColumns(arg.tables)).toEqual([{ tableName: 'orders', filters, orderBy }]);
  });

  it('opened for the entire table shows no scope note and sends no rows', async () => {
    await open({ initialTable: 'orders' });
    expect(screen.queryByTestId('exp-wiz-scope-note')).toBeNull();
    const arg = await start();
    expect(withoutColumns(arg.tables)).toEqual([{ tableName: 'orders' }]);
  });

  it('after the export, Back to Settings returns to the form', async () => {
    await open();
    await start();
    expect(screen.getByTestId('exp-wiz-result-banner')).toHaveTextContent('Exported 1 row(s)');
    fireEvent.click(screen.getByTestId('exp-wiz-back-btn'));
    expect(screen.getByTestId('exp-wiz-start-btn')).toBeVisible();
  });
});
