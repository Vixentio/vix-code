// What the person opened most recently: requests, and the lanes of requests with several, newest first. Kept in memory
// only (never saved), bounded, for the palette's Recent requests. Pure, for the tests.

/** A request on screen, by the lane it followed when it has several (`thread`), else the request alone (null). */
export interface RecentEntry {
  request: string;
  thread: string | null;
}

/** How many entries the store keeps. */
export const RECENT_LIMIT = 20;

export const recentKey = (entry: RecentEntry) => (entry.thread ? `${entry.request}:${entry.thread}` : entry.request);

/** The list with `entry` first and once; the same list when it is first already. */
export function noteRecent(list: readonly RecentEntry[], entry: RecentEntry, limit = RECENT_LIMIT): RecentEntry[] {
  const key = recentKey(entry);
  if (list[0] && recentKey(list[0]) === key) return list as RecentEntry[];
  return [entry, ...list.filter((item) => recentKey(item) !== key)].slice(0, limit);
}

interface Opened {
  view: { kind: string; id?: string };
  requests: Readonly<Record<string, { lanes: readonly unknown[]; followed?: string | null } | undefined>>;
  recent: RecentEntry[];
}

/** The list once the request on screen (if one is) is noted: by its followed lane when it has several. */
export function recentAfter({ view, requests, recent }: Opened): RecentEntry[] {
  if (view.kind !== "thread" || !view.id) return recent;
  const request = requests[view.id];
  if (!request) return recent;
  return noteRecent(recent, { request: view.id, thread: request.lanes.length > 1 ? request.followed ?? null : null });
}
