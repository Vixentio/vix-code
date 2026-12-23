// A team's review of a result made on this computer, before it's published (engine `macReviewV1`, `thread.publishReview`).
// The engine asks the server and holds Publish itself; this reads its answer and says it in words. Pure.

/** The engine's words. `none`: this lane's team hasn't the rule (or its server doesn't know it), so nothing waits. */
const STATES = ["none", "notRequired", "waived", "approved", "notShared", "waiting", "cannotSee", "changes", "checks", "unfinished"] as const;
export type LocalReviewState = (typeof STATES)[number];
const OPEN: readonly LocalReviewState[] = ["none", "notRequired", "waived", "approved"];

export interface LocalReview {
  state: LocalReviewState;
  /** The run and version this answer is about, and the change on disk: what Publish without review names. */
  run: string | null;
  version: string | null;
  number: number | null;
  change: string | null;
  /** Pictures of this very version that sharing would send, and whether its checks ran on it. */
  pictures: number;
  checksCurrent: boolean;
  ownsTeam: boolean;
}

const id = (value: unknown) => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : null;
const whole = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

/** The engine's answer, checked; null when it isn't one, which holds Publish as an unread answer does. */
export function localReview(raw: unknown): LocalReview | null {
  const answer = (raw ?? {}) as Record<string, unknown>;
  const state = STATES.find((word) => word === answer.state);
  return state ? {
    state, run: id(answer.run), version: id(answer.version), number: whole(answer.number),
    change: typeof answer.change === "string" && /^[\da-f]{64}$/.test(answer.change) ? answer.change : null,
    pictures: whole(answer.pictures) ?? 0, checksCurrent: answer.checksCurrent === true, ownsTeam: answer.ownsTeam === true,
  } : null;
}

export const reviewHolds = (review: LocalReview): boolean => !OPEN.includes(review.state);

/** The team's owner may skip the review of a finished result nobody asked changes to; the server decides again. */
export const mayWaive = (review: LocalReview): boolean =>
  review.ownsTeam && !!review.run && !!review.change && reviewHolds(review) && review.state !== "changes" && review.state !== "unfinished";

/** What Publish waits for and what to do about it. `who`: whom it waits for, from the team's reviewers. */
export function localReviewWords(review: LocalReview, team: string, who: string | null): { title: string; detail: string } {
  switch (review.state) {
    case "waiting": return {
      title: who ?? `Waiting for review by ${team}`,
      detail: `${review.number ? `Version ${review.number}` : "This result"} is shared with ${team}. Publish opens once it’s approved.`,
    };
    case "cannotSee": return {
      title: "Nobody who can review sees this request",
      detail: "On the web, let an editor or commenter see it. Publish opens once one of them approves.",
    };
    case "changes": return {
      title: who ?? "Changes requested",
      detail: "Continue the request with what they asked for, then share the new result.",
    };
    case "checks": return {
      title: "The checks of the shared result haven’t passed",
      detail: "Nobody can approve it until they do. Continue the request, then share the new result.",
    };
    case "unfinished": return {
      title: "The latest turn changed files and didn’t finish",
      detail: `${team} reviews finished results, so there’s nothing to approve yet. Continue the request, then share its result.`,
    };
    default: return {
      title: `${team} reviews this before it’s published`,
      detail: !review.pictures
        ? "A review needs a picture of the result as it is now, and there isn’t one yet. Ask the agent to take one."
        : `Sharing sends ${review.pictures === 1 ? "its picture" : `its ${review.pictures} pictures`} and what its checks said, not its code.` +
          (review.checksCurrent ? "" : " Its checks haven’t run on this version, so nobody can approve it yet."),
    };
  }
}

/** Why Publish waits when the engine couldn't ask. */
export const REVIEW_UNREAD = "Vix Code couldn’t check the team’s review, so Publish waits.";

/** One sentence for Keep it moving, which stops with it. */
export function reviewStop(review: LocalReview): string {
  switch (review.state) {
    case "waiting": case "cannotSee": return "The team hasn’t approved this result yet. See its review in Review.";
    case "changes": return "A teammate asked for changes. Continue the request, then share the new result in Review.";
    case "checks": return "The shared result’s checks haven’t passed, so the team can’t approve it. See Review.";
    case "unfinished": return "The latest turn changed files and didn’t finish. Continue the request, then share its result in Review.";
    default: return "The team reviews this result before it’s published. Share it in Review.";
  }
}

/** The person's message to the agent when a review needs a picture. */
export const ASK_FOR_PICTURE =
  "Take a picture of the change in the running app for the team’s review: the page it shows on, at phone and desktop size. Don’t change anything else.";

export const WAIVE_LABEL = "Publish without review";
