// The window's one view of the agents' updates (src-tauri/src/agent_updates.rs), shared by Settings › Agents and the card
// by the agent picker. The core pushes each change. A new version's models are asked for by main.tsx.

import { parseAgentUpdates, type AgentUpdates } from "./model/agentUpdates.ts";

/** How long the core takes an answer for true. */
const FRESH = 4 * 3_600_000;

export interface AgentUpdatesPorts {
  status(): Promise<unknown>;
  check(pressed: boolean): Promise<unknown>;
  update(agent: string): Promise<unknown>;
  set(automatic: boolean): Promise<unknown>;
  onStatus(handler: (status: unknown) => void): Promise<() => void>;
}

export interface AgentUpdatesState {
  updates: AgentUpdates | null;
  /** The last thing the person asked for that was refused, and the agent it was about (none: the switch or the check). */
  problem: { agent: string | null; words: string } | null;
}

export function createAgentUpdates(ports: AgentUpdatesPorts, sentence: (error: unknown) => string) {
  let state: AgentUpdatesState = { updates: null, problem: null };
  let started: Promise<unknown> | null = null;
  const listeners = new Set<() => void>();
  const set = (change: Partial<AgentUpdatesState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const take = (value: unknown) => {
    const updates = parseAgentUpdates(value);
    if (updates) set({ updates });
  };
  async function ask(agent: string | null, request: () => Promise<unknown>) {
    set({ problem: null });
    try {
      take(await request());
    } catch (error) {
      set({ problem: { agent, words: sentence(error) } });
    }
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Listens from the first time on, and looks at this computer once if the core hasn't. With the switch off only
     *  Settings looks (`settings`), so nothing is asked of a registry without the person there. */
    async open(settings: boolean, now = Date.now()) {
      started ??= Promise.all([ports.onStatus(take), ports.status().then(take)]).catch(() => { started = null; });
      await started;
      const updates = state.updates;
      if (!updates || updates.checking || !(updates.automatic || settings)) return;
      if (updates.checkedAt === null || (settings && now - updates.checkedAt > FRESH)) await ports.check(false).then(take, () => {});
    },
    check: () => ask(null, () => ports.check(true)),
    update: (agent: string) => ask(agent, () => ports.update(agent)),
    setAutomatic: (automatic: boolean) => ask(null, () => ports.set(automatic)),
  };
}
