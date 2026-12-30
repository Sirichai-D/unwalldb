import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ImportWizardModal } from '../../src/renderer/components/wizards';

describe('Import wizard: picking a file does the first steps', () => {
  let previewImport: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    previewImport = vi.fn(async () => ({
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
    }));
    (window as any).unwalldbApi = {
      ...(window as any).unwalldbApi,
      wizards: { previewImport, importData: vi.fn() },
      dialog: { ...(window as any).unwalldbApi?.dialog, pickOpenFile: vi.fn(async () => ({ canceled: false, filePath: 'D:\\data\\Sales Report 2026.csv' })) },
    };
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'customers', kind: 'table' }] as any);
  });

  const open = async () => {
    await act(async () => {
      render(<ImportWizardModal isOpen={true} sessionId="s1" database="shop" dialect="postgres" onClose={vi.fn()} />);
    });
  };

  it('previews the picked file at once and shows sample rows, without choosing a table', async () => {
    await open();
    await act(async () => {
      fireEvent.click(screen.getByTestId('imp-wiz-browse-btn'));
    });
    expect(previewImport).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'D:\\data\\Sales Report 2026.csv', format: 'csv' }));
    const sample = screen.getByTestId('imp-wiz-sample-rows');
    expect(sample).toHaveTextContent('Somchai');
    expect(sample).toHaveTextContent('NULL');
    // the file name never picks or invents a table
    expect(screen.getByTestId('imp-wiz-target-table-select')).toHaveValue('');
  });

  it('a typed path is previewed on Enter, without choosing a table', async () => {
    await open();
    fireEvent.change(screen.getByTestId('imp-wiz-filepath-input'), { target: { value: 'D:\\data\\customers.csv' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('imp-wiz-filepath-input'), { key: 'Enter' });
    });
    expect(previewImport).toHaveBeenCalledTimes(1);
    // even when the file is named like a table
    expect(screen.getByTestId('imp-wiz-target-table-select')).toHaveValue('');
  });

  it('shows the error and keeps the path when the preview fails', async () => {
    previewImport.mockResolvedValueOnce({ success: false, error: 'File not found', sourceFields: [], inferredColumns: [], sampleRows: [], totalRowsDetected: 0 });
    await open();
    fireEvent.change(screen.getByTestId('imp-wiz-filepath-input'), { target: { value: 'D:\\nope.csv' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('imp-wiz-filepath-input'), { key: 'Enter' });
    });
    expect(screen.getByText('File not found')).toBeVisible();
    expect(screen.getByTestId('imp-wiz-filepath-input')).toBeVisible();
  });

  it('previews the chosen sheet at once, and forgets it when the path changes', async () => {
    previewImport.mockImplementation(async (o: { sheetName?: string }) => ({
      success: true,
      sheets: ['First', 'Update'],
      sheet: o.sheetName ?? 'First',
      sourceFields: ['id'],
      inferredColumns: [{ name: 'id', type: 'INTEGER' }],
      sampleRows: [{ id: 1 }],
      totalRowsDetected: 1,
    }));
    (window.unwalldbApi.dialog as any).pickOpenFile = vi.fn(async () => ({ canceled: false, filePath: 'D:\\data\\book.xls' }));
    await open();
    await act(async () => {
      fireEvent.click(screen.getByTestId('imp-wiz-browse-btn'));
    });
    const select = () => screen.getByTestId('imp-wiz-sheet-select');
    expect(select()).toHaveValue('First');

    await act(async () => {
      fireEvent.change(select(), { target: { value: 'Update' } });
    });
    expect(previewImport).toHaveBeenLastCalledWith(expect.objectContaining({ sheetName: 'Update', format: 'xls' }));
    expect(select()).toHaveValue('Update');
    expect(screen.queryByText(/File settings changed/)).toBeNull();

    fireEvent.change(screen.getByTestId('imp-wiz-filepath-input'), { target: { value: 'D:\\data\\other.xls' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('imp-wiz-filepath-input'), { key: 'Enter' });
    });
    expect(previewImport.mock.lastCall![0].sheetName).toBeUndefined();
  });
});
