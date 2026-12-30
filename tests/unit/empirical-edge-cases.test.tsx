import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { WindowControls } from '@/components/shell/WindowControls';
import { StatusBar } from '@/components/shell/StatusBar';
import { MultiTabBar } from '@/components/workspace/MultiTabBar';
import { App } from '@/App';
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { WorkspaceProvider, useWorkspace } from '@/contexts/WorkspaceContext';
import type { WorkspaceTab } from '@shared/types/workspace';

describe('Empirical Edge-Cases & Resilience Challenge Suite', () => {
  const originalUnwalldbApi = (window as any).unwalldbApi;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    (window as any).unwalldbApi = originalUnwalldbApi;
  });

  describe('Dimension 1: IPC Disconnection & Partial Mock Resilience', () => {
    it('gracefully renders WindowControls when window.unwalldbApi is undefined', () => {
      delete (window as any).unwalldbApi;
      expect((window as any).unwalldbApi).toBeUndefined();

      let unmountFn: () => void = () => {};
      expect(() => {
        const { unmount } = render(<WindowControls />);
        unmountFn = unmount;
      }).not.toThrow();

      // Ensure buttons are still rendered and do not throw on click
      const minBtn = screen.getByTestId('window-minimize');
      const maxBtn = screen.getByTestId('window-maximize');
      const closeBtn = screen.getByTestId('window-close');

      expect(() => fireEvent.click(minBtn)).not.toThrow();
      expect(() => fireEvent.click(maxBtn)).not.toThrow();
      expect(() => fireEvent.click(closeBtn)).not.toThrow();

      // Ensure unmount does not throw when unwalldbApi is missing
      expect(() => unmountFn()).not.toThrow();
    });

    it('gracefully renders ThemeProvider when window.unwalldbApi is undefined', () => {
      delete (window as any).unwalldbApi;

      const ThemeConsumer = () => {
        const { theme, resolvedTheme, toggleTheme, setTheme } = useTheme();
        return (
          <div>
            <span data-testid="theme-val">{theme}</span>
            <span data-testid="resolved-theme-val">{resolvedTheme}</span>
            <button data-testid="toggle-btn" onClick={toggleTheme}>Toggle</button>
            <button data-testid="set-dark-btn" onClick={() => setTheme('dark')}>Set Dark</button>
          </div>
        );
      };

      expect(() => {
        render(
          <ThemeProvider defaultTheme="light">
            <ThemeConsumer />
          </ThemeProvider>
        );
      }).not.toThrow();

      expect(screen.getByTestId('theme-val')).toHaveTextContent('light');
      expect(screen.getByTestId('resolved-theme-val')).toHaveTextContent('light');

      // Toggle theme without IPC should update local state and DOM attribute cleanly
      fireEvent.click(screen.getByTestId('toggle-btn'));
      expect(screen.getByTestId('theme-val')).toHaveTextContent('dark');
      expect(screen.getByTestId('resolved-theme-val')).toHaveTextContent('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    });

    it('gracefully mounts full App shell when window.unwalldbApi is completely undefined', () => {
      delete (window as any).unwalldbApi;

      expect(() => {
        render(
          <ThemeProvider>
            <App />
          </ThemeProvider>
        );
      }).not.toThrow();

      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
      expect(screen.getByTestId('custom-titlebar')).toBeInTheDocument();
      expect(screen.getByTestId('multi-tab-bar')).toBeInTheDocument();
      expect(screen.getByTestId('status-bar')).toBeInTheDocument();
    });

    it('handles partially mocked unwalldbApi gracefully (empty objects or missing sub-properties)', () => {
      (window as any).unwalldbApi = {}; // completely empty object

      const view1 = render(
        <ThemeProvider>
          <WindowControls />
        </ThemeProvider>
      );

      fireEvent.click(screen.getByTestId('window-minimize'));
      fireEvent.click(screen.getByTestId('window-maximize'));
      fireEvent.click(screen.getByTestId('window-close'));
      view1.unmount();

      // Partially mocked with window object having undefined methods
      (window as any).unwalldbApi = {
        window: {
          minimize: undefined,
          maximize: undefined,
          unmaximize: undefined,
          close: undefined,
          isMaximized: undefined,
          onMaximizeChange: undefined,
        },
      };

      const view2 = render(<WindowControls />);
      fireEvent.click(screen.getByTestId('window-minimize'));
      fireEvent.click(screen.getByTestId('window-maximize'));
      fireEvent.click(screen.getByTestId('window-close'));
      view2.unmount();
    });

    it('handles rejected promises from IPC without crashing components', async () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      (window as any).unwalldbApi = {
        window: {
          isMaximized: vi.fn().mockRejectedValue(new Error('IPC window disconnected')),
          onMaximizeChange: vi.fn().mockReturnValue(() => {}),
        },
        theme: {
          getTheme: vi.fn().mockRejectedValue(new Error('IPC theme disconnected')),
          setTheme: vi.fn().mockRejectedValue(new Error('IPC setTheme rejected')),
          onSystemThemeChange: vi.fn().mockReturnValue(() => {}),
        },
      };

      await act(async () => {
        render(
          <ThemeProvider>
            <WindowControls />
          </ThemeProvider>
        );
      });

      // Verify catch handler intercepted the error safely
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[WindowControls] Failed to check isMaximized state:'),
        expect.any(Error)
      );

      consoleWarnSpy.mockRestore();
    });
  });

  describe('Dimension 2: Keyboard Shortcut Edge Cases (Ctrl+W, Ctrl+Tab)', () => {
    it('does not throw or crash when Ctrl+W is triggered with 0 tabs open', () => {
      render(
        <WorkspaceProvider initialTabs={[]} initialActiveTabId={null}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.queryByTestId(/tab-item-/)).not.toBeInTheDocument();

      // Dispatch Ctrl+w and Ctrl+W
      expect(() => {
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'W', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'w', metaKey: true }); // macOS Cmd+W
      }).not.toThrow();

      expect(screen.queryByTestId(/tab-item-/)).not.toBeInTheDocument();
    });

    it('closes the single tab on Ctrl+W, transition to 0 tabs, and subsequent Ctrl+W remains stable', () => {
      const singleTab: WorkspaceTab[] = [
        { id: 'lone-tab', title: 'Sole Query', type: 'query', environment: 'dev', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={singleTab} initialActiveTabId="lone-tab">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('tab-item-lone-tab')).toBeInTheDocument();

      // First Ctrl+W closes the sole tab
      fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      expect(screen.queryByTestId('tab-item-lone-tab')).not.toBeInTheDocument();

      // Subsequent Ctrl+W on 0 tabs must not throw
      expect(() => {
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      }).not.toThrow();
    });

    it('does not crash or navigate when Ctrl+Tab is pressed with 0 tabs', () => {
      render(
        <WorkspaceProvider initialTabs={[]} initialActiveTabId={null}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      }).not.toThrow();
    });

    it('does not crash or navigate when Ctrl+Tab is pressed with 1 tab', () => {
      const singleTab: WorkspaceTab[] = [
        { id: 'tab-1', title: 'Single Tab', type: 'query', environment: 'dev', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={singleTab} initialActiveTabId="tab-1">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      const tabElement = screen.getByTestId('tab-item-tab-1');
      expect(tabElement).toHaveAttribute('aria-selected', 'true');

      // Ctrl+Tab with 1 tab must be a no-op
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      expect(tabElement).toHaveAttribute('aria-selected', 'true');

      // Ctrl+Shift+Tab with 1 tab must also be a no-op
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      expect(tabElement).toHaveAttribute('aria-selected', 'true');
    });

    it('handles cyclic wrap-around under stress across multiple tabs', () => {
      const tabs: WorkspaceTab[] = [
        { id: 'tab-0', title: 'Tab 0', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-1', title: 'Tab 1', type: 'table', environment: 'dev', isDirty: false },
        { id: 'tab-2', title: 'Tab 2', type: 'designer', environment: 'staging', isDirty: false },
        { id: 'tab-3', title: 'Tab 3', type: 'query', environment: 'prod', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={tabs} initialActiveTabId="tab-3">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Current active is tab-3 (last tab)
      expect(screen.getByTestId('tab-item-tab-3')).toHaveAttribute('aria-selected', 'true');

      // Next forward (wraps to tab-0)
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      expect(screen.getByTestId('tab-item-tab-0')).toHaveAttribute('aria-selected', 'true');

      // Backward (wraps back to tab-3)
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      expect(screen.getByTestId('tab-item-tab-3')).toHaveAttribute('aria-selected', 'true');

      // Stress harness: 100 rapid cyclic navigations forward and backward
      for (let i = 0; i < 50; i++) {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      }
      // 50 % 4 = 2 steps forward from tab-3 -> tab-1
      expect(screen.getByTestId('tab-item-tab-1')).toHaveAttribute('aria-selected', 'true');

      for (let i = 0; i < 50; i++) {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      }
      // 50 steps backward brings it back to tab-3
      expect(screen.getByTestId('tab-item-tab-3')).toHaveAttribute('aria-selected', 'true');
    });

    it('recovers gracefully when activeTabId is stale or unknown', () => {
      const tabs: WorkspaceTab[] = [
        { id: 'tab-a', title: 'Tab A', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-b', title: 'Tab B', type: 'query', environment: 'dev', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={tabs} initialActiveTabId="phantom-id">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Trigger Ctrl+Tab when active tab doesn't exist in tabs list
      expect(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      }).not.toThrow();

      // Should safely fall back to baseIndex 0 -> next index 1 ('tab-b')
      expect(screen.getByTestId('tab-item-tab-b')).toHaveAttribute('aria-selected', 'true');
    });
  });

  describe('Dimension 3: Status Bar Extreme Values & Limit Formatting', () => {
    it('correctly formats extreme row counts (10,000,000 rows and billions)', () => {
      const StatusTestComponent = ({ rowCount, selectedRowCount }: { rowCount: number; selectedRowCount: number }) => (
        <WorkspaceProvider
          key={`${rowCount}-${selectedRowCount}`}
          initialStatusBarState={{
            rowCount,
            selectedRowCount,
          }}
        >
          <StatusBar />
        </WorkspaceProvider>
      );

      const { rerender } = render(<StatusTestComponent rowCount={10000000} selectedRowCount={0} />);
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 10,000,000');

      rerender(<StatusTestComponent rowCount={2500000000} selectedRowCount={1450000} />);
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 2,500,000,000 / 1,450,000 selected');

      rerender(<StatusTestComponent rowCount={0} selectedRowCount={0} />);
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 0');
    });

    it('formats null dialect and unknown dialects gracefully', () => {
      const DialectTestComponent = ({ dialect }: { dialect: any }) => (
        <WorkspaceProvider key={String(dialect)} initialStatusBarState={{ dialect }}>
          <StatusBar />
        </WorkspaceProvider>
      );

      const { rerender } = render(<DialectTestComponent dialect={null} />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('Disconnected');

      rerender(<DialectTestComponent dialect="mysql" />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('MySQL');

      rerender(<DialectTestComponent dialect="postgres" />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('PostgreSQL');

      rerender(<DialectTestComponent dialect="sqlite" />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('SQLite');

      rerender(<DialectTestComponent dialect="mongodb" />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('MongoDB');

      rerender(<DialectTestComponent dialect={'oracle' as any} />);
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('Disconnected');
    });

    it('formats null, zero, and high latency values correctly', () => {
      const LatencyTestComponent = ({ latencyMs }: { latencyMs: number | null }) => (
        <WorkspaceProvider key={String(latencyMs)} initialStatusBarState={{ latencyMs }}>
          <StatusBar />
        </WorkspaceProvider>
      );

      const { rerender } = render(<LatencyTestComponent latencyMs={null} />);
      expect(screen.getByTestId('status-latency')).toHaveTextContent('-- ms');

      rerender(<LatencyTestComponent latencyMs={0} />);
      expect(screen.getByTestId('status-latency')).toHaveTextContent('0 ms');

      rerender(<LatencyTestComponent latencyMs={42} />);
      expect(screen.getByTestId('status-latency')).toHaveTextContent('42 ms');

      rerender(<LatencyTestComponent latencyMs={999999} />);
      expect(screen.getByTestId('status-latency')).toHaveTextContent('999999 ms');
    });

    it('conditionally renders connection name and environment badge only when provided', () => {
      const ConnTestComponent = ({ name, env }: { name: string | null; env: any }) => (
        <WorkspaceProvider key={`${name}-${env}`} initialStatusBarState={{ connectionName: name, environment: env }}>
          <StatusBar />
        </WorkspaceProvider>
      );

      const { rerender } = render(<ConnTestComponent name={null} env="dev" />);
      expect(screen.queryByTestId('status-connection-name')).not.toBeInTheDocument();

      rerender(<ConnTestComponent name="Local MySQL" env="dev" />);
      expect(screen.getByTestId('status-connection-name')).toBeInTheDocument();
      expect(screen.getByTestId('status-env-badge')).toHaveStyle({ backgroundColor: '#107c41' });

      rerender(<ConnTestComponent name="Staging Postgres" env="staging" />);
      expect(screen.getByTestId('status-env-badge')).toHaveStyle({ backgroundColor: '#d83b01' });

      rerender(<ConnTestComponent name="Production Cluster" env="prod" />);
      expect(screen.getByTestId('status-env-badge')).toHaveStyle({ backgroundColor: '#d13438' });
    });
  });

  describe('Dimension 4: Dirty Tabs & Multi-Tab State Operations', () => {
    it('supports creation of 30 tabs and discrete closing of 15 tabs', () => {
      const { result } = renderHook(() => useWorkspace(), {
        wrapper: ({ children }) => <WorkspaceProvider initialTabs={[]}>{children}</WorkspaceProvider>,
      });

      // Create 30 tabs
      act(() => {
        for (let i = 0; i < 30; i++) {
          result.current.openTab({
            title: `Tab ${i}`,
            type: 'query',
            environment: i % 2 === 0 ? 'dev' : 'prod',
          });
        }
      });

      expect(result.current.tabs).toHaveLength(30);
      expect(result.current.activeTabId).toBeDefined();

      // Close 15 tabs discretely (simulating user clicks where each click triggers re-render)
      const idsToClose = result.current.tabs.slice(0, 15).map((t) => t.id);
      for (const id of idsToClose) {
        act(() => {
          result.current.closeTab(id);
        });
      }

      expect(result.current.tabs).toHaveLength(15);

      // Close all remaining tabs via batch closeAllTabs
      act(() => {
        result.current.closeAllTabs(true);
      });

      expect(result.current.tabs).toHaveLength(0);
      expect(result.current.activeTabId).toBeNull();
    });

    it('empirical observation: synchronous batch calls to closeTab in single tick suffer from un-updated ref', () => {
      const { result } = renderHook(() => useWorkspace(), {
        wrapper: ({ children }) => <WorkspaceProvider initialTabs={[]}>{children}</WorkspaceProvider>,
      });

      act(() => {
        result.current.openTab({ title: 'Tab A', type: 'query' });
        result.current.openTab({ title: 'Tab B', type: 'query' });
        result.current.openTab({ title: 'Tab C', type: 'query' });
      });

      expect(result.current.tabs).toHaveLength(3);
      const [tabA, tabB, tabC] = result.current.tabs;

      // When called synchronously in a single act (same tick without render):
      act(() => {
        result.current.closeTab(tabA.id);
        result.current.closeTab(tabB.id);
      });

      // tabsRef is now updated synchronously, so both tabA and tabB are closed cleanly
      expect(result.current.tabs.length).toBe(1);
      expect(result.current.tabs[0].id).toBe(tabC.id);
    });
  });
});
