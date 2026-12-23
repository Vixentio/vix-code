// Reads of the team's server that only one page shows (Usage's costs, Team's record of agents): asked when the page
// opens, kept a few minutes, and forgotten when another account signs in. Each is held by its own key; nothing is
// written, and the main store doesn't hold them.

import type { Sharing } from "./model/cloud.ts";
import { notOnServer } from "./model/teamSetup.ts";

export interface TeamRead<T> {
  loading: boolean;
  loadedAt: number | null;
  /** The last answer read; a failed read keeps it. */
  value: T | null;
  failure: string | null;
  /** An older server doesn't have it. */
  unavailable: boolean;
}

export const NOT_READ: TeamRead<never> = { loading: false, loadedAt: null, value: null, failure: null, unavailable: false };
export const READ_FRESH = 5 * 60_000;

export function createTeamReads<T>(ports: { sharing: Sharing; now(): number }, action: string, parse: (answer: unknown) => T | null) {
  let state: Record<string, TeamRead<T>> = {};
  let who: string | null = null;
  const latest = new Map<string, number>();
  let asks = 0;
  const listeners = new Set<() => void>();
  const set = (next: Record<string, TeamRead<T>>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const put = (key: string, change: Partial<TeamRead<T>>) => set({ ...state, [key]: { ...(state[key] ?? NOT_READ), ...change } });

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Whose reads these are: another account, or none, starts empty and drops what is still being read. */
    account(user: string | null) {
      if (user === who) return;
      who = user;
      latest.clear();
      if (Object.keys(state).length) set({});
    },
    /** Reads `body` into `key`. `force` reads again; the newest ask of a key wins. `merge` joins it to what was read. */
    async load(key: string, body: Record<string, unknown>, options: { force?: boolean; merge?: (before: T, next: T) => T } = {}): Promise<void> {
      const user = who, before = state[key] ?? NOT_READ;
      if (!user || before.unavailable) return;
      if (!options.force && !options.merge && (before.loading || (before.loadedAt !== null && ports.now() - before.loadedAt < READ_FRESH))) return;
      if (options.merge && before.loading) return;
      const ask = ++asks;
      latest.set(key, ask);
      put(key, { loading: true, failure: null });
      const current = () => who === user && latest.get(key) === ask;
      try {
        const next = parse(await ports.sharing(action, body));
        if (!current()) return;
        if (next === null) put(key, { loading: false, failure: "Vixentio’s answer couldn’t be read. Try again later." });
        else {
          const had = state[key]?.value ?? null;
          put(key, { loading: false, loadedAt: ports.now(), value: options.merge && had ? options.merge(had, next) : next });
        }
      } catch (error) {
        if (current()) put(key, notOnServer(error) ? { loading: false, unavailable: true } : { loading: false, failure: teamReadWords(error) });
      }
    },
  };
}

function teamReadWords(error: unknown): string {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : null;
  switch (reason) {
    case "not_in_team": return "You’re not in this team any more.";
    case "offline": return "You’re offline. Connect, then try again.";
    case "sessionEnded": return "Sign in again to read this.";
    case "rate_limited": case "rateLimited": return "Too many requests. Wait a moment and try again.";
    default: return "This can’t be read right now. Try again later.";
  }
}
