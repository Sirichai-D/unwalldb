import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { attachCloseGuard, transactionsOfAllSessions } from '../../src/main/services/window/close-guard';
import { IPC_CHANNELS } from '../../src/shared/channels';

// Behaves like BrowserWindow.close(): emits "close", which a listener may veto
function fakeWindow() {
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { send: vi.fn() }),
    closed: 0,
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    focus: vi.fn(),
    close() {
      let vetoed = false;
      win.emit('close', { preventDefault: () => (vetoed = true) });
      if (!vetoed) win.closed++;
    },
  });
  return win;
}

const setup = () => {
  const win = fakeWindow();
  return { win, guard: attachCloseGuard(win as any) };
};

describe('Close guard', () => {
  it('does not block a window with nothing unsaved', () => {
    const { win } = setup();
    win.close();
    expect(win.closed).toBe(1);
    expect(win.webContents.send).not.toHaveBeenCalled();
  });

  it('holds the window and asks the renderer, every time until confirmed', () => {
    const { win, guard } = setup();
    guard.setUnsaved(true);
    win.close();
    win.close();
    expect(win.closed).toBe(0);
    expect(win.webContents.send).toHaveBeenCalledTimes(2);
    expect(win.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.WINDOW_CLOSE_REQUEST);

    guard.confirmClose();
    expect(win.closed).toBe(1);
    expect(win.webContents.send).toHaveBeenCalledTimes(2); // no loop
  });

  it('lets the window close once the renderer is gone', () => {
    const { win, guard } = setup();
    guard.setUnsaved(true);
    win.webContents.emit('render-process-gone');
    win.close();
    expect(win.closed).toBe(1);
  });
});

describe('Close guard with open transactions', () => {
  const NONE = { editorIds: [], shared: false };
  const OPEN = { editorIds: ['q1'], shared: false };
  const settled = () => new Promise((r) => setTimeout(r, 0));
  const asking = (ask: () => Promise<typeof NONE | typeof OPEN> | null) => {
    const win = fakeWindow();
    const guard = attachCloseGuard(win as any, ask);
    guard.setUnsaved(false); // the page is there
    return { win, guard };
  };

  it('holds the window for a transaction alone and tells the renderer which', async () => {
    const { win, guard } = asking(async () => OPEN);
    win.close();
    await settled();
    expect(win.closed).toBe(0);
    expect(win.webContents.send.mock.calls).toEqual([[IPC_CHANNELS.WINDOW_CLOSE_REQUEST, OPEN]]);
    guard.confirmClose();
    expect(win.closed).toBe(1);
  });

  it('closes without the renderer when nothing is unsaved or open, or the question fails', async () => {
    for (const ask of [async () => NONE, async () => Promise.reject(new Error('gone'))]) {
      const { win } = asking(ask);
      win.close();
      expect(win.closed).toBe(0); // the answer is awaited
      await settled();
      expect(win.closed).toBe(1);
      expect(win.webContents.send).not.toHaveBeenCalled();
    }
  });

  it('sends unsaved work and transactions as one request', async () => {
    const { win, guard } = asking(async () => OPEN);
    guard.setUnsaved(true);
    win.close();
    await settled();
    expect(win.webContents.send.mock.calls).toEqual([[IPC_CHANNELS.WINDOW_CLOSE_REQUEST, OPEN]]);
  });

  it('asks once for two quick closes', async () => {
    const ask = vi.fn(async () => OPEN);
    const { win } = asking(ask);
    win.close();
    win.close();
    await settled();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledTimes(1);
    expect(win.closed).toBe(0);
  });

  it('never traps the window when nobody can answer', async () => {
    const gone = asking(async () => OPEN);
    gone.win.webContents.emit('render-process-gone');
    gone.win.close();
    expect(gone.win.closed).toBe(1);

    const unmounted = asking(async () => OPEN);
    unmounted.guard.setUnsaved(null);
    unmounted.win.close();
    expect(unmounted.win.closed).toBe(1);

    const during = asking(async () => OPEN);
    during.win.close();
    during.win.webContents.emit('render-process-gone');
    await settled();
    expect(during.win.closed).toBe(1);
  });

  it('merges the answers of every session; null at once when there is none', async () => {
    const answers: Record<string, { editorIds: string[]; shared: boolean }> = {
      a: { editorIds: ['q1'], shared: false },
      b: { editorIds: [], shared: true },
      c: { editorIds: ['q2'], shared: false },
    };
    const manager = (ids: string[]) => ({
      getActiveSessions: () => ids.map((id) => ({ id })),
      openTransactions: async (id: string) => answers[id],
    });
    expect(transactionsOfAllSessions(manager([]) as any)).toBeNull();
    expect(await transactionsOfAllSessions(manager(['a', 'b', 'c']) as any)).toEqual({ editorIds: ['q1', 'q2'], shared: true });
  });
});
