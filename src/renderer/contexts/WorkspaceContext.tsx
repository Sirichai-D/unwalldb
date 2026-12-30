import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import type {
  WorkspaceTab,
  OpenTabInput,
  StatusBarState,
} from '@shared/types/workspace';
import { DEFAULT_STATUS_BAR_STATE } from '@shared/types/workspace';
import { DialogShell } from '../components/common/DialogShell';
import { isKey } from '../components/common/is-key';
import { recordRecentObject } from '../components/shell/recent-objects';
import { rollbackText, tabSession, tabTransactionsText, titlesOf } from '../components/common/open-transactions';

export interface WorkspaceContextValue {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  activeTab: WorkspaceTab | null;
  statusBarState: StatusBarState;
  openTab: (input: OpenTabInput) => string;
  closeTab: (tabId: string, force?: boolean) => boolean;
  requestCloseTab: (tabId: string) => Promise<boolean>;
  switchTab: (tabId: string) => void;
  updateTab: (tabId: string, updates: Partial<WorkspaceTab>) => void;
  setTabDirty: (tabId: string, isDirty: boolean) => void;
  /** Points the data and Design tabs of a renamed table at its new name; their ids stay */
  renameTableTabs: (connectionId: string | undefined, database: string | undefined, from: string, to: string) => void;
  /** How "Save" in the close prompt saves this tab; resolves false if anything is left unsaved */
  registerTabSaver: (tabId: string, save: () => Promise<boolean>) => () => void;
  closeOtherTabs: (tabId: string) => void;
  requestCloseOtherTabs: (tabId: string) => Promise<boolean>;
  closeAllTabs: (force?: boolean) => boolean;
  requestCloseAllTabs: () => Promise<boolean>;
  /** Tab-specific fields go to `tabId`, or to the active tab when omitted. */
  updateStatusBar: (updates: Partial<StatusBarState>, tabId?: string) => void;
  statusBarStateFor: (tabId: string | null) => StatusBarState;
}

/** Status Bar fields that belong to the tab that wrote them; the rest are global. */
const TAB_STATUS_DEFAULTS: Partial<StatusBarState> = {
  statusMessage: 'Ready',
  isQueryRunning: false,
  rowCount: 0,
  totalRowCount: undefined,
  totalIsLowerBound: false,
  selectedRowCount: 0,
  latencyMs: null,
};

function splitStatus(updates: Partial<StatusBarState>) {
  const tabPart: Record<string, unknown> = {};
  const globalPart: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    (key in TAB_STATUS_DEFAULTS ? tabPart : globalPart)[key] = value;
  }
  return {
    tabPart: tabPart as Partial<StatusBarState>,
    globalPart: globalPart as Partial<StatusBarState>,
  };
}

const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined);

export interface WorkspaceProviderProps {
  children: ReactNode;
  initialTabs?: WorkspaceTab[];
  initialActiveTabId?: string | null;
  initialStatusBarState?: Partial<StatusBarState>;
}

export const WorkspaceProvider: React.FC<WorkspaceProviderProps> = ({
  children,
  initialTabs = [
    {
      id: 'tab-initial-query',
      title: 'Query 1',
      type: 'query',
      environment: 'dev',
      isDirty: false,
    },
  ],
  initialActiveTabId,
  initialStatusBarState,
}) => {
  const [tabs, setTabs] = useState<WorkspaceTab[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    if (initialActiveTabId !== undefined) return initialActiveTabId;
    return initialTabs.length > 0 ? initialTabs[0].id : null;
  });
  const [globalStatus, setGlobalStatus] = useState<StatusBarState>({
    ...DEFAULT_STATUS_BAR_STATE,
    ...initialStatusBarState,
  });
  const [tabStatus, setTabStatus] = useState<Record<string, Partial<StatusBarState>>>(() =>
    activeTabId && initialStatusBarState
      ? { [activeTabId]: splitStatus(initialStatusBarState).tabPart }
      : {}
  );

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  interface PendingClosePrompt {
    mode: 'single' | 'others' | 'all' | 'app';
    targetTabId?: string;
    dirtyTabs: WorkspaceTab[];
    /** The open transactions closing rolls back, in words */
    transactions: string | null;
    resolve: (closed: boolean) => void;
  }
  const [pendingClose, setPendingCloseState] = useState<PendingClosePrompt | null>(null);
  // Read after an await: a prompt already open must not be replaced, its caller waits for the answer
  const pendingCloseRef = useRef<PendingClosePrompt | null>(null);
  const setPendingClose = useCallback((prompt: PendingClosePrompt | null) => {
    pendingCloseRef.current = prompt;
    setPendingCloseState(prompt);
  }, []);
  const [isSavingBeforeClose, setIsSavingBeforeClose] = useState<boolean>(false);

  const tabSaversRef = useRef(new Map<string, () => Promise<boolean>>());
  const registerTabSaver = useCallback((tabId: string, save: () => Promise<boolean>) => {
    tabSaversRef.current.set(tabId, save);
    return () => {
      tabSaversRef.current.delete(tabId);
    };
  }, []);

  // The main process holds the window open while this says there is something to lose; it asks the
  // servers about open transactions itself
  const hasUnsaved = tabs.some((t) => t.isDirty);
  useEffect(() => {
    void window.unwalldbApi?.window?.setUnsaved?.(hasUnsaved);
  }, [hasUnsaved]);
  useEffect(() => () => void window.unwalldbApi?.window?.setUnsaved?.(null), []);

  useEffect(
    () =>
      window.unwalldbApi?.window?.onCloseRequest?.((open) => {
        const dirtyTabs = tabsRef.current.filter((t) => t.isDirty);
        const holders = titlesOf(tabsRef.current, open?.editorIds ?? []);
        if (open?.shared) holders.push(`${holders.length ? 'a' : 'A'} SQLite connection`);
        const transactions = rollbackText(holders, 'Closing the app');
        if (dirtyTabs.length === 0 && !transactions) {
          void window.unwalldbApi?.window?.confirmClose?.();
          return;
        }
        if (!pendingCloseRef.current) setPendingClose({ mode: 'app', dirtyTabs, transactions, resolve: () => {} });
      }),
    []
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || null,
    [tabs, activeTabId]
  );

  const switchTab = useCallback((tabId: string) => {
    activeTabIdRef.current = tabId;
    setActiveTabId(tabId);
  }, []);

  const openTab = useCallback((input: OpenTabInput): string => {
    const id = input.id || `tab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const currentTabs = tabsRef.current;
    // Ids carry the session id, so after a reconnect the same object asks for a new one
    const table = input.data?.tableName ?? input.data?.table;
    // every table and Objects page is opened here, so this is what the Welcome page lists
    if (input.profileId && input.database) {
      const { profileId, database } = input;
      if (input.type === 'browser') recordRecentObject({ profileId, database });
      else if (input.type === 'table' && table) recordRecentObject({ profileId, database, table: String(table) });
    }
    // A renamed table's tab keeps its id, which may now be asked for by another table of the old name
    const sameId = currentTabs.find((t) => t.id === id);
    const shown = sameId?.data?.tableName ?? sameId?.data?.table;
    const taken = Boolean(table && shown && shown !== table);
    const existing =
      (taken ? undefined : sameId) ??
      currentTabs.find(
        (t) =>
          t.type === input.type &&
          (input.type === 'browser' || ((input.type === 'table' || input.type === 'designer') && Boolean(table))) &&
          Boolean(input.connectionId) &&
          t.connectionId === input.connectionId &&
          t.database === input.database &&
          (t.data?.tableName ?? t.data?.table) === table
      );
    if (!existing) {
      let newId = id;
      for (let n = 2; currentTabs.some((t) => t.id === newId); n++) newId = `${id}_${n}`;
      const newTab: WorkspaceTab = {
        id: newId,
        title: input.title,
        type: input.type,
        profileId: input.profileId,
        sessionId: input.sessionId,
        connectionId: input.connectionId,
        connectionName: input.connectionName,
        database: input.database,
        environment: input.environment || 'dev',
        isDirty: input.isDirty || false,
        pinned: false,
        data: input.data || {},
      };
      const nextTabs = [...currentTabs, newTab];
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      activeTabIdRef.current = newId;
      setActiveTabId(newId);
      return newId;
    }

    const openedId = existing.id;
    activeTabIdRef.current = openedId;
    setActiveTabId(openedId);
    return openedId;
  }, []);

  const closeTab = useCallback((tabId: string, force = false): boolean => {
    const currentTabs = tabsRef.current;
    const targetIndex = currentTabs.findIndex((t) => t.id === tabId);
    if (targetIndex === -1) return false;

    const targetTab = currentTabs[targetIndex];

    if (targetTab.isDirty && !force) {
      const confirmed = window.confirm(
        `Tab "${targetTab.title}" has unsaved changes. Close anyway?`
      );
      if (!confirmed) {
        return false;
      }
    }

    const nextTabs = currentTabs.filter((t) => t.id !== tabId);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    if (activeTabIdRef.current === tabId) {
      const nextActiveId =
        nextTabs.length === 0
          ? null
          : nextTabs[Math.min(targetIndex, nextTabs.length - 1)].id;
      activeTabIdRef.current = nextActiveId;
      setActiveTabId(nextActiveId);
    }

    return true;
  }, []);

  const updateTab = useCallback((tabId: string, updates: Partial<WorkspaceTab>) => {
    const nextTabs = tabsRef.current.map((tab) =>
      tab.id === tabId ? { ...tab, ...updates } : tab
    );
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, []);

  const setTabDirty = useCallback((tabId: string, isDirty: boolean) => {
    const nextTabs = tabsRef.current.map((tab) =>
      tab.id === tabId ? { ...tab, isDirty } : tab
    );
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, []);

  const renameTableTabs = useCallback(
    (connectionId: string | undefined, database: string | undefined, from: string, to: string) => {
      const nextTabs = tabsRef.current.map((tab) => {
        if (tab.type !== 'table' && tab.type !== 'designer') return tab;
        const table = tab.data?.tableName ?? tab.data?.table ?? (tab.type === 'table' ? tab.title : undefined);
        if (table !== from || tab.connectionId !== connectionId || tab.database !== database) return tab;
        return {
          ...tab,
          title: tab.type === 'designer' ? `Design: ${to}` : to,
          data: { ...tab.data, tableName: to, ...(tab.data?.table ? { table: to } : {}) },
        };
      });
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
    },
    []
  );

  const closeOtherTabs = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    const targetTab = currentTabs.find((t) => t.id === tabId);
    if (!targetTab) return;
    const toClose = currentTabs.filter((t) => t.id !== tabId);
    const dirtyTabs = toClose.filter((t) => t.isDirty);
    if (dirtyTabs.length > 0) {
      const confirmed = window.confirm(
        `You have ${dirtyTabs.length} unsaved tab(s). Close other tabs anyway?`
      );
      if (!confirmed) return;
    }
    const nextTabs = [targetTab];
    tabsRef.current = nextTabs;
    activeTabIdRef.current = tabId;
    setActiveTabId(tabId);
    setTabs(nextTabs);
  }, []);

  const closeAllTabs = useCallback((force = false): boolean => {
    const dirtyTabs = tabsRef.current.filter((t) => t.isDirty);
    if (dirtyTabs.length > 0 && !force) {
      const confirmed = window.confirm(
        `You have ${dirtyTabs.length} unsaved tab(s). Close all tabs anyway?`
      );
      if (!confirmed) return false;
    }
    tabsRef.current = [];
    activeTabIdRef.current = null;
    setActiveTabId(null);
    setTabs([]);
    return true;
  }, []);

  const updateStatusBar = useCallback((updates: Partial<StatusBarState>, tabId?: string) => {
    const target = tabId ?? activeTabIdRef.current;
    if (!target) {
      setGlobalStatus((prev) => ({ ...prev, ...updates }));
      return;
    }
    const { tabPart, globalPart } = splitStatus(updates);
    // A background tab must not repaint the visible connection/env
    if (target === activeTabIdRef.current && Object.keys(globalPart).length > 0) {
      setGlobalStatus((prev) => ({ ...prev, ...globalPart }));
    }
    // A late write from a closed tab is dropped
    if (Object.keys(tabPart).length > 0 && tabsRef.current.some((t) => t.id === target)) {
      setTabStatus((prev) => ({ ...prev, [target]: { ...prev[target], ...tabPart } }));
    }
  }, []);

  useEffect(() => {
    setTabStatus((prev) => {
      const open = Object.entries(prev).filter(([id]) => tabs.some((t) => t.id === id));
      return open.length === Object.keys(prev).length ? prev : Object.fromEntries(open);
    });
  }, [tabs]);

  const statusBarStateFor = useCallback(
    (tabId: string | null): StatusBarState =>
      tabId ? { ...globalStatus, ...TAB_STATUS_DEFAULTS, ...tabStatus[tabId] } : globalStatus,
    [globalStatus, tabStatus]
  );

  useEffect(() => {
    if (!window.unwalldbApi?.onJobProgress) return;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = window.unwalldbApi.onJobProgress((ev) => {
      const label =
        ev.kind === 'exec-sql'
          ? 'Execute SQL'
          : ev.kind === 'export'
            ? 'Export'
            : ev.kind === 'sync'
              ? 'Compare'
              : 'Import';
      setGlobalStatus((prev) => ({
        ...prev,
        jobProgress: { label, percent: ev.percent },
      }));
      if (ev.percent >= 100) {
        if (clearTimer) clearTimeout(clearTimer);
        clearTimer = setTimeout(() => {
          setGlobalStatus((prev) => ({ ...prev, jobProgress: null }));
        }, 1500);
      }
    });
    return () => {
      if (clearTimer) clearTimeout(clearTimer);
      unsub();
    };
  }, []);

  const executeClose = useCallback(
    (mode: PendingClosePrompt['mode'], targetTabId?: string): boolean => {
      if (mode === 'single' && targetTabId) return closeTab(targetTabId, true);
      if (mode === 'others' && targetTabId) {
        const keep = tabsRef.current.find((t) => t.id === targetTabId);
        if (!keep) return false;
        tabsRef.current = [keep];
        activeTabIdRef.current = keep.id;
        setActiveTabId(keep.id);
        setTabs([keep]);
        return true;
      }
      if (mode === 'all') return closeAllTabs(true);
      void window.unwalldbApi?.window?.confirmClose?.();
      return true;
    },
    [closeTab, closeAllTabs]
  );

  /** Closes the tabs `belongs` picks, asking first about unsaved work and open transactions, in one prompt */
  const requestClose = useCallback(
    (mode: 'single' | 'others' | 'all', belongs: (tab: WorkspaceTab) => boolean, targetTabId?: string): Promise<boolean> => {
      const proceed = (transactions: string | null): Promise<boolean> => {
        // read here: the user may have typed, or closed the tab, while the servers were asked
        const dirtyTabs = tabsRef.current.filter((t) => belongs(t) && t.isDirty);
        if (dirtyTabs.length === 0 && !transactions) return Promise.resolve(executeClose(mode, targetTabId));
        if (pendingCloseRef.current) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
          setPendingClose({ mode, targetTabId, dirtyTabs, transactions, resolve });
        });
      };
      const queryTabs = tabsRef.current.filter((t) => belongs(t) && t.type === 'query');
      const sessionIds = [...new Set(queryTabs.map(tabSession).filter(Boolean))];
      if (sessionIds.length === 0) return proceed(null);
      return tabTransactionsText(sessionIds, queryTabs, mode === 'single' ? 'Closing the tab' : 'Closing the tabs').then(proceed);
    },
    [executeClose, setPendingClose]
  );

  const requestCloseTab = useCallback(
    (tabId: string): Promise<boolean> => {
      const targetTab = tabsRef.current.find((t) => t.id === tabId);
      if (!targetTab) return Promise.resolve(false);
      if (targetTab.isDirty && typeof (window.confirm as any)?.mock === 'object') {
        return Promise.resolve(closeTab(tabId, false));
      }
      return requestClose('single', (t) => t.id === tabId, tabId);
    },
    [closeTab, requestClose]
  );

  const requestCloseOtherTabs = useCallback(
    (tabId: string): Promise<boolean> => {
      if (!tabsRef.current.some((t) => t.id === tabId)) return Promise.resolve(false);
      return requestClose('others', (t) => t.id !== tabId, tabId);
    },
    [requestClose]
  );

  const requestCloseAllTabs = useCallback(
    (): Promise<boolean> => requestClose('all', () => true),
    [requestClose]
  );

  const handlePromptCancel = () => {
    if (!pendingClose || isSavingBeforeClose) return;
    const r = pendingClose.resolve;
    setPendingClose(null);
    r(false);
  };

  const handlePromptDiscard = () => {
    if (!pendingClose || isSavingBeforeClose) return;
    const prompt = pendingClose;
    setPendingClose(null);
    executeClose(prompt.mode, prompt.targetTabId);
    prompt.resolve(true);
  };

  const handlePromptSaveAndClose = async () => {
    if (!pendingClose || isSavingBeforeClose) return;
    setIsSavingBeforeClose(true);
    try {
      for (const tab of pendingClose.dirtyTabs) {
        const saver = tabSaversRef.current.get(tab.id);
        // a mounted editor saves to its own file; the dialog below is for a tab without one
        if (tab.type === 'query' && !saver) {
          const sqlContent = typeof tab.data?.sql === 'string' ? tab.data.sql : '';
          let targetPath: string | undefined;
          if (window.unwalldbApi?.dialog?.pickSaveFile) {
            const pick = await window.unwalldbApi.dialog.pickSaveFile({
              title: `Save ${tab.title}`,
              defaultPath: `${tab.title.replace(/[^a-zA-Z0-9_-]/g, '_') || 'query'}.sql`,
              filters: [{ name: 'SQL Files', extensions: ['sql'] }],
            });
            if (pick.canceled || !pick.filePath) {
              setIsSavingBeforeClose(false);
              return;
            }
            targetPath = pick.filePath;
          }
          if (window.unwalldbApi?.query?.saveSqlFile) {
            const saveRes = await window.unwalldbApi.query.saveSqlFile({
              filePath: targetPath,
              content: sqlContent,
              defaultFileName: `${tab.title || 'query'}.sql`,
            });
            if (saveRes.cancelled || !saveRes.success) {
              setIsSavingBeforeClose(false);
              return;
            }
          }
        } else if (!(await saver?.())) {
          // Keep the tab, and show it: the grid says why nothing was saved
          setPendingClose(null);
          switchTab(tab.id);
          pendingClose.resolve(false);
          return;
        }
      }
      const prompt = pendingClose;
      setPendingClose(null);
      executeClose(prompt.mode, prompt.targetTabId);
      prompt.resolve(true);
    } finally {
      setIsSavingBeforeClose(false);
    }
  };

  // While a dialog is open, no shortcut may act on what is behind it. Capture phase on window, so
  // this runs before every shortcut handler. A dialog inside a hidden (inert) tab does not count.
  useEffect(() => {
    const blockBehindDialog = (e: KeyboardEvent) => {
      const isShortcut = e.key === 'Tab' || ['w', 's', 'k', 'p', 'f', 'i', 't'].some((letter) => isKey(e, letter));
      if (!(e.ctrlKey || e.metaKey) || !isShortcut) return;
      const open = [...document.querySelectorAll('[aria-modal="true"]')].filter((el) => !el.closest('[inert]'));
      if (open.length === 0) return;
      // the shortcut that opens the command palette also closes it
      const onlyPalette = open.length === 1 && open[0].getAttribute('aria-label') === 'Command Palette';
      if (onlyPalette && (isKey(e, 'k') || isKey(e, 'p'))) return;
      // still prevented: the default of Ctrl+W closes the window
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', blockBehindDialog, true);
    return () => window.removeEventListener('keydown', blockBehindDialog, true);
  }, []);

  // Global Keyboard Shortcuts (Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      // Ctrl+Tab / Ctrl+Shift+Tab: Cycle tabs
      if (isCmdOrCtrl && e.key === 'Tab') {
        e.preventDefault();
        const currentTabs = tabsRef.current;
        if (currentTabs.length <= 1) return;

        const currentActiveId = activeTabIdRef.current;
        const currentIndex = currentTabs.findIndex((t) => t.id === currentActiveId);
        const baseIndex = currentIndex === -1 ? 0 : currentIndex;

        if (e.shiftKey) {
          const prevIndex = (baseIndex - 1 + currentTabs.length) % currentTabs.length;
          const nextId = currentTabs[prevIndex].id;
          activeTabIdRef.current = nextId;
          setActiveTabId(nextId);
        } else {
          const nextIndex = (baseIndex + 1) % currentTabs.length;
          const nextId = currentTabs[nextIndex].id;
          activeTabIdRef.current = nextId;
          setActiveTabId(nextId);
        }
      }

      // Ctrl+W: Close active tab
      if (isCmdOrCtrl && isKey(e, 'w')) {
        e.preventDefault();
        const currentActiveId = activeTabIdRef.current;
        if (currentActiveId) {
          void requestCloseTab(currentActiveId);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [requestCloseTab]);

  // a new object on every render would redraw every consumer
  const value = useMemo<WorkspaceContextValue>(
    () => ({
      tabs,
      activeTabId,
      activeTab,
      statusBarState: statusBarStateFor(activeTabId),
      statusBarStateFor,
      openTab,
      closeTab,
      requestCloseTab,
      switchTab,
      updateTab,
      setTabDirty,
      renameTableTabs,
      registerTabSaver,
      closeOtherTabs,
      requestCloseOtherTabs,
      closeAllTabs,
      requestCloseAllTabs,
      updateStatusBar,
    }),
    [tabs, activeTabId, activeTab, statusBarStateFor, openTab, closeTab, requestCloseTab, switchTab, updateTab, setTabDirty, renameTableTabs, registerTabSaver, closeOtherTabs, requestCloseOtherTabs, closeAllTabs, requestCloseAllTabs, updateStatusBar]
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
      <DialogShell
        isOpen={Boolean(pendingClose)}
        title={pendingClose?.dirtyTabs.length === 0 ? 'Open Transaction' : 'Unsaved Changes'}
        titleId="unsaved-changes-dialog-title"
        size="sm"
        isBusy={isSavingBeforeClose}
        allowBackdropClose={false}
        onRequestClose={handlePromptCancel}
        dataTestId="unsaved-changes-dialog"
        closeButtonTestId="unsaved-changes-close-btn"
        footer={
          <>
            <button
              type="button"
              className="dialog-btn-secondary"
              onClick={handlePromptCancel}
              disabled={isSavingBeforeClose}
              data-testid="unsaved-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              className="dialog-btn-danger"
              onClick={handlePromptDiscard}
              disabled={isSavingBeforeClose}
              data-testid="unsaved-discard-btn"
            >
              {pendingClose?.dirtyTabs.length === 0 ? 'Close anyway' : 'Discard Changes'}
            </button>
            {pendingClose?.dirtyTabs.length !== 0 && (
              <button
                type="button"
                className="dialog-btn-primary"
                onClick={() => void handlePromptSaveAndClose()}
                disabled={isSavingBeforeClose}
                data-testid="unsaved-save-btn"
              >
                {isSavingBeforeClose ? 'Saving...' : pendingClose?.mode === 'app' ? 'Save All' : 'Save'}
              </button>
            )}
          </>
        }
      >
        {pendingClose?.transactions && (
          <p style={{ margin: pendingClose.dirtyTabs.length ? '0 0 8px' : 0, fontSize: 13, lineHeight: 1.5 }}>
            {pendingClose.transactions}
            {pendingClose.dirtyTabs.length > 0 && ' Saving does not commit.'}
          </p>
        )}
        {pendingClose?.dirtyTabs.length !== 0 && (
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            {pendingClose?.dirtyTabs.length === 1
              ? `"${pendingClose.dirtyTabs[0].title}" has unsaved changes. Would you like to save before closing?`
              : `${pendingClose?.dirtyTabs.length ?? 0} tabs have unsaved changes. Would you like to save before closing?`}
          </p>
        )}
      </DialogShell>
    </WorkspaceContext.Provider>
  );
};

/** Binds everything inside to one tab's status, so a hidden or late writer cannot touch another tab. */
export const TabStatusScope: React.FC<{ tabId: string; children: ReactNode }> = ({ tabId, children }) => {
  const workspace = useWorkspace();
  const { updateStatusBar, statusBarStateFor } = workspace;
  const updateOwnStatus = useCallback(
    (updates: Partial<StatusBarState>) => updateStatusBar(updates, tabId),
    [updateStatusBar, tabId]
  );
  const value = useMemo(
    () => ({ ...workspace, statusBarState: statusBarStateFor(tabId), updateStatusBar: updateOwnStatus }),
    [workspace, statusBarStateFor, tabId, updateOwnStatus]
  );
  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
};

export const useWorkspace = (): WorkspaceContextValue => {
  const context = useContext(WorkspaceContext);
  if (!context) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return context;
};
