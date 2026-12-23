// Walkthroughs of a change, folded into the one store (store.ts): the lane's own agent writes one with the engine's
// read-only review run (`thread.review`, model/walkthrough.ts says how), so a lane does one at a time, a review or a
// walkthrough. The change is read whole before the agent is asked and again once the engine has taken its own copy of
// it: only when both are the same does the answer count. Kept in this window's memory, as reviews are.

import type { Failure } from "./ipc.ts";
import { parseReviewActivity, reviewInFlight } from "./model/aiReview.ts";
import { idOf } from "./model/thread.ts";
import {
  ENGINE_STOPPED, failed, inFlight, MOVED_AT_START, NOTHING_TO_EXPLAIN, readChange, refusalWords, starting, WALKTHROUGH_REQUEST,
  walkthroughActivity, walkthroughKey, type ChangeReader, type WalkthroughRun, type WalkthroughTarget,
} from "./model/walkthrough.ts";
import type { Ports, State } from "./store.ts";

/** By `walkthroughKey`: a lane's turn, its whole change, its comparison and the request each keep their own. */
export type Walkthroughs = Record<string, WalkthroughRun>;

export function createWalkthroughs(
  ports: Ports,
  read: () => State,
  set: (walkthroughs: Walkthroughs) => void,
  failureOf: (error: unknown) => Failure,
) {
  const api = ports.aiReview;
  const update = (key: string, change: (run: WalkthroughRun) => WalkthroughRun) => {
    const run = read().walkthroughs[key];
    if (!run) return;
    const next = change(run);
    if (next !== run) set({ ...read().walkthroughs, [key]: next });
  };
  /** The run on its way in a lane: one at most, as the engine allows. */
  const running = (thread: string) => Object.entries(read().walkthroughs).find(([, run]) => run.thread === thread && inFlight(run));
  const stopRun = async (thread: string, review: string) => {
    try {
      await api?.reviewStop(thread, review);
    } catch {
      // It already ended: its `end` says how.
    }
  };
  // Each reading of a change that may have moved; only the last one's answer counts.
  const checks = new Map<string, number>();

  return {
    /** A walkthrough is being written in this lane, so its agent can't review now. */
    busy: (thread: string) => running(thread) !== undefined,

    /** `thread.reviewActivity`. Answers what a run that just ended cost, when it said. */
    notification(params: Record<string, unknown>): number | null {
      const activity = parseReviewActivity(params), found = activity && running(activity.thread);
      if (!activity || !found) return null;
      update(found[0], (run) => walkthroughActivity(run, activity));
      const run = read().walkthroughs[found[0]]!;
      return inFlight(run) ? null : activity.usage?.costUSD ?? null;
    },

    engineStopped() {
      for (const [key, run] of Object.entries(read().walkthroughs)) if (inFlight(run)) update(key, (each) => failed(each, ENGINE_STOPPED));
    },

    /** The lane's own agent explains the change `reader` reads, read-only. Never starts by itself: the person asks. */
    async start(target: WalkthroughTarget, reader: ChangeReader): Promise<boolean> {
      const { thread, scope, turn } = target;
      if (!api || running(thread) || reviewInFlight(read().aiReviews[thread])) return false;
      const key = walkthroughKey(target), before = read().walkthroughs[key];
      set({ ...read().walkthroughs, [key]: starting(thread, before) });
      // The engine may stop, or the lane go away, while this waits.
      const going = () => { const run = read().walkthroughs[key]; return !!run && inFlight(run); };
      try {
        const change = await readChange(reader);
        if (!going()) return true;
        if (!change.files.length) { update(key, (run) => failed(run, NOTHING_TO_EXPLAIN)); return true; }
        update(key, (run) => ({ ...run, change }));
        const answer = (await api.review(thread, {
          scope, turn: scope === "turn" ? turn : null, threads: scope === "whole" ? target.threads ?? [thread] : null, preferences: WALKTHROUGH_REQUEST,
        }) ?? {}) as Record<string, unknown>;
        const review = idOf(answer.review);
        update(key, (run) => !inFlight(run) ? run : !review ? failed(run, "The engine’s answer couldn’t be read.")
          : { ...run, status: "writing", review, model: run.model ?? (typeof answer.model === "string" ? answer.model.slice(0, 100) : null) });
        // The engine answers once it has read the change itself. The same diff before and after is the one it read.
        const again = await readChange(reader).catch(() => null);
        if (again?.version !== change.version) {
          if (going()) {
            update(key, (run) => ({ ...run, discard: MOVED_AT_START }));
            if (review) await stopRun(thread, review);
          } else update(key, (run) => run.written?.change === change ? failed({ ...run, written: before?.written ?? null }, MOVED_AT_START) : run);
        }
      } catch (error) {
        const failure = failureOf(error);
        update(key, (run) => inFlight(run) ? failed(run, refusalWords(failure.reason, failure.message)) : run);
      }
      return true;
    },

    async stop(thread: string) {
      const run = running(thread)?.[1];
      if (run?.review) await stopRun(thread, run.review);
    },

    /** The change may have moved on (an edit, a turn that ended, a review reopened): read it and say whether the
     *  walkthrough is still about it. */
    async check(target: WalkthroughTarget, reader: ChangeReader) {
      const key = walkthroughKey(target);
      if (!read().walkthroughs[key]?.written) return;
      const turn = (checks.get(key) ?? 0) + 1;
      checks.set(key, turn);
      const version = await readChange(reader).then((change) => change.version, () => null);
      if (checks.get(key) !== turn) return;
      update(key, (run) => {
        if (!run.written) return run;
        const now = version === null ? "unknown" : version === run.written.change.version ? "same" : "moved";
        return now === run.now ? run : { ...run, now };
      });
    },

    /** Clears a change's walkthrough. */
    clear(target: WalkthroughTarget) {
      const { [walkthroughKey(target)]: run, ...rest } = read().walkthroughs;
      if (run && !inFlight(run)) set(rest);
    },

    /** A lane that went away (removed): its walkthroughs go with it. */
    without: (threads: readonly string[]): Walkthroughs =>
      Object.fromEntries(Object.entries(read().walkthroughs).filter(([, run]) => !threads.includes(run.thread))),
  };
}
