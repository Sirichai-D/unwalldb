import React from 'react';
import { Terminal, Table, Layout, Database, List, Search, Network, Activity, ScrollText, X } from 'lucide-react';
import type { WorkspaceTab, EnvironmentType, TabType } from '@shared/types/workspace';
import './TabItem.css';

export interface TabItemProps {
  tab: WorkspaceTab;
  isActive: boolean;
  onSelect: () => void;
  onClose: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export const TabItem: React.FC<TabItemProps> = ({
  tab,
  isActive,
  onSelect,
  onClose,
  onContextMenu,
}) => {
  const getEnvColor = (env: EnvironmentType): string => {
    switch (env) {
      case 'prod':
        return '#d13438'; // Windows 11 Fluent Red (Critical / Production)
      case 'staging':
        return '#d83b01'; // Windows 11 Fluent Amber / Warning
      case 'dev':
      default:
        return '#107c41'; // Windows 11 Fluent Green (Development / Safe)
    }
  };

  const getEnvTitle = (env: EnvironmentType): string => {
    switch (env) {
      case 'prod':
        return 'Production Environment';
      case 'staging':
        return 'Staging Environment';
      case 'dev':
      default:
        return 'Development Environment';
    }
  };

  const renderTypeIcon = (type: TabType) => {
    switch (type) {
      case 'table':
        return <Table size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'designer':
        return <Layout size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'connection':
        return <Database size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'browser':
        return <List size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'find':
        return <Search size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'er':
        return <Network size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'monitor':
        return <Activity size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'history':
        return <ScrollText size={13} className="tab-type-icon" aria-hidden="true" />;
      case 'query':
      default:
        return <Terminal size={13} className="tab-type-icon" aria-hidden="true" />;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect();
    }
  };

  return (
    <div
      className={`tab-item ${isActive ? 'tab-item-active' : ''}`}
      data-testid={`tab-item-${tab.id}`}
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      onClick={onSelect}
      onMouseDown={(e) => {
        if (e.button !== 1) return;
        e.preventDefault(); // no autoscroll
        // preventDefault also keeps the focus where it was: move it, so an open cell editor commits its text
        e.currentTarget.focus();
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        onClose();
      }}
      onContextMenu={onContextMenu}
      onKeyDown={handleKeyDown}
      title={`${tab.title} (${tab.environment})`}
    >
      <span
        className="tab-env-badge"
        data-testid={`tab-env-badge-${tab.id}`}
        style={{ backgroundColor: getEnvColor(tab.environment) }}
        title={getEnvTitle(tab.environment)}
        aria-label={getEnvTitle(tab.environment)}
      />

      <span className="tab-icon-wrapper">{renderTypeIcon(tab.type)}</span>

      <span className="tab-title" data-testid={`tab-title-${tab.id}`}>
        {tab.title}
      </span>

      {tab.isDirty && (
        <span
          className="tab-dirty-indicator"
          data-testid={`tab-dirty-${tab.id}`}
          title="Unsaved changes"
          aria-label="Unsaved changes"
        >
          ●
        </span>
      )}

      <button
        type="button"
        className="tab-close-btn"
        data-testid={`tab-close-${tab.id}`}
        aria-label={`Close ${tab.title}`}
        title={`Close ${tab.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
};
