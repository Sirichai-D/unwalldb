/**
 * Query ids of exports still running in the main process. Kept outside React state so the
 * Status Bar can still cancel them after the query tab that started them is unmounted.
 */
let running: readonly string[] = [];
// Rows written so far, per id. Replaced, never mutated, so it is a stable useSyncExternalStore snapshot
let progress: Readonly<Record<string, number>> = {};
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export const runningExports = {
  add: (queryId: string) => {
    running = [...running, queryId];
    notify();
  },
  remove: (queryId: string) => {
    running = running.filter((id) => id !== queryId);
    const { [queryId]: _removed, ...rest } = progress;
    progress = rest;
    notify();
  },
  setProgress: (queryId: string, rowCount: number) => {
    if (!running.includes(queryId) || progress[queryId] === rowCount) return;
    progress = { ...progress, [queryId]: rowCount };
    notify();
  },
  get: () => running,
  getProgress: () => progress,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
