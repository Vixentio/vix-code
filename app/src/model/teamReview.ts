// A teammate's review of a run's change (docs/plans/2026-12-14-code-diffs-design.md, 2026-12-13-mac-agent-changes-visible
// -design.md) and the team's review before Publish (20270450000000_review_rules_owner.sql). Pure.
//
// - A run on this computer in a team project sends its change to the team's reviewers when the agent finishes (the engine
//   offers it with the run's lease; the server seals it with its key, so it isn't end-to-end encrypted) only while the
//   project's switch "Show agents' changes to reviewers" is on. The team's owner, editors and commenters who see the
//   request read it (`agentChangeList`/`agentChangeRead`); viewers and outsiders get the answer of no change.
// - A cloud run's Publish waits on the server while the team's review is required (`publishReview`); the client only
//   says so, with who it waits for. Nothing here decides or releases anything.

import type { Member } from "./team.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.slice(0, 50).map(row) : [];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const id = (value: unknown) => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const name = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 100) : "";
const instant = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

/** One agent's change as the server keeps it for reviewers (`agent_change_json`), without its contents. */
export interface SharedChange {
  /** The plan's agent, or null for the request's own run. */
  agent: string | null;
  /** The run it came from (an `agentChangeRead` answer must name the same one). */
  run: string;
  state: "available" | "updating" | "unavailable";
  reason: string | null;
  files: number | null;
  added: number | null;
  removed: number | null;
  storedAt: number | null;
  expiresAt: number | null;
}

/**
 * Where a request's change stands for the team's reviewers:
 * - `notReader`: this person's role doesn't read agents' changes (a viewer), so it can't say.
 * - `off`: the project's switch is off; `canSet` when this person (the team's owner) may turn it on.
 * - `on`: the switch is on; `changes` are what reached the server so far (none until an agent finishes).
 */
export type ChangeShare =
  | { kind: "notReader" }
  | { kind: "off"; canSet: boolean }
  | { kind: "on"; changes: SharedChange[] };

export function changeShare(answer: unknown): ChangeShare {
  const value = row(answer);
  if (value.shown !== true) return { kind: "notReader" };
  const settings = row(value.settings);
  if (settings.visible !== true) return { kind: "off", canSet: settings.canSet === true };
  return {
    kind: "on",
    changes: rows(value.changes).flatMap((c): SharedChange[] => {
      const state = c.state === "available" || c.state === "updating" || c.state === "unavailable" ? c.state : null;
      const run = id(c.run);
      if (!state || !run) return [];
      return [{
        agent: id(c.agent), run, state, reason: typeof c.reason === "string" && /^[a-z_]{1,32}$/.test(c.reason) ? c.reason : null,
        files: count(c.files), added: count(c.additions), removed: count(c.deletions),
        storedAt: instant(c.storedAt), expiresAt: instant(c.expiresAt),
      }];
    }),
  };
}

/** The sentence under "Team review" for a run on this computer, from where its change stands and whether it finished. */
export function changeShareWords(share: ChangeShare, finished: boolean, team: string): string {
  const who = `${team || "The team"}’s owner, editors and commenters`;
  switch (share.kind) {
    case "notReader": return "Your role in this team doesn’t include reading agents’ changes.";
    case "off": return share.canSet
      ? `Showing agents’ changes to reviewers is off for this project. Turn it on and ${who} can read this run’s change once the agent finishes again.`
      : "Showing agents’ changes to reviewers is off for this project. The team’s owner can turn it on.";
    case "on": {
      const available = share.changes.filter((c) => c.state === "available");
      if (available.length) {
        return `${who} can read ${available.length === 1 ? "this change" : `${available.length} agents’ changes`}: the files and their diffs, stored encrypted until it’s published, and for 30 days at most.`;
      }
      if (share.changes.some((c) => c.state === "updating")) return "The agent is working on this change again. It’s sent when it finishes.";
      const gone = share.changes.find((c) => c.state === "unavailable");
      if (gone) return gone.reason === "expired" ? "The change sent for review is no longer kept." : gone.reason === "too_large"
        ? "This change was too large to send for review." : "This change couldn’t be sent for review.";
      return finished ? "This run finished before the changed lines could be sent. They go to the team when the agent finishes again."
        : `It goes to ${who} when the agent finishes.`;
    }
  }
}

/** Totals of what reached reviewers, for the block's one line of numbers; null when nothing did. */
export function sharedTotals(share: ChangeShare): { files: number; added: number; removed: number } | null {
  if (share.kind !== "on") return null;
  const available = share.changes.filter((c) => c.state === "available");
  if (!available.length || available.some((c) => c.files === null || c.added === null || c.removed === null)) return null;
  return available.reduce((sum, c) => ({ files: sum.files + c.files!, added: sum.added + c.added!, removed: sum.removed + c.removed! }),
    { files: 0, added: 0, removed: 0 });
}

/** A project's "Require a teammate's review before publishing" (`reviewRuleRead`); on when the server says nothing else. */
export function reviewRule(answer: unknown, project: string): { required: boolean } | null {
  const rule = row(row(answer).rule);
  if (id(rule.project) !== project.toLowerCase()) return null;
  return { required: rule.teammateReviewRequired !== false };
}

/** The team project's id from `agentChangeSettings` (its own answer to a computer's share and project). */
export function teamProjectOf(answer: unknown): string | null {
  return id(row(row(answer).settings).project);
}

export type ReviewDecision = "approved" | "changesRequested";

export interface ReviewWait {
  /** The server holds Publish for the team's review. */
  required: boolean;
  /** Why or why not (`publishReview.reason`): `changes_requested`, `reviewers_cannot_see`, `review_not_shared`, … */
  reason: string | null;
  /** Named reviewers and their decision on the current version, in the order they were asked. */
  reviewers: { user: string; name: string; decision: ReviewDecision | null }[];
  /** The review is approved and its checks passed (`status.verified`). */
  verified: boolean;
  /** Who decided the current version, from its sign-offs. */
  signoffs: { name: string; decision: ReviewDecision }[];
}

const decision = (value: unknown): ReviewDecision | null => value === "approved" || value === "changesRequested" ? value : null;

/** `reviewRead`'s answer for a request's work: whether Publish waits for the team, and on whom. */
export function reviewWait(answer: unknown): ReviewWait | null {
  const review = row(row(answer).review);
  if (!id(review.work)) return null;
  const word = row(review.publishReview);
  const status = row(review.status);
  return {
    required: word.required === true,
    reason: typeof word.reason === "string" && /^[a-z_]{1,40}$/.test(word.reason) ? word.reason : null,
    reviewers: rows(review.reviewers).flatMap((r) => {
      const user = id(r.user);
      return user ? [{ user, name: name(r.name), decision: decision(r.decision) }] : [];
    }),
    verified: status.verified === true,
    signoffs: rows(status.signoffs).flatMap((s) => {
      const d = decision(s.decision);
      return d ? [{ name: name(s.actorName), decision: d }] : [];
    }),
  };
}

/** Names as a sentence: "Ada", "Ada and Jun", "Ada, Jun and Vi", "Ada, Jun and 3 others". */
export function namesSentence(names: readonly string[], most = 3): string {
  const shown = names.filter(Boolean);
  if (shown.length <= 1) return shown[0] ?? "";
  if (shown.length <= most) return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  const rest = shown.length - (most - 1);
  return `${shown.slice(0, most - 1).join(", ")} and ${rest} others`;
}

/**
 * Who Publish waits for, in the button's words. Named reviewers who haven't approved come first; with nobody named, the
 * team's members who may review it (editors, commenters and the owner, never the result's owner); with neither, the
 * team. Asked for changes, it says by whom. Null while nothing waits.
 */
export function waitingWords(wait: ReviewWait | null, members: readonly Member[], resultOwner: string | null, team: string): string | null {
  if (!wait?.required || wait.verified) return null;
  const changes = [...wait.reviewers.filter((r) => r.decision === "changesRequested").map((r) => r.name),
    ...wait.signoffs.filter((s) => s.decision === "changesRequested").map((s) => s.name)].filter(Boolean);
  if (wait.reason === "changes_requested") return changes.length ? `Changes requested by ${namesSentence([...new Set(changes)])}` : "Changes requested";
  const named = wait.reviewers.filter((r) => r.decision !== "approved" && r.name).map((r) => r.name);
  if (named.length) return `Waiting for review by ${namesSentence(named)}`;
  const eligible = members.filter((m) => m.user !== resultOwner && (m.role === "editor" || m.role === "commenter" || m.role === "owner"))
    .map((m) => m.name).filter(Boolean);
  if (eligible.length) return `Waiting for review by ${namesSentence(eligible)}`;
  return `Waiting for review by ${team || "the team"}`;
}
