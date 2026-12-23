// A branch that merges through a merge queue (merge_queue.rs): Rust's answer checked again, what the page says about the
// pull request's place in it, and whether it can be added now. Rust reads everything again first and refuses on its own.
import { baseName, failingChecks, runningChecks, type PullPage, type Readiness } from "./pullPage.ts";
import type { StateWord } from "./words.ts";

export type QueueState = "waiting" | "checking" | "merging" | "stuck" | "unknown";

export interface MergeQueue {
  /** Merging into the base goes through a queue. */
  on: boolean;
  /** This pull request is in it. `place` only when GitHub gave one. */
  queued: { place: number | null; state: QueueState } | null;
}

const WORDS: Record<QueueState, StateWord> = {
  waiting: { word: "In the merge queue", tone: "waiting" },
  checking: { word: "In the merge queue, checks running", tone: "running" },
  merging: { word: "Next to merge", tone: "running" },
  stuck: { word: "In the merge queue, but GitHub says it can’t merge", tone: "failed" },
  unknown: { word: "In the merge queue", tone: "waiting" },
};

const object = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function parseMergeQueue(value: unknown): MergeQueue | null {
  const { on, queued } = object(value);
  if (typeof on !== "boolean") return null;
  if (!queued) return { on, queued: null };
  const { place, state } = object(queued);
  return { on, queued: {
    place: Number.isSafeInteger(place) && (place as number) > 0 ? place as number : null,
    state: typeof state === "string" && Object.hasOwn(WORDS, state) ? state as QueueState : "unknown",
  } };
}

export const queueWords = ({ state }: NonNullable<MergeQueue["queued"]>): StateWord => WORDS[state];

/** The queue brings the base in and picks the way of merging, and GitHub calls a branch that only takes merges from its
 *  queue blocked: neither keeps a pull request out. */
export function queueReadiness(page: PullPage): Readiness {
  const no = (reason: string): Readiness => ({ ready: false, reason });
  if (page.state !== "open") return no(page.state === "draft" ? "It’s a draft. Mark it ready for review to add it." : "This pull request isn’t open.");
  if (page.mergeable === "conflicting" || page.mergeState === "dirty") return no(`It conflicts with ${baseName(page)}.`);
  const failing = failingChecks(page).length;
  if (failing) return no(failing === 1 ? "A check is failing." : `${failing} checks are failing.`);
  if (page.checksUnknown) return no("Some checks couldn’t be read.");
  if (runningChecks(page).length) return no("Checks are still running.");
  if (page.review === "changesRequested") return no("Changes were requested in a review.");
  if (page.review === "required") return no("It needs an approving review.");
  if (page.mergeable !== "mergeable") return no("GitHub is still working out whether this can merge.");
  return { ready: true, reason: null };
}
