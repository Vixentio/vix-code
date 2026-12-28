import { splitAnswer } from "./answer.ts";
import { cloudReviewable } from "./cloudReview.ts";
import { changedFiles, type ChangedFile } from "./diff.ts";
import { parsePublishPreflight, type PublishPreflight } from "./host.ts";
import { parseBases } from "./publishBase.ts";
import { changedNow, exchangeAt, exchangeNow, firstWords } from "./exchange.ts";
import { lastWords } from "./oneChange.ts";
import { cutShort, instructionTitle, stands, type Lane, type Request } from "./request.ts";
import { openQuestions } from "./thread.ts";
import { withCloses } from "./issues.ts";
import { pullName } from "./mergeRequest.ts";
import { delivered, pushOnlyHost, siteName, type PushedBranch } from "./pushOnly.ts";
import type { LaneTurns } from "./turns.ts";
import { contenders, racing } from "./race.ts";
import { certain, outcome, type Outcome } from "./leftOut.ts";

export interface PullRequest {
  number: number;
  url: string;
  branch: string;
  /** `publishFollowUpV1`: the branch's tip after the last publish, and how many commits Vixentio made on it. */
  head?: string | null;
  commits?: number;
}

export interface PendingMerge {
  branch: string;
  commit: string;
  conflicts: string[];
  /** `syncBaseV1`, before the request is published: the base can still be taken out again; or a change of it was cut
   *  short and has to be finished first (model/baseSync.ts). */
  undo?: boolean;
  unfinished?: "sync" | "undo";
}

/** `laneConflictsV1`: the lane `from`'s change is in the lane `into`'s copy, whose agent settles the lines both changed. */
export interface LaneJoin {
  into: string;
  from: string;
  /** The files a conflict marker is still in. */
  conflicts: string[];
  undo?: boolean;
  /** It was cut short and has to be finished first. */
  unfinished?: "join" | "undo";
}

export interface Draft {
  title: string;
  body: string;
  draft: boolean;
}

/** A pull request of the request that takes nothing more. */
export interface Replaced { number: number; state: "merged" | "closed" }

export interface Publication extends Draft {
  /** What was published before was merged or closed: this is what was made since, for a pull request of its own. */
  replaces?: Replaced;
  /** `unavailable`: this engine withholds Publish on this platform (Windows), or the project is on a host
   *  Publish doesn't work with (`reason` "unsupportedHost", with the words in `error`); nothing was checked. */
  status: "checking" | "ready" | "blocked" | "recovering" | "publishing" | "published" | "failed" | "unavailable";
  preflight?: PublishPreflight;
  requiredChecks?: string[];
  branch?: string;
  files?: ChangedFile[];
  truncated?: boolean;
  conflicts?: string[];
  error?: string;
  pullRequest?: PullRequest;
  /** `pushOnlyPublishV1`: published on Bitbucket or Azure DevOps, where the person opens the pull request. */
  pushed?: PushedBranch;
  /** When it was published last, on this computer's clock. */
  at?: number;
  /** A writer of the published request took a follow-up: its next Publish adds one commit to the same pull request.
   *  `published` while the round runs, then the round's own preflight (`ready` lists only what changed since). */
  followUp?: boolean;
  /** `updateBranchV1`: the base merged into the lanes' copies. The next Publish commits it with two parents, once no file
   *  in `conflicts` has a marker left. Without a pull request yet (`syncBaseV1`), Publish is one commit on that base. */
  merge?: PendingMerge;
  /** `laneConflictsV1`: the lanes that have another lane's change in their copy (model/laneConflicts.ts). */
  joins?: LaneJoin[];
  /** Why the last Publish or check failed, as the engine's word for it. */
  reason?: string;
  /** `publishBaseRefV1`: the branches the pull request may go into, the engine's pick first (publishBase.ts), for a
   *  request whose lanes started from another branch or a pull request; and the person's pick among them. */
  bases?: string[];
  base?: string;
}

/** Preserve proposal order, independent of completion order or the currently followed lane. */
export function writers(request: Request): Lane[] {
  // A race goes on as its winner's alone; while it's undecided nothing is reviewed or published (model/race.ts).
  if (racing(request)) return [];
  return contenders(request).filter((lane) => lane.writes && (lane.thread?.task?.files ?? 0) > 0);
}

/** Cancelled before its agent began (its start, or Stop all): it made nothing. */
export const neverBegan = ({ cancelled, thread }: Pick<Lane, "cancelled" | "thread">): boolean => !!cancelled && !thread?.task;

export function reviewable(request: Request): boolean {
  return !request.cloud && stands(request) && writers(request).length > 0 &&
    // One that never began doesn't hold the others back.
    contenders(request).every((lane) => {
      const { thread, cancelled, cloud, gone } = lane;
      return neverBegan({ cancelled, thread }) || cutShort(lane) || (!cloud && !cancelled && !gone && thread?.task &&
        ["needsReview", "complete"].includes(thread.task.status) && !openQuestions(thread).length);
    });
}

/**
 * Cloud lanes Review shows: each holds its result for approval, publishes, or was published. Publish for those goes to
 * the server for each run (`cloudRunPublish`); `reviewable` and the engine's pull request stay this computer's.
 */
export function cloudReviewLanes(request: Request): Lane[] {
  return request.phase === "active" ? request.lanes.filter((lane) => !lane.gone && cloudReviewable(lane.thread)) : [];
}

/**
 * Whether a lane takes a follow-up after Publish (`publishFollowUpV1`): one of the local writers of a request published
 * from this computer as a pull request, not while it publishes. Its turn reopens; Publish then adds to the same pull
 * request.
 */
export function takesFollowUp(request: Request | undefined, lane: Lane, followUps: boolean): boolean {
  const publication = request?.publication;
  return followUps && !!delivered(publication) && publication!.status !== "publishing" && !request!.cloud &&
    lane.writes && !lane.gone && !lane.cloud && !lane.thread?.cloud;
}

export const textOf = ({ title, body, draft }: Draft): Draft => ({ title, body, draft });

/** The work is about to change: what Review read of it is old, so it's read again before anything is published. A published
 *  request keeps its pull request, and its next Publish adds to that. */
export function reopened(request: Request): Request {
  const { publication } = request;
  if (!publication) return request;
  return delivered(publication) ? { ...request, publication: {
    ...publication, followUp: true, status: "published", error: undefined, conflicts: undefined,
    files: undefined, truncated: undefined, preflight: undefined, merge: undefined,
  } } : { ...request, publication: undefined, described: request.described ?? textOf(publication) };
}

/** The pull request has every change of its request: published, with no follow-up under way or waiting. */
export function allPublished(request: Request | undefined): boolean {
  const publication = request?.publication;
  return !!delivered(publication) && publication!.status === "published" && !publication!.followUp;
}

/** A follow-up round finished and waits for its preflight: what Review checks before it offers Add to pull request. */
export function followUpDue(request: Request): boolean {
  const publication = request.publication;
  return !!delivered(publication) && !!publication!.followUp && publication!.status === "published" && reviewable(request);
}

/** The follow-up's preflight found changes since the pull request's last commit, or a merged base: Publish adds them as
 *  one commit. A conflict marker left in a file holds it. */
export function followUpReady(publication: Publication): boolean {
  return !!delivered(publication) && !!publication.followUp && publication.status === "ready" && !joinOpen(publication.joins) &&
    !publication.merge?.conflicts.length && (!!publication.merge || (publication.files?.length ?? 0) > 0);
}

/** The base in the copies isn't settled (`syncBaseV1`): a conflict marker is left, or bringing it in was cut short. */
export const mergeOpen = (publication: Publication): boolean => !!publication.merge && (!!publication.merge.unfinished || publication.merge.conflicts.length > 0);

/** Whether Update the branch gets past what Publish was refused for: what was merged is in the base by now, so the copies can
 *  be brought there, and an update that broke off halfway goes on. */
export const updateHelps = ({ reason, replaces }: Pick<Publication, "reason" | "replaces">): boolean =>
  (reason === "newestBaseConflict" || reason === "updateUnfinished") && replaces?.state !== "closed";

/** One agent's change in another's copy isn't settled (`laneConflictsV1`): a marker is left, or it was cut short. */
export const joinOpen = (joins: readonly LaneJoin[] | undefined): boolean => !!joins?.some((join) => join.unfinished || join.conflicts.length > 0);

/** Beside Add to pull request, in plain words: what the follow-up does now, or null when it isn't one. */
export function followUpWords(publication: Publication): string | null {
  const { pullRequest, pushed } = publication;
  if (!(pullRequest || pushed) || !publication.followUp) return null;
  const name = pullRequest ? pullName(pullRequest) : "the pushed branch";
  const files = publication.files?.length ?? 0;
  const { merge } = publication;
  if (joinOpen(publication.joins) && publication.status === "ready") return "Publish waits until the agents’ changes are settled.";
  if (merge && publication.status === "ready") {
    const left = merge.conflicts.length;
    return left ? `${left === 1 ? "1 file still has" : `${left} files still have`} conflict markers. Publish waits until they’re resolved.`
      : `Merges ${merge.branch} into ${name}${files ? `, with ${files === 1 ? "1 changed file" : `${files} changed files`},` : ""} as one commit.`;
  }
  switch (publication.status) {
    case "published": return `A follow-up is under way. When it’s done, publish it here to add one commit to ${name}.`;
    case "checking": return "Checking the follow-up…";
    case "ready": return files
      ? `Adds ${files === 1 ? "1 changed file" : `${files} changed files`} to ${name} as one commit.`
      : `Nothing changed since ${name}’s last commit.`;
    case "publishing": return `Adding to ${name}…`;
    default: return null;
  }
}

/** How much of one turn's answer the description takes when it covers several. */
const TURN_WORDS = 600;

/** An answer cut to its first paragraphs. */
function shortened(text: string): string {
  if (text.length <= TURN_WORDS) return text;
  const cut = text.lastIndexOf("\n\n", TURN_WORDS);
  return cut > 0 ? text.slice(0, cut).trimEnd() : `${text.slice(0, TURN_WORDS).trimEnd()}…`;
}

/** What the lane's agent said at the end of each turn whose changes are still in the lane, oldest first; its last answer
 *  when its turns aren't known. */
function answers(lane: Lane, turns: LaneTurns | undefined, whole = false): string[] {
  const said: string[] = [];
  let last = "";
  for (const item of lane.thread?.items ?? []) {
    if (item.kind === "agent") last = item.text.trim();
    if (item.kind !== "turn") continue;
    const turn = turns?.turns.find((each) => each.number === item.number);
    if (turn?.state === "current" && turn.filesChanged > 0 && last) said.push(last);
    last = "";
  }
  // A turn without a checkpoint of its own.
  if (last) said.push(last);
  if (turns && said.length) return said.length > 1 && !whole ? said.map(shortened) : said;
  const result = lane.thread?.items.findLast((item) => item.kind === "agent")?.text.trim();
  return result ? [result] : [];
}

/** Every file the pull request changes, once a preflight has listed all of them. */
export const listedFiles = ({ files, truncated }: Pick<Publication, "files" | "truncated">): string[] | undefined =>
  files && !truncated ? files.map((file) => file.path) : undefined;

/** What became of the files the request's agents changed. `published`: as in `generateDraft`. */
export function changedOutcome(request: Request, turns: Record<string, LaneTurns | undefined>, published?: readonly string[]): Outcome {
  const known = contenders(request).map((lane) => turns[lane.threadId]);
  return outcome(known.flatMap((lane) => (lane?.turns ?? []).filter((turn) => turn.state === "current").flatMap((turn) => turn.files.map((file) => file.path))),
    known.flatMap((lane) => lane?.reverted ?? []), published);
}

/** `turns`: each lane's turns by thread id, as the engine recorded them. `published`: every file the pull request changes,
 *  once a preflight has listed them. */
export function generateDraft(request: Request, turns: Record<string, LaneTurns | undefined> = {}, published?: readonly string[]): Draft {
  // What was planned for every message, in order: the pull request has all of it. That work goes on, or that a later
  // question gets its answer, tells nothing of the change.
  // One that was stopped counts once its agents went on and made something.
  const made = new Set(writers(request).map(({ exchange }) => exchange ?? 0));
  const plans = [...(request.exchanges ?? []).filter(({ changed }, index) => changed || made.has(index)), request].flatMap(({ proposal }) =>
    (proposal && proposal.status !== "unclear" && proposal.summary && !(proposal.status === "one_agent" && (proposal.continues || (proposal.readOnly && request.exchanges))) ? [proposal.summary] : []));
  const title = request.title || instructionTitle(firstWords(request)) || request.lanes[0]?.thread?.task?.title || "";
  const all = contenders(request);
  // A lane with nothing left in the pull request (its change was reverted) isn't described, unless none has anything.
  const left = all.filter((lane) => lane.thread?.task?.files || !turns[lane.threadId]?.turns.length);
  const lanes = left.length ? left : all;
  const files = changedOutcome(request, turns, published);
  let body: string;
  if (files.gone.length || files.partly.length) {
    // The answers and the plan still tell of what was left out: only what is certain is said.
    body = certain(lanes.flatMap((lane) => answers(lane, turns[lane.threadId], true)), files);
  } else {
    const results = lanes.flatMap((lane) => {
      const result = answers(lane, turns[lane.threadId]);
      // Of several, each without its details: the diff has them. A list item's later paragraphs are indented to stay in it.
      return result.length ? [lanes.length > 1 ? `- ${lane.name}: ${result.map((text) => splitAnswer(text).main).join("\n\n").replace(/\n(?=.)/g, "\n  ")}`
        : result.join("\n\n")] : [];
    });
    body = [...plans, results.join("\n")].filter(Boolean).join("\n\n");
  }
  return {
    title: Array.from(title.trim().split(/\r?\n/)[0] ?? "").slice(0, 256).join(""),
    // Started from a GitHub or GitLab issue: merging closes it.
    body: Array.from(withCloses(Array.from(body).slice(0, 19_950).join(""), request.issue)).slice(0, 20_000).join(""),
    draft: false,
  };
}

/** What a follow-up round did, for its commit: the last answer of each lane that worked in it, claiming only the files the
 *  round changes (the preflight's list), like the description. */
export function roundNote(request: Request, turns: Record<string, LaneTurns | undefined>, files: readonly string[]): string {
  const all = writers(request);
  // A lane that waits for review worked since the last publish; after a Publish that failed, none does any more.
  const worked = all.filter((lane) => lane.thread?.task?.status === "needsReview");
  const lanes = (worked.length ? worked : all).flatMap((lane) => {
    const known = turns[lane.threadId], said = answers(lane, known).at(-1);
    if (!said) return [];
    const last = known?.turns.filter((turn) => turn.state === "current" && turn.filesChanged > 0).at(-1);
    return [{ said, whole: answers(lane, known, true).at(-1)!, changed: (last?.files ?? []).map((file) => file.path), reverted: known?.reverted ?? [] }];
  });
  const result = outcome(lanes.flatMap((lane) => lane.changed), lanes.flatMap((lane) => lane.reverted), files);
  return result.gone.length || result.partly.length ? certain(lanes.map((lane) => lane.whole), result) : lanes.map((lane) => lane.said).join("\n\n");
}

/** The preflight's `merge`, checked: a branch, its commit and the files a marker is still in. */
export function pendingMerge(raw: unknown): PendingMerge | undefined {
  const merge = raw as Partial<PendingMerge> | null | undefined;
  if (!merge || typeof merge.branch !== "string" || typeof merge.commit !== "string" || !Array.isArray(merge.conflicts)) return undefined;
  return { branch: merge.branch, commit: merge.commit, conflicts: merge.conflicts.filter((file): file is string => typeof file === "string"),
    ...(merge.undo === true && { undo: true }),
    ...(merge.unfinished === "sync" || merge.unfinished === "undo" ? { unfinished: merge.unfinished } : {}) };
}

/** The preflight's `joins`, checked. One that can't be read leaves the engine to refuse Publish. */
export function laneJoins(raw: unknown): LaneJoin[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const joins = (raw as (Partial<LaneJoin> | null)[]).flatMap((join) => typeof join?.into === "string" && typeof join.from === "string" && Array.isArray(join.conflicts)
    ? [{ into: join.into, from: join.from, conflicts: join.conflicts.filter((file): file is string => typeof file === "string"),
      ...(join.undo === true && { undo: true }),
      ...(join.unfinished === "join" || join.unfinished === "undo" ? { unfinished: join.unfinished } : {}) }] : []);
  return joins.length ? joins : undefined;
}

/** The engine's answer to Update branch, checked: what was merged and the files left to resolve, by lane. */
export interface BranchUpdate {
  state: "upToDate" | "merged";
  branch: string;
  commit: string;
  conflicts: { thread: string; files: string[] }[];
  unpublished: number;
}

export function branchUpdate(raw: unknown): BranchUpdate | null {
  const answer = raw as Partial<BranchUpdate> | null;
  if (!answer || (answer.state !== "upToDate" && answer.state !== "merged") || typeof answer.branch !== "string" ||
      typeof answer.commit !== "string" || !Array.isArray(answer.conflicts)) return null;
  const conflicts = answer.conflicts.flatMap((lane) => typeof lane?.thread === "string" && Array.isArray(lane.files)
    ? [{ thread: lane.thread, files: lane.files.filter((file) => typeof file === "string") }] : []);
  // A lane it names without files, or one it can't name, would read as resolved.
  if (conflicts.length !== answer.conflicts.length || conflicts.some((lane) => !lane.files.length)) return null;
  return { state: answer.state, branch: answer.branch, commit: answer.commit, conflicts, unpublished: typeof answer.unpublished === "number" ? answer.unpublished : 0 };
}

function replacedOne(value: unknown): Replaced | undefined {
  const { number, state } = (value ?? {}) as Record<string, unknown>;
  return typeof number === "number" && Number.isInteger(number) && number > 0 && (state === "merged" || state === "closed") ? { number, state } : undefined;
}
/** Where what was made since goes, once a pull request takes nothing more. Null while there is none. */
export const replacesWords = ({ replaces, pullRequest }: Pick<Publication, "replaces" | "pullRequest">): string | null =>
  (replaces && !pullRequest ? `Pull request #${replaces.number} was ${replaces.state}. What changed since goes into a new one.` : null);

/** What a new pull request says after one that was merged or closed: only what was asked and done since. */
export function draftSince(request: Request): Draft | null {
  const from = (request.exchanges ?? []).findLastIndex(({ out }) => out) + 1, now = exchangeNow(request);
  const since = Array.from({ length: Math.max(0, now - from + 1) }, (_, index) => from + index).filter((index) => (index === now ? changedNow(request) : request.exchanges![index]!.changed)).map((index) => exchangeAt(request, index));
  const last = since.at(-1);
  if (!from || !last) return null;
  const title = (last.proposal && last.proposal.status !== "unclear" && last.proposal.title) || instructionTitle(last.instruction);
  const said = since.flatMap((view) => view.lanes.filter(({ writes }) => writes).map(({ threadId }) => lastWords(view, threadId)).filter(Boolean));
  return { title: Array.from(title).slice(0, 256).join(""), body: Array.from(said.join("\n\n")).slice(0, 20_000).join(""), draft: false };
}

export function checkedPublication(raw: unknown): Partial<Publication> {
  const preflight = parsePublishPreflight(raw);
  const answer = (raw ?? {}) as Record<string, unknown>;
  const site = pushOnlyHost(preflight.codeHost), where = site ? siteName(site) : preflight.codeHost === "gitlab" ? "GitLab" : "GitHub";
  if (!preflight.blocker && (answer.blocker != null || preflight.gitHubStatus !== "ready")) {
    return { status: "failed", error: `Couldn’t confirm that ${where} is ready.` };
  }
  return {
    preflight,
    status: preflight.blocker ? "blocked" : "ready",
    branch: typeof answer.branch === "string" ? answer.branch : undefined,
    requiredChecks: Array.isArray(answer.requiredChecks) ? answer.requiredChecks.filter((x): x is string => typeof x === "string") : [],
    ...(Array.isArray(answer.files) ? changedFiles(raw) : {}),
    // Always set, so a preflight without a list, or without a merge, clears the last one's.
    merge: pendingMerge(answer.merge),
    joins: laneJoins(answer.joins),
    bases: parseBases(answer.pullRequestBases),
    replaces: replacedOne(answer.replaces),
  };
}
