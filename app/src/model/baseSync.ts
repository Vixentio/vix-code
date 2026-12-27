// The newest base in a request that isn't published yet (`syncBaseV1`): what the engine says the base has, whether it
// can be brought in now or when the agents stop, and the words for it. Review shows one line per fact, and none when
// there is nothing newer. Pure: Rust's checked answers (sync_base.rs) and the request in, words out.

import type { PendingMerge } from "./publication.ts";
import { reviewable } from "./publication.ts";
import { racing } from "./race.ts";
import { beingPlanned, stands, type Request } from "./request.ts";
import { laneWorking } from "./steering.ts";

export interface BaseNews {
  /** `noCounterpart`: the request didn't start from a branch origin has. `unpushedCommits`: it started from commits
   *  origin hasn't got. `rewritten`: origin's branch no longer has the commit it started from. */
  state: "behind" | "rewritten" | "current" | "noCounterpart" | "unpushedCommits";
  branch?: string;
  commit?: string;
  commits?: number;
  /** How many of the commits touch a file the request changed, and which files. */
  touching?: number;
  files: string[];
  /** The pull request the request started from, merged into `branch` since: that branch is what it follows now. */
  mergedPullRequest?: number;
}

export interface BaseSync {
  state: "upToDate" | "synced" | "undone";
  branch: string;
  commit: string;
  conflicts: { thread: string; files: string[] }[];
}

/** One request's base, kept only while the window runs: nothing is fetched or brought in by itself after a restart. */
export interface BaseState {
  news?: BaseNews;
  busy?: "looking" | "getting" | "undoing" | "asking";
  /** Asked for while an agent worked: brought in once all of the request's agents stopped. */
  waiting?: boolean;
  /** Asked for, and there was nothing newer: the branch. */
  current?: string;
  error?: string;
  /** The files someone edited in a copy, which kept the base out. */
  files?: string[];
  /** Counts the times the copies moved to another base, so what Review read of them is read again. */
  moved: number;
}

/** Words around the base's name, which is shown as a name. */
export type Named = readonly [before: string, branch: string, after: string];

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString("en-US")} ${many}`);

/** What Review says about the base, or null when there is nothing newer to say. */
export function newsWords(news: BaseNews): Named | null {
  const branch = news.branch ?? "", merged = news.mergedPullRequest;
  // A squash leaves the commits this request started from behind, which isn't a rewritten branch.
  if (merged && gettable(news)) return [`Pull request #${merged} was merged into `, branch, ". Get the latest to go on from there."];
  if (merged && news.state === "noCounterpart") return [`Pull request #${merged} was merged into `, branch, ", which isn’t on origin any more, so there’s nothing newer to get."];
  switch (news.state) {
    case "current": return null;
    case "behind": {
      if (!news.commits) return ["", branch, " has newer commits."];
      const has = ` has ${count(news.commits, "newer commit", "newer commits")}`;
      if (news.touching === undefined) return ["", branch, `${has}.`];
      if (news.commits === 1) return ["", branch, `${has}. It ${news.touching ? "touches" : "doesn’t touch"} files this request changed.`];
      return ["", branch, `${has}, ${news.touching || "none"} ${news.touching === 1 ? "touches" : "touch"} files this request changed.`];
    }
    case "rewritten": return ["", branch, " was rewritten on origin. It no longer has the commit this request started from."];
    case "unpushedCommits": return ["This request started from commits that aren’t on origin yet. Push them to get the latest ", branch, "."];
    case "noCounterpart": return branch ? ["", branch, " isn’t on origin, so there’s nothing newer to get."]
      : ["This request didn’t start from a branch on origin, so there’s nothing newer to get.", "", ""];
  }
}

/** The base can be brought in: there is something newer, on origin. */
export const gettable = (news: BaseNews | undefined) => news?.state === "behind" || news?.state === "rewritten";

/** What Review says about the base already in the copies of an unpublished request. */
export function mergeWords(merge: PendingMerge, lanes: number): Named {
  if (merge.unfinished === "sync") return ["Getting the latest ", merge.branch, " was interrupted. Finish it before you publish."];
  if (merge.unfinished === "undo") return ["Taking the newer ", merge.branch, " out was interrupted. Finish it before you publish."];
  const left = merge.conflicts.length;
  if (!left) return ["This request is now on ", merge.branch, ` at ${merge.commit.slice(0, 7)}.`];
  return ["The latest ", merge.branch, ` is in the ${lanes === 1 ? "agent’s copy" : "agents’ copies"}. ${
    left === 1 ? "1 file has conflict markers. Publish waits until it’s resolved." : `${left} files have conflict markers. Publish waits until they’re resolved.`}`];
}

/** A request the engine can bring the base into: this computer's own, with no pull request yet. */
function unpublished(request: Request): boolean {
  const publication = request.publication;
  return !request.cloud && stands(request) && !beingPlanned(request) && !racing(request) && !publication?.pullRequest && publication?.status !== "publishing";
}

export const canSync = (request: Request) => unpublished(request) && reviewable(request);

/** Its agents work now, so the base can only come in once they stop. */
export const canWaitForBase = (request: Request) => unpublished(request) && !reviewable(request) &&
  request.lanes.some((lane) => lane.writes && !lane.gone && !lane.cloud && !!lane.thread && !lane.thread.cloud && laneWorking(lane.thread));

/** When a base that waits for the agents comes in. */
export const afterWork = (request: Request) => (request.lanes.filter((lane) => lane.writes).length === 1 ? "when the agent finishes" : "when the agents finish");

/** The branch the lanes started from, as the engine named it when it made their copies. */
export const baseBranch = (request: Request): string | null => request.lanes.find((lane) => lane.writes && lane.thread?.branch)?.thread?.branch ?? null;
