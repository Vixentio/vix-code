// Each open Raw view's read of its lane's agent output (engine `rawOutputV1`, model/agentOutput.ts): while a Raw view
// shows a lane, its output is read every `every` ms from where the last read ended, at once again when the engine says
// more is waiting, and not at all once the engine says the lane's agent doesn't hand it over or the engine is older.
// What was read stays for a few lanes, so ⌘\ back to Raw continues where it was. Memory only.

import { failedOutput, mergeOutput, parseAgentOutput, readingOutput, type AgentOutput } from "./model/agentOutput.ts";

export interface AgentOutputPorts {
  read?(thread: string, after: number): Promise<unknown>;
  /** How often an open view asks for what's new. */
  every: number;
  schedule(run: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

/** How many lanes' output is kept once nothing shows it. */
const KEPT_LANES = 6;

export function createAgentOutput(ports: AgentOutputPorts) {
  const outputs = new Map<string, AgentOutput>();
  const watchers = new Map<string, number>();
  const timers = new Map<string, unknown>();
  const reading = new Set<string>();
  /** Consecutive failed reads per lane: the next read waits longer, up to five intervals. */
  const failures = new Map<string, number>();
  const listeners = new Set<() => void>();

  const set = (thread: string, output: AgentOutput) => {
    outputs.delete(thread);
    outputs.set(thread, output);
    for (const listener of listeners) listener();
  };

  /** The oldest lanes nothing shows go first. */
  function trim() {
    for (const thread of outputs.keys()) {
      if (outputs.size <= KEPT_LANES) return;
      if (!watchers.get(thread)) outputs.delete(thread);
    }
  }

  function later(thread: string) {
    if (!watchers.get(thread) || timers.has(thread)) return;
    const wait = ports.every * Math.min(1 + (failures.get(thread) ?? 0), 5);
    timers.set(thread, ports.schedule(() => {
      timers.delete(thread);
      void read(thread);
    }, wait));
  }

  async function read(thread: string): Promise<void> {
    if (!watchers.get(thread) || reading.has(thread) || !ports.read) return;
    reading.add(thread);
    let again = false;
    try {
      const current = outputs.get(thread) ?? readingOutput;
      const page = parseAgentOutput(await ports.read(thread, current.next));
      if (!page) throw { reason: "engineError" };
      const merged = mergeOutput(outputs.get(thread) ?? readingOutput, page);
      failures.delete(thread);
      set(thread, merged);
      if (merged.status === "unsupported") return;
      again = page.more;
    } catch (error) {
      const failed = failedOutput(outputs.get(thread) ?? readingOutput, error);
      set(thread, failed);
      if (failed.status === "older") return;
      failures.set(thread, (failures.get(thread) ?? 0) + 1);
    } finally {
      reading.delete(thread);
    }
    if (again) void read(thread);
    else later(thread);
  }

  return {
    get: (thread: string): AgentOutput | undefined => outputs.get(thread),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * A Raw view shows `thread`: read it now and while it shows. `engineWord` is the engine's `rawOutput` word; anything
     * but "available" is an older engine, never asked. Returns the call that ends the watch.
     */
    watch(thread: string, engineWord: string | null | undefined): () => void {
      if (engineWord !== "available") return () => {};
      watchers.set(thread, (watchers.get(thread) ?? 0) + 1);
      const known = outputs.get(thread);
      if (!known) set(thread, readingOutput);
      if (known?.status !== "unsupported" && known?.status !== "older") void read(thread);
      return () => {
        const left = (watchers.get(thread) ?? 1) - 1;
        if (left > 0) {
          watchers.set(thread, left);
          return;
        }
        watchers.delete(thread);
        const timer = timers.get(thread);
        if (timer !== undefined) ports.cancel(timer);
        timers.delete(thread);
        failures.delete(thread);
        trim();
      };
    },
  };
}

export type AgentOutputReader = ReturnType<typeof createAgentOutput>;
