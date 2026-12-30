import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const ctx = {
  profiles: [
    { id: 'p-src', name: 'Src', dialect: 'postgres', database: 'src_db' },
    { id: 'p-pg', name: 'Pg', dialect: 'postgres' },
    { id: 'p-my', name: 'My', dialect: 'mysql' },
  ],
  activeSessions: new Map([
    ['s-src', { sessionId: 's-src', profileId: 'p-src' }],
    ['s-pg', { sessionId: 's-pg', profileId: 'p-pg' }],
    ['s-my', { sessionId: 's-my', profileId: 'p-my' }],
  ]),
  listDatabases: async () => ['src_db'],
};
vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({ useConnection: () => ctx }));

import { DataTransferWizard } from '../../src/renderer/components/dump-transfer/DataTransferWizard';

const BOX = 'transfer-all-or-nothing-checkbox';
const WARNING = 'transfer-lock-warning';

describe('Transfer wizard: all or nothing', () => {
  const openOn = async (session: string) => {
    window.unwalldbApi.table.listObjects = vi.fn(async () => [{ name: 'users', kind: 'table' }]) as any;
    render(
      <DataTransferWizard isOpen={true} sourceSessionId="s-src" sourceDatabase="src_db" availableTables={['users']} onClose={vi.fn()} />
    );
    await act(async () => {
      fireEvent.change(screen.getByTestId('transfer-target-session-select'), { target: { value: session } });
    });
  };
  const start = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-start-btn'));
    });
    return vi.mocked(window.unwalldbApi.dumpTransfer.transferData).mock.calls.at(-1)![0];
  };

  it('is ticked when PostgreSQL tables will be dropped, warns, and is sent', async () => {
    await openOn('s-pg');
    expect(screen.getByTestId(BOX)).not.toBeChecked();
    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-existing-replace-btn'));
    });
    expect(screen.getByTestId(BOX)).toBeChecked();
    expect(screen.getByTestId(WARNING)).toHaveTextContent('stay locked until the transfer finishes');
    expect(screen.getByLabelText('Wrap in Transaction')).toBeDisabled();
    expect(await start()).toMatchObject({ dropTargetTable: true, allOrNothing: true });
  });

  it('stays unticked once the user unticks it', async () => {
    await openOn('s-pg');
    await act(async () => {
      fireEvent.click(screen.getByTestId('transfer-existing-replace-btn'));
    });
    fireEvent.click(screen.getByTestId(BOX));
    expect(screen.queryByTestId(WARNING)).toBeNull();
    expect(await start()).toMatchObject({ dropTargetTable: true, allOrNothing: false });
  });

  it('is not offered for MySQL or a file', async () => {
    await openOn('s-my');
    expect(screen.queryByTestId(BOX)).toBeNull();
    fireEvent.change(screen.getByTestId('transfer-target-type-select'), { target: { value: 'file' } });
    expect(screen.queryByTestId(BOX)).toBeNull();
    expect(screen.queryByTestId(WARNING)).toBeNull();
  });
});
