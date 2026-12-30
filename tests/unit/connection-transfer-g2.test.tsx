/** G2: the Connection menu exports and imports, and a connection without a password asks for it. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

const profile = { id: 'p1', name: 'Alpha', dialect: 'mysql', host: 'db', port: 3306, username: 'app' };
let connect: ReturnType<typeof vi.fn>;
let save: ReturnType<typeof vi.fn>;

const api = () => window.unwalldbApi.connection as any;
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const dbl = (testId: string) => act(async () => void fireEvent.doubleClick(screen.getByTestId(testId)));

beforeEach(() => {
  window.localStorage.clear();
  api().listProfiles = vi.fn().mockResolvedValue([profile]);
  connect = api().connect = vi.fn().mockResolvedValue({ sessionId: 's1', serverInfo: { dialect: 'mysql' } });
  save = api().saveProfile = vi.fn().mockResolvedValue('p1');
  api().listDatabases = vi.fn().mockResolvedValue(['shop']);
  api().missingSecrets = vi.fn().mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

const start = () =>
  act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });

describe('first connect without a password', () => {
  it('opens the connection dialog, and a blank password counts as one', async () => {
    api().missingSecrets.mockResolvedValue(['password']);
    await start();
    await dbl('sidebar-conn-p1');
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByTestId('connection-dialog')).toHaveTextContent('Password needed');

    expect(screen.queryByTestId('btn-save-profile')).toBeNull();
    // Enter in the password field
    await act(async () => void fireEvent.submit(screen.getByTestId('connection-form')));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), '');
    expect(connect).toHaveBeenCalledWith('p1', '');
  });

  it('shows the SSH tab when only the SSH password is missing', async () => {
    api().listProfiles.mockResolvedValue([
      { ...profile, ssh: { enabled: true, host: 'jump', port: 22, user: 'ops', authType: 'password' } },
    ]);
    api().missingSecrets.mockResolvedValue(['sshPassword']);
    await start();
    await dbl('sidebar-conn-p1');
    expect(screen.getByTestId('connection-dialog')).toHaveTextContent('SSH password needed');
    expect(screen.getByTestId('pane-ssh')).toBeInTheDocument();
  });

  it('connects straight away when nothing is missing', async () => {
    await start();
    await dbl('sidebar-conn-p1');
    expect(connect).toHaveBeenCalledWith('p1', undefined);
    expect(screen.queryByTestId('connection-dialog')).toBeNull();
  });

  it('also asks from the toolbar Connect', async () => {
    api().missingSecrets.mockResolvedValue(['password']);
    await start();
    await click('sidebar-conn-p1');
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-connect');
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByTestId('connection-dialog')).toBeInTheDocument();
  });
});

describe('the Connection menu', () => {
  it('exports the ticked connections to the picked file', async () => {
    window.unwalldbApi.dialog.pickSaveFile = vi.fn().mockResolvedValue({ canceled: false, filePath: 'out.json' });
    api().exportProfiles = vi.fn().mockResolvedValue({ count: 1 });
    await start();
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-export-connections');
    await click('conn-transfer-run');
    expect(api().exportProfiles).toHaveBeenCalledWith(['p1'], 'out.json');
    expect(screen.getByTestId('conn-transfer-result')).toHaveTextContent('1');
  });

  it('imports the ticked entries and reads the list again', async () => {
    window.unwalldbApi.dialog.pickOpenFile = vi.fn().mockResolvedValue({ canceled: false, filePath: 'in.json' });
    api().previewImport = vi.fn().mockResolvedValue([
      { name: 'Alpha', dialect: 'mysql', host: 'db', duplicate: true },
      { name: 'Beta', dialect: 'mysql', host: 'db2', duplicate: false },
      { name: 'Gamma', dialect: 'sqlite', duplicate: false },
    ]);
    api().importProfiles = vi.fn().mockResolvedValue({ imported: 2, skipped: 0 });
    await start();
    const reads = api().listProfiles.mock.calls.length;
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-import-connections');
    await click('conn-transfer-item-2');
    fireEvent.click(screen.getByTestId('conn-transfer-rename'));
    await click('conn-transfer-run');
    expect(api().importProfiles).toHaveBeenCalledWith('in.json', [0, 1], 'rename');
    expect(api().listProfiles.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByTestId('conn-transfer-result')).toHaveTextContent('2');
  });

  it('shows why a file cannot be imported', async () => {
    window.unwalldbApi.dialog.pickOpenFile = vi.fn().mockResolvedValue({ canceled: false, filePath: 'in.json' });
    api().previewImport = vi.fn().mockRejectedValue(new Error('Unknown format version'));
    await start();
    await click('toolbar-connection-menu-btn');
    await click('toolbar-menu-import-connections');
    expect(screen.getByTestId('conn-transfer-error')).toHaveTextContent('Unknown format version');
    expect(screen.getByTestId('conn-transfer-run')).toBeDisabled();
  });
});
