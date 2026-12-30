/** D6: opening an existing object shows its code; saving on production asks first. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ServerObjectsModal } from '../../src/renderer/components/objects';
import { ConnectionProvider, useConnection } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { ConnectionSidebar } from '../../src/renderer/components/shell/ConnectionSidebar';

const def = { type: 'procedure', name: 'p', database: 'db', ddl: 'CREATE PROCEDURE `p`() SELECT 1' };
let save: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const api: any = window.unwalldbApi.objects;
  api.getObjectDefinitions = vi.fn(async () => ({ success: true, definitions: [def] }));
  api.saveObjectDefinition = save = vi.fn(async () => ({ success: true, sqlExecuted: 'x', executionTimeMs: 1 }));
});
afterEach(() => vi.restoreAllMocks());

const click = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));

async function openModal(environment: string, objectName: string | undefined = 'p') {
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'p1', name: 'Shop', dialect: 'mysql', environment },
  ] as any);
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
  const Connected = () => {
    const { profiles, activeSessions, connect } = useConnection();
    if (!activeSessions.has('s1')) {
      return <button data-testid="go" disabled={!profiles.length} onClick={() => void connect('p1')} />;
    }
    return (
      <ServerObjectsModal isOpen sessionId="s1" database="db" dialect="mysql" initialTab="routines" objectName={objectName} onClose={() => {}} />
    );
  };
  await act(async () => void render(<ConnectionProvider><Connected /></ConnectionProvider>));
  await click('go');
}

describe('D6 Server Objects definition editor', () => {
  it('shows the code of the object and saves the edited text', async () => {
    await openModal('development');
    const editor = screen.getByTestId<HTMLTextAreaElement>('obj-definition-input');
    expect(editor.value).toBe(def.ddl);
    await act(async () => void fireEvent.change(editor, { target: { value: 'CREATE PROCEDURE `p`() SELECT 2' } }));
    await click('obj-definition-save-btn');

    expect(save).toHaveBeenCalledWith('s1', def, 'CREATE PROCEDURE `p`() SELECT 2', false);
  });

  it('asks before saving on a production connection', async () => {
    await openModal('production');
    await click('obj-definition-save-btn');
    expect(save).not.toHaveBeenCalled();
    await click('confirm-dialog-ok');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('shows the reason, not an empty form, when the code cannot be read', async () => {
    (window.unwalldbApi.objects as any).getObjectDefinitions = vi.fn(async () => ({
      success: false,
      definitions: [],
      error: 'no privilege',
    }));
    await openModal('development');

    expect(screen.getByTestId('server-objects-modal')).toHaveTextContent('no privilege');
    expect(screen.queryByTestId('obj-routine-name-input')).toBeNull();
  });
});

describe('D6 New forms', () => {
  const change = (id: string, value: string) =>
    act(async () => void fireEvent.change(screen.getByTestId(id), { target: { value } }));

  it('"Or replace" on production asks before a routine or a trigger is applied', async () => {
    const api: any = window.unwalldbApi.objects;
    const routine = vi.spyOn(api, 'applyRoutine');
    const trigger = vi.spyOn(api, 'applyTrigger');
    await openModal('production', '');
    await change('obj-routine-name-input', 'p');
    await click('obj-routine-replace-checkbox');
    await click('obj-routine-apply-btn');
    expect(routine).not.toHaveBeenCalled();
    await click('confirm-dialog-ok');
    expect(routine).toHaveBeenCalledTimes(1);

    await click('obj-tab-triggers');
    await change('obj-trigger-name-input', 'tr');
    await change('obj-trigger-table-input', 't');
    await click('obj-trigger-replace-checkbox');
    await click('obj-trigger-apply-btn');
    expect(trigger).not.toHaveBeenCalled();
    await click('confirm-dialog-ok');
    expect(trigger).toHaveBeenCalledWith('s1', expect.objectContaining({ name: 'tr', orReplace: true }));
  });
});

describe('D6 sidebar', () => {
  it('lists each trigger once and opens its definition', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'p1', name: 'Shop', dialect: 'postgres', database: 'shop' },
    ] as any);
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['shop']);
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([
      { name: 'tr', kind: 'trigger', schema: 'public' },
      { name: 'tr', kind: 'trigger', schema: 'public' },
    ] as any);
    const open = vi.fn();
    const Sidebar = ConnectionSidebar as any;
    await act(async () => void render(
      <ConnectionProvider>
        <WorkspaceProvider>
          <Sidebar onOpenGlobalModal={open} onSelectionChange={() => {}} />
        </WorkspaceProvider>
      </ConnectionProvider>
    ));
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-db-p1-shop')));
    await click('sidebar-folder-shop-triggers');
    await click('sidebar-schema-shop-triggers-public');
    expect(screen.getAllByTestId('sidebar-table-shop-tr')).toHaveLength(1);
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-table-shop-tr')));

    expect(open).toHaveBeenCalledWith('server-objects', expect.objectContaining({ initialTab: 'triggers', objectName: 'tr', database: 'shop' }));
  });
});

describe('D6 in the app', () => {
  it('double-clicking a routine in the sidebar shows its code', async () => {
    window.localStorage.clear();
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'p1', name: 'Shop', dialect: 'mysql', database: 'db' },
    ] as any);
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's1' } as any);
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['db']);
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'p', kind: 'routine' }] as any);
    await act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-p1')));
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-db-p1-db')));
    await click('sidebar-folder-db-routines');
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-table-db-p')));
    await act(() => vi.dynamicImportSettled());

    expect(screen.getByTestId<HTMLTextAreaElement>('obj-definition-input').value).toBe(def.ddl);
    expect(window.unwalldbApi.objects.getObjectDefinitions).toHaveBeenCalledWith('s1', 'routine', 'p', 'db');
  });
});
