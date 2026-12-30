import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useEffect } from 'react';
import { WorkspaceProvider, useWorkspace } from '@/contexts/WorkspaceContext';
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { MultiTabBar } from '@/components/workspace/MultiTabBar';
import { StatusBar } from '@/components/shell/StatusBar';
import { WindowControls } from '@/components/shell/WindowControls';
import { CustomTitlebar } from '@/components/shell/CustomTitlebar';
import type { WorkspaceTab } from '@shared/types/workspace';

describe('UI Shell Adversarial Stress & Edge Case Test Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Tab Lifecycle Adversarial Stress Tests', () => {
    // Helper harness to access workspace context hooks directly
    const WorkspaceHarness = ({
      onMount,
    }: {
      onMount: (ws: ReturnType<typeof useWorkspace>) => void;
    }) => {
      const ws = useWorkspace();
      useEffect(() => {
        onMount(ws);
      }, [ws, onMount]);
      return <MultiTabBar />;
    };

    it('Stress: opens 100 tabs sequentially and verifies unique tracking and active tab', () => {
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={[]}>
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      expect(workspaceRef.tabs).toHaveLength(0);
      expect(workspaceRef.activeTabId).toBeNull();

      const createdIds: string[] = [];
      const startTime = performance.now();

      act(() => {
        for (let i = 0; i < 100; i++) {
          const id = workspaceRef.openTab({
            title: `Stress Query ${i}`,
            type: 'query',
            environment: i % 3 === 0 ? 'prod' : i % 3 === 1 ? 'staging' : 'dev',
          });
          createdIds.push(id);
        }
      });

      const elapsedMs = performance.now() - startTime;
      expect(workspaceRef.tabs).toHaveLength(100);
      // The last opened tab should be the active one
      expect(workspaceRef.activeTabId).toBe(createdIds[99]);
      expect(workspaceRef.activeTab?.title).toBe('Stress Query 99');
      // Verify no duplicate IDs
      const uniqueIds = new Set(workspaceRef.tabs.map((t) => t.id));
      expect(uniqueIds.size).toBe(100);
      expect(elapsedMs).toBeLessThan(1000); // Must be fast (< 1s)
    });

    it('Stress: closes 100 tabs one-by-one with re-renders until workspace is empty', () => {
      const initialTabs: WorkspaceTab[] = Array.from({ length: 100 }, (_, i) => ({
        id: `tab-seq-${i}`,
        title: `Tab ${i}`,
        type: 'query' as const,
        environment: 'dev' as const,
        isDirty: false,
      }));

      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={initialTabs} initialActiveTabId="tab-seq-0">
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      expect(workspaceRef.tabs).toHaveLength(100);

      // Close tabs one-by-one with per-step re-render
      for (let i = 0; i < 100; i++) {
        act(() => {
          const success = workspaceRef.closeTab(`tab-seq-${i}`);
          expect(success).toBe(true);
        });
      }

      expect(workspaceRef.tabs).toHaveLength(0);
      expect(workspaceRef.activeTabId).toBeNull();
      expect(workspaceRef.activeTab).toBeNull();
    });

    it('BUG REPRODUCTION: synchronous batch closeTab calls suffer from stale tabsRef.current', () => {
      const initialTabs: WorkspaceTab[] = [
        { id: 'tab-1', title: 'Tab 1', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-2', title: 'Tab 2', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-3', title: 'Tab 3', type: 'query', environment: 'dev', isDirty: false },
      ];

      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={initialTabs} initialActiveTabId="tab-1">
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      // Call closeTab for tab-1 and tab-2 in the same synchronous execution turn
      act(() => {
        workspaceRef.closeTab('tab-1');
        workspaceRef.closeTab('tab-2');
      });

      // EXPECTED: Only tab-3 should remain (length 1)
      // ACTUAL (BUG): tab-1 was restored because closeTab('tab-2') read stale tabsRef.current which still contained tab-1
      const remainingIds = workspaceRef.tabs.map((t) => t.id);
      // We empirically record whether this fails or passes:
      expect(remainingIds).toEqual(['tab-3']);
    });

    it('Edge Case: handles duplicate tab ID opening gracefully without creating duplicates', () => {
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={[]}>
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      act(() => {
        workspaceRef.openTab({ id: 'fixed-id-1', title: 'First Instance', type: 'query' });
      });
      expect(workspaceRef.tabs).toHaveLength(1);

      // Attempt to open another tab with the exact same ID
      act(() => {
        workspaceRef.openTab({ id: 'fixed-id-1', title: 'Duplicate Attempt', type: 'table' });
      });

      // Should maintain exactly 1 tab and switch activeTabId to it
      expect(workspaceRef.tabs).toHaveLength(1);
      expect(workspaceRef.tabs[0].title).toBe('First Instance');
      expect(workspaceRef.activeTabId).toBe('fixed-id-1');
    });

    it('Edge Case: closing non-existent tab ID returns false and leaves state unaltered', () => {
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider
          initialTabs={[
            { id: 'tab-1', title: 'Q1', type: 'query', environment: 'dev', isDirty: false },
          ]}
        >
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      let closeResult = true;
      act(() => {
        closeResult = workspaceRef.closeTab('non-existent-id-999');
      });

      expect(closeResult).toBe(false);
      expect(workspaceRef.tabs).toHaveLength(1);
      expect(workspaceRef.activeTabId).toBe('tab-1');
    });

    it('Edge Case: closing active tab shifts focus to adjacent tab; closing last shifts to previous', () => {
      const tabs: WorkspaceTab[] = [
        { id: 'tab-a', title: 'A', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-b', title: 'B', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-c', title: 'C', type: 'query', environment: 'dev', isDirty: false },
      ];

      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={tabs} initialActiveTabId="tab-b">
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      // Active is B (index 1). Close B -> index 1 becomes C
      act(() => {
        workspaceRef.closeTab('tab-b');
      });
      expect(workspaceRef.tabs.map((t) => t.id)).toEqual(['tab-a', 'tab-c']);
      expect(workspaceRef.activeTabId).toBe('tab-c');

      // Active is C (index 1, the last). Close C -> index clamped to 0 ('tab-a')
      act(() => {
        workspaceRef.closeTab('tab-c');
      });
      expect(workspaceRef.tabs.map((t) => t.id)).toEqual(['tab-a']);
      expect(workspaceRef.activeTabId).toBe('tab-a');

      // Close only remaining tab
      act(() => {
        workspaceRef.closeTab('tab-a');
      });
      expect(workspaceRef.tabs).toHaveLength(0);
      expect(workspaceRef.activeTabId).toBeNull();
    });
  });

  describe('2. Dirty Tab & Confirmation Dialog Edge Cases', () => {
    const WorkspaceHarness = ({
      onMount,
    }: {
      onMount: (ws: ReturnType<typeof useWorkspace>) => void;
    }) => {
      const ws = useWorkspace();
      useEffect(() => {
        onMount(ws);
      }, [ws, onMount]);
      return <MultiTabBar />;
    };

    it('Adversarial: multiple dirty tabs with closeAllTabs(force=false) user cancels -> 0 tabs closed', () => {
      const dirtyTabs: WorkspaceTab[] = [
        { id: 'dirty-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: true },
        { id: 'dirty-2', title: 'Query 2', type: 'query', environment: 'dev', isDirty: true },
        { id: 'dirty-3', title: 'Query 3', type: 'query', environment: 'dev', isDirty: true },
      ];

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={dirtyTabs}>
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      let result = true;
      act(() => {
        result = workspaceRef.closeAllTabs(false);
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(confirmSpy).toHaveBeenCalledWith('You have 3 unsaved tab(s). Close all tabs anyway?');
      expect(result).toBe(false);
      // Tabs must still exist!
      expect(workspaceRef.tabs).toHaveLength(3);
    });

    it('Adversarial: multiple dirty tabs with closeAllTabs(force=false) user confirms -> all tabs closed', () => {
      const dirtyTabs: WorkspaceTab[] = [
        { id: 'dirty-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: true },
        { id: 'dirty-2', title: 'Query 2', type: 'query', environment: 'dev', isDirty: true },
      ];

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={dirtyTabs}>
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      let result = false;
      act(() => {
        result = workspaceRef.closeAllTabs(false);
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(result).toBe(true);
      expect(workspaceRef.tabs).toHaveLength(0);
      expect(workspaceRef.activeTabId).toBeNull();
    });

    it('Adversarial: closeAllTabs(force=true) bypasses confirm prompt even with dirty tabs', () => {
      const dirtyTabs: WorkspaceTab[] = [
        { id: 'dirty-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: true },
        { id: 'dirty-2', title: 'Query 2', type: 'query', environment: 'dev', isDirty: true },
      ];

      const confirmSpy = vi.spyOn(window, 'confirm');
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={dirtyTabs}>
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      let result = false;
      act(() => {
        result = workspaceRef.closeAllTabs(true); // force = true
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(result).toBe(true);
      expect(workspaceRef.tabs).toHaveLength(0);
    });

    it('Adversarial: closeOtherTabs preserves target tab and confirms if other tabs are dirty', () => {
      const tabs: WorkspaceTab[] = [
        { id: 'keep-me', title: 'Target Tab', type: 'query', environment: 'dev', isDirty: false },
        { id: 'dirty-a', title: 'Dirty A', type: 'query', environment: 'staging', isDirty: true },
        { id: 'dirty-b', title: 'Dirty B', type: 'table', environment: 'prod', isDirty: true },
      ];

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider initialTabs={tabs} initialActiveTabId="keep-me">
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      act(() => {
        workspaceRef.closeOtherTabs('keep-me');
      });

      expect(confirmSpy).toHaveBeenCalledWith('You have 2 unsaved tab(s). Close other tabs anyway?');
      expect(workspaceRef.tabs).toHaveLength(1);
      expect(workspaceRef.tabs[0].id).toBe('keep-me');
      expect(workspaceRef.activeTabId).toBe('keep-me');
    });

    it('BUG REPRODUCTION: setTabDirty followed immediately by closeTab bypasses dirty check due to stale tabsRef', () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider
          initialTabs={[
            { id: 'tab-1', title: 'Query 1', type: 'query', environment: 'dev', isDirty: false },
          ]}
        >
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      // In the same turn, mark dirty and close tab
      act(() => {
        workspaceRef.setTabDirty('tab-1', true);
        workspaceRef.closeTab('tab-1');
      });

      // tabsRef is now synchronously updated, so confirmation prompt IS called
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(confirmSpy).toHaveBeenCalledWith('Tab "Query 1" has unsaved changes. Close anyway?');
      expect(workspaceRef.tabs).toHaveLength(0);
    });

    it('Edge Case: setTabDirty dynamically toggles dirty indicator in DOM with re-render', () => {
      let workspaceRef!: ReturnType<typeof useWorkspace>;

      render(
        <WorkspaceProvider
          initialTabs={[
            { id: 'test-tab', title: 'Test Query', type: 'query', environment: 'dev', isDirty: false },
          ]}
        >
          <WorkspaceHarness onMount={(ws) => (workspaceRef = ws)} />
        </WorkspaceProvider>
      );

      expect(screen.queryByTestId('tab-dirty-test-tab')).not.toBeInTheDocument();

      act(() => {
        workspaceRef.setTabDirty('test-tab', true);
      });
      expect(screen.getByTestId('tab-dirty-test-tab')).toBeInTheDocument();

      act(() => {
        workspaceRef.setTabDirty('test-tab', false);
      });
      expect(screen.queryByTestId('tab-dirty-test-tab')).not.toBeInTheDocument();
    });
  });

  describe('3. Keyboard Navigation Rapid Cycling (Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W)', () => {
    it('Stress: cycles forward across 100 tabs sequentially with wrap-around', () => {
      const tabsCount = 100;
      const initialTabs: WorkspaceTab[] = Array.from({ length: tabsCount }, (_, i) => ({
        id: `tab-cycle-${i}`,
        title: `Tab ${i}`,
        type: 'query' as const,
        environment: 'dev' as const,
        isDirty: false,
      }));

      render(
        <WorkspaceProvider initialTabs={initialTabs} initialActiveTabId="tab-cycle-0">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Initial active tab
      expect(screen.getByTestId('tab-item-tab-cycle-0')).toHaveAttribute('aria-selected', 'true');

      // Cycle forward 100 times: should reach tab-cycle-0 again (full wrap around)
      for (let i = 1; i <= tabsCount; i++) {
        act(() => {
          fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
        });
        const expectedIndex = i % tabsCount;
        expect(screen.getByTestId(`tab-item-tab-cycle-${expectedIndex}`)).toHaveAttribute(
          'aria-selected',
          'true'
        );
      }
    }, 20_000); // correctness test; 100 synchronous re-renders can exceed 5s under parallel load

    it('BUG REPRODUCTION: rapid Ctrl+Tab keydowns in single synchronous turn get stuck due to stale activeTabIdRef', () => {
      const tabs: WorkspaceTab[] = [
        { id: 'tab-0', title: 'Tab 0', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-1', title: 'Tab 1', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-2', title: 'Tab 2', type: 'query', environment: 'dev', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={tabs} initialActiveTabId="tab-0">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('tab-item-tab-0')).toHaveAttribute('aria-selected', 'true');

      // Dispatch 2 Ctrl+Tab events in the same synchronous turn
      act(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
      });

      // EXPECTED if properly tracking: should advance 2 steps (to tab-2)
      // ACTUAL (BUG): because activeTabIdRef is only updated on render, both events see index 0 and advance to index 1
      const isTab2Active = screen.getByTestId('tab-item-tab-2').getAttribute('aria-selected') === 'true';
      const isTab1Active = screen.getByTestId('tab-item-tab-1').getAttribute('aria-selected') === 'true';

      // Documenting the behavior:
      expect(isTab2Active).toBe(true);
      expect(isTab1Active).toBe(false);
    });

    it('Edge Case: wraps around backward on Ctrl+Shift+Tab from index 0 to last tab', () => {
      const initialTabs: WorkspaceTab[] = [
        { id: 'tab-0', title: 'Tab 0', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-1', title: 'Tab 1', type: 'query', environment: 'dev', isDirty: false },
        { id: 'tab-2', title: 'Tab 2', type: 'query', environment: 'dev', isDirty: false },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs} initialActiveTabId="tab-0">
          <MultiTabBar />
        </WorkspaceProvider>
      );

      expect(screen.getByTestId('tab-item-tab-0')).toHaveAttribute('aria-selected', 'true');

      // Ctrl+Shift+Tab from index 0 -> wraps to index 2
      act(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      });
      expect(screen.getByTestId('tab-item-tab-2')).toHaveAttribute('aria-selected', 'true');

      // Wrap again -> index 1
      act(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
      });
      expect(screen.getByTestId('tab-item-tab-1')).toHaveAttribute('aria-selected', 'true');
    });

    it('Edge Case: Ctrl+Tab and Ctrl+W do not throw or crash when 0 or 1 tabs exist', () => {
      render(
        <WorkspaceProvider initialTabs={[]}>
          <MultiTabBar />
        </WorkspaceProvider>
      );

      // Zero tabs: Ctrl+Tab should be safe no-op
      expect(() => {
        fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      }).not.toThrow();
    });
  });

  describe('4. Theme Rapid Cycling & Synchronization Stress Tests', () => {
    const ThemeStressHarness = ({
      onThemeRef,
    }: {
      onThemeRef: (themeObj: ReturnType<typeof useTheme>) => void;
    }) => {
      const themeContext = useTheme();
      useEffect(() => {
        onThemeRef(themeContext);
      }, [themeContext, onThemeRef]);
      return <div data-testid="theme-state">{themeContext.resolvedTheme}</div>;
    };

    it('Stress: rapidly cycles theme 100 times (dark -> light -> system) ensuring DOM synchronization', () => {
      let themeRef!: ReturnType<typeof useTheme>;

      render(
        <ThemeProvider initialTheme="dark">
          <ThemeStressHarness onThemeRef={(t) => (themeRef = t)} />
        </ThemeProvider>
      );

      const modes: Array<'dark' | 'light' | 'system'> = ['dark', 'light', 'system'];
      const startTime = performance.now();

      for (let i = 0; i < 100; i++) {
        const mode = modes[i % 3];
        act(() => {
          themeRef.setTheme(mode);
        });

        // Verify state
        expect(themeRef.theme).toBe(mode);
        // Verify document root attribute data-theme
        const rootTheme = document.documentElement.getAttribute('data-theme');
        if (mode === 'dark') {
          expect(rootTheme).toBe('dark');
        } else if (mode === 'light') {
          expect(rootTheme).toBe('light');
        }
        // Verify IPC was called
        expect(window.unwalldbApi.theme.setTheme).toHaveBeenCalledWith(mode);
      }

      const elapsedMs = performance.now() - startTime;
      expect(elapsedMs).toBeLessThan(1500);
    });

    it('Stress: responds cleanly to 50 rapid OS system theme change events', () => {
      let osListener: ((isDark: boolean) => void) | undefined;
      (window.unwalldbApi.theme.onSystemThemeChange as any).mockImplementation(
        (cb: (isDark: boolean) => void) => {
          osListener = cb;
          return () => {};
        }
      );

      render(
        <ThemeProvider initialTheme="system">
          <CustomTitlebar />
        </ThemeProvider>
      );

      expect(osListener).toBeDefined();

      for (let i = 0; i < 50; i++) {
        const isDark = i % 2 === 0;
        act(() => {
          osListener!(isDark);
        });
        const expectedResolved = isDark ? 'dark' : 'light';
        expect(document.documentElement.getAttribute('data-theme')).toBe(expectedResolved);
      }
    });
  });

  describe('5. Window Controls Stress & Listener Cleanup', () => {
    it('Stress: rapidly fires maximize / unmaximize events and verifies glyph and title', async () => {
      let maximizeListener: ((isMax: boolean) => void) | undefined;
      (window.unwalldbApi.window.onMaximizeChange as any).mockImplementation(
        (cb: (isMax: boolean) => void) => {
          maximizeListener = cb;
          return () => {};
        }
      );

      await act(async () => {
        render(<WindowControls />);
      });

      expect(maximizeListener).toBeDefined();

      for (let i = 0; i < 50; i++) {
        const isMax = i % 2 === 1;
        act(() => {
          maximizeListener!(isMax);
        });

        const maxBtn = screen.getByTestId('window-maximize');
        if (isMax) {
          expect(maxBtn).toHaveAttribute('title', 'Restore');
          expect(maxBtn).toHaveAttribute('aria-label', 'Restore Window');
        } else {
          expect(maxBtn).toHaveAttribute('title', 'Maximize');
          expect(maxBtn).toHaveAttribute('aria-label', 'Maximize Window');
        }
      }
    });

    it('Memory/Leak: unmounts WindowControls and ensures listener unsubscribe is executed', async () => {
      let unsubscribeCalled = false;
      (window.unwalldbApi.window.onMaximizeChange as any).mockImplementation(() => {
        return () => {
          unsubscribeCalled = true;
        };
      });

      let unmountFn!: () => void;
      await act(async () => {
        const { unmount } = render(<WindowControls />);
        unmountFn = unmount;
      });

      expect(unsubscribeCalled).toBe(false);

      act(() => {
        unmountFn();
      });

      expect(unsubscribeCalled).toBe(true);
    });

    it('Stress: rapid clicks on minimize, maximize, close buttons invoke IPC endpoints correctly', async () => {
      await act(async () => {
        render(<WindowControls />);
      });

      const minBtn = screen.getByTestId('window-minimize');
      const maxBtn = screen.getByTestId('window-maximize');
      const closeBtn = screen.getByTestId('window-close');

      for (let i = 0; i < 20; i++) {
        fireEvent.click(minBtn);
        fireEvent.click(maxBtn);
        fireEvent.click(closeBtn);
      }

      expect(window.unwalldbApi.window.minimize).toHaveBeenCalledTimes(20);
      // Because maximize toggles between maximize and unmaximize on each click:
      // 20 clicks = 10 maximize calls + 10 unmaximize calls
      expect(window.unwalldbApi.window.maximize).toHaveBeenCalledTimes(10);
      expect(window.unwalldbApi.window.unmaximize).toHaveBeenCalledTimes(10);
      expect(window.unwalldbApi.window.close).toHaveBeenCalledTimes(20);
    });
  });

  describe('6. StatusBar Reactive Metric Updates Stress', () => {
    it('Stress: handles 100 rapid metric updates to row count, latency, dialect, and message', () => {
      const StatusUpdaterHarness = () => {
        const { updateStatusBar } = useWorkspace();
        return (
          <div>
            <StatusBar />
            <button
              data-testid="stress-update-btn"
              onClick={() => {
                for (let i = 0; i < 100; i++) {
                  updateStatusBar({
                    dialect: i % 2 === 0 ? 'mysql' : 'postgres',
                    rowCount: i * 1000,
                    selectedRowCount: i * 10,
                    latencyMs: i + 1,
                    statusMessage: `Status step ${i}`,
                  });
                }
              }}
            >
              Run Stress Updates
            </button>
          </div>
        );
      };

      render(
        <WorkspaceProvider>
          <StatusUpdaterHarness />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('stress-update-btn'));

      // Final state should reflect step 99 (postgres, 99000 rows, 990 selected, 100 ms)
      expect(screen.getByTestId('status-dialect-badge')).toHaveTextContent('PostgreSQL');
      expect(screen.getByTestId('status-row-stats')).toHaveTextContent('Rows: 99,000 / 990 selected');
      expect(screen.getByTestId('status-latency')).toHaveTextContent('100 ms');
      expect(screen.getByTestId('status-message')).toHaveTextContent('Status step 99');
    });
  });
});
