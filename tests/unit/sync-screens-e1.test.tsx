/** E1: the four screens of the Sync/Model window keep their own busy and message state */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

const click = async (testId: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
};

const never = () => new Promise<any>(() => {});
const compared = { success: true, items: [], totalDdlStatements: ['ALTER TABLE `a` ADD COLUMN `b` TEXT;'], executionTimeMs: 1 };
const dataDiff = {
  success: true, tableName: 'users', primaryKeys: ['id'], insertCount: 1, updateCount: 0, deleteCount: 0,
  identicalCount: 0, rowDiffs: [], syncSqlStatements: ['INSERT INTO users VALUES (1)'], executionTimeMs: 1,
};

describe('Sync window screens', () => {
  const open = (phase6: object) => {
    const listeners: ((ev: any) => void)[] = [];
    (window as any).unwalldbApi = {
      ...window.unwalldbApi,
      phase6,
      onJobProgress: (cb: (ev: any) => void) => (listeners.push(cb), () => {}),
    };
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'users', kind: 'table' }] as any);
    render(<SyncAndModelingModal isOpen sessionId="s1" database="shop" dialect="mysql" initialTab="structure" onClose={vi.fn()} />);
    return (jobId: string, percent: number) =>
      act(() => listeners.forEach((cb) => cb({ jobId, kind: 'sync', percent, processed: percent })));
  };

  it('lets another screen compare while one is comparing, and keeps the window open', async () => {
    const emit = open({ compareStructure: vi.fn(never), compareData: vi.fn(never) });
    await click('btn-compare-structure');
    await click('tab-data-sync');
    expect(screen.queryByTestId('sync-compare-progress')).toBeNull();
    expect(screen.getByTestId('btn-compare-data')).not.toBeDisabled();
    await click('btn-compare-data');

    // each takes only its own progress
    await emit('sync-structure', 70);
    await emit('sync-data', 20);
    expect(screen.getByTestId('sync-compare-progress')).toHaveTextContent('20%');
    await click('tab-structure-sync');
    expect(screen.getByTestId('sync-compare-progress')).toHaveTextContent('70%');
    expect(screen.getByTestId('p6-sync-close-btn')).toBeDisabled();
  });

  it('keeps a message on the screen it came from', async () => {
    open({ compareStructure: vi.fn(async () => compared) });
    await click('btn-compare-structure');
    expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('Compared');
    await click('tab-data-sync');
    expect(screen.queryByTestId('p6-sync-status-banner')).toBeNull();
    await click('tab-structure-sync');
    expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('Compared');
  });

  it('lets only one screen execute at a time', async () => {
    let finish!: (value: any) => void;
    const executeDataSync = vi.fn();
    open({
      compareStructure: vi.fn(async () => compared),
      compareData: vi.fn(async () => dataDiff),
      executeStructureSync: vi.fn(() => new Promise((resolve) => (finish = resolve))),
      executeDataSync,
    });
    await click('btn-compare-structure');
    await click('tab-data-sync');
    await click('btn-compare-data');
    await click('tab-structure-sync');
    await click('btn-exec-structure-sync');
    await click('confirm-dialog-ok');

    await click('tab-data-sync');
    const apply = screen.getByTestId('btn-exec-data-sync');
    expect(apply).toBeDisabled();
    expect(apply).toHaveAttribute('title', 'Structure Sync is executing');
    expect(screen.getByTestId('btn-compare-data')).not.toBeDisabled();

    await act(async () => finish({ success: true, executedStatements: 1, errors: [], executionTimeMs: 1 }));
    expect(apply).not.toBeDisabled();
    expect(apply).not.toHaveAttribute('title');
  });
  it('offers Data Sync the databases of its own connection, whatever Structure Sync picks', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockImplementation(async (sid: string) =>
      sid === 's1' ? ['shop', 'shop_copy'] : ['elsewhere']
    );
    open({});
    await act(async () => {});
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Source Connection'), { target: { value: 's2' } });
      fireEvent.change(screen.getByLabelText('Target Connection'), { target: { value: 's2' } });
    });
    await click('tab-data-sync');
    for (const testId of ['select-data-source-db', 'select-data-target-db']) {
      const offered = [...(screen.getByTestId(testId) as HTMLSelectElement).options].map((o) => o.value);
      expect(offered).toEqual(['shop', 'shop_copy']);
    }
  });
});
