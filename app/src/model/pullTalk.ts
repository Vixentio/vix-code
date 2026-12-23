// A pull request's page as people read it (ui/PullRequestPage.tsx): one state, the people and what each decided, its
// checks counted, and its comments, reviews, commits and events as one conversation in time order. Pure: every fact is
// GitHub's (pullPage.ts), and nothing here decides what may be merged or sent.

import type { MergePage } from "./mergeRequest.ts";
import { baseName, branchAction, failingChecks, mergeReadiness, type ConversationItem, type PageCheck, type PullPage, type ReviewThread } from "./pullPage.ts";
import { shownWords } from "./pullWords.ts";

export type HeadState = "open" | "ready" | "blocked" | "draft" | "merged" | "closed";
export const HEAD_WORDS: Record<HeadState, string> = {
  open: "Open", ready: "Ready to merge", blocked: "Blocked", draft: "Draft", merged: "Merged", closed: "Closed",
};

/** Open unless something is known: ready when it can merge, blocked when someone has to do something first. */
export function headState(page: PullPage): HeadState {
  if (page.state !== "open") return page.state;
  if (mergeReadiness(page).ready) return "ready";
  const stopped = branchAction(page) !== null || failingChecks(page).length > 0 || page.review === "changesRequested" || page.review === "required" || page.mergeState === "blocked";
  return stopped ? "blocked" : "open";
}

/** The same for a GitLab merge request, which says itself what stops it. */
export function mergeHeadState(page: MergePage): HeadState {
  if (page.state !== "open") return page.state;
  return page.blocked === null ? "ready" : page.pipeline === "running" ? "open" : "blocked";
}

// MARK: Checks

export type CheckTally = Record<PageCheck["result"], number>;

export function tally(checks: readonly Pick<PageCheck, "result">[]): CheckTally {
  const count: CheckTally = { failing: 0, running: 0, passing: 0, skipped: 0 };
  for (const check of checks) count[check.result] += 1;
  return count;
}

/** The checks in one line; a skipped one isn't counted with those that ran. */
export function tallyWords(count: CheckTally): string {
  const ran = count.failing + count.running + count.passing;
  const checks = (n: number) => (n === 1 ? "check" : "checks");
  const all = ran === 2 ? "Both" : `All ${ran}`;
  if (count.failing) return ran === 1 ? "The check is failing" : count.failing === ran ? `${all} checks are failing` : `${count.failing} of ${ran} checks failing`;
  if (count.running) return `${count.running} ${checks(count.running)} still running`;
  if (count.passing) return ran === 1 ? "The check passed" : `${all} checks passed`;
  return count.skipped ? "Every check was skipped" : "No checks";
}

// MARK: People

/** Coding agents by the names they sign with; each id is the registry's (agentRegistry.ts), for its mark. */
const AGENTS: readonly [RegExp, string][] = [
  [/^claude(?:$|[ -](?:code|opus|sonnet|haiku|fable)\b)/i, "claudeCode"], [/^(?:codex|openai-codex|chatgpt-codex-connector)$/i, "codex"],
  [/^(?:gemini|gemini-code-assist|gemini-cli)$/i, "gemini"], [/^(?:cursor|cursoragent|cursor agent)$/i, "cursor"], [/^(?:copilot|github copilot|copilot-swe-agent|copilot-pull-request-reviewer)$/i, "copilot"],
  [/^(?:opencode|opencode-agent)$/i, "opencode"],
];

/** The agent this name is, or null. */
export const agentNamed = (name: string): string | null => AGENTS.find(([names]) => names.test(name.replace(/\[bot\]$/, "")))?.[1] ?? null;
const isBot = (page: Pick<PullPage, "bots">, name: string) => name.endsWith("[bot]") || !!page.bots?.includes(name);

export type Decision = "approved" | "changes" | "waiting";

export interface Person {
  /** The login, or the name a commit carries when GitHub knows no one by it. */
  name: string;
  kind: "person" | "agent" | "bot";
  /** The agent's id in the registry. */
  agent: string | null;
  you: boolean;
  author: boolean;
  decision: Decision | null;
  commits: number;
  comments: number;
}

export function kindOf(page: Pick<PullPage, "bots">, name: string): Pick<Person, "kind" | "agent"> {
  const agent = agentNamed(name);
  return { agent, kind: agent ? "agent" : isBot(page, name) ? "bot" : "person" };
}

type Peopled = Pick<PullPage, "author" | "conversation" | "reviewers"> & Pick<Partial<PullPage>, "bots" | "viewer" | "commits"> & { threads: readonly { comments: readonly { author: string | null }[] }[] };

/** Everyone in it: the author, then who decided or still has to, then who else wrote or committed; agents and bots last. */
export function peopleOf(page: Peopled): Person[] {
  const people = new Map<string, Person>();
  const find = (name: string | null): Person | null => {
    if (!name) return null;
    const key = name.toLowerCase();
    const known = people.get(key);
    if (known) return known;
    const person: Person = { name, ...kindOf(page, name), you: !!page.viewer && key === page.viewer.toLowerCase(), author: false, decision: null, commits: 0, comments: 0 };
    people.set(key, person);
    return person;
  };
  const author = find(page.author);
  if (author) author.author = true;
  for (const item of page.conversation) {
    const person = find(item.author);
    if (!person) continue;
    if (item.body.trim()) person.comments += 1;
    // The last word counts; a plain comment after an approval changes nothing.
    if (item.state === "approved") person.decision = "approved";
    if (item.state === "changesRequested") person.decision = "changes";
    if (item.state === "dismissed") person.decision = null;
  }
  for (const thread of page.threads) for (const comment of thread.comments) {
    const person = find(comment.author);
    if (person) person.comments += 1;
  }
  for (const commit of page.commits?.list ?? []) for (const each of commit.authors) {
    const person = find(each.login ?? each.name);
    if (person) person.commits += 1;
  }
  // Asked, or asked again after a review: GitHub waits for them.
  for (const name of page.reviewers) {
    const person = find(name);
    if (person) person.decision = "waiting";
  }
  const kinds = { person: 0, agent: 3, bot: 4 };
  const rank = (person: Person) => (person.author ? -1 : kinds[person.kind] || (person.decision ? 1 : 2));
  return [...people.values()].map((person, index) => ({ person, index })).sort((a, b) => rank(a.person) - rank(b.person) || a.index - b.index).map(({ person }) => person);
}

/** What stands under a person's name: what they decided before what they did. */
export function personWords(person: Person): string {
  const did = person.commits ? (person.commits === 1 ? "1 commit" : `${person.commits} commits`)
    : person.comments ? (person.comments === 1 ? "1 comment" : `${person.comments} comments`) : "";
  if (person.author) return "Author";
  switch (person.decision) {
    case "approved": return "Approved";
    case "changes": return "Wants changes";
    case "waiting": return "Asked to review";
    default: return did || (person.kind === "bot" ? "Bot" : "");
  }
}

// MARK: The conversation

export type TalkEvent = "opened" | "commits" | "approved" | "changes" | "dismissed" | "merged" | "closed";

/** A thread on the code, or on nothing in particular (GitLab): GitHub's review thread is one as it is. */
export type TalkThread = Pick<ReviewThread, "resolved" | "outdated" | "line" | "code"> & {
  path: string | null;
  comments: { author: string | null; body: string; at: string | null }[];
};

export type TalkItem =
  | { kind: "said"; key: string; at: string | null; author: string | null; body: string; follows: boolean; reply?: string | null }
  /** `reply`: what an answer goes to; null when it takes none. */
  | { kind: "thread"; key: string; at: string | null; thread: TalkThread; reply: string | null }
  | { kind: "event"; key: string; at: string | null; event: TalkEvent; who: string | null; words: string; titles: string[] }
  /** What bots posted one after another, folded into a line. */
  | { kind: "bots"; key: string; at: string | null; names: string[]; items: ConversationItem[] };

const time = (at: string | null) => (at ? Date.parse(at) : NaN);
/** Messages of one person this close together share one name and picture. */
const TOGETHER = 10 * 60_000;

const REVIEW_EVENTS: Partial<Record<NonNullable<ConversationItem["state"]>, { event: TalkEvent; words: string }>> = {
  approved: { event: "approved", words: "approved" },
  changesRequested: { event: "changes", words: "wants changes" },
  dismissed: { event: "dismissed", words: "had a review dismissed" },
};

/** Everything said and done, oldest first. A thread on the code stands where it was last written in, so a new reply is
 *  at the end, where the person looks. */
export function talkOf(page: PullPage): TalkItem[] {
  const opened = time(page.createdAt ?? null);
  const all: TalkItem[] = [];
  const before: string[] = [];
  for (const commit of page.commits?.list ?? []) {
    if (time(commit.at) <= opened) { before.push(commit.title); continue; }
    all.push({ kind: "event", key: `commit ${commit.sha}`, at: commit.at, event: "commits", who: commit.authors[0]?.login ?? commit.authors[0]?.name ?? null, words: "", titles: [commit.title] });
  }
  // The read lists the newest hundred: older ones were there before them.
  const early = before.length + Math.max(0, (page.commits?.count ?? 0) - (page.commits?.list.length ?? 0));
  if (page.createdAt) {
    all.unshift({ kind: "event", key: "opened", at: page.createdAt, event: "opened", who: page.author, words: early ? `opened this with ${early === 1 ? "1 commit" : `${early} commits`}` : "opened this", titles: before });
  }
  page.conversation.forEach((item, index) => {
    const key = `${item.kind} ${index}`;
    const review = item.state && REVIEW_EVENTS[item.state];
    if (review) all.push({ kind: "event", key: `${key} event`, at: item.at, event: review.event, who: item.author, words: review.words, titles: [] });
    if (!shownWords(item.body)) return;
    const bot = item.author && kindOf(page, item.author).kind === "bot";
    all.push(bot ? { kind: "bots", key, at: item.at, names: [item.author!], items: [item] } : { kind: "said", key, at: item.at, author: item.author, body: item.body, follows: false });
  });
  for (const thread of page.threads) all.push({ kind: "thread", key: `thread ${thread.comments[0]?.id}`, at: thread.comments.at(-1)?.at ?? null, thread, reply: thread.comments[0] ? String(thread.comments[0].id) : null });
  if (page.mergedAt) all.push({ kind: "event", key: "merged", at: page.mergedAt, event: "merged", who: page.mergedBy ?? null, words: `merged this into ${baseName(page)}`, titles: [] });
  else if (page.closedAt && page.state === "closed") all.push({ kind: "event", key: "closed", at: page.closedAt, event: "closed", who: null, words: "Closed without merging", titles: [] });

  return inOrder(all);
}

/** A GitLab merge request's comments the same way: one that stands alone is a message, one with answers a thread. */
export function mergeTalkOf(page: Pick<MergePage, "discussions">): TalkItem[] {
  return inOrder((page.discussions ?? []).map((discussion, index): TalkItem => {
    const { id, path, line, resolved, comments } = discussion;
    const [first, ...more] = comments;
    if (path || more.length || resolved) return { kind: "thread", key: `thread ${id ?? index}`, at: comments.at(-1)?.at ?? null, thread: { path, line, resolved, outdated: false, comments }, reply: id };
    return { kind: "said", key: `said ${id ?? index}`, at: first?.at ?? null, author: first?.author ?? null, body: first?.body ?? "", follows: false, reply: id };
  }));
}

function inOrder(all: TalkItem[]): TalkItem[] {
  // One without a time stays after what it came after.
  let last = -Infinity;
  const timed = all.map((item, index) => {
    const own = time(item.at);
    const at = Number.isFinite(own) ? own : last;
    last = at;
    return { item, at, index };
  }).sort((a, b) => (a.at === b.at ? a.index - b.index : a.at - b.at));

  const out: TalkItem[] = [];
  for (const { item } of timed) {
    const previous = out.at(-1);
    if (item.kind === "bots" && previous?.kind === "bots") {
      previous.items.push(...item.items);
      previous.names = [...new Set([...previous.names, ...item.names])];
      previous.at = item.at;
    } else if (item.kind === "event" && item.event === "commits" && previous?.kind === "event" && previous.event === "commits" && previous.who === item.who) {
      previous.titles.push(...item.titles);
      previous.at = item.at;
    } else if (item.kind === "said") {
      const near = previous?.kind === "said" && previous.author === item.author && time(item.at) - time(previous.at) < TOGETHER;
      out.push({ ...item, follows: near });
    } else out.push(item);
  }
  for (const item of out) {
    if (item.kind === "event" && item.event === "commits") item.words = item.titles.length === 1 ? "pushed" : `pushed ${item.titles.length} commits`;
  }
  return out;
}

/** How many of a conversation's words a person would read: messages and comments on the code, without bots' lines. */
export const talkCount = (items: readonly TalkItem[]): number =>
  items.reduce((sum, item) => sum + (item.kind === "said" ? 1 : item.kind === "thread" ? item.thread.comments.length : 0), 0);
