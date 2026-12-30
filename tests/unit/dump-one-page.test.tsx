import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { DumpSqlModal, type DumpSqlModalProps } from '../../src/renderer/components/dump-transfer/DumpSqlModal';

const renderDump = (props: Partial<DumpSqlModalProps> = {}) =>
  render(
    <DumpSqlModal
      isOpen={true}
      sessionId="sess-1"
      database="shop"
      availableTables={['users', 'orders']}
      onClose={vi.fn()}
      {...props}
    />
  );

const setFile = (value = 'C:\\dumps\\shop.sql') =>
  fireEvent.change(screen.getByTestId('dump-filepath-input'), { target: { value } });

const startButton = () => screen.getByTestId('dump-start-btn');

const start = async () => {
  await act(async () => {
    fireEvent.click(startButton());
  });
};

const sentPayload = () => vi.mocked(window.unwalldbApi.dumpTransfer.dumpSql).mock.calls[0][0];

describe('DumpSqlModal on one page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('has no steps: settings, a source summary and a counted Start button are there at once', () => {
    renderDump();
    expect(screen.queryByTestId('dump-next-btn')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('dump-source-summary')).toHaveTextContent('sess-1 / shop');
    expect(startButton()).toHaveTextContent('Dump 2 Table(s)');
    expect(startButton().style.display).toBe('');
    for (const id of ['dump-tables-box', 'dump-mode-select', 'dump-filepath-input', 'dump-browse-btn']) {
      expect(screen.getByTestId(id).closest('[data-active]')).toHaveAttribute('data-active', 'true');
    }
    const advanced = screen.getByTestId('dump-advanced');
    for (const id of ['dump-batch-size-input', 'dump-drop-checkbox', 'dump-fk-checkbox']) {
      expect(advanced).toContainElement(screen.getByTestId(id));
    }
  });

  it('sends the same payload as before with default options', async () => {
    renderDump();
    setFile();
    expect(startButton()).toHaveTextContent('Dump 2 Table(s)');
    await start();
    expect(sentPayload()).toStrictEqual({
      jobId: expect.stringMatching(/^dump_/),
      sessionId: 'sess-1',
      database: 'shop',
      tables: ['users', 'orders'],
      mode: 'structure_and_data',
      filePath: 'C:\\dumps\\shop.sql',
      includeDropTable: false,
      disableForeignKeyChecks: false,
      batchSize: 500,
    });
  });

  it('sends the same payload as before with every option changed', async () => {
    renderDump();
    setFile('  C:\\dumps\\x.sql  ');
    fireEvent.click(screen.getByLabelText('users'));
    expect(startButton()).toHaveTextContent('Dump 1 Table(s)');
    fireEvent.change(screen.getByTestId('dump-mode-select'), { target: { value: 'structure_only' } });
    fireEvent.change(screen.getByTestId('dump-batch-size-input'), { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('dump-drop-checkbox'));
    fireEvent.click(screen.getByTestId('dump-fk-checkbox'));
    await start();
    expect(sentPayload()).toStrictEqual({
      jobId: expect.stringMatching(/^dump_/),
      sessionId: 'sess-1',
      database: 'shop',
      tables: ['orders'],
      mode: 'structure_only',
      filePath: 'C:\\dumps\\x.sql',
      includeDropTable: true,
      disableForeignKeyChecks: true,
      batchSize: 50,
    });
  });

  it('says why Start is disabled: connection, then tables; a missing file does not block', () => {
    const { rerender } = renderDump({ sessionId: '' });
    const blocker = () => screen.getByTestId('dump-start-blocker');
    expect(blocker()).toHaveTextContent('No connection.');
    expect(startButton()).toBeDisabled();

    rerender(
      <DumpSqlModal isOpen={true} sessionId="sess-1" database="shop" availableTables={['users']} onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('dump-start-blocker')).toBeNull();
    expect(startButton()).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('dump-clear-btn'));
    expect(blocker()).toHaveTextContent('Select at least one table.');

    fireEvent.click(screen.getByTestId('dump-select-all-btn'));
    expect(screen.queryByTestId('dump-start-blocker')).toBeNull();
    expect(startButton()).not.toBeDisabled();
  });

  it('leaves an empty path to the Save dialog that opens on Start', async () => {
    renderDump();
    expect(screen.getByTestId('dump-filepath-input')).toHaveAttribute(
      'placeholder',
      'Choose when you start, e.g. shop_dump.sql'
    );
    expect(startButton()).not.toBeDisabled();
    await start();
    expect(sentPayload()).toHaveProperty('filePath', undefined);
  });

  it('stays blocked when no tables are discovered, so an empty list is never sent', async () => {
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([]);
    await act(async () => {
      renderDump({ availableTables: [] });
    });
    setFile();
    expect(screen.getByTestId('dump-start-blocker')).toHaveTextContent('Select at least one table.');
    expect(startButton()).toBeDisabled();
    await start();
    expect(window.unwalldbApi.dumpTransfer.dumpSql).not.toHaveBeenCalled();
  });

  it('opened for one table as structure only, both are preselected', async () => {
    renderDump({ availableTables: ['users'], initialMode: 'structure_only' });
    expect(screen.getByLabelText('users')).toBeChecked();
    expect(screen.getByTestId('dump-mode-select')).toHaveValue('structure_only');
    expect(startButton()).toHaveTextContent('Dump 1 Table(s)');
    setFile();
    await start();
    expect(sentPayload()).toEqual(expect.objectContaining({ tables: ['users'], mode: 'structure_only' }));
  });

  it('table filter is an icon that opens a box, and Escape closes the box but not the dialog', () => {
    const onClose = vi.fn();
    renderDump({ onClose });
    const box = screen.getByTestId('dump-tables-box');
    expect(screen.queryByLabelText('Filter tables', { selector: 'input' })).toBeNull();
    fireEvent.click(screen.getByTestId('dump-table-search-btn'));
    const input = screen.getByLabelText('Filter tables', { selector: 'input' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'ord' } });
    expect(box).not.toHaveTextContent('users');
    expect(box).toHaveTextContent('orders');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('Filter tables', { selector: 'input' })).toBeNull();
    expect(box).toHaveTextContent('users');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('after a failed run, Back to Settings returns with the settings kept', async () => {
    vi.mocked(window.unwalldbApi.dumpTransfer.dumpSql).mockRejectedValueOnce(new Error('disk full'));
    renderDump();
    setFile();
    fireEvent.click(screen.getByLabelText('users'));
    await start();
    expect(screen.getByTestId('dump-result-banner')).toHaveTextContent('Export failed: disk full');
    expect(startButton().style.display).toBe('none');

    fireEvent.click(screen.getByTestId('dump-back-btn'));
    expect(screen.getByTestId('dump-filepath-input').closest('[data-active]')).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('dump-filepath-input')).toHaveValue('C:\\dumps\\shop.sql');
    expect(screen.getByLabelText('users')).not.toBeChecked();
    expect(startButton().style.display).toBe('');
    expect(screen.queryByTestId('dump-back-btn')).toBeNull();
  });

  it('offers Stop while running, and Back to Settings only once the run ends', async () => {
    let finish: (value: any) => void = () => {};
    vi.mocked(window.unwalldbApi.dumpTransfer.dumpSql).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    const control = vi.fn().mockResolvedValue({ applied: true, status: 'running' });
    (window.unwalldbApi.dumpTransfer as any).controlJob = control;
    renderDump();
    setFile();
    await start();
    expect(screen.queryByTestId('dump-back-btn')).toBeNull();
    expect(startButton().style.display).toBe('none');
    await act(async () => {
      fireEvent.click(screen.getByTestId('dump-cancel-job-btn'));
    });
    expect(control).toHaveBeenCalledWith(sentPayload().jobId, 'cancel');

    await act(async () => {
      finish({ success: false, cancelled: true, tableCount: 0, rowCount: 0, elapsedMs: 1 });
    });
    expect(screen.getByTestId('dump-result-banner')).toHaveTextContent('Export cancelled.');
    expect(screen.getByTestId('dump-back-btn')).toBeInTheDocument();
  });
});
