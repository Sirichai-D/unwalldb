/** Welcome > Open SQLite File: a file or name that is already saved, and a save that fails. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

let profiles: any[];
let save: ReturnType<typeof vi.spyOn>;
let connect: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  profiles = [];
  const { connection } = window.unwalldbApi;
  vi.spyOn(connection, 'listProfiles').mockImplementation(async () => [...profiles]);
  // refuses a taken name, like ProfileStore
  save = vi.spyOn(connection, 'saveProfile').mockImplementation(async (profile) => {
    if (profiles.some((p) => p.id !== profile.id && p.name.toLowerCase() === profile.name.toLowerCase())) {
      throw new Error(`Connection name "${profile.name}" already exists. Please use a unique name.`);
    }
    profiles.push(profile);
    return profile.id;
  });
  let sessions = 0;
  connect = vi
    .spyOn(connection, 'connect')
    .mockImplementation(async () => ({ sessionId: `s${++sessions}`, serverInfo: { dialect: 'sqlite' } }) as any);
  vi.spyOn(connection, 'listDatabases').mockResolvedValue(['main']);
});
afterEach(() => vi.restoreAllMocks());

const sqlite = (id: string, name: string, filePath: string, more = {}) => ({
  id, name, filePath, dialect: 'sqlite', database: 'main', environment: 'dev', ...more,
});
const start = () => act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
const openFile = async (filePath: string) => {
  vi.spyOn(window.unwalldbApi.dialog, 'pickOpenFile').mockResolvedValue({ canceled: false, filePath });
  await act(async () => void fireEvent.click(screen.getByTestId('welcome-open-sqlite-btn')));
};
const savedNames = () => save.mock.calls.map(([profile]: any[]) => profile.name);

describe('Open SQLite File', () => {
  it('same path (other slashes and case) connects the saved profile and creates none', async () => {
    profiles = [sqlite('p1', 'My data', 'D:\\Data\\app.db')];
    await start();
    await openFile('d:/data/APP.db');

    expect(save).not.toHaveBeenCalled();
    expect(connect.mock.calls.map(([id]: any[]) => id)).toEqual(['p1']);
    expect(screen.getByTestId('tab-item-browser_s1_main')).toBeInTheDocument();
  });

  it('a reused prod profile opens its tab as prod', async () => {
    profiles = [sqlite('p1', 'app.db', 'D:\\data\\app.db', { environment: 'production' })];
    await start();
    await openFile('D:\\data\\app.db');

    expect(screen.getByTestId('tab-env-badge-browser_s1_main')).toHaveAttribute('title', 'Production Environment');
  });

  it('a profile that is already connected is not connected again', async () => {
    profiles = [sqlite('p1', 'app.db', 'D:\\data\\app.db')];
    await start();
    await openFile('D:\\data\\app.db');
    await act(async () => void fireEvent.click(screen.getByTestId('tab-close-browser_s1_main')));
    await openFile('D:\\data\\app.db');

    expect(connect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('tab-item-browser_s1_main')).toBeInTheDocument();
  });

  it('same file name in another folder is saved as app.db (folder)', async () => {
    profiles = [sqlite('p1', 'App.db', 'D:\\one\\app.db')];
    await start();
    await openFile('D:\\two\\app.db');

    expect(savedNames()).toEqual(['app.db (two)']);
    expect(screen.getByTestId('tab-item-browser_s1_main')).toBeInTheDocument();
  });

  it('falls back to app.db (2) when that is taken too', async () => {
    profiles = [sqlite('p1', 'app.db', 'D:\\one\\app.db'), sqlite('p2', 'app.db (two)', 'E:\\two\\app.db')];
    await start();
    await openFile('D:\\two\\app.db');

    expect(savedNames()).toEqual(['app.db (2)']);
  });

  it('shows the error when saveProfile throws', async () => {
    await start();
    save.mockRejectedValue(new Error('profile file is read-only'));
    await openFile('D:\\data\\app.db');

    expect(screen.getByText('profile file is read-only')).toBeInTheDocument();
    expect(connect).not.toHaveBeenCalled();
  });
});
