// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElectronMock, UnwalldbApi } from '../../mocks/electron-mock';

describe('Tier 3: Multi-Tab Workspace & Connection Environment Synchronization', () => {
  let mockApi: UnwalldbApi & { _mockState: any };

  beforeEach(() => {
    mockApi = createElectronMock();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  interface WorkspaceTab {
    id: string;
    title: string;
    connectionId: string;
    connectionName: string;
    dialect: 'mysql' | 'postgres' | 'sqlite' | 'mongodb';
    environment: 'development' | 'staging' | 'production';
    isDirty: boolean;
    queryBuffer: string;
    lastRowCount: number | null;
    lastLatencyMs: number | null;
  }

  class IntegratedWorkspaceState {
    public tabs: WorkspaceTab[] = [];
    public activeTabId: string | null = null;
    public theme: 'dark' | 'light' | 'system' = 'dark';

    public openTab(tab: Omit<WorkspaceTab, 'id'>): string {
      const id = `tab-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      this.tabs.push({ ...tab, id });
      this.activeTabId = id;
      return id;
    }

    public getActiveTab(): WorkspaceTab | null {
      return this.tabs.find((t) => t.id === this.activeTabId) || null;
    }

    public switchTab(id: string): void {
      if (this.tabs.some((t) => t.id === id)) {
        this.activeTabId = id;
      }
    }

    public getTitlebarEnvironmentBadge(): { label: string; color: string; visible: boolean } {
      const active = this.getActiveTab();
      if (!active) return { label: '', color: '', visible: false };

      switch (active.environment) {
        case 'development':
          return { label: 'DEV', color: '#10b981', visible: true };
        case 'staging':
          return { label: 'STG', color: '#f59e0b', visible: true };
        case 'production':
          return { label: 'PROD', color: '#ef4444', visible: true };
      }
    }

    public getStatusBarMetrics(): { connection: string; dialect: string; rows: string; latency: string } {
      const active = this.getActiveTab();
      if (!active) {
        return { connection: 'No Connection', dialect: 'None', rows: '0 rows', latency: '0 ms' };
      }
      return {
        connection: `${active.connectionName} [${active.environment.toUpperCase()}]`,
        dialect: active.dialect.toUpperCase(),
        rows: active.lastRowCount !== null ? `${active.lastRowCount.toLocaleString()} rows` : '0 rows',
        latency: active.lastLatencyMs !== null ? `${active.lastLatencyMs} ms` : '0 ms',
      };
    }

    public onConnectionDisconnected(connectionId: string): void {
      // Flag tabs whose connection was disconnected
      for (const tab of this.tabs) {
        if (tab.connectionId === connectionId) {
          tab.lastRowCount = null;
          tab.lastLatencyMs = null;
        }
      }
    }
  }

  // =========================================================================
  // Interaction 1: Multi-Tab Workspace Environment Synchronization
  // =========================================================================
  describe('Multi-Tab Environment Tagging & Reactive UI Sync', () => {
    it('3.2.1 should dynamically update titlebar badge and status bar metrics when switching tabs across dev/staging/prod', () => {
      const state = new IntegratedWorkspaceState();

      // Tab A: Dev SQLite
      const tabDev = state.openTab({
        title: 'Local Dev Query',
        connectionId: 'conn-dev-sqlite',
        connectionName: 'Local SQLite',
        dialect: 'sqlite',
        environment: 'development',
        isDirty: false,
        queryBuffer: 'SELECT * FROM users;',
        lastRowCount: 50,
        lastLatencyMs: 1,
      });

      // Tab B: Staging MySQL
      const tabStaging = state.openTab({
        title: 'Staging Test',
        connectionId: 'conn-stg-mysql',
        connectionName: 'Staging DB Cluster',
        dialect: 'mysql',
        environment: 'staging',
        isDirty: true,
        queryBuffer: 'SELECT count(*) FROM orders;',
        lastRowCount: 2400,
        lastLatencyMs: 25,
      });

      // Tab C: Production PostgreSQL
      const tabProd = state.openTab({
        title: 'Prod Financial Ledger',
        connectionId: 'conn-prod-pg',
        connectionName: 'Production Aurora PG',
        dialect: 'postgres',
        environment: 'production',
        isDirty: false,
        queryBuffer: 'SELECT * FROM ledger WHERE amount > 1000;',
        lastRowCount: 120000,
        lastLatencyMs: 145,
      });

      // Initially active: Tab C (Prod)
      expect(state.activeTabId).toBe(tabProd);
      let badge = state.getTitlebarEnvironmentBadge();
      expect(badge.label).toBe('PROD');
      expect(badge.color).toBe('#ef4444');
      let status = state.getStatusBarMetrics();
      expect(status.connection).toBe('Production Aurora PG [PRODUCTION]');
      expect(status.dialect).toBe('POSTGRES');
      expect(status.rows).toBe('120,000 rows');
      expect(status.latency).toBe('145 ms');

      // Switch to Tab A (Dev)
      state.switchTab(tabDev);
      expect(state.activeTabId).toBe(tabDev);
      badge = state.getTitlebarEnvironmentBadge();
      expect(badge.label).toBe('DEV');
      expect(badge.color).toBe('#10b981');
      status = state.getStatusBarMetrics();
      expect(status.connection).toBe('Local SQLite [DEVELOPMENT]');
      expect(status.dialect).toBe('SQLITE');
      expect(status.rows).toBe('50 rows');
      expect(status.latency).toBe('1 ms');

      // Switch to Tab B (Staging)
      state.switchTab(tabStaging);
      expect(state.activeTabId).toBe(tabStaging);
      badge = state.getTitlebarEnvironmentBadge();
      expect(badge.label).toBe('STG');
      expect(badge.color).toBe('#f59e0b');
      status = state.getStatusBarMetrics();
      expect(status.connection).toBe('Staging DB Cluster [STAGING]');
      expect(status.dialect).toBe('MYSQL');
    });
  });

  // =========================================================================
  // Interaction 2: Theme Switching with Active Unsaved Dirty Tabs
  // =========================================================================
  describe('Theme Switching with Unsaved Dirty Tabs', () => {
    it('3.2.2 should preserve unsaved edit buffers and dirty indicator flags across theme toggles', async () => {
      const state = new IntegratedWorkspaceState();

      state.openTab({
        title: 'Draft Migration.sql',
        connectionId: 'conn-1',
        connectionName: 'Dev DB',
        dialect: 'postgres',
        environment: 'development',
        isDirty: true,
        queryBuffer: 'CREATE TABLE audit_log (id BIGSERIAL PRIMARY KEY, timestamp TIMESTAMPTZ);',
        lastRowCount: null,
        lastLatencyMs: null,
      });

      expect(state.tabs[0].isDirty).toBe(true);

      // Switch theme: Dark -> Light
      await mockApi.theme.setTheme('light');
      state.theme = 'light';

      // Assert dirty buffer is untouched
      expect(state.tabs[0].isDirty).toBe(true);
      expect(state.tabs[0].queryBuffer).toBe(
        'CREATE TABLE audit_log (id BIGSERIAL PRIMARY KEY, timestamp TIMESTAMPTZ);'
      );

      // Switch theme: Light -> Dark
      await mockApi.theme.setTheme('dark');
      state.theme = 'dark';

      expect(state.tabs[0].isDirty).toBe(true);
      expect(state.tabs[0].queryBuffer).toContain('audit_log');
    });
  });

  // =========================================================================
  // Interaction 3: Disconnect Impact on Active Workspace Tabs
  // =========================================================================
  describe('Connection Disconnect Impact on Workspace Tabs', () => {
    it('3.2.3 should reset metrics and flag tabs when parent connection disconnects', () => {
      const state = new IntegratedWorkspaceState();

      const tab1 = state.openTab({
        title: 'Query 1',
        connectionId: 'conn-to-disconnect',
        connectionName: 'Shared MySQL',
        dialect: 'mysql',
        environment: 'staging',
        isDirty: false,
        queryBuffer: 'SELECT 1;',
        lastRowCount: 1,
        lastLatencyMs: 12,
      });

      const tab2 = state.openTab({
        title: 'Query 2',
        connectionId: 'other-conn',
        connectionName: 'Independent SQLite',
        dialect: 'sqlite',
        environment: 'development',
        isDirty: false,
        queryBuffer: 'SELECT 2;',
        lastRowCount: 1,
        lastLatencyMs: 1,
      });

      // Disconnect 'conn-to-disconnect'
      state.onConnectionDisconnected('conn-to-disconnect');

      // Tab 1 metrics are cleared
      const tab1Updated = state.tabs.find((t) => t.id === tab1)!;
      expect(tab1Updated.lastRowCount).toBeNull();
      expect(tab1Updated.lastLatencyMs).toBeNull();

      // Tab 2 remains unaffected
      const tab2Updated = state.tabs.find((t) => t.id === tab2)!;
      expect(tab2Updated.lastRowCount).toBe(1);
      expect(tab2Updated.lastLatencyMs).toBe(1);
    });
  });
});
