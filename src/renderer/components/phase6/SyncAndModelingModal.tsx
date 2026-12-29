import React, { useState, useEffect } from 'react';
import { GitCompare, Database, Network, BarChart3, X, Maximize2, Minimize2 } from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { DialogShell } from '../common';
import { useStructureSyncScreen } from './StructureSyncScreen';
import { useDataSyncScreen } from './DataSyncScreen';
import { useErModelScreen } from './ErModelScreen';
import { useProfileScreen } from './ProfileScreen';
import type { SyncScreen } from './screen-shared';
import './phase6.css';

export interface SyncAndModelingModalProps {
  isOpen: boolean;
  sessionId: string;
  database: string;
  dialect: DatabaseDialect;
  initialTab?: 'structure' | 'data' | 'er' | 'profile';
  mode?: 'sync' | 'model' | 'profile' | 'all';
  onClose: () => void;
}

type SyncTab = 'structure' | 'data' | 'er' | 'profile';

export const SyncAndModelingModal: React.FC<SyncAndModelingModalProps> = ({
  isOpen,
  sessionId,
  database,
  dialect,
  initialTab = 'structure',
  mode = 'all',
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SyncTab>(initialTab);
  const [executing, setExecuting] = useState<SyncScreen | null>(null);
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [winPos, setWinPos] = useState<{ left: number; top: number }>({ left: 140, top: 64 });
  const [winSize, setWinSize] = useState<{ width: number; height: number }>({ width: 1000, height: 640 });
  const [draggingWindow, setDraggingWindow] = useState<{
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
  } | null>(null);
  const [resizingWindow, setResizingWindow] = useState<{
    dir: 'e' | 's' | 'se';
    startX: number;
    startY: number;
    origWidth: number;
    origHeight: number;
  } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, sessionId, database, initialTab]);

  // Each screen is called whatever the tab, so that its results outlive a change of tab
  const screen = { isOpen, sessionId, database, initialTab };
  const structure = useStructureSyncScreen({ ...screen, executing, setExecuting });
  const data = useDataSyncScreen({ ...screen, executing, setExecuting });
  const er = useErModelScreen({ ...screen, dialect, active: activeTab === 'er' });
  const profile = useProfileScreen({ ...screen, active: activeTab === 'profile' });
  const isBusy = structure.isBusy || data.isBusy || er.isBusy || profile.isBusy;

  useEffect(() => {
    if (!draggingWindow) return;
    const onMove = (e: MouseEvent) => {
      setWinPos({
        left: Math.max(0, draggingWindow.origLeft + (e.clientX - draggingWindow.startX)),
        top: Math.max(0, draggingWindow.origTop + (e.clientY - draggingWindow.startY)),
      });
    };
    const onUp = () => setDraggingWindow(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingWindow]);

  useEffect(() => {
    if (!resizingWindow) return;
    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - resizingWindow.startX;
      const dy = e.clientY - resizingWindow.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth - 16 : 1600;
      const maxH = typeof window !== 'undefined' ? window.innerHeight - 40 : 1000;
      setWinSize((prev) => ({
        width:
          resizingWindow.dir === 'e' || resizingWindow.dir === 'se'
            ? Math.max(620, Math.min(maxW, resizingWindow.origWidth + dx))
            : prev.width,
        height:
          resizingWindow.dir === 's' || resizingWindow.dir === 'se'
            ? Math.max(420, Math.min(maxH, resizingWindow.origHeight + dy))
            : prev.height,
      }));
    };
    const onUp = () => setResizingWindow(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingWindow]);

  if (!isOpen) return null;

  const showSyncTabs = mode === 'all' || mode === 'sync';
  const showModelTab = mode === 'all' || mode === 'model';
  const showProfileTab = mode === 'all' || mode === 'profile';

  const modalTitleText =
    mode === 'sync'
      ? 'Structure & Data Synchronize'
      : mode === 'model'
        ? 'Database Model & ER Diagram'
        : mode === 'profile'
          ? 'Column Profiling & Data Analysis'
          : 'Sync, ER Diagram & Column Profiling';

  const modalInnerContent = (
    <>
      {(mode === 'all' || mode === 'sync') && (
        <div className="p6-tabs-bar" role="tablist">
          {showSyncTabs && (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'structure'}
                className={`p6-tab-btn ${activeTab === 'structure' ? 'active' : ''}`}
                onClick={() => setActiveTab('structure')}
                data-testid="tab-structure-sync"
              >
                <GitCompare size={14} /> Structure Sync
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'data'}
                className={`p6-tab-btn ${activeTab === 'data' ? 'active' : ''}`}
                onClick={() => setActiveTab('data')}
                data-testid="tab-data-sync"
              >
                <Database size={14} /> Data Sync
              </button>
            </>
          )}
          {showModelTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'er'}
              className={`p6-tab-btn ${activeTab === 'er' ? 'active' : ''}`}
              onClick={() => setActiveTab('er')}
              data-testid="tab-er-diagram"
            >
              <Network size={14} /> ER Diagram &amp; Dictionary
            </button>
          )}
          {showProfileTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              className={`p6-tab-btn ${activeTab === 'profile' ? 'active' : ''}`}
              onClick={() => setActiveTab('profile')}
              data-testid="tab-column-profile"
            >
              <BarChart3 size={14} /> Column Profiling
            </button>
          )}
        </div>
      )}

      {activeTab === 'structure' && structure.view}
      {activeTab === 'data' && data.view}
      {activeTab === 'er' && er.view}
      {activeTab === 'profile' && profile.view}
    </>
  );

  if (mode === 'model') {
    return (
      <div
        className={`p6-floating-window ${isMaximized ? 'maximized' : ''}`}
        style={
          isMaximized
            ? undefined
            : {
                left: `${winPos.left}px`,
                top: `${winPos.top}px`,
                width: `${winSize.width}px`,
                height: `${winSize.height}px`,
              }
        }
        role="dialog"
        aria-modal={isMaximized}
        aria-labelledby="sync-modeling-modal-title"
        data-testid="sync-modeling-modal"
      >
        <div
          className="p6-floating-header"
          onMouseDown={(e) => {
            if (isMaximized || (e.target as HTMLElement).closest('button')) return;
            setDraggingWindow({
              startX: e.clientX,
              startY: e.clientY,
              origLeft: winPos.left,
              origTop: winPos.top,
            });
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <h2 id="sync-modeling-modal-title" className="p6-modal-title">
              <Network size={16} />
              {modalTitleText}
              <span className="p6-dialect-badge">{dialect}</span>
            </h2>
            <div style={{ fontSize: 12, color: 'var(--fluent-text-secondary)' }}>
              Database: {database || 'Active Connection'} ({dialect})
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="p6-close-btn"
              onClick={() => setIsMaximized((m) => !m)}
              title={isMaximized ? 'Restore window size' : 'Maximize window'}
              aria-label={isMaximized ? 'Restore window size' : 'Maximize window'}
              data-testid="p6-er-maximize-btn"
            >
              {isMaximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
            <button
              type="button"
              className="p6-close-btn"
              onClick={() => {
                if (!isBusy) onClose();
              }}
              disabled={isBusy}
              title="Close"
              aria-label="Close"
              data-testid="p6-sync-close-btn"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="p6-floating-body">{modalInnerContent}</div>
        {!isMaximized && (
          <>
            <div
              className="p6-floating-resize-e"
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingWindow({ dir: 'e', startX: e.clientX, startY: e.clientY, origWidth: winSize.width, origHeight: winSize.height });
              }}
            />
            <div
              className="p6-floating-resize-s"
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingWindow({ dir: 's', startX: e.clientX, startY: e.clientY, origWidth: winSize.width, origHeight: winSize.height });
              }}
            />
            <div
              className="p6-floating-resize-se"
              title="Drag to resize window"
              data-testid="p6-er-resize-se"
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingWindow({ dir: 'se', startX: e.clientX, startY: e.clientY, origWidth: winSize.width, origHeight: winSize.height });
              }}
            />
          </>
        )}
      </div>
    );
  }

  return (
    <>
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {mode === 'profile' ? <BarChart3 size={16} /> : <GitCompare size={16} />}
          {modalTitleText}
          {/* Column Profiling picks its own connection and database */}
          {mode !== 'profile' && <span className="p6-dialect-badge">{dialect}</span>}
        </span>
      }
      titleId="sync-modeling-modal-title"
      size="lg"
      targetSummary={mode === 'profile' ? undefined : `Database: ${database || 'Active Connection'} (${dialect})`}
      isBusy={isBusy}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isBusy) onClose();
      }}
      dataTestId="sync-modeling-modal"
      className={activeTab === 'er' ? 'p6-er-shell' : ''}
      closeButtonTestId="p6-sync-close-btn"
      footer={
        <button type="button" className="p6-btn" onClick={onClose} disabled={isBusy}>
          Close
        </button>
      }
    >
      {modalInnerContent}
    </DialogShell>
    {structure.confirm}
    {data.confirm}
    </>
  );
};
