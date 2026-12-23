// An AI review of a lane's change (engine `aiReviewV1`, gap 5.7): the lane's own agent reads the change the diff shows
// and answers with findings, a judgement on the person's own agent and usage, never a check. Pure: the engine's answers
// and notifications in, what the window shows out. The engine checks every finding before it sends it (a file of the
// change, a line on the new side of its diff, bounded and redacted words); this checks the shape again. Words the
// engine sends are content: they're shown through the safe Markdown components, never as HTML.

import { agentWords } from "./agentWords.ts";
import type { DraftComment, LineAnchor } from "./diffComment.ts";
import { commentLimit } from "./diffComment.ts";
import { idOf, timestamp } from "./thread.ts";

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const text = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : "");
const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

export type AiReviewScope = "turn" | "agent" | "whole" | "base";
export type Severity = "blocker" | "should-fix" | "nit";
export const SEVERITIES: readonly Severity[] = ["blocker", "should-fix", "nit"];

export const SEVERITY_WORDS: Record<Severity, { one: string; many: string }> = {
  blocker: { one: "blocker", many: "blockers" },
  "should-fix": { one: "should fix", many: "should fix" },
  nit: { one: "nit", many: "nits" },
};

export interface AiFinding {
  /** The window's own id for the finding (its place in the answer). */
  id: string;
  file: string;
  /** A line on the new side of the file's diff; null: about the whole file. */
  line: number | null;
  severity: Severity;
  title: string;
  body: string;
  /** The person dismissed it, or added it to the comments for the agent. */
  dismissed: boolean;
  drafted: boolean;
}

/** What the agent reported the review cost, as it reported it. */
export interface AiReviewUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUSD: number | null;
}

/** One lane's review for this session: never saved (the engine keeps none across a restart either). */
export interface AiReviewRun {
  scope: AiReviewScope;
  /** With the turn scope: the turn reviewed. */
  turn: number | null;
  /** The engine's id once it started. */
  review: string | null;
  /** starting: asked, not started yet; reviewing: the agent reads; then how it ended. */
  status: "starting" | "reviewing" | "done" | "stopped" | "failed";
  /** The tools the agent has asked for so far. */
  reads: number;
  files: number | null;
  model: string | null;
  summary: string;
  findings: AiFinding[];
  /** Findings the engine left out (outside the change). */
  dropped: number;
  usage: AiReviewUsage | null;
  /** Why it didn't start or finish, in plain words; null otherwise. */
  problem: string | null;
}

export const REVIEW_PREFERENCES_LIMIT = 500;
const TITLE_LIMIT = 120;
const FINDINGS_LIMIT = 50;

/** The review this lane asked for, before the engine answers. */
export function reviewStarting(scope: AiReviewScope, turn: number | null): AiReviewRun {
  return { scope, turn: scope === "turn" ? turn : null, review: null, status: "starting", reads: 0, files: null, model: null, summary: "",
    findings: [], dropped: 0, usage: null, problem: null };
}

/** Whether a review is still on its way. */
export function reviewInFlight(run: AiReviewRun | undefined): boolean {
  return run?.status === "starting" || run?.status === "reviewing";
}

/** `thread.review`'s answer: the review's id, how many files it looks at and the model. Activity may have come first. */
export function reviewStarted(run: AiReviewRun, answer: unknown): AiReviewRun {
  const raw = object(answer) ?? {};
  const review = idOf(raw.review);
  if (!review || (run.review && run.review !== review)) return run;
  return {
    ...run, review,
    status: run.status === "starting" ? "reviewing" : run.status,
    files: count(raw.files) ?? run.files,
    model: run.model ?? (text(raw.model, 100) || null),
  };
}

/** Why a review couldn't start, in plain words. */
export function reviewRefusalWords(reason: string, message: string): string {
  switch (reason) {
    case "aiReviewUnavailable": return "AI review works with Claude Code lanes.";
    case "aiReviewBusy": return "A review is already running in this lane. Stop it or wait for it to finish.";
    case "threadNotFound": return "This lane isn’t running in the engine any more, so it can’t be reviewed.";
    case "emptyChange": return "There are no changes to review.";
    case "protocolMismatch": return "Update the engine to review a change with your agent.";
    case "reviewPreferencesSecret": return "Your review preferences look like they hold a password or key, so nothing was sent. Edit them, then try again.";
    default: return message || "The review couldn’t start.";
  }
}

export function reviewRefused(run: AiReviewRun, reason: string, message: string): AiReviewRun {
  return { ...run, status: "failed", problem: reviewRefusalWords(reason, message) };
}

export const REVIEW_ENGINE_STOPPED = "The engine stopped, so the review ended. Review again once it’s running.";

const END_WORDS: Record<string, string> = {
  timedOut: "The review took too long, so it was stopped.",
  notSignedIn: "Claude Code isn’t signed in. Check its sign-in in Settings › AI accounts, then review again.",
  usageLimited: "Claude Code’s usage limit was reached. Review again later.",
  modelUnavailable: "That model isn’t available to your Claude Code.",
  guardViolation: "The review used a tool Vix Code’s guard didn’t see, so it was stopped.",
  agentUnavailable: "Claude Code couldn’t start.",
  noAnswer: "Claude Code finished without findings Vix Code could read.",
};

export interface AiReviewActivity {
  thread: string;
  review: string;
  kind: "progress" | "end";
  reads: number | null;
  succeeded: boolean;
  reason: string | null;
  summary: string;
  findings: Omit<AiFinding, "id" | "dismissed" | "drafted">[];
  dropped: number;
  model: string | null;
  usage: AiReviewUsage | null;
  at?: number;
}

function finding(value: unknown): Omit<AiFinding, "id" | "dismissed" | "drafted"> | null {
  const raw = object(value);
  if (!raw || typeof raw.file !== "string" || !raw.file || !SEVERITIES.includes(raw.severity as Severity)) return null;
  const title = text(raw.title, TITLE_LIMIT).trim();
  if (!title) return null;
  const line = raw.line === undefined || raw.line === null ? null : count(raw.line);
  if (line === 0 || (raw.line !== undefined && raw.line !== null && line === null)) return null;
  return { file: raw.file.slice(0, 1_000), line, severity: raw.severity as Severity, title, body: agentWords(raw.body) };
}

function usage(value: unknown): AiReviewUsage | null {
  const raw = object(value);
  if (!raw) return null;
  const cost = typeof raw.costUSD === "number" && Number.isFinite(raw.costUSD) && raw.costUSD >= 0 ? raw.costUSD : null;
  const reported = { inputTokens: count(raw.inputTokens), outputTokens: count(raw.outputTokens), costUSD: cost };
  return reported.inputTokens === null && reported.outputTokens === null && reported.costUSD === null ? null : reported;
}

/** `thread.reviewActivity`, checked; null when it isn't one. */
export function parseReviewActivity(params: Raw): AiReviewActivity | null {
  const thread = idOf(params.thread);
  const review = idOf(params.review);
  const kind = params.kind;
  if (!thread || !review || (kind !== "progress" && kind !== "end")) return null;
  const findings = Array.isArray(params.findings) ? params.findings.slice(0, FINDINGS_LIMIT).flatMap((value) => finding(value) ?? []) : [];
  return {
    thread, review, kind, ...timestamp(params.at),
    reads: count(params.reads),
    succeeded: params.succeeded === true,
    reason: typeof params.reason === "string" ? params.reason.slice(0, 64) : null,
    summary: agentWords(params.summary).trim(),
    findings,
    dropped: count(params.dropped) ?? 0,
    model: text(params.model, 100) || null,
    usage: usage(params.usage),
  };
}

/** Progress, or the end. Activity for a review this lane didn't ask for changes nothing; activity that arrives before
 * `thread.review`'s answer belongs to the review still waiting for its id (one per lane at a time). */
export function reviewActivity(run: AiReviewRun, activity: AiReviewActivity): AiReviewRun {
  if (run.review ? run.review !== activity.review : run.status !== "starting") return run;
  if (!reviewInFlight(run)) return run;
  const next = { ...run, review: activity.review };
  if (activity.kind === "progress") return { ...next, status: "reviewing", reads: Math.max(run.reads, activity.reads ?? 0) };
  const ended = { ...next, model: activity.model ?? run.model, usage: activity.usage };
  if (activity.succeeded) {
    return {
      ...ended, status: "done", problem: null, summary: activity.summary, dropped: activity.dropped,
      findings: activity.findings.map((found, index) => ({ ...found, id: `${activity.review}:${index}`, dismissed: false, drafted: false })),
    };
  }
  if (activity.reason === "stopped") return { ...ended, status: "stopped", problem: null };
  return { ...ended, status: "failed", problem: END_WORDS[activity.reason ?? ""] ?? "The review couldn’t finish." };
}

/** The review ended with the engine. */
export function reviewEngineStopped(run: AiReviewRun): AiReviewRun {
  return reviewInFlight(run) ? { ...run, status: "failed", problem: REVIEW_ENGINE_STOPPED } : run;
}

export function setFinding(run: AiReviewRun, id: string, change: Partial<Pick<AiFinding, "dismissed" | "drafted">>): AiReviewRun {
  if (!run.findings.some((found) => found.id === id)) return run;
  return { ...run, findings: run.findings.map((found) => (found.id === id ? { ...found, ...change } : found)) };
}

/** Whether a review belongs to the diff on screen: the same scope, and for a turn the same turn. */
export function reviewShows(run: AiReviewRun | undefined, scope: AiReviewScope, turn: number | null): run is AiReviewRun {
  return !!run && run.scope === scope && (scope !== "turn" || run.turn === turn);
}

/** The findings still open (not dismissed), blockers first as the engine sent them. */
export function openFindings(run: AiReviewRun | undefined): AiFinding[] {
  return run?.status === "done" ? run.findings.filter((found) => !found.dismissed) : [];
}

/** How many open findings each file has. */
export function findingCounts(run: AiReviewRun | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const found of openFindings(run)) counts[found.file] = (counts[found.file] ?? 0) + 1;
  return counts;
}

/** "1 blocker · 2 should fix · 3 nits", in severity order, leaving out what has none. */
export function severityCounts(findings: readonly AiFinding[]): { severity: Severity; words: string }[] {
  return SEVERITIES.flatMap((severity) => {
    const n = findings.filter((found) => found.severity === severity).length;
    return n ? [{ severity, words: `${n} ${n === 1 ? SEVERITY_WORDS[severity].one : SEVERITY_WORDS[severity].many}` }] : [];
  });
}

/** A file's open findings: by the new-side line they're on (among `lines`, the lines the diff shows), and the rest
 * (about the whole file, or on a line the diff doesn't show now). */
export function placeFindings(findings: readonly AiFinding[], path: string, lines: ReadonlySet<number>): { byLine: Map<number, AiFinding[]>; file: AiFinding[] } {
  const byLine = new Map<number, AiFinding[]>();
  const file: AiFinding[] = [];
  for (const found of findings) {
    if (found.file !== path) continue;
    if (found.line !== null && lines.has(found.line)) byLine.set(found.line, [...(byLine.get(found.line) ?? []), found]);
    else file.push(found);
  }
  return { byLine, file };
}

/** The finding as a comment for the lane's agent, through the same batch as the person's own line comments: on its
 * line (with the line's own text), or about the whole file. Its words fit one message; a long body is cut with "…". */
export function findingDraft(found: AiFinding, lineText: string | null): DraftComment {
  const anchor: LineAnchor = found.line !== null && lineText !== null
    ? { path: found.file, side: "new", line: found.line, text: lineText }
    : { path: found.file, side: "new", line: found.line ?? 1, text: "", whole: true };
  // A line the diff doesn't show now goes as a note about the file, naming the line.
  const where = found.line !== null && lineText === null ? ` (line ${found.line})` : "";
  const words = `From an AI review (${SEVERITY_WORDS[found.severity].one}): ${found.title}${where}\n\n${found.body}`.trim();
  const limit = commentLimit(anchor);
  return { anchor, words: words.length <= limit ? words : words.slice(0, Math.max(0, limit - 1)) + "…" };
}

/** What the agent reported the review cost, in words; null when it reported nothing. */
export function usageWords(reported: AiReviewUsage | null): string | null {
  if (!reported) return null;
  const parts: string[] = [];
  if (reported.inputTokens !== null || reported.outputTokens !== null) {
    const tokens = (reported.inputTokens ?? 0) + (reported.outputTokens ?? 0);
    parts.push(`${tokens.toLocaleString("en-US")} tokens`);
  }
  if (reported.costUSD !== null) parts.push(`$${reported.costUSD < 0.01 && reported.costUSD > 0 ? reported.costUSD.toFixed(4) : reported.costUSD.toFixed(2)}`);
  return parts.length ? parts.join(" · ") : null;
}

/** The person's review preferences for a project, where they're kept on this computer. */
export const reviewPreferencesKey = (project: string) => `vix.reviewPreferences.${project}`;

/** Preferences as they're kept and sent: trimmed, at most 500 characters. */
export function cleanPreferences(value: string): string {
  return value.replace(/\0/g, "").trim().slice(0, REVIEW_PREFERENCES_LIMIT);
}
