// The Usage page's reads: Rust's `requests_restore` (restore.rs), which lists the engine's lanes with whatever `usage`
// each carries (engine `usageV1`), read when the page opens and on Refresh; and a lane's calls (`thread.usage`), read
// only for the lanes of a request row the person opens. Nothing is written: the saved requests in the answer are the
// main store's, which this leaves alone.

import { parseCalls, parseUsage, usageFromRestore, type EngineUsage, type Invocation, type LaneUsage } from "./model/usage.ts";

export interface Usage {
  loading: boolean;
  loadedAt: number | null;
  engine: EngineUsage | null;
  lanes: Record<string, LaneUsage>;
  /** Each opened lane's calls, by thread: read, being read, or couldn't be read. */
  calls: Record<string, { loading: boolean; calls: Invocation[] | null; failed: boolean }>;
  /** A lane's own `thread.usage`, for its token meter, by thread: the last answer read (null: none could be read). */
  meters: Record<string, LaneUsage | null>;
}

export const emptyUsage: Usage = { loading: false, loadedAt: null, engine: null, lanes: {}, calls: {}, meters: {} };

export function createUsage(ports: {
  restoreRequests?(): Promise<unknown>;
  /** `thread.usage` (engine `usageV1`). */
  usage?(thread: string): Promise<unknown>;
  now(): number;
}) {
  let state = emptyUsage;
  let reading: Promise<void> | null = null;
  let again: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (change: Partial<Usage>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  /** The engine's `usage` word from its status, set by the page; the read uses it rather than telling from lanes. */
  let word: string | null | undefined;
  /** Lanes whose meter is being read. */
  const meterReads = new Set<string>();

  async function read(): Promise<void> {
    const ask = ports.restoreRequests;
    if (!ask) {
      set({ engine: "unavailable", loadedAt: ports.now() });
      return;
    }
    set({ loading: true });
    try {
      const { engine, lanes } = usageFromRestore(await ask(), word);
      set({ loading: false, loadedAt: ports.now(), engine, lanes });
    } catch {
      // Rust couldn't answer: what the app already holds still shows, and the engine reads as not asked.
      set({ loading: false, loadedAt: ports.now(), engine: "unavailable" });
    }
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setEngineWord(next: string | null | undefined) {
      word = next;
    },

    /** A lane's calls, for an opened request row. A failed read keeps what was read before. */
    async readCalls(thread: string): Promise<void> {
      const ask = ports.usage;
      if (!ask) return;
      const before = state.calls[thread];
      if (before?.loading) return;
      set({ calls: { ...state.calls, [thread]: { loading: true, calls: before?.calls ?? null, failed: false } } });
      let calls: Invocation[] | null = null;
      try {
        calls = parseCalls(await ask(thread));
      } catch {
        calls = null;
      }
      const kept = calls ?? state.calls[thread]?.calls ?? null;
      set({ calls: { ...state.calls, [thread]: { loading: false, calls: kept, failed: calls === null } } });
    },

    /** A lane's usage for its token meter (when it opens, and after each turn). A failed read keeps the last answer. */
    async readLane(thread: string): Promise<void> {
      const ask = ports.usage;
      if (!ask || meterReads.has(thread)) return;
      meterReads.add(thread);
      try {
        const read = parseUsage(await ask(thread));
        if (read || !(thread in state.meters)) set({ meters: { ...state.meters, [thread]: read ?? state.meters[thread] ?? null } });
      } catch {
        if (!(thread in state.meters)) set({ meters: { ...state.meters, [thread]: null } });
      } finally {
        meterReads.delete(thread);
      }
    },

    /**
     * One read at a time: a call while one runs shares it. `after` (a turn just ended) asks for one more read once the
     * running one is done, since that turn isn't in it; every such caller in between shares that one.
     */
    load(after = false): Promise<void> {
      if (!reading) {
        reading = read().finally(() => { reading = null; });
        return reading;
      }
      if (!after) return reading;
      again ??= reading.then(() => {
        again = null;
        reading = read().finally(() => { reading = null; });
        return reading;
      });
      return again;
    },
  };
}

export type UsageStore = ReturnType<typeof createUsage>;
