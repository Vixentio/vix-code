// Pull requests that build on each other, as GitHub has them (Rust's `pull_request_stack`, src-tauri/src/pull_stack.rs):
// the one whose branch this goes into, the open ones that go into this one's branch, and the words for each. Pure. The
// order is read from GitHub's base and head branches; what Vix Code remembers (the pull request a request started from)
// only says whether a lower one's commits still show after it was merged.

import { pullPlace } from "./codeHost.ts";
import { isBranchName } from "./publishBase.ts";
import type { PullPage } from "./pullPage.ts";

type PullState = PullPage["state"];
const STATES: readonly unknown[] = ["open", "draft", "merged", "closed"] satisfies PullState[];

/** A pull request beside this one. */
export interface Beside {
  number: number;
  url: string;
  title: string;
  state: PullState;
  base: string | null;
  head: string | null;
}

export interface PullStack {
  number: number;
  state: PullState;
  base: string | null;
  head: string | null;
  headSha: string | null;
  defaultBranch: string | null;
  /** Its branch is in another repository. */
  fork: boolean;
  /** The person signed in to gh opened it: the engine stacks only on those. */
  mine: boolean;
  /** The branch it goes into was deleted on GitHub. */
  baseGone: boolean;
  below: Beside | null;
  above: Beside[];
  /** Upper ones beyond those listed. */
  more: number;
  /** The one its request started from, once GitHub no longer says it's below. */
  started: Beside | null;
  /** `started` was squashed or rebased when it merged, and this branch doesn't have that commit yet. */
  carries: boolean | null;
}

const live = (state: PullState) => state === "open" || state === "draft";
const branchOf = (value: unknown) => (typeof value === "string" && isBranchName(value) ? value : null);

function besideOf(raw: unknown): Beside | null {
  const pull = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(pull.number) || typeof pull.url !== "string" || !pullPlace(pull.url) || !STATES.includes(pull.state)) return null;
  return { number: pull.number as number, url: pull.url, title: typeof pull.title === "string" ? pull.title : "", state: pull.state as PullState,
    base: branchOf(pull.base), head: branchOf(pull.head) };
}

/** Rust's answer, checked at the edge. */
export function parsePullStack(raw: unknown): PullStack | null {
  const stack = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(stack.number) || !STATES.includes(stack.state) || !Array.isArray(stack.above)) return null;
  return {
    number: stack.number as number, state: stack.state as PullState, base: branchOf(stack.base), head: branchOf(stack.head),
    headSha: typeof stack.headSha === "string" && /^[a-f0-9]{40}$/.test(stack.headSha) ? stack.headSha : null,
    defaultBranch: branchOf(stack.defaultBranch), fork: stack.fork !== false, mine: stack.mine === true, baseGone: stack.baseGone === true,
    below: besideOf(stack.below), above: stack.above.map(besideOf).filter((pull) => pull !== null),
    more: Number.isSafeInteger(stack.more) ? Math.max(0, stack.more as number) : 0,
    started: besideOf(stack.started), carries: typeof stack.carries === "boolean" ? stack.carries : null,
  };
}

/** Which one comes first, or what is in the way, in a sentence or two; null when there is no order to speak of. */
export function orderNote(stack: PullStack): string | null {
  const { below, above, state, base, head } = stack;
  if (below && live(below.state) && above.some((pull) => pull.number === below.number)) {
    return `This one and #${below.number} each go into the other’s branch, so neither comes first. Change where one of them goes on GitHub.`;
  }
  if (live(state)) {
    const to = below?.base ?? "the main branch";
    if (below?.state === "merged") return `#${below.number} was merged into ${to}. This pull request still goes into ${base}, so its change won’t reach ${to} from here.`;
    if (below?.state === "closed") {
      return `#${below.number} was closed without merging, and its changes are still in this branch. Reopen it on GitHub, or move this one to ${to} with both changes.`;
    }
    if (below) return `Merge #${below.number} first. This pull request shows only its own change on top of it.`;
    if (stack.baseGone) return `${base ?? "The branch"}, the branch this goes into, was deleted on GitHub. Choose another base there.`;
  }
  // GitHub closes the pull requests into a branch that is deleted, and opens none again without it.
  if (state === "closed" && stack.baseGone && !above.length) {
    return `${base ?? "The branch"}, the branch this went into, was deleted on GitHub. To go on with this one, restore that branch there and reopen it.`;
  }
  const count = above.length + stack.more;
  if (!count) return null;
  const one = `#${above[0]?.number}`;
  if (state === "merged") {
    return count === 1 ? `This one is merged. ${one} still goes into ${head}: open it to move it on.`
      : `This one is merged. ${count} pull requests still go into ${head}: open each to move it on.`;
  }
  if (state === "closed") return `This one was closed without merging, and ${count === 1 ? one : `${count} pull requests`} still ${count === 1 ? "carries" : "carry"} its changes.`;
  return count === 1 ? "Merge this one first." : "Merge this one first. They don’t depend on each other.";
}

/** Moving this one off the branch of a lower one that ended, to where that one went. Rust checks all of it again. */
export function moveOffer(stack: PullStack): { from: string; to: string; lower: number } | null {
  const { below, base: from, head } = stack;
  const to = below?.base;
  if (!live(stack.state) || !below || live(below.state) || !stack.headSha || !from || !to || to === from || to === head) return null;
  return { from, to, lower: below.number };
}

/** A squashed or rebased lower one: its commits, as they were, still show in this one until the base is merged in. */
export function carriedWords(stack: PullStack): string | null {
  if (!stack.carries || !stack.started || !stack.base || !live(stack.state)) return null;
  return `#${stack.started.number} went into ${stack.base} as a new commit, so GitHub still lists its changes here too. ` +
    `Merging the newest ${stack.base} into this branch leaves only this one’s. Vix Code never rewrites a branch.`;
}

/** Whether the next request can start on this one with its pull request going into this branch, as the engine decides it
 *  (publishBase.ts); null once it isn't open. */
export function buildOn(stack: PullStack): { can: true } | { can: false; why: string } | null {
  if (!live(stack.state) || !stack.head) return null;
  if (stack.fork) return { can: false, why: "The next request can’t build on this one: its branch is in a fork, and a pull request here can’t go into it." };
  if (!stack.mine) return { can: false, why: "The next request can’t build on this one here: someone else opened it, and Vix Code stacks only on pull requests you opened." };
  return { can: true };
}

/** Said before anything merges a pull request into a branch that isn't the repository's default one. */
export function landing(page: Pick<PullPage, "base" | "defaultBranch">): string | null {
  if (!page.base) return null;
  if (!page.defaultBranch) return `Vix Code couldn’t read which branch is the repository’s main one. This goes into ${page.base}.`;
  if (page.base === page.defaultBranch) return null;
  return `This goes into ${page.base}, not ${page.defaultBranch}. Its change reaches ${page.defaultBranch} only when that branch is merged into ${page.defaultBranch} after it.`;
}
