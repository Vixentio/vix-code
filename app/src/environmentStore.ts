import type { Failure } from "./ipc.ts";
import { environmentEvent, IDLE_MINUTES, type Environment, type Inspection, type ProjectFile } from "./model/environment.ts";
import { orderLanes } from "./model/request.ts";
import { isRunning } from "./model/thread.ts";
import { runsOf, type RunsFile } from "./model/workspaces.ts";
import type { Ports, State } from "./store.ts";

export interface TrustPrompt {
  request: string;
  thread?: string;
  file: ProjectFile;
  /** The project's run actions, when they aren't trusted yet: trusted in the same dialog (src-tauri/src/workspaces.rs). */
  runs?: RunsFile;
  busy?: boolean;
  error?: string;
}

export interface Environments {
  lanes: Record<string, Environment>;
  prompts: TrustPrompt[];
}

export function createEnvironments(
  ports: Ports,
  read: () => State,
  set: (change: Partial<Environments>) => void,
  startReady: (request: string, inspection: Inspection, failure?: Failure) => Promise<void>,
  failureOf: (error: unknown) => Failure,
) {
  const api = ports.environments;
  const inspecting = new Set<string>();
  const configured = new Map<string, boolean>();
  /** Lanes whose server ran without the project's file naming one: the engine found the copy's own dev script. */
  const found = new Set<string>();
  const lastActive = new Map<string, number>();
  /** How many servers came up since the window opened. */
  let runs = 0;
  const get = () => read().environments;

  function update(thread: string, change: Partial<Environment>) {
    const { lanes } = get();
    const lane = lanes[thread];
    if (lane) set({ lanes: { ...lanes, [thread]: { ...lane, ...change } } });
  }

  function notification(thread: string, params: Record<string, unknown>) {
    const { lanes } = get();
    const hasDev = configured.get(thread);
    if (hasDev === undefined) return;
    const next = environmentEvent(lanes[thread], params, hasDev);
    if (!next) return;
    if (!hasDev && next.state !== "stopped") {
      found.add(thread);
      configured.set(thread, true);
      next.configured = true;
    }
    if (next.state === "running" && lanes[thread]?.state !== "running") {
      lastActive.set(thread, ports.now());
      next.run = runs += 1;
    }
    set({ lanes: { ...lanes, [thread]: next } });
  }

  function promptChange(prompt: TrustPrompt, change?: Partial<TrustPrompt>) {
    set({ prompts: get().prompts.flatMap(p => p !== prompt ? p : change ? [{ ...p, ...change }] : []) });
  }

  // Re-read the project before each wave of lanes, each explicit Start and each wake.
  // The UI can request trust, but only the native core can grant it.
  async function prepare(request: string, thread?: string, changed = false) {
    const current = read().requests[request];
    if (!current || current.cloud) return;
    if (!api) return startReady(request, { trusted: false });
    const key = thread ? "dev:" + thread : request;
    if (inspecting.has(key) || get().prompts.some(p => p.request === request && p.thread === thread)) return;
    inspecting.add(key);
    if (thread) update(thread, { busy: true, error: undefined, hibernating: false });
    let inspection: Inspection;
    try {
      inspection = await api.inspect(current.projectId);
    } catch (error) {
      const failure = failureOf(error);
      if (thread) update(thread, { busy: false, error: failure.message });
      else await startReady(request, { trusted: false }, failure);
      return;
    } finally {
      inspecting.delete(key);
    }
    const { file, trusted } = inspection;
    if (thread) {
      if (!get().lanes[thread]) return;
      configure(thread, inspection);
      update(thread, { busy: false, configured: configured.get(thread) });
      if (!file?.devCommand) return found.has(thread) ? command(thread, "start") : undefined;
    } else if (!orderLanes(read().requests[request]?.lanes ?? []).readyToStart.length) return;
    // Never ask means no question at the start either: the agent starts without the file's own setup, and its lane says so.
    // Starting the dev server is the person's own click, so that still asks.
    if (file && !thread && current.mode === "bypassPermissions" && (!trusted || changed)) return startReady(request, { file, trusted: false });
    if (file && (!trusted || changed)) {
      const runs = inspection.runsTrusted ? undefined : runsOf(inspection.runs);
      set({ prompts: [...get().prompts, { request, thread, file, ...(runs?.actions.length ? { runs } : {}) }] });
      return;
    }
    if (thread) await command(thread, "start");
    else await startReady(request, inspection);
  }

  async function decide(prompt: TrustPrompt, trust: boolean) {
    const request = read().requests[prompt.request];
    if (!api || !request || prompt.busy || !get().prompts.includes(prompt)) return;
    const { file, thread } = prompt;
    if (trust) {
      const pending = { ...prompt, busy: true };
      set({ prompts: get().prompts.map(p => p === prompt ? pending : p) });
      prompt = pending;
      try {
        await api.trust(request.projectId, file.sha256, prompt.runs?.sha256);
      } catch (error) {
        const failure = failureOf(error);
        if (failure.reason === "projectFileChanged") {
          promptChange(prompt);
          await prepare(request.id, thread, true);
        } else promptChange(prompt, { busy: false, error: failure.message });
        return;
      }
      if (!get().prompts.includes(prompt)) return;
    }
    promptChange(prompt);
    if (!thread) await startReady(request.id, { file, trusted: trust });
    else if (trust) await command(thread, "start");
  }

  function configure(thread: string, inspection: Inspection) {
    configured.set(thread, !!inspection.file?.devCommand || found.has(thread));
  }

  /** A lane the engine put back after a relaunch, its block routed again by Rust: shown stopped, configured from the
   *  project file as it is now. A lane already shown keeps its state. */
  function restored(thread: string, port: number, inspection: Inspection, copy?: string) {
    if (!configured.has(thread)) configure(thread, inspection);
    const { lanes } = get();
    if (lanes[thread]) return;
    const env: Environment = { state: "stopped", port, configured: !!inspection.file?.devCommand, ...(copy ? { copy } : {}) };
    set({ lanes: { ...lanes, [thread]: env } });
  }

  function forget(thread: string) {
    configured.delete(thread);
    found.delete(thread);
    lastActive.delete(thread);
    const { lanes, prompts } = get();
    if (!lanes[thread]) return;
    const remaining = { ...lanes };
    delete remaining[thread];
    set({ lanes: remaining, prompts: prompts.filter(p => p.thread !== thread) });
  }

  async function archive(thread: string) {
    if (!api || !get().lanes[thread]) return;
    update(thread, { busy: true });
    try {
      await api.archive(thread);
      forget(thread);
    } catch (error) {
      update(thread, { busy: false, error: failureOf(error).message });
    }
  }

  async function command(thread: string, action: "start" | "stop" | "open", idle = false) {
    const lane = get().lanes[thread];
    if (!api || !lane || lane.busy) return;
    update(thread, { busy: true, error: undefined, hibernating: idle });
    try {
      await api[action](thread);
    } catch (error) {
      const failure = failureOf(error);
      lastActive.set(thread, ports.now());
      // A no to the native question about what the start would run is an answer, not a problem.
      update(thread, { error: failure.reason === "declined" ? undefined : failure.message, hibernating: false });
      if (action === "start" && failure.reason === "projectFileChanged") {
        await start(thread, true);
      }
    } finally {
      update(thread, { busy: false });
    }
  }

  async function start(thread: string, changed = false) {
    const request = Object.values(read().requests).find(r => r.lanes.some(l => l.threadId === thread));
    if (request && get().lanes[thread]) await prepare(request.id, thread, changed);
  }

  function activity(thread: string) {
    const env = get().lanes[thread];
    if (!env?.stopOnIdle) return;
    lastActive.set(thread, ports.now());
    if (env.hibernating && env.state === "stopped" && !env.busy) void start(thread);
  }

  return {
    /** A server that isn't one agent's (finishedAppStore.ts): its states are shown under its own id. */
    adopt(id: string) {
      configured.set(id, true);
    },
    /** The app ran in this lane before a relaunch, so Start is offered though the project's file names no command. */
    known(thread: string) {
      found.add(thread);
      configured.set(thread, true);
      update(thread, { configured: true });
    },
    notification, prepare, decide, configure, restored, forget, archive, start, activity,
    stop: (thread: string) => command(thread, "stop"),
    open: (thread: string) => command(thread, "open"),
    /** The person looks at a server that runs: a Start then only makes it theirs (environments.rs `taken_over`). */
    takeOver: async (thread: string) => { await api?.start(thread).catch(() => undefined); },
    /** `start`: only the question before its agents start, not those for a dev server. */
    cancel(request: string, start = false) {
      set({ prompts: get().prompts.filter(p => p.request !== request || (start && !!p.thread)) });
    },
    setIdle(thread: string, enabled: boolean) {
      lastActive.set(thread, ports.now());
      update(thread, { stopOnIdle: enabled, hibernating: false });
    },
    tick() {
      for (const [id, env] of Object.entries(get().lanes)) {
        const thread = read().threads[id];
        if (!thread || !env.stopOnIdle) continue;
        if (isRunning(thread)) activity(id);
        else if (!env.busy && env.state === "running" && ports.now() - (lastActive.get(id) ?? 0) >= IDLE_MINUTES * 60_000) {
          void command(id, "stop", true);
        }
      }
    },
    reset() {
      configured.clear();
      found.clear();
      lastActive.clear();
      // A pending lane has no sidecar state yet. Keep its prompt actionable across restarts.
      set({ lanes: {}, prompts: get().prompts.filter(p => !p.thread) });
    },
  };
}
