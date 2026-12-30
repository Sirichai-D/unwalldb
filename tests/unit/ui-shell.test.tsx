import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { WindowControls } from '@/components/shell/WindowControls';
import { CustomTitlebar } from '@/components/shell/CustomTitlebar';
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { WorkspaceProvider, useWorkspace } from '@/contexts/WorkspaceContext';
import { MultiTabBar } from '@/components/workspace/MultiTabBar';
import { StatusBar } from '@/components/shell/StatusBar';
import type { WorkspaceTab } from '@shared/types/workspace';

describe('UI Shell Component Test Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. WindowControls Component', () => {
    it('renders minimize, maximize, and close buttons', () => {
      render(<WindowControls />);
      expect(screen.getByTestId('window-minimize')).toBeInTheDocument();
      expect(screen.getByTestId('window-maximize')).toBeInTheDocument();
      expect(screen.getByTestId('window-close')).toBeInTheDocument();
    });

    it('invokes window.unwalldbApi.window.minimize on minimize click', () => {
      render(<WindowControls />);
      fireEvent.click(screen.getByTestId('window-minimize'));
      expect(window.unwalldbApi.window.minimize).toHaveBeenCalledTimes(1);
    });

    it('invokes window.unwalldbApi.window.maximize on maximize click when unmaximized', async () => {
      render(<WindowControls />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('window-maximize'));
      });
      expect(window.unwalldbApi.window.maximize).toHaveBeenCalledTimes(1);
    });

    it('invokes window.unwalldbApi.window.close on close click', () => {
      render(<WindowControls />);
      fireEvent.click(screen.getByTestId('window-close'));
      expect(window.unwalldbApi.window.close).toHaveBeenCalledTimes(1);
    });

    it('toggles maximize/restore state when IPC event emits', async () => {
      let maximizeCb: ((isMax: boolean) => void) | undefined;
      (window.unwalldbApi.window.onMaximizeChange as any).mockImplementation(
        (cb: (isMax: boolean) => void) => {
          maximizeCb = cb;
          return () => {};
        }
      );

      await act(async () => {
        render(<WindowControls />);
      });
      act(() => {
        maximizeCb?.(true);
      });

      const maxBtn = screen.getByTestId('window-maximize');
      expect(maxBtn).toHaveAttribute('title', 'Restore');
      fireEvent.click(maxBtn);
      expect(window.unwalldbApi.window.unmaximize).toHaveBeenCalledTimes(1);
    });
  });

  describe('2. CustomTitlebar Component', () => {
    it('renders application branding, search trigger, theme toggle, and window controls', async () => {
      await act(async () => {
        render(
          <ThemeProvider>
            <CustomTitlebar />
          </ThemeProvider>
        );
      });
      expect(screen.getByTestId('titlebar-brand')).toHaveTextContent('UnwallDB');
      expect(screen.getByTestId('titlebar-search-trigger')).toBeInTheDocument();
      expect(screen.getByTestId('titlebar-theme-toggle')).toBeInTheDocument();
      expect(screen.getByTestId('window-controls')).toBeInTheDocument();
    });

    it('renders environment badge when active connection environment is set', async () => {
      await act(async () => {
        render(
          <ThemeProvider>
            <CustomTitlebar environment="prod" connectionName="Production Server" />
          </ThemeProvider>
        );
      });
      const envBadge = screen.getByTestId('titlebar-env-badge');
      expect(envBadge).toBeInTheDocument();
      expect(envBadge).toHaveTextContent('prod');
    });
  });

  describe('3. ThemeContext & Theme Engine', () => {
    const ThemeTestConsumer = () => {
      const { theme, toggleTheme, setTheme } = useTheme();
      return (
        <div>
          <span data-testid="current-theme">{theme}</span>
          <button data-testid="toggle-theme-btn" onClick={toggleTheme}>Toggle</button>
          <button data-testid="set-light-btn" onClick={() => setTheme('light')}>Light</button>
        </div>
      );
    };

    it('initializes theme and updates HTML data-theme attribute on switch', () => {
      render(
        <ThemeProvider initialTheme="dark">
          <ThemeTestConsumer />
        </ThemeProvider>
      );
      expect(screen.getByTestId('current-theme')).toHaveTextContent('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

      fireEvent.click(screen.getByTestId('toggle-theme-btn'));
      expect(screen.getByTestId('current-theme')).toHaveTextContent('light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(window.unwalldbApi.theme.setTheme).toHaveBeenCalledWith('light');
    });

    it('synchronizes system theme when OS theme changes', () => {
      let osThemeCb: ((isDark: boolean) => void) | undefined;
      (window.unwalldbApi.theme.onSystemThemeChange as any).mockImplementation(
        (cb: (isDark: boolean) => void) => {
          osThemeCb = cb;
          return () => {};
        }
      );

      render(
        <ThemeProvider initialTheme="system">
          <ThemeTestConsumer />
        </ThemeProvider>
      );

      act(() => {
        osThemeCb?.(false); // OS switched to light mode
      });
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });
  });

  describe('4. MultiTabBar & TabItem Component', () => {
    const sampleTabs: WorkspaceTab[] = [
      { id: 'tab-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: false },
      { id: 'tab-2', title: 'users', type: 'table', environment: 'staging', isDirty: true },
      { id: 'tab-3', title: 'orders', type: 'table', environment: 'prod', isDirty: false },
    ];

    it('renders all tabs with correct environment badges and dirty indicators', () => {
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('multi-tab-bar')).toBeInTheDocument();
      expect(screen.getByTestId('tab-item-tab-1')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('tab-item-tab-2')).toHaveAttribute('aria-selected', 'false');

      // Environment dots
      expect(screen.getByTestId('tab-env-badge-tab-1')).toHaveStyle({ backgroundColor: '#107c41' });
      expect(screen.getByTestId('tab-env-badge-tab-2')).toHaveStyle({ backgroundColor: '#d83b01' });
      expect(screen.getByTestId('tab-env-badge-tab-3')).toHaveStyle({ backgroundColor: '#d13438' });

      // Dirty dot indicator
      expect(screen.getByTestId('tab-dirty-tab-2')).toBeInTheDocument();
      expect(screen.queryByTestId('tab-dirty-tab-1')).not.toBeInTheDocument();
    });

    it('switches active tab when inactive tab is clicked', () => {
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('tab-item-tab-2'));
      expect(screen.getByTestId('tab-item-tab-2')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('tab-item-tab-1')).toHaveAttribute('aria-selected', 'false');
    });

    it('adds a new query tab when plus button is clicked', () => {
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('tab-add-button'));
      expect(screen.getByText('Query 2')).toBeInTheDocument();
    });

    it('closes clean tab immediately without confirmation', () => {
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('tab-close-tab-1'));
      expect(screen.queryByTestId('tab-item-tab-1')).not.toBeInTheDocument();
      // Shifts focus to adjacent tab
      expect(screen.getByTestId('tab-item-tab-2')).toHaveAttribute('aria-selected', 'true');
    });

    it('prevents closing dirty tab when user cancels prompt', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false);
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-2">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('tab-close-tab-2'));
      expect(window.confirm).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('tab-item-tab-2')).toBeInTheDocument();
    });

    it('closes dirty tab when user confirms prompt', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      render(
        <WorkspaceProvider initialTabs={sampleTabs} initialActiveTabId="tab-2">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('tab-close-tab-2'));
      expect(window.confirm).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('tab-item-tab-2')).not.toBeInTheDocument();
    });
  });

  describe('5. Keyboard Navigation (Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W)', () => {
    const keyboardTabs: WorkspaceTab[] = [
      { id: 'tab-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: false },
      { id: 'tab-2', title: 'users', type: 'table', environment: 'staging', isDirty: false },
      { id: 'tab-3', title: 'orders', type: 'table', environment: 'prod', isDirty: false },
    ];

    it('cycles forward through tabs on Ctrl+Tab', () => {
      render(
        <WorkspaceProvider initialTabs={keyboardTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      expect(screen.getByTestId('tab-item-tab-2')).toHaveAttribute('aria-selected', 'true');

      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      expect(screen.getByTestId('tab-item-tab-3')).toHaveAttribute('aria-selected', 'true');

      // Wrap around
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      expect(screen.getByTestId('tab-item-tab-1')).toHaveAttribute('aria-selected', 'true');
    });

    it('cycles backward through tabs on Ctrl+Shift+Tab', () => {
      render(
        <WorkspaceProvider initialTabs={keyboardTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      expect(screen.getByTestId('tab-item-tab-3')).toHaveAttribute('aria-selected', 'true');
    });

    it('closes active tab on Ctrl+W', () => {
      render(
        <WorkspaceProvider initialTabs={keyboardTabs} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      expect(screen.queryByTestId('tab-item-tab-1')).not.toBeInTheDocument();
    });
  });

  describe('6. Reactive StatusBar Component', () => {
    it('renders default status bar metrics', () => {
      render(
        <WorkspaceProvider>
          <StatusBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('status-bar')).toBeInTheDocument();
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('Disconnected');
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 0');
      expect(screen.getByTestId('status-latency')).toHaveTextContent('-- ms');
    });

    it('reactively updates dialect, connection, latency, and row stats', () => {
      const StatusUpdater = () => {
        const { updateStatusBar } = useWorkspace();
        return (
          <div>
            <StatusBar />
            <button
              data-testid="update-status-btn"
              onClick={() =>
                updateStatusBar({
                  dialect: 'postgres',
                  connectionName: 'Production PG Cluster',
                  environment: 'prod',
                  rowCount: 8540,
                  selectedRowCount: 25,
                  latencyMs: 14,
                  statusMessage: 'Query executed successfully',
                })
              }
            >
              Update
            </button>
          </div>
        );
      };

      render(
        <WorkspaceProvider>
          <StatusUpdater />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('update-status-btn'));
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('PostgreSQL');
      expect(screen.getByTestId('status-connection-name')).toHaveTextContent('Production PG Cluster');
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 8,540 / 25 selected');
      expect(screen.getByTestId('status-latency')).toHaveTextContent('14 ms');
      expect(screen.getByTestId('status-message')).toHaveTextContent('Query executed successfully');
    });
  });
});
