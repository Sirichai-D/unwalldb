import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ImportWizardModal, ExportWizardModal } from '../../src/renderer/components/wizards';

describe('D7: the wizards can cancel a running job', () => {
  let finish: (result: unknown) => void;
  let controlJob: ReturnType<typeof vi.fn>;
  const running = () => new Promise((resolve) => (finish = resolve));

  beforeEach(() => {
    controlJob = vi.fn(async () => ({ applied: true }));
    const api = (window as any).unwalldbApi;
    (window as any).unwalldbApi = {
      ...api,
      dumpTransfer: { ...api.dumpTransfer, controlJob },
      wizards: {
        importData: vi.fn(running),
        exportData: vi.fn(running),
        previewImport: vi.fn(async () => ({
          success: true,
          sourceFields: ['id'],
          inferredColumns: [{ name: 'id', type: 'INTEGER' }],
          sampleRows: [{ id: 1 }],
          totalRowsDetected: 1,
        })),
      },
    };
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'users', kind: 'table' }] as any);
    vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockResolvedValue({
      columns: [{ name: 'id', type: 'int', primaryKey: true }],
    } as any);
  });

  const click = async (testId: string) => {
    await act(async () => {
      fireEvent.click(screen.getByTestId(testId));
    });
  };

  it('import: Cancel stops the job, then says how far it got', async () => {
    await act(async () => {
      render(<ImportWizardModal isOpen={true} sessionId="s1" database="shop" dialect="mysql" onClose={vi.fn()} />);
    });
    fireEvent.change(screen.getByTestId('imp-wiz-filepath-input'), { target: { value: 'D:\\users.csv' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('imp-wiz-filepath-input'), { key: 'Enter' });
    });
    await act(async () => {
      fireEvent.change(screen.getByTestId('imp-wiz-target-table-select'), { target: { value: 'users' } });
    });
    expect(screen.queryByTestId('imp-wiz-cancel-btn')).toBeNull();
    await click('imp-wiz-start-btn');
    await click('imp-wiz-cancel-btn');
    expect(controlJob).toHaveBeenCalledWith('import', 'cancel');
    expect(screen.getByTestId('imp-wiz-cancel-btn')).toBeDisabled();
    expect(screen.getByTestId('imp-wiz-cancel-btn')).toHaveTextContent('Cancelling…');

    await act(async () => {
      finish({ success: false, cancelled: true, processed: 40, added: 0, updated: 0, deleted: 0, errors: 0, elapsedMs: 9,
        errorMessages: ['Replace all rows was rolled back: the table keeps its original rows.'] });
    });
    expect(screen.queryByTestId('imp-wiz-cancel-btn')).toBeNull();
    expect(screen.getByText(/Import cancelled after 40 row\(s\).*was rolled back/)).toBeVisible();
  });

  it('export: Cancel stops the job, then says what was written', async () => {
    render(<ExportWizardModal isOpen={true} sessionId="s1" onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId('exp-wiz-tables-input'), { target: { value: 'users' } });
    expect(screen.queryByTestId('exp-wiz-cancel-btn')).toBeNull();
    await click('exp-wiz-start-btn');
    await click('exp-wiz-cancel-btn');
    expect(controlJob).toHaveBeenCalledWith('export', 'cancel');
    expect(screen.getByTestId('exp-wiz-cancel-btn')).toBeDisabled();

    await act(async () => {
      finish({ success: false, cancelled: true, filesCreated: ['a.csv'], tablesExported: 1, totalRowsExported: 7, errors: [], elapsedMs: 9 });
    });
    expect(screen.getByTestId('exp-wiz-result-banner')).toHaveTextContent('Export cancelled: 1 table(s), 7 row(s)');
  });
});
