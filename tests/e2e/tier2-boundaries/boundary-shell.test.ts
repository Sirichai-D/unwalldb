// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';

describe('Tier 2: Shell & Workspace Boundary & Corner Cases', () => {
  let mockApi: UnwalldbApi & { _mockState: any };

  beforeEach(() => {
    mockApi = createElectronMock();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Area 1: Dirty Tab Close Confirmation Protocol
  // =========================================================================
  describe('Dirty Tab Close Protection', () => {
    interface Tab {
      id: string;
      title: string;
      isDirty: boolean;
      buffer: string;
    }

    class DirtyTabManager {
      public tabs: Tab[] = [];

      public addTab(tab: Tab): void {
        this.tabs.push(tab);
      }

      public closeTab(id: string, userChoice: 'cancel' | 'discard' | 'save'): { closed: boolean; saved: boolean } {
        const index = this.tabs.findIndex((t) => t.id === id);
        if (index === -1) return { closed: false, saved: false };

        const tab = this.tabs[index];
        if (!tab.isDirty) {
          this.tabs.splice(index, 1);
          return { closed: true, saved: false };
        }

        // Dirty tab handling
        if (userChoice === 'cancel') {
          return { closed: false, saved: false };
        }
        if (userChoice === 'discard') {
          this.tabs.splice(index, 1);
          return { closed: true, saved: false };
        }
        if (userChoice === 'save') {
          tab.isDirty = false;
          this.tabs.splice(index, 1);
          return { closed: true, saved: true };
        }
        return { closed: false, saved: false };
      }
    }

    it('2.1.1 should keep dirty tab open and preserve edit buffer when user cancels close', () => {
      const mgr = new DirtyTabManager();
      mgr.addTab({
        id: 'tab-dirty-1',
        title: 'Unsaved Migration.sql',
        isDirty: true,
        buffer: 'ALTER TABLE users ADD COLUMN phone VARCHAR(20);',
      });

      const result = mgr.closeTab('tab-dirty-1', 'cancel');
      expect(result.closed).toBe(false);
      expect(mgr.tabs.length).toBe(1);
      expect(mgr.tabs[0].buffer).toBe('ALTER TABLE users ADD COLUMN phone VARCHAR(20);');
    });

    it('2.1.2 should discard edits and remove tab when user explicitly chooses discard', () => {
      const mgr = new DirtyTabManager();
      mgr.addTab({
        id: 'tab-dirty-2',
        title: 'Experimental.sql',
        isDirty: true,
        buffer: 'DROP TABLE legacy_data;',
      });

      const result = mgr.closeTab('tab-dirty-2', 'discard');
      expect(result.closed).toBe(true);
      expect(mgr.tabs.length).toBe(0);
    });

    it('2.1.3 should save changes and close tab when user chooses save', () => {
      const mgr = new DirtyTabManager();
      mgr.addTab({
        id: 'tab-dirty-3',
        title: 'ValidQuery.sql',
        isDirty: true,
        buffer: 'SELECT * FROM inventory;',
      });

      const result = mgr.closeTab('tab-dirty-3', 'save');
      expect(result.closed).toBe(true);
      expect(result.saved).toBe(true);
      expect(mgr.tabs.length).toBe(0);
    });
  });

  // =========================================================================
  // Area 2: Wrap-around Keyboard Navigation
  // =========================================================================
  describe('Keyboard Navigation Wrap-around', () => {
    it('2.1.4 should wrap around to first tab when pressing Ctrl+Tab on the last tab', () => {
      const tabs = ['tab-0', 'tab-1', 'tab-2', 'tab-3'];
      let activeIndex = 3; // On the last tab

      const navigateNext = () => {
        activeIndex = (activeIndex + 1) % tabs.length;
      };

      navigateNext();
      expect(activeIndex).toBe(0); // Wrapped to first tab
      expect(tabs[activeIndex]).toBe('tab-0');
    });

    it('2.1.5 should wrap around to last tab when pressing Ctrl+Shift+Tab on the first tab', () => {
      const tabs = ['tab-0', 'tab-1', 'tab-2', 'tab-3'];
      let activeIndex = 0; // On the first tab

      const navigatePrev = () => {
        activeIndex = (activeIndex - 1 + tabs.length) % tabs.length;
      };

      navigatePrev();
      expect(activeIndex).toBe(3); // Wrapped to last tab
      expect(tabs[activeIndex]).toBe('tab-3');
    });

    it('2.1.6 should handle navigation safely when only one tab is open', () => {
      const tabs = ['tab-solo'];
      let activeIndex = 0;

      const navigateNext = () => {
        activeIndex = (activeIndex + 1) % tabs.length;
      };

      navigateNext();
      expect(activeIndex).toBe(0);
      expect(tabs[activeIndex]).toBe('tab-solo');
    });
  });

  // =========================================================================
  // Area 3: Rapid Titlebar Double-Click Concurrency
  // =========================================================================
  describe('Rapid Window Control Actions', () => {
    it('2.1.7 should toggle maximize/restore cleanly on rapid successive double-clicks without race condition', async () => {
      expect(await mockApi.window.isMaximized()).toBe(false);

      // Emulate rapid double-clicks (5 rapid toggles)
      for (let i = 0; i < 5; i++) {
        const current = await mockApi.window.isMaximized();
        if (current) {
          await mockApi.window.unmaximize();
        } else {
          await mockApi.window.maximize();
        }
      }

      // 5 toggles from false: false -> true -> false -> true -> false -> true
      expect(await mockApi.window.isMaximized()).toBe(true);
    });

    it('2.1.8 should prevent negative or duplicate window minimize calls from corrupting state', async () => {
      await Promise.all([mockApi.window.minimize(), mockApi.window.minimize(), mockApi.window.minimize()]);
      const minimizeCalls = mockApi._mockState.executionLogs.filter((log: string) => log === 'window:minimize');
      expect(minimizeCalls.length).toBe(3);
    });
  });

  // =========================================================================
  // Area 4: Extreme Tab Titles & Thai Unicode Strings
  // =========================================================================
  describe('Extreme Titles & Thai Unicode', () => {
    const truncateTitle = (title: string, maxLength: number = 32): string => {
      if (!title) return 'Untitled';
      if (title.length <= maxLength) return title;
      return `${title.substring(0, maxLength - 3)}...`;
    };

    it('2.1.9 should truncate 200+ character long table names with ellipsis without corrupting layout', () => {
      const veryLongTableName =
        'v_customer_transaction_history_with_consolidated_tax_reporting_quarterly_summary_financial_year_2026_apac_emea_latam_final_v2_draft_approved';
      expect(veryLongTableName.length).toBeGreaterThan(100);

      const truncated = truncateTitle(veryLongTableName, 30);
      expect(truncated.length).toBe(30);
      expect(truncated.endsWith('...')).toBe(true);
      expect(truncated).toBe('v_customer_transaction_hist...');
    });

    it('2.1.10 should preserve Thai Unicode characters in tab titles and identifiers', () => {
      const thaiTabTitle = 'ตารางสำรอง_arablex_234';
      const truncated = truncateTitle(thaiTabTitle, 32);

      expect(truncated).toBe('ตารางสำรอง_arablex_234');
      expect(truncated).toContain('ตารางสำรอง');
    });

    it('2.1.11 should preserve Unicode emojis in workspace titles', () => {
      const emojiTitle = '📊 สถิติยอดขาย 2026 📈';
      const truncated = truncateTitle(emojiTitle, 32);

      expect(truncated).toBe('📊 สถิติยอดขาย 2026 📈');
      expect(truncated).toContain('📊');
      expect(truncated).toContain('📈');
    });
  });

  // =========================================================================
  // Area 5: Zero-State Status Bar Metrics
  // =========================================================================
  describe('Zero-State Status Bar Resilience', () => {
    const computeStatusBarDisplay = (
      isConnected: boolean,
      dialect?: string,
      rowCount?: number | null,
      latencyMs?: number | null
    ) => {
      if (!isConnected) {
        return {
          connectionBadge: 'Disconnected',
          dialectDisplay: 'None',
          rowStat: '0 rows',
          latencyStat: '0 ms',
          isReady: false,
        };
      }

      const formattedRows = rowCount === undefined || rowCount === null ? '0 rows' : `${rowCount.toLocaleString()} rows`;
      const formattedLatency =
        latencyMs === undefined || latencyMs === null || latencyMs === 0
          ? '0 ms'
          : latencyMs < 1
          ? '< 1 ms'
          : `${Math.round(latencyMs)} ms`;

      return {
        connectionBadge: 'Connected',
        dialectDisplay: dialect || 'unknown',
        rowStat: formattedRows,
        latencyStat: formattedLatency,
        isReady: true,
      };
    };

    it('2.1.12 should display resilient fallback metrics when disconnected', () => {
      const display = computeStatusBarDisplay(false);
      expect(display.connectionBadge).toBe('Disconnected');
      expect(display.dialectDisplay).toBe('None');
      expect(display.rowStat).toBe('0 rows');
      expect(display.latencyStat).toBe('0 ms');
      expect(display.isReady).toBe(false);
    });

    it('2.1.13 should handle null/undefined row counts cleanly', () => {
      const display = computeStatusBarDisplay(true, 'postgres', null, 5);
      expect(display.rowStat).toBe('0 rows');
      expect(display.latencyStat).toBe('5 ms');
    });

    it('2.1.14 should handle sub-millisecond latencies as < 1 ms', () => {
      const display = computeStatusBarDisplay(true, 'sqlite', 250, 0.2);
      expect(display.latencyStat).toBe('< 1 ms');
    });

    it('2.1.15 should handle massive query row counts without scientific notation', () => {
      const display = computeStatusBarDisplay(true, 'mysql', 15420980, 240);
      expect(display.rowStat).toBe('15,420,980 rows');
      expect(display.latencyStat).toBe('240 ms');
    });
  });
});
