/** The database menu opens Clean up Backups; dropping reloads that database's objects in the sidebar */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Local', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1', serverInfo: { dialect: 'sqlite' } } as any);
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['main']);
  vi.spyOn(window.unwalldbApi.table!, 'listObjects').mockResolvedValue([
    { name: 'alpha', kind: 'table' },
    { name: 'alpha_bak_20261228_121945', kind: 'table' },
  ] as any);
});
afterEach(() => vi.restoreAllMocks());

describe('Sidebar: Clean up Backups', () => {
  it('opens from the database menu and refreshes the sidebar after a drop', async () => {
    await act(async () => {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>
      );
    });
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    await act(async () => void fireEvent.contextMenu(await screen.findByTestId('sidebar-db-p1-main')));
    await click('ctx-db-cleanup-backups');
    expect(await screen.findByTestId('backup-cleanup-row')).toHaveTextContent('alpha_bak_20261228_121945');

    const execute = vi.spyOn(window.unwalldbApi.query, 'execute');
    const listed = vi.mocked(window.unwalldbApi.table!.listObjects!).mock.calls.length;
    await click('backup-cleanup-all');
    await click('backup-cleanup-drop');
    await click('backup-cleanup-confirm-btn');
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', database: 'main', sql: 'DROP TABLE "alpha_bak_20261228_121945";' }));
    // the dialog reloads its list, and the sidebar its objects
    expect(vi.mocked(window.unwalldbApi.table!.listObjects!).mock.calls.length).toBeGreaterThanOrEqual(listed + 2);
  });
});
