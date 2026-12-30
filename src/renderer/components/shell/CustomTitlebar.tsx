import React from 'react';
import { Database } from 'lucide-react';
import { useTheme } from '../../contexts/ThemeContext';
import { UnwallDbLogo } from '../common/UnwallDbLogo';
import { WindowControls } from './WindowControls';
import './CustomTitlebar.css';

export interface CustomTitlebarProps {
  title?: string;
  environment?: 'dev' | 'staging' | 'prod';
  connectionName?: string;
  /** Where toolbar commands go: "connection / database" */
  target?: string;
  onSearchClick?: () => void;
}

export const CustomTitlebar: React.FC<CustomTitlebarProps> = ({
  title = 'UnwallDB',
  environment,
  connectionName,
  target,
  onSearchClick,
}) => {
  const { theme, resolvedTheme, toggleTheme } = useTheme();

  return (
    <header className="custom-titlebar app-drag-region" data-testid="custom-titlebar">
      {/* Left Section: Brand & Environment Badge */}
      <div className="titlebar-section-left">
        <div className="titlebar-brand" data-testid="titlebar-brand">
          <UnwallDbLogo size={18} className="titlebar-logo-icon" />
          <span className="titlebar-app-name">{title}</span>
        </div>

        {environment && (
          <span
            className="titlebar-env-badge app-no-drag-region"
            data-testid="titlebar-env-badge"
            data-env={environment}
            title={connectionName ? `${connectionName} (${environment})` : environment}
          >
            <span className="env-dot" aria-hidden="true" />
            {environment}
          </span>
        )}
        {target && (
          <span className="titlebar-target-pill" data-testid="titlebar-target-pill" title={`Commands go to ${target}`}>
            <Database size={12} aria-hidden="true" />
            <span>{target}</span>
          </span>
        )}
      </div>

      {/* Center Section: Quick Search Command Trigger */}
      <div className="titlebar-section-center">
        <button
          type="button"
          className="titlebar-search-trigger app-no-drag-region"
          data-testid="titlebar-search-trigger"
          onClick={onSearchClick}
          title="Search tables, queries, or run commands (Ctrl+K)"
          aria-label="Search and Command Palette"
        >
          <svg
            className="search-icon"
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <span className="search-text">Search tables, objects, or commands...</span>
          <kbd className="search-kbd">Ctrl+K</kbd>
        </button>
      </div>

      {/* Right Section: Theme Toggle & Native Window Controls */}
      <div className="titlebar-section-right">
        <button
          type="button"
          className="titlebar-icon-btn app-no-drag-region"
          data-testid="titlebar-theme-toggle"
          onClick={toggleTheme}
          title={`Theme: ${theme} (resolved: ${resolvedTheme}) — Click to toggle`}
          aria-label="Toggle Theme Mode"
        >
          {resolvedTheme === 'dark' ? (
            /* Moon icon */
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          ) : (
            /* Sun icon */
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          )}
        </button>

        {/* Windows 11 Native Controls */}
        <WindowControls />
      </div>
    </header>
  );
};
