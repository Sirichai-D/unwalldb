const STORAGE_KEY = 'unwalldb:recent-objects';
const MAX_STORED_OBJECTS = 50;

/** A database whose Objects page was opened or, with `table`, a table or collection whose data was */
export interface RecentObject {
  profileId: string;
  database: string;
  /** As its tab names it: schema.table for a PostgreSQL table outside public */
  table?: string;
  time: number;
}

/** Newest first, one entry per item; those of profiles deleted since are still in it */
export function readRecentObjects(): RecentObject[] {
  try {
    const list = JSON.parse(window.localStorage?.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((entry) => entry?.profileId) : [];
  } catch {
    return [];
  }
}

/** Everything stored but `item`; a table is not its database */
const othersThan = (item: Omit<RecentObject, 'time'>) =>
  readRecentObjects().filter(
    (o) => o.profileId !== item.profileId || o.database !== item.database || o.table !== item.table
  );

export function recordRecentObject(item: Omit<RecentObject, 'time'>): void {
  const others = othersThan(item);
  const next = [{ ...item, time: Date.now() }, ...others].slice(0, MAX_STORED_OBJECTS);
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // the tab opens all the same; only the list misses it
  }
}

export function removeRecentObject(item: Omit<RecentObject, 'time'>): void {
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(othersThan(item)));
  } catch {
    // it stays in the list
  }
}

export function clearRecentObjects(): void {
  try {
    window.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // the list stays
  }
}

export function timeAgo(time: number): string {
  const now = new Date();
  const minutes = Math.floor((now.getTime() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const then = new Date(time);
  // rounded: a day is 23 or 25 hours long when the clocks change
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) {
    const hours = Math.floor(minutes / 60);
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString();
}
