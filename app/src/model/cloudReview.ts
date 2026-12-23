// A cloud run's result held for approval, as the server answers it: Publish (`cloud_publish_json` on the run, read by
// `cloudThread`), the agent's change (`agentChangeList`/`agentChangeRead`, agentChanges.ts) and the pull request the
// published branch got (`reviewRead`'s `delivery`). Pure: nothing here calls the server or the engine.

import type { CloudState } from "./cloudWatch.ts";
import type { Thread } from "./thread.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const word = (value: unknown, max = 64) => typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value.slice(0, max) : null;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** The run's `publish` projection: who may ask, whether it was asked or released, and the team's review word. */
export interface CloudPublish {
  requested: boolean;
  started: boolean;
  canRequest: boolean;
  canWithdraw: boolean;
  review: { required: boolean; reason: string | null } | null;
}

export function cloudPublish(raw: unknown): CloudPublish | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Row, review = row(value.review);
  return {
    requested: value.requested === true,
    started: value.started === true,
    canRequest: value.canRequest === true,
    canWithdraw: value.canWithdraw === true,
    review: typeof review.required === "boolean" ? { required: review.required, reason: word(review.reason) } : null,
  };
}

/**
 * What Review shows for a cloud lane, from the run's state, its hold (`cloudHold`) and its `publish`:
 * - `ready`: the starter may publish now (no review needed, nothing asked yet).
 * - `teamReview`: the team reviews it first (`board`: on the web, where its review Board is asked for). No Publish here;
 *   `requested` when the starter already asked to publish once it's approved, `canWithdraw` while that can be taken back.
 * - `notYours`: held, and Publish is its starter's (or the server said nothing about it).
 * - `publishing`: Publish was asked or released and nothing holds it; the host pushes the branch and the run ends.
 * - `published`: the run ended after its Publish was released.
 * - `working`: the agent works on the result again (guidance refines it); `ended`: stopped or failed, nothing to publish.
 */
export type CloudReviewState =
  | { kind: "ready" }
  | { kind: "teamReview"; board: boolean; requested: boolean; canWithdraw: boolean }
  | { kind: "notYours" }
  | { kind: "publishing"; canWithdraw: boolean }
  | { kind: "published" }
  | { kind: "working" }
  | { kind: "ended" };

export function cloudReviewState(thread: Thread): CloudReviewState {
  const cloud = thread.cloud, publish = cloud?.publish ?? null;
  if (!cloud) return { kind: "ended" };
  if (cloud.ended) return publish?.started && thread.task?.status === "complete" ? { kind: "published" } : { kind: "ended" };
  switch (thread.task?.attention) {
    case "readyToPublish": return { kind: "ready" };
    case "publishing": return { kind: "publishing", canWithdraw: !!publish?.canWithdraw };
    case "reviewOnWeb": return { kind: "teamReview", board: true, requested: !!publish?.requested, canWithdraw: !!publish?.canWithdraw };
    case "publishOnWeb":
      return publish?.review?.required
        ? { kind: "teamReview", board: false, requested: publish.requested, canWithdraw: publish.canWithdraw }
        : { kind: "notYours" };
    default: return { kind: "working" };
  }
}

/** A lane Review can show: a cloud run holding its result, publishing, or published. Never one that works or ended otherwise. */
export function cloudReviewable(thread: Thread | null | undefined): boolean {
  if (!thread?.cloud) return false;
  return !["working", "ended"].includes(cloudReviewState(thread).kind);
}

/** The composer under a cloud lane, from what the host does with accepted guidance while its result is held. */
export function heldGuidance(thread: Thread): string | null {
  const state = thread.cloud && !thread.cloud.ended ? cloudReviewState(thread).kind : null;
  if (state === "publishing") return "Publishing. Guidance can’t change this result now.";
  return state && state !== "working" ? "Ask for changes to this result. The agent works on it again, then it waits here." : null;
}

export interface CloudChangeFile {
  path: string;
  change: "created" | "modified" | "deleted" | "renamed";
  from: string | null;
  added: number | null;
  removed: number | null;
  diff?: string;
  omitted?: string;
}

/**
 * The agent's change as the server answers it, or why it can't be shown. `counts` is what the server reports even
 * when the diff can't be read (files, and lines added and removed).
 */
export type CloudChange =
  | { kind: "loading" }
  | { kind: "shown"; files: CloudChangeFile[]; hidden: number }
  | { kind: "unavailable"; reason: CloudChangeReason; counts?: { files: number; added: number; removed: number } }
  | { kind: "failed" };

export type CloudChangeReason = "notReader" | "switchedOff" | "none" | "updating" | "expired" | "notSent" | "tooLarge" | "other";

/** One sentence for each reason. Publish stays offered: the change goes out from the run, not from what's shown here. */
export const CLOUD_CHANGE_WORDS: Record<CloudChangeReason | "failed", string> = {
  notReader: "Your role in this team doesn’t include reading agents’ changes.",
  switchedOff: "Showing agents’ changes is off for this project. The team’s owner can turn it on.",
  none: "The server has no copy of this change to show.",
  updating: "The agent is working on this result again. Its change shows here once it stops.",
  expired: "This change is no longer kept on the server.",
  notSent: "The cloud host didn’t send this change.",
  tooLarge: "This change is too large to show here.",
  other: "This change can’t be shown here.",
  failed: "Vix Code couldn’t read this change. Check your connection and open Review again.",
};

const CHANGES = new Set(["created", "modified", "deleted", "renamed"]);
const MAX_DIFF = 65_536;

function changeSlot(answer: unknown, cloud: Pick<CloudState, "run" | "agent">): Row | null {
  const changes = row(answer).changes;
  if (!Array.isArray(changes)) return null;
  const slot = changes.map(row).find((item) => (item.agent ?? null) === cloud.agent);
  return slot && typeof slot.run === "string" && slot.run.toLowerCase() === cloud.run ? slot : null;
}

function counts(slot: Row) {
  const files = count(slot.files), added = count(slot.additions), removed = count(slot.deletions);
  return files === null || added === null || removed === null ? undefined : { files, added, removed };
}

function unavailable(slot: Row): CloudChange {
  const state = slot.state, reason = slot.reason;
  const why: CloudChangeReason = state === "updating" ? "updating"
    : reason === "expired" ? "expired" : reason === "not_sent" ? "notSent" : reason === "too_large" ? "tooLarge" : "other";
  return { kind: "unavailable", reason: why, counts: counts(slot) };
}

/**
 * `agentChangeList`'s answer for this lane's run. `read` is true when the diff is there to fetch with
 * `agentChangeRead`; otherwise the answer is final.
 */
export function listedChange(answer: unknown, cloud: Pick<CloudState, "run" | "agent">): { change: CloudChange; read: boolean } {
  const value = row(answer);
  if (value.shown !== true) return { change: { kind: "unavailable", reason: "notReader" }, read: false };
  if (row(value.settings).visible === false) return { change: { kind: "unavailable", reason: "switchedOff" }, read: false };
  const slot = changeSlot(answer, cloud);
  if (!slot) return { change: { kind: "unavailable", reason: "none" }, read: false };
  return slot.state === "available" ? { change: { kind: "loading" }, read: true } : { change: unavailable(slot), read: false };
}

/** `agentChangeRead`'s answer: the files with their diffs, or why not. Paths stay relative and bounded. */
export function readChange(answer: unknown, cloud: Pick<CloudState, "run">): CloudChange {
  const value = row(answer);
  if (value.shown !== true) return { kind: "unavailable", reason: "notReader" };
  if (value.visible === false) return { kind: "unavailable", reason: "switchedOff" };
  const change = row(value.change);
  if (typeof change.run !== "string" || change.run.toLowerCase() !== cloud.run) return { kind: "unavailable", reason: "none" };
  if (change.state !== "available" || !Array.isArray(change.content)) return unavailable(change);
  const files = change.content.slice(0, 200).flatMap((raw): CloudChangeFile[] => {
    const file = row(raw), path = file.path;
    if (typeof path !== "string" || !path || path.length > 300 || /^[~/]|\\|(^|\/)\.\.(\/|$)|[\x00-\x1f]/.test(path) || !CHANGES.has(String(file.change))) return [];
    const from = typeof file.from === "string" && file.from.length <= 300 ? file.from : null;
    const diff = typeof file.diff === "string" && file.diff.length <= MAX_DIFF ? file.diff : undefined;
    return [{
      path, change: file.change as CloudChangeFile["change"], from,
      added: count(file.additions), removed: count(file.deletions),
      ...(diff !== undefined ? { diff } : { omitted: word(file.omitted) ?? "unavailable" }),
    }];
  });
  return { kind: "shown", files, hidden: count(change.hidden) ?? 0 };
}

/** Why a file's diff isn't shown (agentChanges.ts `agentChangeOmissions`), as the diff pane says it. */
export const OMITTED_WORDS: Record<string, string> = {
  sensitive: "A sensitive file: its diff isn’t shown.",
  own_changes: "This file also has changes that weren’t the agent’s, so its diff isn’t shown.",
  binary: "A binary file: no text to show.",
  too_large: "Too large to show here.",
  secret: "It may hold a secret, so its diff was held back.",
  over_total: "Past the size limit for one change, so its diff isn’t shown.",
  unavailable: "Its diff isn’t available.",
};

export interface CloudPullRequest {
  number: number;
  url: string;
}

/**
 * The pull request a published cloud run got (`reviewRead` › `review.delivery`), or why there is none yet.
 * `failed` when the server recorded that opening it failed.
 */
export function deliveredPullRequest(answer: unknown): CloudPullRequest | "pending" | "failed" {
  const delivery = row(row(row(answer).review).delivery);
  const number = count(delivery.prNumber), url = delivery.prURL;
  if (number && typeof url === "string" && url.length <= 300 && !/[\s\x00-\x1f]/.test(url)) return { number, url };
  return delivery.pullRequestFailure ? "failed" : "pending";
}

/**
 * Mirrors Rust's `pull_request_url` (publish.rs): only such a link is offered as one; anything else is shown as text.
 * Rust checks it again before opening.
 */
export function isPullRequestLink(url: string): boolean {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9]\d*)$/.exec(url);
  return !!match && match[2] !== "." && match[2] !== ".." && Number.isSafeInteger(Number(match[3]));
}

export const isUUID = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
