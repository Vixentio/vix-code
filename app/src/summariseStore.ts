// Asks a lane's agent to summarise its conversation (`summariseV1`, model/summarise.ts). While it does, what's sent to
// the lane waits in its queue, and goes once the engine says how it went.

import type { Failure } from "./ipc.ts";
import { DEFAULT_AGENT } from "./model/agents.ts";
import { summaryLine } from "./model/summarise.ts";
import { notice, type Thread } from "./model/thread.ts";
import type { Ports, State } from "./store.ts";

export function createSummaries(
  ports: Pick<Ports, "summarise" | "stop" | "now">,
  read: () => Pick<State, "threads">,
  deps: {
    update(thread: string, change: (thread: Thread) => Thread): void;
    /** The lane takes words again: its first queued message goes. */
    settled(thread: string): void;
    failureOf(error: unknown): Failure;
  },
) {
  function end(id: string, tone: "info" | "failed", text: string, at?: unknown) {
    deps.update(id, ({ summarising: _, ...thread }) => notice(thread, tone, text, ports.now(), at));
    deps.settled(id);
  }
  return {
    async start(id: string) {
      const thread = read().threads[id];
      if (!thread || thread.summarising || !ports.summarise) return;
      deps.update(id, (now) => ({ ...now, summarising: true }));
      try {
        await ports.summarise(id);
      } catch (error) {
        if (read().threads[id]?.summarising) end(id, "failed", deps.failureOf(error).message);
      }
    },
    /** The engine still says how it ended. */
    async stop(id: string) {
      try {
        await ports.stop(id);
      } catch (error) {
        deps.update(id, (thread) => notice(thread, "failed", deps.failureOf(error).message, ports.now()));
      }
    },
    notification(id: string, params: Record<string, unknown>) {
      const thread = read().threads[id];
      const line = thread?.summarising && summaryLine(params, thread.agent ?? DEFAULT_AGENT);
      if (line) end(id, line.tone, line.text, params.at);
    },
  };
}
