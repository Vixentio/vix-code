// The team's review of a result made here, while its Review shows it: asked again every 20 seconds, after each action and
// whenever Publish's own state moves. The engine asks the server each time and holds Publish whatever this says.

import { localReview, type LocalReview } from "./model/localReview.ts";
import { poller, type WatchClock } from "./teamReviewWatch.ts";

export interface LocalReviewState {
  loaded: boolean;
  /** The engine's last answer; null before it, or when the last read failed (then `error` says why). */
  review: LocalReview | null;
  error: string | null;
  busy: "share" | "waive" | null;
  /** Why the last action failed, in plain words. */
  problem: string | null;
}

export const EMPTY_LOCAL_REVIEW: LocalReviewState = { loaded: false, review: null, error: null, busy: null, problem: null };

interface Calls {
  read(): Promise<unknown>;
  share(): Promise<unknown>;
  /** Asks natively in the core, sends the waiver, then publishes. */
  waive(review: LocalReview): Promise<unknown>;
}

const wordsOf = (error: unknown) => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? message : "Vix Code couldn’t do that. Try again.";
};

export function watchLocalReview(calls: Calls, update: (state: LocalReviewState) => void, clock: WatchClock = {}) {
  let state = EMPTY_LOCAL_REVIEW;
  const set = (change: Partial<LocalReviewState>) => { if (!poll.closed) update(state = { ...state, ...change }); };
  const poll = poller(async () => {
    try {
      const review = localReview(await calls.read());
      set(review ? { loaded: true, review, error: null } : { loaded: true, review: null, error: "Vix Code couldn’t read the review. Try again." });
    } catch (error) {
      set({ loaded: true, review: null, error: wordsOf(error) });
    }
  }, 20_000, clock);
  async function act(busy: "share" | "waive", action: () => Promise<unknown>) {
    if (state.busy) return;
    set({ busy, problem: null });
    try {
      await action();
    } catch (error) {
      // A declined dialog changes nothing and says nothing.
      if ((error as { reason?: string } | null)?.reason !== "declined") set({ problem: wordsOf(error) });
    } finally {
      set({ busy: null });
      void poll.now();
    }
  }
  return {
    share: () => act("share", calls.share),
    waive: () => { const { review } = state; return review ? act("waive", () => calls.waive(review)) : Promise.resolve(); },
    refresh: poll.now,
    dispose: poll.dispose,
  };
}
