import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// Two open connections of different database types
vi.mock('../../src/renderer/contexts/ConnectionContext', () => ({
  useConnection: () => ({
    profiles: [
      { id: 'p-my', name: 'My', dialect: 'mysql' },
      { id: 'p-pg', name: 'Pg', dialect: 'postgres' },
      { id: 'p-live', name: 'Live shop', dialect: 'mysql', environment: 'prod' },
    ],
    activeSessions: new Map([
      ['s-my', { sessionId: 's-my', profileId: 'p-my' }],
      ['s-pg', { sessionId: 's-pg', profileId: 'p-pg' }],
      ['s-live', { sessionId: 's-live', profileId: 'p-live' }],
    ]),
  }),
}));

import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

describe('Structure Sync between different database types', () => {
  it('is blocked with an explanation instead of generating ALTERs', () => {
    render(
      <SyncAndModelingModal isOpen={true} sessionId="s-my" database="app" dialect="mysql" initialTab="structure" onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('struct-cross-dialect-warning')).not.toBeInTheDocument();
    expect(screen.getByTestId('btn-compare-structure')).not.toBeDisabled();

    fireEvent.change(screen.getByLabelText('Target Connection'), { target: { value: 's-pg' } });

    expect(screen.getByTestId('struct-cross-dialect-warning')).toHaveTextContent('same database type');
    expect(screen.getByTestId('btn-compare-structure')).toBeDisabled();
    expect(screen.getByTestId('btn-exec-structure-sync')).toBeDisabled();
  });

  it('names the target connection and environment before executing', async () => {
    (window as any).unwalldbApi = {
      ...window.unwalldbApi,
      phase6: {
        compareStructure: vi.fn(async () => ({ success: true, items: [], totalDdlStatements: ['ALTER TABLE `a` ADD COLUMN `b` INT;'], executionTimeMs: 1 })),
        executeStructureSync: vi.fn(),
      },
    };
    render(
      <SyncAndModelingModal isOpen={true} sessionId="s-my" database="app" dialect="mysql" initialTab="structure" onClose={vi.fn()} />
    );
    fireEvent.change(screen.getByLabelText('Target Connection'), { target: { value: 's-live' } });
    await act(async () => void fireEvent.click(screen.getByTestId('btn-compare-structure')));
    fireEvent.click(screen.getByTestId('btn-exec-structure-sync'));
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('Live shop (prod)');
  });
});
