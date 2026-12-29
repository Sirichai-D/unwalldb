import type { BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../../shared/channels';
import type { OpenTransactions } from '../../../shared/types/connection';
import type { ConnectionManager } from '../connection/connection-manager';

/** The open transactions of every session, which closing the app rolls back; null when no session is open */
export function transactionsOfAllSessions(
  manager: Pick<ConnectionManager, 'getActiveSessions' | 'openTransactions'>
): Promise<OpenTransactions> | null {
  const sessions = manager.getActiveSessions();
  if (sessions.length === 0) return null;
  return Promise.all(sessions.map((s) => manager.openTransactions(s.id))).then((all) => ({
    editorIds: all.flatMap((t) => t.editorIds),
    shared: all.some((t) => t.shared),
  }));
}

/**
 * Holds a window open while there are unsaved changes or open transactions, and asks the renderer what
 * to do. The renderer pushes the unsaved flag and `askTransactions` asks the servers, so closing never
 * waits on the renderer when there is nothing to lose.
 */
export function attachCloseGuard(win: BrowserWindow, askTransactions?: () => Promise<OpenTransactions> | null) {
  // null: no page is there to show the question, so nothing may hold the window
  let unsaved: boolean | null = null;
  let confirmed = false;
  let asking = false;

  const confirmClose = () => {
    confirmed = true;
    win.close();
  };
  const askRenderer = (...open: OpenTransactions[]) => {
    if (win.isMinimized()) win.restore();
    win.focus();
    win.webContents.send(IPC_CHANNELS.WINDOW_CLOSE_REQUEST, ...open);
  };

  win.on('close', (event) => {
    if (confirmed || unsaved === null) return;
    if (asking) {
      event.preventDefault();
      return;
    }
    const answer = askTransactions?.();
    if (!answer) {
      if (!unsaved) return;
      event.preventDefault();
      askRenderer();
      return;
    }
    event.preventDefault();
    asking = true;
    void answer
      .catch((): OpenTransactions => ({ editorIds: [], shared: false }))
      .then((open) => {
        asking = false;
        if (win.isDestroyed()) return;
        const nothingToLose = !unsaved && open.editorIds.length === 0 && !open.shared;
        if (unsaved === null || nothingToLose) confirmClose();
        else askRenderer(open);
      });
  });
  win.webContents.on('render-process-gone', () => {
    unsaved = null;
  });

  return {
    /** null when the page that would show the question is going away */
    setUnsaved(value: boolean | null) {
      unsaved = value;
    },
    confirmClose,
  };
}
