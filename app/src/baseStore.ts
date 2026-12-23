// Getting the newest base into a request that isn't published yet (`syncBaseV1`, model/baseSync.ts). The base is
// looked up when the person opens Review, never on a timer, and it's brought in only when they ask: now, or once the
// request's agents stop. Conflicts stay in the copies until the person sends them to the lane's agent or undoes it.

import type { Failure } from "./ipc.ts";
import { baseBranch, canSync, canWaitForBase, type BaseState, type BaseSync } from "./model/baseSync.ts";
import { syncsBaseHere } from "./model/engineFeatures.ts";
import { baseSteer } from "./model/pullPage.ts";
import { writers } from "./model/publication.ts";
import type { Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export function createBases(
  ports: Pick<Ports, "publishing">,
  read: () => Pick<State, "asks" | "requests" | "engine" | "bases">,
  set: (bases: Record<string, BaseState>) => void,
  failureOf: (error: unknown) => Failure,
  deps: {
    /** The copies are on another base: what Publish would send is read again. */
    moved(id: string): Promise<void>;
    steer(thread: string, text: string): Promise<boolean>;
    note(thread: string, words: string): void;
  },
) {
  const looks = new Map<string, symbol>();
  const put = (id: string, change: Partial<BaseState>) =>
    set({ ...read().bases, [id]: { ...(read().bases[id] ?? { moved: 0 }), ...change } });
  const calls = () => (syncsBaseHere(read().engine) ? ports.publishing : undefined);
  const threads = (request: Request) => writers(request).map((lane) => lane.threadId);

  /** One change of the lanes' base, for one press. Null when it can't start or was refused; why is in the state. */
  async function change(id: string, busy: "getting" | "undoing"): Promise<BaseSync | null> {
    const request = read().requests[id];
    const call = busy === "getting" ? calls()?.syncBase : calls()?.undoSync;
    if (!request || !call || !canSync(request) || changing(id)) return null;
    looks.delete(id);
    put(id, { busy, waiting: undefined, current: undefined, error: undefined, files: undefined });
    let answer: BaseSync | null = null;
    try {
      answer = await call(threads(request));
      put(id, { news: undefined, current: answer.state === "upToDate" ? answer.branch : undefined, moved: (read().bases[id]?.moved ?? 0) + 1 });
    } catch (error) {
      const { message, files } = failureOf(error);
      put(id, { error: message, files });
    }
    // Also after a refusal: a change that was cut short has to be finished before Publish.
    await deps.moved(id);
    put(id, { busy: undefined });
    return answer;
  }

  /** The copies are changing, or their conflicts are being sent: Publish waits. */
  function changing(id: string): boolean {
    const busy = read().bases[id]?.busy;
    return !!busy && busy !== "looking";
  }

  const store = {
    changing,

    /** On opening Review: one fetch. */
    async look(id: string) {
      const request = read().requests[id];
      const call = calls()?.baseNews;
      if (!request || !call || !canSync(request) || changing(id)) return;
      const look = Symbol();
      looks.set(id, look);
      put(id, { busy: "looking", news: undefined, current: undefined, error: undefined, files: undefined });
      const news = await call(threads(request)).then((news) => ({ news }), (error: unknown) => {
        const { reason, message } = failureOf(error);
        // Review already says that a change of the base has to be finished.
        return { error: reason === "syncUnfinished" ? undefined : message };
      });
      if (looks.get(id) !== look) return;
      looks.delete(id);
      put(id, { busy: undefined, ...news });
    },

    /** "Get the latest main": now, or once the agents stop. */
    async get(id: string) {
      const request = read().requests[id];
      if (request && calls() && canWaitForBase(request)) return put(id, { waiting: true });
      await change(id, "getting");
    },

    dontWait(id: string) {
      if (read().bases[id]?.waiting) put(id, { waiting: undefined });
    },

    async undo(id: string) {
      if (await change(id, "undoing")) await store.look(id);
    },

    /** "Resolve with the agent": each lane's agent gets its own files. The engine says which those are now. */
    async resolve(id: string) {
      const request = read().requests[id];
      const call = calls()?.syncBase;
      if (!request || !call || !canSync(request) || changing(id)) return;
      put(id, { busy: "asking", error: undefined, files: undefined });
      let error: string | undefined;
      try {
        const { branch, conflicts } = await call(threads(request));
        const sent = await Promise.all(conflicts.map((lane) => deps.steer(lane.thread, baseSteer(branch, lane.files, read().asks))));
        if (sent.includes(false)) error = "The agent couldn’t take the instruction. Ask it in the request.";
        else if (!conflicts.length) await deps.moved(id);
      } catch (failure) {
        error = failureOf(failure).message;
      }
      put(id, { busy: undefined, error });
    },

    /** After a turn ended and nothing queued went to the agent: a base asked for meanwhile comes in now. */
    async settled(id: string) {
      const request = read().requests[id];
      if (!request || !read().bases[id]?.waiting || !canSync(request)) return;
      const lanes = writers(request);
      const branch = baseBranch(request) ?? "base branch";
      const answer = await change(id, "getting");
      if (!answer) return deps.note(lanes[0]!.threadId, `Couldn’t get the latest ${branch}. ${read().bases[id]?.error ?? ""}`.trim());
      if (answer.state === "upToDate") return deps.note(lanes[0]!.threadId, `This request already has the latest ${answer.branch}.`);
      for (const { thread, files } of answer.conflicts) {
        deps.note(thread, `The latest ${answer.branch} is in this copy. ${files.length === 1 ? "1 file conflicts" : `${files.length} files conflict`}: resolve ${files.length === 1 ? "it" : "them"} or undo it in Review.`);
      }
      if (!answer.conflicts.length) deps.note(lanes[0]!.threadId, `This request is now on the latest ${answer.branch}.`);
    },
  };
  return store;
}
