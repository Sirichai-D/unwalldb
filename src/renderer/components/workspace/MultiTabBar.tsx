import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { TabItem } from './TabItem';
import './MultiTabBar.css';

export interface MultiTabBarProps {
  onNewTab?: () => void;
}

export const MultiTabBar: React.FC<MultiTabBarProps> = ({ onNewTab }) => {
  const { tabs, activeTabId, openTab, switchTab, requestCloseTab, requestCloseOtherTabs, requestCloseAllTabs } =
    useWorkspace();
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // keep the menu inside the window
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const { width, height } = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - height - 8))}px`;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [menu]);

  const renderMenuItem = (label: string, action: () => Promise<boolean>, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      disabled={disabled}
      onClick={() => {
        setMenu(null);
        void action();
      }}
    >
      {label}
    </button>
  );

  const handleNewTab = () => {
    if (onNewTab) {
      onNewTab();
      return;
    }
    const queryCount = tabs.filter((t) => t.type === 'query').length;
    openTab({
      title: `Query ${queryCount + 1}`,
      type: 'query',
      environment: 'dev',
    });
  };

  return (
    <>
      <div
        className="multi-tab-bar"
        data-testid="multi-tab-bar"
        role="tablist"
        aria-label="Workspace Tabs"
      >
        <div className="multi-tab-container">
          {tabs.map((tab) => (
            <TabItem
              key={tab.id}
              tab={tab}
              isActive={tab.id === activeTabId}
              onSelect={() => switchTab(tab.id)}
              onClose={() => {
                void requestCloseTab(tab.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
            />
          ))}
        </div>
        <button
          type="button"
          className="tab-add-btn"
          data-testid="tab-add-button"
          title="New Query (Ctrl+T)"
          aria-label="Open New Query Tab"
          onClick={handleNewTab}
        >
          <Plus size={14} />
        </button>
      </div>
      {menu && (
        <div
          ref={menuRef}
          className="grid-context-menu tab-context-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          data-testid="tab-context-menu"
        >
          {renderMenuItem('Close', () => requestCloseTab(menu.tabId))}
          {renderMenuItem('Close Others', () => requestCloseOtherTabs(menu.tabId), tabs.length === 1)}
          {renderMenuItem('Close All', requestCloseAllTabs)}
        </div>
      )}
    </>
  );
};
