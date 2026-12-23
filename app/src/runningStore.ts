// What runs in the lanes' copies (model/running.ts, src-tauri/src/running.rs): read while someone can see it, stopped
// by terminal tab and opened by lane and port. The dev servers' own state, Stop and Open are environmentStore.ts's.

import type { Failure } from "./ipc.ts";
import { listedOf, type Listed } from "./model/running.ts";
import type { Ports, State } from "./store.ts";

export interface RunningState {
  listed: Listed[];
  /** What a Stop or an Open answered, until the next one. */
  problem: string | null;
  /** Tabs being stopped. */
  stopping: string[];
}

export const EMPTY_RUNNING: RunningState = { listed: [], problem: null, stopping: [] };

export function createRunning(ports: Ports, read: () => State, set: (change: Partial<RunningState>) => void, failureOf: (error: unknown) => Failure) {
  const api = ports.running;
  let reading: Promise<void> | null = null;

  async function list() {
    if (!api) return;
    let listed: Listed[];
    // Unreadable now: what was read last stays until the next answer.
    try { listed = listedOf(await api.list()); } catch { return; }
    if (JSON.stringify(listed) !== JSON.stringify(read().running.listed)) set({ listed });
  }

  /** One reading at a time; a call while one runs waits for it. */
  const load = () => (reading ??= list().finally(() => { reading = null; }));

  return {
    load,
    async stop(tab: string) {
      if (!api || read().running.stopping.includes(tab)) return;
      set({ problem: null, stopping: [...read().running.stopping, tab] });
      try {
        await api.stop(tab);
        // A program may take a moment to end; look again rather than say it did.
        for (let i = 0; i < 6 && read().running.listed.some((row) => row.tab === tab); i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          await load();
        }
        if (read().running.listed.some((row) => row.tab === tab)) set({ problem: "It was asked to stop and still runs. Close its terminal tab to end it." });
      } catch (error) {
        set({ problem: failureOf(error).message });
        await load();
      } finally {
        set({ stopping: read().running.stopping.filter((each) => each !== tab) });
      }
    },
    async open(thread: string, port: number) {
      if (!api) return;
      set({ problem: null });
      try { await api.open(thread, port); } catch (error) { set({ problem: failureOf(error).message }); void load(); }
    },
  };
}
