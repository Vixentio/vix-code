// The one read of the agents' own limits the window shares (engine `agentLimitsV1`): Settings › AI accounts and the
// status bar's meters read the same answer. Read when the engine is ready, again when a lane's turn ends and when the
// page opens, and when a window the answer holds resets. Never an estimate: what the engine answered, or why it didn't.

import { parseLimits, rememberSignIns, type AgentLimitRead } from "./model/limits.ts";

/** "older": the engine has no `agents.limits`; "unavailable": it didn't answer. */
export type LimitsEngine = "available" | "older" | "unavailable";

export interface Limits {
  loading: boolean;
  loadedAt: number | null;
  engine: LimitsEngine | null;
  reads: AgentLimitRead[];
  /** What each sign-in said last, for this run of the app: an answer is only about the one heard from last. */
  kept: AgentLimitRead[];
}

export const emptyLimits: Limits = { loading: false, loadedAt: null, engine: null, reads: [], kept: [] };

export function createLimits(ports: { limits?(): Promise<unknown>; now(): number }) {
  let state = emptyLimits;
  let reading: Promise<void> | null = null;
  /** The engine's `agentLimits` word from its status; anything but "available" is an older engine, never asked. */
  let word: string | null | undefined;
  const listeners = new Set<() => void>();
  const set = (change: Partial<Limits>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  async function read(): Promise<void> {
    if (!ports.limits) {
      set({ engine: "unavailable", loadedAt: ports.now() });
      return;
    }
    if (word !== undefined && word !== null && word !== "available") {
      set({ engine: "older", reads: [], loadedAt: ports.now() });
      return;
    }
    set({ loading: true });
    try {
      const reads = parseLimits(await ports.limits());
      set({ loading: false, loadedAt: ports.now(), engine: "available", reads, kept: rememberSignIns(state.kept, reads) });
    } catch (error) {
      const older = (error as { reason?: unknown } | null)?.reason === "protocolMismatch";
      // A failed read keeps what was read before; an older engine has nothing to keep.
      set({ loading: false, loadedAt: ports.now(), engine: older ? "older" : "unavailable", reads: older ? [] : state.reads });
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
    /** One read at a time; a call while one runs shares it. */
    load(): Promise<void> {
      reading ??= read().finally(() => { reading = null; });
      return reading;
    },
  };
}
