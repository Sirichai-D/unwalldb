import React, { useEffect, useReducer } from 'react';
import { Terminal, FileCode2, Plus, FolderOpen, Zap, Database, Table2, X, Bot } from 'lucide-react';
import type { ConnectionProfile } from '../../../shared/types/connection';
import { UnwallDbLogo } from '../common/UnwallDbLogo';
import { toWorkspaceEnv } from './ConnectionSidebar';
import {
  clearRecentObjects,
  readRecentObjects,
  removeRecentObject,
  timeAgo,
  type RecentObject,
} from './recent-objects';
import './WelcomeView.css';

const MAX_OPENED = 8;

const isInMemory = (profile: ConnectionProfile) =>
  profile.dialect === 'sqlite' && (profile.filePath || profile.database) === ':memory:';

/** "Shop (localhost:3307)" reads "Shop" in the list; the full name stays in the tooltip */
const shortName = (name: string) => name.replace(/\s*\([^()]*:\d+\)\s*$/, '') || name;

export interface WelcomeViewProps {
  profiles: ConnectionProfile[];
  /** Empty until it is known */
  version: string;
  onAboutClick: () => void;
  onOpenRecentObject: (profile: ConnectionProfile, item: RecentObject) => void;
  onNewConnection: () => void;
  onOpenSqliteFile: (filePath: string) => void;
  onQuickSqliteDemo: () => void;
  onNewQuery: () => void;
  onOpenSqlFile: () => void;
  onOpenCommandPalette: () => void;
  onOpenAiSettings: () => void;
}

export const WelcomeView: React.FC<WelcomeViewProps> = ({
  profiles,
  version,
  onAboutClick,
  onOpenRecentObject,
  onNewConnection,
  onOpenSqliteFile,
  onQuickSqliteDemo,
  onNewQuery,
  onOpenSqlFile,
  onOpenCommandPalette,
  onOpenAiSettings,
}) => {
  // The list is read on every render: after a change to it, and as "2 min ago" goes on counting
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, []);

  const opened = readRecentObjects()
    .flatMap((item) => {
      const profile = profiles.find((p) => p.id === item.profileId);
      // what was in memory is gone once it is disconnected
      return profile && !isInMemory(profile) ? [{ profile, item }] : [];
    })
    .slice(0, MAX_OPENED);

  const handlePickSqlite = async () => {
    if (!window.unwalldbApi?.dialog?.pickOpenFile) return;
    const res = await window.unwalldbApi.dialog.pickOpenFile({
      title: 'Open SQLite Database File',
      filters: [
        { name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (!res.canceled && res.filePath) {
      onOpenSqliteFile(res.filePath);
    }
  };

  return (
    <div className="welcome-view" data-testid="welcome-view">
      <div className="welcome-container">
        <div className="welcome-hero">
          <div className="welcome-hero-header">
            <UnwallDbLogo size={32} className="welcome-logo" />
            <h1 className="welcome-title">UnwallDB</h1>
          </div>
          <p className="welcome-subtitle">MySQL · PostgreSQL · SQLite · MongoDB</p>
        </div>

        <section className="welcome-section">
          <h2 className="welcome-section-title">Start</h2>
          <div className="welcome-start-list">
            <button type="button" className="welcome-start-item" onClick={onNewQuery} data-testid="welcome-new-query-btn">
              <Terminal size={16} />
              <span>New SQL Query</span>
              <kbd className="welcome-kbd">Ctrl+T</kbd>
            </button>
            <button type="button" className="welcome-start-item" onClick={onOpenSqlFile} data-testid="welcome-open-sql-btn">
              <FileCode2 size={16} />
              <span>Open SQL File…</span>
            </button>
            <button
              type="button"
              className="welcome-start-item"
              onClick={onNewConnection}
              data-testid="welcome-new-connection-btn"
            >
              <Plus size={16} />
              <span>New Connection</span>
            </button>
            <button
              type="button"
              className="welcome-start-item"
              onClick={() => void handlePickSqlite()}
              data-testid="welcome-open-sqlite-btn"
            >
              <FolderOpen size={16} />
              <span>Open SQLite File…</span>
            </button>
            <button
              type="button"
              className="welcome-start-item"
              onClick={onOpenAiSettings}
              data-testid="welcome-ai-settings-btn"
            >
              <Bot size={16} />
              <span>AI Settings…</span>
            </button>
            <hr className="welcome-divider" />
            {profiles.length === 0 ? (
              <button
                type="button"
                className="welcome-start-item"
                onClick={onQuickSqliteDemo}
                data-testid="welcome-quick-sqlite-btn"
              >
                <Zap size={16} />
                <span>
                  Quick SQLite
                  <span className="welcome-start-desc">A temporary database, gone when the app closes</span>
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="welcome-link"
                onClick={onQuickSqliteDemo}
                data-testid="welcome-quick-sqlite-btn"
              >
                Try temporary SQLite demo
              </button>
            )}
          </div>
        </section>

        <section className="welcome-section">
          <div className="welcome-section-header">
            <h2 className="welcome-section-title">Recently Opened</h2>
            {opened.length > 0 && (
              <button
                type="button"
                className="welcome-link"
                onClick={() => {
                  clearRecentObjects();
                  refresh();
                }}
                data-testid="welcome-opened-clear"
              >
                Clear
              </button>
            )}
          </div>
          {opened.length === 0 ? (
            <div className="welcome-opened-empty" data-testid="welcome-opened-empty">
              <p>Tables and databases you open will appear here for quick access.</p>
              <p>Double-click a connection in the sidebar to start browsing.</p>
            </div>
          ) : (
            <div className="welcome-opened-list">
              {opened.map(({ profile, item }) => {
                const path = [profile.id, item.database, ...(item.table ? [item.table] : [])].join('/');
                const Icon = item.table ? Table2 : Database;
                const environment = toWorkspaceEnv(profile.environment);
                return (
                  <div key={path} className="welcome-opened-row">
                    <button
                      type="button"
                      className="welcome-opened-item"
                      onClick={() => onOpenRecentObject(profile, item)}
                      data-testid={`welcome-opened-${path}`}
                    >
                      <span className="welcome-opened-line">
                        <Icon size={15} />
                        <span className="welcome-opened-name">{item.table ?? item.database}</span>
                        <span className="env-dot" data-env={environment} title={`Environment: ${environment}`} />
                        <span
                          className="welcome-opened-where"
                          title={item.table ? `${profile.name} › ${item.database}` : profile.name}
                        >
                          {shortName(profile.name)}
                          {item.table && ` › ${item.database}`}
                        </span>
                        <span className="welcome-opened-time">{timeAgo(item.time)}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="welcome-opened-remove"
                      aria-label="Remove from recently opened"
                      title="Remove from recently opened"
                      onClick={() => {
                        removeRecentObject(item);
                        refresh();
                      }}
                      data-testid={`welcome-opened-remove-${path}`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <footer className="welcome-footer">
        <div className="welcome-shortcuts">
          <button
            type="button"
            className="welcome-shortcut"
            onClick={onOpenCommandPalette}
            data-testid="welcome-command-palette-btn"
          >
            <kbd className="welcome-kbd">Ctrl+K</kbd> Command Palette
          </button>
          <span aria-hidden="true">·</span>
          <span className="welcome-shortcut">
            <kbd className="welcome-kbd">Ctrl+T</kbd> New Query
          </span>
          <span aria-hidden="true">·</span>
          <span className="welcome-shortcut">
            <kbd className="welcome-kbd">Ctrl+W</kbd> Close Tab
          </span>
        </div>
        {version && (
          <button type="button" className="welcome-credit" onClick={onAboutClick} data-testid="welcome-credit">
            UnwallDB v{version} · Sirichai Duangngoen & Pharadee Pantewan · MIT
          </button>
        )}
      </footer>
    </div>
  );
};
