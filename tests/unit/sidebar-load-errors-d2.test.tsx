// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { ConnectionSidebar, type LoadedTableRef } from '../../src/renderer/components/shell/ConnectionSidebar';

describe('D2: sidebar table lists', () => {
  const found = vi.fn<(tables: LoadedTableRef[]) => void>();
  const names = () => (found.mock.lastCall?.[0] ?? []).map((t) => `${t.database}.${t.tableName}`).sort();
  let lists: Record<string, string[] | Error>;

  beforeEach(() => {
    vi.clearAllMocks();
    lists = { one: ['alpha'], two: ['beta'] };
    const api = window.unwalldbApi as any;
    api.connection.listProfiles = vi.fn(async () => [{ id: 'p', name: 'P', dialect: 'mysql', host: 'h' }]);
    api.connection.connect = vi.fn(async () => ({ sessionId: 's', serverInfo: { version: '8', dialect: 'mysql' } }));
    api.connection.listDatabases = vi.fn(async () => ['one', 'two']);
    api.table.listObjects = vi.fn(async (_session: string, database: string) => {
      const list = lists[database];
      if (list instanceof Error) throw list;
      return list.map((name) => ({ name, kind: 'table' }));
    });
    api.query.execute = vi.fn(async () => ({ success: false, results: [] }));
  });

  const connect = async () => {
    render(
      <ConnectionProvider>
        <WorkspaceProvider>
          <ConnectionSidebar {...({} as React.ComponentProps<typeof ConnectionSidebar>)} onTablesDiscovered={(tables) => found(tables)} />
        </WorkspaceProvider>
      </ConnectionProvider>
    );
    fireEvent.doubleClick(await screen.findByTestId('sidebar-conn-p'));
    await screen.findByTestId('sidebar-db-p-one');
  };
  const open = (db: string) => fireEvent.doubleClick(screen.getByTestId(`sidebar-db-p-${db}`));
  const errorRow = () => screen.queryByTestId('sidebar-load-error-p-one');

  it('shows a failed load with Retry instead of an empty database', async () => {
    lists.one = new Error('server went away');
    await connect();
    open('one');

    expect((await screen.findByTestId('sidebar-load-error-p-one')).textContent).toContain('server went away');
    expect(screen.queryByTestId('sidebar-folder-one-tables')).toBeNull();

    lists.one = ['alpha'];
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(errorRow()).toBeNull());
    expect(screen.getByTestId('sidebar-folder-one-tables')).toBeInTheDocument();
    await waitFor(() => expect(names()).toEqual(['one.alpha']));
  });

  it('gives the tables of every loaded database, and drops them on disconnect', async () => {
    await connect();
    open('one');
    await waitFor(() => expect(names()).toEqual(['one.alpha']));
    open('two');
    await waitFor(() => expect(names()).toEqual(['one.alpha', 'two.beta']));

    fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p'));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(names()).toEqual([]));
  });

  it('keeps the last list when a refresh fails, and clears the tables of an emptied database', async () => {
    await connect();
    open('one');
    open('two');
    await waitFor(() => expect(names()).toEqual(['one.alpha', 'two.beta']));

    lists.one = [];
    lists.two = new Error('lost');
    fireEvent.click(screen.getByTitle(/refresh/i));
    await screen.findByTestId('sidebar-load-error-p-two');
    expect(screen.getByTestId('sidebar-folder-two-tables')).toBeInTheDocument();
    await waitFor(() => expect(names()).toEqual(['two.beta']));
  });
});
