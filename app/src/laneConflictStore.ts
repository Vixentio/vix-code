// Settling two agents' changes to the same lines (`laneConflictsV1`, model/laneConflicts.ts). The person chooses whose
// agent does it: the other one's change goes into that agent's copy, conflicts keep their markers there, and it can be
// undone while nothing was built on it. Nothing is asked before a check of Publish found a conflict.

import type { Failure } from "./ipc.ts";
import { joinsLanesHere } from "./model/engineFeatures.ts";
import { canJoin, laneLabel, type JoinAnswer, type LaneConflictState } from "./model/laneConflicts.ts";
import { joinSteer } from "./model/pullPage.ts";
import { writers } from "./model/publication.ts";
import type { Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export function createLaneConflicts(
  ports: Pick<Ports, "publishing">,
  read: () => Pick<State, "asks" | "requests" | "engine" | "laneConflicts">,
  set: (laneConflicts: Record<string, LaneConflictState>) => void,
  failureOf: (error: unknown) => Failure,
  deps: {
    /** A copy changed: what Publish would send is read again. */
    moved(id: string): Promise<void>;
    steer(thread: string, text: string): Promise<boolean>;
  },
) {
  const looks = new Map<string, symbol>();
  const put = (id: string, change: Partial<LaneConflictState>) =>
    set({ ...read().laneConflicts, [id]: { ...(read().laneConflicts[id] ?? { moved: 0 }), ...change } });
  const calls = () => (joinsLanesHere(read().engine) ? ports.publishing : undefined);
  const threads = (request: Request) => writers(request).map((lane) => lane.threadId);

  /** A copy is changing, or its conflicts are being sent: Publish waits. */
  function changing(id: string): boolean {
    const busy = read().laneConflicts[id]?.busy;
    return !!busy && busy.kind !== "looking";
  }

  async function change(id: string, kind: "joining" | "undoing", into: string, call: ((threads: string[]) => Promise<JoinAnswer>) | undefined): Promise<void> {
    const request = read().requests[id];
    if (!request || !call || !canJoin(request) || changing(id)) return;
    looks.delete(id);
    put(id, { busy: { kind, into }, found: undefined, error: undefined, files: undefined });
    let refused: Pick<LaneConflictState, "error" | "files"> = {};
    try {
      await call(threads(request));
    } catch (error) {
      const { message, files } = failureOf(error);
      refused = { error: message, files };
    }
    put(id, { moved: (read().laneConflicts[id]?.moved ?? 0) + 1 });
    // Also after a refusal: a change that was cut short has to be finished before Publish.
    await deps.moved(id);
    put(id, { busy: undefined, ...refused });
    if (read().requests[id]?.publication?.status === "failed") await store.look(id);
  }

  const store = {
    changing,

    /** After a check found a conflict: which agents, in which files. Keeps what a refused change said. */
    async look(id: string) {
      const request = read().requests[id];
      const call = calls()?.laneConflicts;
      if (!request || !call || !canJoin(request) || changing(id) || threads(request).length < 2) return;
      const look = Symbol();
      looks.set(id, look);
      put(id, { busy: { kind: "looking" }, found: undefined });
      // The check already said that they conflict; without the details its files stay listed.
      const found = await call(threads(request)).catch(() => undefined);
      if (looks.get(id) !== look) return;
      looks.delete(id);
      put(id, { busy: undefined, found });
    },

    /** The person chose `into`'s agent: `from`'s change goes into its copy, or that is finished after it was cut short. */
    async join(id: string, into: string, from: string) {
      const call = calls()?.joinLanes;
      await change(id, "joining", into, call && ((lanes) => call(lanes, into, from)));
    },

    async undo(id: string, into: string) {
      const call = calls()?.undoJoin;
      await change(id, "undoing", into, call && ((lanes) => call(lanes, into)));
    },

    /** "Resolve with …": the agent gets the files a marker is still in, as the engine finds them now. */
    async resolve(id: string, into: string, from: string) {
      const request = read().requests[id];
      const call = calls()?.joinLanes;
      if (!request || !call || !canJoin(request) || changing(id)) return;
      put(id, { busy: { kind: "asking", into }, error: undefined, files: undefined });
      let error: string | undefined;
      try {
        const { conflicts } = await call(threads(request), into, from);
        if (!conflicts.length) await deps.moved(id);
        else if (!await deps.steer(into, joinSteer(laneLabel(request, from), conflicts, read().asks))) {
          error = "The agent couldn’t take the instruction. Ask it in the request.";
        }
      } catch (failure) {
        error = failureOf(failure).message;
      }
      put(id, { busy: undefined, error });
    },
  };
  return store;
}
