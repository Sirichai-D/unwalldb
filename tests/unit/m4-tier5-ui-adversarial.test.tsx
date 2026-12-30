// @vitest-environment jsdom
/**
 * Milestone 4 — Tier 5 Adversarial UI & Security Hardening Test Suite
 *
 * White-box adversarial testing across:
 * 1. Dialog Dismissals (Escape key, backdrop clicks, form state leakage across open/close cycles)
 * 2. Multi-Tab Bar (Dirty close confirmation, rapid closing, keyboard shortcuts Ctrl+W / Ctrl+Tab, Unicode/long titles)
 * 3. Status Bar Metrics (Large row counts, zero/negative latency, disconnected states, pagination limit updates)
 * 4. UI Shell Components (CustomTitlebar, ThemeContext invalid storage fallbacks)
 * 5. Profile Store Security (Tampered AES-GCM ciphertexts, truncated payloads, corrupted JSON files, Thai Unicode passwords)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import { CreateDatabaseDialog } from '../../src/renderer/components/dialogs/CreateDatabaseDialog/CreateDatabaseDialog';
import { DropDatabaseDialog } from '../../src/renderer/components/dialogs/DropDatabaseDialog/DropDatabaseDialog';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { MultiTabBar } from '../../src/renderer/components/workspace/MultiTabBar';
import { StatusBar } from '../../src/renderer/components/shell/StatusBar';
import { CustomTitlebar } from '../../src/renderer/components/shell/CustomTitlebar';
import { ThemeProvider, useTheme } from '../../src/renderer/contexts/ThemeContext';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile } from '../../src/shared/types/connection';
import type { WorkspaceTab, StatusBarState } from '../../src/shared/types/workspace';

describe('Tier 5 UI & Security Adversarial Stress Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Dimension 1: UI Dialog Dismissals & Form State Isolation
  // =========================================================================
  describe('Dimension 1: UI Dialog Dismissals & State Isolation', () => {
    it('1.1 CreateDatabaseDialog: Backdrop overlay click does NOT trigger onClose, close button does', () => {
      const onClose = vi.fn();
      render(<CreateDatabaseDialog isOpen={true} onClose={onClose} />);

      // Clicking inside the modal container should NOT dismiss
      const dialogBox = screen.getByTestId('create-db-dialog');
      fireEvent.click(dialogBox);
      expect(onClose).not.toHaveBeenCalled();

      // Clicking directly on the backdrop overlay should NOT dismiss
      const overlay = screen.getByTestId('create-db-dialog-overlay');
      fireEvent.click(overlay);
      expect(onClose).not.toHaveBeenCalled();

      // Clicking the close button SHOULD dismiss
      fireEvent.click(screen.getByTestId('create-db-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('1.2 DropDatabaseDialog: Backdrop overlay click does NOT trigger onClose, close button does', () => {
      const onClose = vi.fn();
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="test_db"
          onClose={onClose}
        />
      );

      // Clicking inner dialog should NOT dismiss
      const dialogBox = screen.getByTestId('drop-db-dialog');
      fireEvent.click(dialogBox);
      expect(onClose).not.toHaveBeenCalled();

      // Clicking overlay directly should NOT dismiss
      const overlay = screen.getByTestId('drop-db-dialog-overlay');
      fireEvent.click(overlay);
      expect(onClose).not.toHaveBeenCalled();

      // Clicking the close button SHOULD dismiss
      fireEvent.click(screen.getByTestId('drop-db-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('1.3 CreateDatabaseDialog: Escape key dismissal handling', () => {
      const onClose = vi.fn();
      render(<CreateDatabaseDialog isOpen={true} onClose={onClose} />);

      // User presses Escape key
      fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
      // In unhardened implementation, Escape listener is absent!
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('1.4 DropDatabaseDialog: Escape key dismissal handling', () => {
      const onClose = vi.fn();
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="test_db"
          onClose={onClose}
        />
      );

      // User presses Escape key
      fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
      // In unhardened implementation, Escape listener is absent!
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('1.5 CreateDatabaseDialog: Form state isolation across open/close cycles', async () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <CreateDatabaseDialog isOpen={true} onClose={onClose} defaultDialect="mysql" />
      );

      // Enter database name
      const nameInput = screen.getByTestId('mysql-db-name-input') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(nameInput, { target: { value: 'leaked_draft_db' } });
      });
      expect(nameInput.value).toBe('leaked_draft_db');

      // Close dialog
      rerender(<CreateDatabaseDialog isOpen={false} onClose={onClose} defaultDialect="mysql" />);
      expect(screen.queryByTestId('create-db-dialog')).toBeNull();

      // Reopen dialog: form state should be clean/reset, not retaining leaked_draft_db
      rerender(<CreateDatabaseDialog isOpen={true} onClose={onClose} defaultDialect="mysql" />);
      const reopenedNameInput = screen.getByTestId('mysql-db-name-input') as HTMLInputElement;
      expect(reopenedNameInput.value).toBe('');
    });

    it('1.6 DropDatabaseDialog: Confirmation input reset across open/close cycles', async () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="prod_db"
          onClose={onClose}
        />
      );

      const confirmInput = screen.getByTestId('drop-db-confirm-input') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(confirmInput, { target: { value: 'partial_name' } });
      });
      expect(confirmInput.value).toBe('partial_name');

      // Close dialog
      rerender(
        <DropDatabaseDialog
          isOpen={false}
          databaseName="prod_db"
          onClose={onClose}
        />
      );

      // Reopen dialog: confirmation input must be reset to empty
      rerender(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="prod_db"
          onClose={onClose}
        />
      );
      const reopenedInput = screen.getByTestId('drop-db-confirm-input') as HTMLInputElement;
      expect(reopenedInput.value).toBe('');
    });
  });

  // =========================================================================
  // Dimension 2: Multi-Tab Bar Dirty Close Shortcuts & Edge Cases
  // =========================================================================
  describe('Dimension 2: Multi-Tab Bar Dirty Close Shortcuts & Edge Cases', () => {
    it('2.1 Closing a dirty tab prompts window.confirm; cancelling leaves tab intact', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

      const initialTabs: WorkspaceTab[] = [
        {
          id: 'tab-dirty',
          title: 'Unsaved Query',
          type: 'query',
          environment: 'dev',
          isDirty: true,
        },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('tab-dirty-tab-dirty')).toBeInTheDocument();

      const closeBtn = screen.getByTestId('tab-close-tab-dirty');
      await act(async () => {
        fireEvent.click(closeBtn);
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        expect.stringContaining('Unsaved Query')
      );
      // Tab must remain open
      expect(screen.getByTestId('tab-item-tab-dirty')).toBeInTheDocument();
    });

    it('2.2 Closing a dirty tab prompts window.confirm; approving removes the tab', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

      const initialTabs: WorkspaceTab[] = [
        {
          id: 'tab-dirty',
          title: 'Unsaved Query',
          type: 'query',
          environment: 'dev',
          isDirty: true,
        },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      const closeBtn = screen.getByTestId('tab-close-tab-dirty');
      await act(async () => {
        fireEvent.click(closeBtn);
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('tab-item-tab-dirty')).toBeNull();
    });

    it('2.3 Ctrl+W shortcut closes the active tab; handles dirty confirmation cancellation cleanly', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

      const initialTabs: WorkspaceTab[] = [
        {
          id: 'tab-active',
          title: 'Active Query',
          type: 'query',
          environment: 'dev',
          isDirty: true,
        },
        {
          id: 'tab-other',
          title: 'Other Tab',
          type: 'query',
          environment: 'dev',
          isDirty: false,
        },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Press Ctrl+W
      await act(async () => {
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      // Active tab should still exist because confirm returned false
      expect(screen.getByTestId('tab-item-tab-active')).toBeInTheDocument();

      // Now user approves Ctrl+W
      confirmSpy.mockReturnValue(true);
      await act(async () => {
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      });

      expect(screen.queryByTestId('tab-item-tab-active')).toBeNull();
      expect(screen.getByTestId('tab-item-tab-other')).toBeInTheDocument();
    });

    it('2.4 Ctrl+Tab and Ctrl+Shift+Tab cycles through tabs cleanly', async () => {
      const initialTabs: WorkspaceTab[] = [
        { id: 'tab-1', title: 'Query 1', type: 'query', environment: 'dev' },
        { id: 'tab-2', title: 'Query 2', type: 'query', environment: 'dev' },
        { id: 'tab-3', title: 'Query 3', type: 'query', environment: 'dev' },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Initially tab-1 is active
      expect(screen.getByTestId('tab-item-tab-1')).toHaveClass('tab-item-active');

      // Ctrl+Tab cycles to tab-2
      await act(async () => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      });
      expect(screen.getByTestId('tab-item-tab-2')).toHaveClass('tab-item-active');

      // Ctrl+Shift+Tab cycles back to tab-1
      await act(async () => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      });
      expect(screen.getByTestId('tab-item-tab-1')).toHaveClass('tab-item-active');
    });

    it('2.5 Rapid concurrent tab close requests maintain tabs consistency', async () => {
      const initialTabs: WorkspaceTab[] = [
        { id: 't1', title: 'T1', type: 'query', environment: 'dev' },
        { id: 't2', title: 'T2', type: 'query', environment: 'dev' },
        { id: 't3', title: 'T3', type: 'query', environment: 'dev' },
        { id: 't4', title: 'T4', type: 'query', environment: 'dev' },
      ];

      let workspaceContext: ReturnType<typeof useWorkspace>;
      const TestConsumer = () => {
        workspaceContext = useWorkspace();
        return null;
      };

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
          <TestConsumer />
        </WorkspaceProvider>
      );

      // Rapidly close t1, t2, t3 in synchronous sequence
      await act(async () => {
        workspaceContext.closeTab('t1', true);
        workspaceContext.closeTab('t2', true);
        workspaceContext.closeTab('t3', true);
      });

      expect(workspaceContext!.tabs.length).toBe(1);
      expect(workspaceContext!.tabs[0].id).toBe('t4');
      expect(workspaceContext!.activeTabId).toBe('t4');
    });

    it('2.6 Unicode Thai and ultra-long titles render without truncation corruption', () => {
      const longThaiTitle = 'ฐานข้อมูล_ระบบคลังสินค้า_รายงานประจำปี_๒๕๖๙_'.repeat(10);
      const initialTabs: WorkspaceTab[] = [
        {
          id: 'thai-tab',
          title: longThaiTitle,
          type: 'query',
          environment: 'prod',
          isDirty: true,
        },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      const titleElem = screen.getByTestId('tab-title-thai-tab');
      expect(titleElem).toBeInTheDocument();
      expect(titleElem.textContent).toBe(longThaiTitle);
      expect(screen.getByTestId('tab-dirty-thai-tab')).toBeInTheDocument();
      expect(screen.getByTestId('tab-env-badge-thai-tab')).toHaveStyle({
        backgroundColor: '#d13438',
      });
    });
  });

  // =========================================================================
  // Dimension 3: Reactive Status Bar Metrics
  // =========================================================================
  describe('Dimension 3: Reactive Status Bar Metrics', () => {
    it('3.1 Formats large row counts (1,000,000+) and selected row count correctly', () => {
      render(
        <WorkspaceProvider
          initialStatusBarState={{
            rowCount: 12500000,
            selectedRowCount: 450,
          }}
        >
          <StatusBar />
        </WorkspaceProvider>
      );

      const rowStats = screen.getByTestId('status-row-stats');
      expect(rowStats).toHaveTextContent('Rows: 12,500,000 / 450 selected');
    });

    it('3.2 Latency display: handles 0 ms, null latency, and negative latency dynamically', async () => {
      let updateFn: (updates: Partial<StatusBarState>) => void = () => {};
      const Controller = () => {
        const { updateStatusBar } = useWorkspace();
        updateFn = updateStatusBar;
        return <StatusBar />;
      };

      render(
        <WorkspaceProvider initialStatusBarState={{ latencyMs: 0 }}>
          <Controller />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('status-latency')).toHaveTextContent('0 ms');

      // Update to null latency
      await act(async () => {
        updateFn({ latencyMs: null });
      });
      expect(screen.getByTestId('status-latency')).toHaveTextContent('-- ms');

      // Update to negative latency anomaly
      await act(async () => {
        updateFn({ latencyMs: -15 });
      });
      expect(screen.getByTestId('status-latency')).toHaveTextContent('-15 ms');
    });

    it('3.3 Transition and Disconnected states for database dialect', async () => {
      let updateFn: (updates: Partial<StatusBarState>) => void = () => {};
      const Controller = () => {
        const { updateStatusBar } = useWorkspace();
        updateFn = updateStatusBar;
        return <StatusBar />;
      };

      render(
        <WorkspaceProvider
          initialStatusBarState={{
            dialect: null,
            connectionName: null,
          }}
        >
          <Controller />
        </WorkspaceProvider>
      );

      const badge = screen.getByTestId('status-dialect-badge');
      expect(badge).toHaveTextContent('Disconnected');
      expect(screen.queryByTestId('status-connection-name')).toBeNull();

      // Switch to active PostgreSQL connection
      await act(async () => {
        updateFn({
          dialect: 'postgres',
          connectionName: 'Production Analytics DB',
          environment: 'prod',
        });
      });

      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('PostgreSQL');
      expect(screen.getByTestId('status-connection-name')).toHaveTextContent('Production Analytics DB');
      expect(screen.getByTestId('status-env-badge')).toHaveStyle({
        backgroundColor: '#d13438',
      });
    });
  });

  // =========================================================================
  // Dimension 4: UI Shell Components (CustomTitlebar & ThemeContext)
  // =========================================================================
  describe('Dimension 4: UI Shell & ThemeContext Boundary Hardening', () => {
    it('4.1 CustomTitlebar renders environment badge and triggers search on button click', () => {
      const searchSpy = vi.fn();
      render(
        <ThemeProvider initialTheme="dark">
          <CustomTitlebar
            title="unwalldb - Test Title"
            environment="staging"
            connectionName="Staging Replica"
            target="Staging Replica / app_db"
            onSearchClick={searchSpy}
          />
        </ThemeProvider>
      );

      expect(screen.getByTestId('titlebar-brand')).toHaveTextContent('unwalldb - Test Title');
      const badge = screen.getByTestId('titlebar-env-badge');
      expect(badge).toHaveAttribute('data-env', 'staging');
      expect(badge).toHaveTextContent('staging');
      // the toolbar's target moved here, so the toolbar keeps one row
      expect(screen.getByTestId('titlebar-target-pill')).toHaveTextContent('Staging Replica / app_db');

      const searchBtn = screen.getByTestId('titlebar-search-trigger');
      fireEvent.click(searchBtn);
      expect(searchSpy).toHaveBeenCalledTimes(1);
    });

    it('4.2 ThemeContext safely handles corrupted/invalid localStorage preference', async () => {
      window.localStorage.setItem('unwalldb_theme_preference', 'malformed_neon_theme');
      if (typeof window.unwalldbApi?.theme?.getTheme === 'function') {
        vi.spyOn(window.unwalldbApi.theme, 'getTheme').mockResolvedValue('system');
      }

      let currentTheme: string = '';
      const TestConsumer = () => {
        const { theme, resolvedTheme } = useTheme();
        currentTheme = `${theme}:${resolvedTheme}`;
        return null;
      };

      await act(async () => {
        render(
          <ThemeProvider defaultTheme="system">
            <TestConsumer />
          </ThemeProvider>
        );
      });

      // Corrupted value ignored; falls back cleanly to defaultTheme 'system'
      expect(currentTheme.startsWith('system:')).toBe(true);
    });
  });

  // =========================================================================
  // Dimension 5: Profile Store Encryption & Tamper Resilience
  // =========================================================================
  describe('Dimension 5: Profile Store Encryption & Tamper Resilience', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = path.join(
        os.tmpdir(),
        `unwalldb-m4-adversarial-${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      fs.mkdirSync(tempDir, { recursive: true });
    });

    afterEach(() => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    });

    it('5.1 Thai Unicode password preserves exact round-trip bytes', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const thaiPass = 'รหัสผ่าน_ภาษาไทย_๑๒๓๔๕_ปลอดภัย!';
      const profile: ConnectionProfile = {
        id: 'thai-conn',
        name: 'Thai Connection',
        dialect: 'postgres',
      };

      await store.saveProfile(profile, thaiPass);

      // Verify plaintext is NOT on disk
      const rawVault = fs.readFileSync(path.join(tempDir, 'vault.enc'), 'utf8');
      expect(rawVault).not.toContain(thaiPass);
      const rawProfiles = fs.readFileSync(path.join(tempDir, 'profiles.json'), 'utf8');
      expect(rawProfiles).not.toContain(thaiPass);

      // Decrypt matches exactly
      const decrypted = await store.getPassword('thai-conn');
      expect(decrypted).toBe(thaiPass);
    });

    it('5.2 Empty password string is handled and round-tripped cleanly', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const profile: ConnectionProfile = {
        id: 'empty-pass-conn',
        name: 'Empty Pass Connection',
        dialect: 'sqlite',
      };

      await store.saveProfile(profile, '');
      const decrypted = await store.getPassword('empty-pass-conn');
      expect(decrypted).toBe('');
    });

    it('5.3 Tampered AES-GCM ciphertext rejects without crashing process', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const profile: ConnectionProfile = {
        id: 'tamper-target',
        name: 'Tamper Target',
        dialect: 'mysql',
      };

      await store.saveProfile(profile, 'OriginalSecret123');

      // Tamper with vault.enc on disk
      const vaultFile = path.join(tempDir, 'vault.enc');
      const vaultData = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
      const originalEncrypted = vaultData['tamper-target']; // e.g. "aes-gcm:..."
      expect(originalEncrypted.startsWith('aes-gcm:')).toBe(true);

      const rawBase64 = originalEncrypted.slice(8);
      const buf = Buffer.from(rawBase64, 'base64');
      // Flip the last byte (part of ciphertext or auth tag)
      buf[buf.length - 1] ^= 0xff;
      vaultData['tamper-target'] = `aes-gcm:${buf.toString('base64')}`;
      fs.writeFileSync(vaultFile, JSON.stringify(vaultData), 'utf8');

      // Reload store from disk
      const reloadedStore = new ProfileStore({ storageDir: tempDir });
      // AES-GCM authentication failure is reported
      await expect(reloadedStore.getPassword('tamper-target')).rejects.toThrow("can't be decrypted");
    });

    it('5.4 Truncated payload (< 28 bytes) rejects', async () => {
      new ProfileStore({ storageDir: tempDir });
      const vaultFile = path.join(tempDir, 'vault.enc');

      // Short payload of only 10 bytes (IV requires 12, Tag requires 16, total >= 28)
      const shortBuf = Buffer.from('1234567890');
      const vaultData = {
        'short-target': `aes-gcm:${shortBuf.toString('base64')}`,
      };
      fs.writeFileSync(vaultFile, JSON.stringify(vaultData), 'utf8');

      const reloadedStore = new ProfileStore({ storageDir: tempDir });
      await expect(reloadedStore.getPassword('short-target')).rejects.toThrow("can't be decrypted");
    });

    it('5.5 Corrupted profiles.json and vault.enc initialize safely without throwing unhandled exceptions', async () => {
      // Write malformed JSON to disk
      fs.writeFileSync(path.join(tempDir, 'profiles.json'), '{ NOT VALID JSON !!!', 'utf8');
      fs.writeFileSync(path.join(tempDir, 'vault.enc'), 'MALFORMED VAULT', 'utf8');

      // ProfileStore constructor must catch JSON parse errors gracefully
      let store: ProfileStore;
      expect(() => {
        store = new ProfileStore({ storageDir: tempDir });
      }).not.toThrow();

      const list = await store!.listProfiles();
      expect(list).toEqual([]);

      const pass = await store!.getPassword('any-id');
      expect(pass).toBeUndefined();
    });

    it('5.6 In-memory transient passwords (savePassword: false) are isolated and cleared', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const profile: ConnectionProfile = {
        id: 'transient-prof',
        name: 'Ephemeral Session',
        dialect: 'postgres',
        savePassword: false,
      };

      await store.saveProfile(profile, 'TransientPassword999');

      // In-memory retrieval works
      expect(await store.getPassword('transient-prof')).toBe('TransientPassword999');

      // Never persisted to vault on disk
      const vaultFile = path.join(tempDir, 'vault.enc');
      if (fs.existsSync(vaultFile)) {
        const vaultData = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
        expect(vaultData['transient-prof']).toBeUndefined();
      }

      // Memory wiping
      store.clearTransientPasswords();
      expect(await store.getPassword('transient-prof')).toBeUndefined();
    });
  });
});
