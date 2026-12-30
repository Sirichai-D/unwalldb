import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { BackupCleanupDialog } from '../../src/renderer/components/dialogs/BackupCleanupDialog';

const api = () => window.unwalldbApi;
const dropped = () => vi.mocked(api().query.execute).mock.calls.map((c) => c[0]);

async function open(dialect: 'mysql' | 'postgres' = 'mysql', onDropped = vi.fn()) {
  const onClose = vi.fn();
  render(
    <BackupCleanupDialog
      sessionId="s1"
      database="shop"
      profile={{ name: 'Local', dialect, environment: 'dev' }}
      onClose={onClose}
      onDropped={onDropped}
    />
  );
  await act(async () => {});
  return { onClose, onDropped };
}

describe('BackupCleanupDialog', () => {
  beforeEach(() => {
    vi.mocked(api().table!.listObjects!).mockResolvedValue([
      { name: 'orders', kind: 'table', estimatedRows: 10 },
      { name: 'orders_bak_20261228_121945', kind: 'table', estimatedRows: 2 },
      { name: 'users_bak_20261201_080000_2', kind: 'table' },
      { name: 'my_bak_notes', kind: 'table' },
      { name: 'orders_bak_20261228_121945_v', kind: 'view' },
    ]);
  });

  it('lists only backup tables, oldest first, with their date and rows', async () => {
    await open();
    const rows = screen.getAllByTestId('backup-cleanup-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('users_bak_20261201_080000_2'),
      expect.stringContaining('orders_bak_20261228_121945'),
    ]);
    expect(rows[0]).toHaveTextContent('2026-12-01 08:00:00');
    expect(rows[1]).toHaveTextContent('2');
    expect(screen.getByTestId('backup-cleanup-drop')).toBeDisabled();
  });

  it('asks before dropping, then drops the selected tables quoted, and reports', async () => {
    const { onDropped } = await open();
    fireEvent.click(screen.getAllByRole('checkbox', { name: /orders_bak/ })[0]);
    fireEvent.click(screen.getByTestId('backup-cleanup-drop'));
    expect(dropped()).toHaveLength(0);
    expect(screen.getByTestId('backup-cleanup-confirm')).toHaveTextContent('1 table');
    // as a real click does
    screen.getByTestId('backup-cleanup-confirm-btn').focus();
    await act(async () => fireEvent.click(screen.getByTestId('backup-cleanup-confirm-btn')));
    expect(dropped()).toEqual([
      expect.objectContaining({ sessionId: 's1', database: 'shop', sql: 'DROP TABLE `orders_bak_20261228_121945`;', confirmedDangerous: true }),
    ]);
    expect(onDropped).toHaveBeenCalled();
    // the confirm button is gone: focus stays in the dialog, so Escape still closes it
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('keeps the PostgreSQL schema and stops at the first failure', async () => {
    vi.mocked(api().table!.listObjects!).mockResolvedValue([
      { name: 'gis.parcels_bak_20261228_122015', kind: 'table', schema: 'gis' },
      { name: 'a_bak_20261228_122015', kind: 'table', schema: 'public' },
    ]);
    vi.mocked(api().query.execute).mockResolvedValueOnce({ queryId: 'q', success: false, totalExecutionTimeMs: 0, results: [], error: 'permission denied' });
    await open('postgres');
    fireEvent.click(screen.getByTestId('backup-cleanup-all'));
    fireEvent.click(screen.getByTestId('backup-cleanup-drop'));
    await act(async () => fireEvent.click(screen.getByTestId('backup-cleanup-confirm-btn')));
    expect(dropped()).toHaveLength(1);
    expect(dropped()[0].sql).toMatch(/^DROP TABLE "(gis"\."parcels|public"\."a)_bak_20261228_122015";$/);
    expect(screen.getByRole('alert')).toHaveTextContent('permission denied');
  });

  it('says when there are no backups', async () => {
    vi.mocked(api().table!.listObjects!).mockResolvedValue([{ name: 'orders', kind: 'table' }]);
    await open();
    expect(screen.getByText(/No backup tables/)).toBeInTheDocument();
  });
});
