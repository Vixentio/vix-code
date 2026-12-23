// Turning a request's messages between agents on and off (`laneMessagesV1`, model/laneMessages.ts). The engine keeps who
// takes part; the request keeps that the person allowed it, so an agent that joins later takes part too.

import type { Failure } from "./ipc.ts";
import { MESSAGES_OFF, laneMessage, messagesHere, messagesOn, foldLaneMessage, offersLaneMessages, talkingLanes } from "./model/laneMessages.ts";
import type { Request } from "./model/request.ts";
import { notice, type Thread } from "./model/thread.ts";
import type { Ports, State } from "./store.ts";

export function createLaneMessages(
  ports: Pick<Ports, "messaging" | "now">,
  read: () => Pick<State, "requests" | "engine">,
  deps: {
    save(request: Request): void;
    update(thread: string, change: (thread: Thread) => Thread): void;
    failureOf(error: unknown): Failure;
    say(message: string): void;
  },
) {
  const busy = new Set<string>();

  async function tell(id: string, on: boolean, quiet: boolean): Promise<void> {
    const request = read().requests[id];
    if (!request || !ports.messaging || !messagesHere(read().engine) || busy.has(id) || !offersLaneMessages(request)) return;
    const lanes = talkingLanes(request);
    busy.add(id);
    try {
      const limit = await ports.messaging(lanes.map((lane) => ({ thread: lane.threadId, name: lane.name })), on);
      const { talks: _, ...now } = read().requests[id] ?? request;
      deps.save(on ? { ...now, talks: true } : now);
      if (!quiet) for (const lane of lanes) deps.update(lane.threadId, (thread) => notice(thread, "info", on ? messagesOn(limit) : MESSAGES_OFF, ports.now()));
    } catch (error) {
      if (!quiet) deps.say(deps.failureOf(error).message);
    } finally {
      busy.delete(id);
    }
  }

  return {
    toggle: (id: string) => tell(id, !read().requests[id]?.talks, false),
    /** An agent joined the request: it takes part when the others do. */
    async joined(id: string) {
      if (read().requests[id]?.talks) await tell(id, true, true);
    },
    notification(params: Record<string, unknown>) {
      const message = laneMessage(params, ports.now());
      const request = message && Object.values(read().requests).find((each) => each.lanes.some((lane) => lane.threadId === message.to));
      if (request) deps.save(foldLaneMessage(request, message, ports.now()));
    },
  };
}
