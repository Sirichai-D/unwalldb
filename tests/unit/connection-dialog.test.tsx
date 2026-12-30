import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { ConnectionProvider, useConnection } from '../../src/renderer/contexts/ConnectionContext';
import { ConnectionDialog } from '../../src/renderer/components/dialogs/ConnectionDialog/ConnectionDialog';
import { ConnectionForm } from '../../src/renderer/components/dialogs/ConnectionDialog/ConnectionForm';

const TestConsumer: React.FC = () => {
  const { profiles, saveProfile, deleteProfile } = useConnection();
  return (
    <div>
      <span data-testid="profile-count">{profiles.length}</span>
      <button
        data-testid="btn-add-test"
        onClick={() =>
          saveProfile({
            id: 'test-from-consumer',
            name: 'Consumer Profile',
            dialect: 'sqlite',
            filePath: ':memory:',
          })
        }
      >
        Add
      </button>
      <button data-testid="btn-del-test" onClick={() => deleteProfile('test-from-consumer')}>
        Del
      </button>
    </div>
  );
};

describe('Unit: Connection Dialog & Context UI Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. ConnectionContext Provider', () => {
    it('provides profile state and invokes saveProfile and deleteProfile', async () => {
      await act(async () => {
        render(
          <ConnectionProvider>
            <TestConsumer />
          </ConnectionProvider>
        );
      });

      expect(screen.getByTestId('profile-count')).toHaveTextContent('0');

      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-add-test'));
      });
      await waitFor(() => {
        expect(screen.getByTestId('profile-count')).toHaveTextContent('1');
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-del-test'));
      });
      await waitFor(() => {
        expect(screen.getByTestId('profile-count')).toHaveTextContent('0');
      });
    });
  });

  describe('2. ConnectionForm Tabs & Validation', () => {
    it('switches between General, SSL, SSH, and Advanced tabs', () => {
      const onSave = vi.fn();
      const onTest = vi.fn();
      const onCancel = vi.fn();

      render(
        <ConnectionForm
          initialProfile={{ dialect: 'mysql' }}
          onSave={onSave}
          onTest={onTest}
          onCancel={onCancel}
        />
      );

      expect(screen.getByTestId('pane-general')).toBeInTheDocument();

      // Switch to SSL
      fireEvent.click(screen.getByTestId('tab-ssl'));
      expect(screen.getByTestId('pane-ssl')).toBeInTheDocument();

      // Switch to SSH
      fireEvent.click(screen.getByTestId('tab-ssh'));
      expect(screen.getByTestId('pane-ssh')).toBeInTheDocument();

      // Switch to Advanced
      fireEvent.click(screen.getByTestId('tab-advanced'));
      expect(screen.getByTestId('pane-advanced')).toBeInTheDocument();
    });

    it('adapts form fields when dialect changes to SQLite', () => {
      const onSave = vi.fn();
      const onTest = vi.fn();
      const onCancel = vi.fn();

      render(<ConnectionForm onSave={onSave} onTest={onTest} onCancel={onCancel} />);

      // Initially MySQL
      expect(screen.getByTestId('input-host')).toBeInTheDocument();

      // Change to SQLite
      fireEvent.change(screen.getByTestId('select-dialect'), { target: { value: 'sqlite' } });

      // Host should disappear, SQLite file path should appear
      expect(screen.queryByTestId('input-host')).not.toBeInTheDocument();
      expect(screen.getByTestId('input-sqlite-path')).toBeInTheDocument();
      // SSL and SSH tabs should be disabled
      expect(screen.getByTestId('tab-ssl')).toBeDisabled();
      expect(screen.getByTestId('tab-ssh')).toBeDisabled();
    });

    it('triggers test connection and displays success response', async () => {
      const onSave = vi.fn();
      const onTest = vi.fn().mockResolvedValue({
        success: true,
        latencyMs: 14,
        serverVersion: 'MySQL 8.4.0',
        message: 'Connection successful',
      });
      const onCancel = vi.fn();

      render(<ConnectionForm onSave={onSave} onTest={onTest} onCancel={onCancel} />);

      fireEvent.click(screen.getByTestId('btn-test-connection'));

      await waitFor(() => {
        expect(onTest).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('test-connection-result')).toHaveTextContent(
          'Connected successfully! (14 ms) — MySQL 8.4.0'
        );
      });
    });

    it('triggers test connection and displays failure response', async () => {
      const onSave = vi.fn();
      const onTest = vi.fn().mockResolvedValue({
        success: false,
        latencyMs: 0,
        error: 'Access denied for user root',
      });
      const onCancel = vi.fn();

      render(<ConnectionForm onSave={onSave} onTest={onTest} onCancel={onCancel} />);

      fireEvent.click(screen.getByTestId('btn-test-connection'));

      await waitFor(() => {
        expect(onTest).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('test-connection-result')).toHaveTextContent(
          'Connection Failed: Access denied for user root'
        );
      });
    });
  });

  describe('3. ConnectionDialog Modal', () => {
    it('renders dialog when isOpen is true and closes on close button', async () => {
      const onClose = vi.fn();
      await act(async () => {
        render(
          <ConnectionProvider>
            <ConnectionDialog isOpen={true} onClose={onClose} />
          </ConnectionProvider>
        );
      });

      expect(screen.getByTestId('connection-dialog')).toBeInTheDocument();
      act(() => {
        fireEvent.click(screen.getByTestId('btn-dialog-close'));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not render dialog when isOpen is false', async () => {
      const onClose = vi.fn();
      await act(async () => {
        render(
          <ConnectionProvider>
            <ConnectionDialog isOpen={false} onClose={onClose} />
          </ConnectionProvider>
        );
      });

      expect(screen.queryByTestId('connection-dialog')).not.toBeInTheDocument();
    });
  });

  describe('4. Form helpers', () => {
    const dialog = (isOpen = true) => (
      <ConnectionProvider>
        <ConnectionDialog isOpen={isOpen} onClose={() => {}} />
      </ConnectionProvider>
    );
    const open = async () => {
      let view!: ReturnType<typeof render>;
      await act(async () => void (view = render(dialog())));
      return view;
    };
    const input = (testId: string) => screen.getByTestId<HTMLInputElement>(testId);
    const change = (testId: string, value: string) => fireEvent.change(input(testId), { target: { value } });

    it('shows and hides each password, and hides it again when the dialog reopens', async () => {
      const view = await open();
      const toggles = (testId: string) => {
        expect(input(testId).type).toBe('password');
        fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
        expect(input(testId).type).toBe('text');
        fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
        expect(input(testId).type).toBe('password');
      };
      toggles('input-password');
      fireEvent.click(screen.getByTestId('tab-ssh'));
      fireEvent.click(screen.getByTestId('checkbox-ssh-enable'));
      toggles('input-ssh-password');
      change('select-ssh-auth-type', 'privateKey');
      toggles('input-ssh-passphrase');

      fireEvent.click(screen.getByTestId('tab-general'));
      fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
      await act(async () => view.rerender(dialog(false)));
      await act(async () => view.rerender(dialog()));
      expect(input('input-password').type).toBe('password');
    });

    it('the URL field stays folded behind a "Have a connection URL?" link', async () => {
      await open();
      expect(screen.queryByTestId('input-paste-url')).toBeNull();
      fireEvent.click(screen.getByTestId('btn-show-paste-url'));
      expect(document.activeElement).toBe(input('input-paste-url'));
      expect(screen.queryByTestId('btn-show-paste-url')).toBeNull();
    });

    it('fills the form from a pasted URL, on Enter too, and forgets the URL', async () => {
      const save = vi.spyOn(window.unwalldbApi.connection, 'saveProfile');
      await open();
      fireEvent.click(screen.getByTestId('btn-show-paste-url'));
      change('input-paste-url', 'postgres://app:p%40ss@db.example.com:6432/shop?sslmode=require');
      // false: Enter does not submit the form
      expect(fireEvent.keyDown(input('input-paste-url'), { key: 'Enter' })).toBe(false);

      expect(input('select-dialect').value).toBe('postgres');
      expect(['input-host', 'input-port', 'input-username', 'input-password', 'input-database'].map((id) => input(id).value))
        .toEqual(['db.example.com', '6432', 'app', 'p@ss', 'shop']);
      // folded again: the URL, which can hold a password, is gone
      expect(screen.queryByTestId('input-paste-url')).toBeNull();
      expect(screen.getByTestId('btn-show-paste-url')).toBeInTheDocument();
      expect(save).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('tab-ssl'));
      expect(input('checkbox-ssl-enable').checked).toBe(true);
    });

    it('a pasted URL without a user clears the default one', async () => {
      await open();
      expect(input('input-username').value).toBe('root');
      fireEvent.click(screen.getByTestId('btn-show-paste-url'));
      change('input-paste-url', 'mysql://db.example.com/shop');
      fireEvent.click(screen.getByTestId('btn-paste-url'));
      expect(input('input-username').value).toBe('');
    });

    it('says why a URL cannot be used and changes nothing', async () => {
      await open();
      fireEvent.click(screen.getByTestId('btn-show-paste-url'));
      change('input-paste-url', 'redis://db.example.com');
      fireEvent.click(screen.getByTestId('btn-paste-url'));
      expect(screen.getByTestId('paste-url-error')).toHaveTextContent('mysql://');
      expect(input('input-host').value).toBe('127.0.0.1');
    });

    it('switching a new connection to MongoDB drops the default username, not a typed one', async () => {
      await open();
      change('select-dialect', 'mongodb');
      expect(input('input-username').value).toBe('');
      change('select-dialect', 'mysql');
      change('input-username', 'app');
      change('select-dialect', 'mongodb');
      expect(input('input-username').value).toBe('app');
    });

    it('Save & Connect to MongoDB uses the password as it was saved: the host can carry another one', async () => {
      vi.spyOn(window.unwalldbApi.connection, 'saveProfile').mockResolvedValue('m');
      const connect = vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({ sessionId: 's', serverInfo: {} } as any);
      await open();
      change('input-connection-name', 'M');
      change('select-dialect', 'mongodb');
      change('input-password', 'typed');
      await act(async () => void fireEvent.click(screen.getByTestId('btn-save-and-connect')));
      expect(connect).toHaveBeenCalledWith('m', undefined);
    });
  });
});
