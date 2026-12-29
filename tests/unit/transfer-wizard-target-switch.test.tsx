import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// Source plus two destination servers: A has a database named like the source, B does not
const ctx = {
  profiles: [
    { id: 'p-src', name: 'Src', dialect: 'mysql', database: 'src_db' },
    { id: 'p-a', name: 'ServerA', dialect: 'mysql' },
    { id: 'p-b', name: 'ServerB', dialect: 'mysql' },
  ],
  activeSessions: new Map([
    ['s-src', { sessionId: 's-src', profileId: 'p-src' }],
    ['s-a', { sessionId: 's-a', profileId: 'p-a' }],
    ['s-b', { sessionId: 's-b', profileId: 'p-b' }],
  ]),
  listDatabases: async (sid: string) =>
    sid === 's-a' ? ['src_db', 'x'] : sid === 's-b' ? ['other', 'y'] : ['src_db'],
};
vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({ useConnection: () => ctx }));

import { DataTransferWizard } from '../../src/renderer/components/dump-transfer/DataTransferWizard';

describe('Transfer wizard destination database', () => {
  it('is guessed from the source name, and not carried over to a server that lacks it', async () => {
    render(
      <DataTransferWizard isOpen={true} sourceSessionId="s-src" sourceDatabase="src_db" availableTables={['users']} onClose={vi.fn()} />
    );
    const target = screen.getByTestId('transfer-target-session-select');

    await act(async () => {
      fireEvent.change(target, { target: { value: 's-a' } });
    });
    expect(screen.getByTestId('transfer-target-db-select')).toHaveValue('src_db');

    await act(async () => {
      fireEvent.change(target, { target: { value: 's-b' } });
    });
    expect(screen.getByTestId('transfer-target-db-select')).toHaveValue('');
    expect(screen.getByTestId('transfer-start-btn')).toBeDisabled();
    expect(screen.getByTestId('transfer-start-blocker')).toHaveTextContent('Choose a destination database');
  });
});
