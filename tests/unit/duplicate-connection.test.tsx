/** Duplicate Connection in the sidebar menu: a new connection from a copy, without its secrets. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';

afterEach(() => vi.restoreAllMocks());

const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const value = (testId: string) => screen.getByTestId<HTMLInputElement>(testId).value;

async function duplicate(...profiles: any[]) {
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue(profiles);
  await act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
  await act(async () => void fireEvent.contextMenu(screen.getByTestId('sidebar-conn-p')));
  await click('ctx-conn-duplicate');
}

const source = {
  id: 'p', name: 'Live', dialect: 'postgres', host: 'db.example.com', port: 6432, database: 'shop', username: 'app',
  environment: 'prod', readOnly: true, savePassword: true, queryTimeoutMs: 9000,
  ssl: { enabled: true, caFile: 'ca.pem', rejectUnauthorized: false },
  ssh: { enabled: true, host: 'jump', port: 2222, user: 'ops', authType: 'password', password: 'ssh-Secret', passphrase: 'phrase-Secret' },
};

describe('Duplicate Connection', () => {
  it('opens a new connection with the copied settings and no secrets, and saves it as another one', async () => {
    const save = vi.spyOn(window.unwalldbApi.connection, 'saveProfile').mockResolvedValue('new-id');
    await duplicate(source);

    expect(screen.getByText('New Connection Profile')).toBeInTheDocument();
    expect(value('input-connection-name')).toBe('Live (Copy)');
    expect(value('input-host')).toBe('db.example.com');
    expect(value('input-password')).toBe('');
    await click('tab-ssh');
    expect(value('input-ssh-host')).toBe('jump');
    expect(value('input-ssh-password')).toBe('');

    await click('btn-save-profile');
    const [saved, password] = save.mock.calls[0] as any[];
    const { ssh, ssl, ...rest } = source;
    expect(saved).toMatchObject({ ...rest, id: '', name: 'Live (Copy)', ssl });
    expect(saved.ssh).toMatchObject({ enabled: true, host: 'jump', port: 2222, user: 'ops', authType: 'password' });
    expect(JSON.stringify(saved)).not.toContain('Secret');
    // not a blank password: Connect asks for the one that was not copied
    expect(password).toBeUndefined();
    expect(ssh.password).toBe('ssh-Secret');
  });

  it('takes the next free name', async () => {
    await duplicate(source, { ...source, id: 'q', name: 'live (copy)' });
    expect(value('input-connection-name')).toBe('Live (Copy 2)');
  });

  it.each([
    ['mongodb://app:Secret@h/db', 'mongodb://h/db'],
    ['mongodb://app:pa/Secret@h/db', '127.0.0.1'],
  ])('does not copy a password left in a MongoDB host: %s', async (host, shown) => {
    await duplicate({ id: 'p', name: 'M', dialect: 'mongodb', host, username: 'root' });
    expect(value('input-host')).toBe(shown);
  });
});
