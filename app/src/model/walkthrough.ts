// A walkthrough of a change: the change told as ordered steps, each a short title, why it was done, and the exact lines
// it covers, with the lines nobody explained counted and listed first. The lane's own agent writes it in the same
// read-only run as an AI review (model/aiReview.ts): the engine has one such run, so the steps come back as its
// findings, in the shape `WALKTHROUGH_REQUEST` asks for. Its answer is untrusted: only what parses strictly is kept,
// every range is checked against the very diff it was written for, a step that points at a line that isn't in that diff
// is dropped whole, and its lines count as unexplained. Pure.

import type { AiFinding, AiReviewActivity, AiReviewScope, AiReviewUsage } from "./aiReview.ts";
import type { ChangedFile, ChangeList, DiffHunk } from "./diff.ts";
import { parseUnifiedDiff } from "./diff.ts";
import type { Thread } from "./thread.ts";
import type { LaneTurns } from "./turns.ts";

/** What the agent is asked for, sent where a review's preferences go (at most 500 characters, src-tauri/src/lanes.rs).
 *  The person's own review preferences aren't sent with it. */
export const WALKTHROUGH_REQUEST = "Don't review. Explain this change to its reader instead. Each finding is one step, in reading order; "
  + "together they cover every changed line. title: \"1. Short title\"; a step in several files repeats its number and title per file. "
  + "severity: nit. No line. body: first the line ranges it covers, + new side, - old side, each inside one hunk, like: +12-20 -8-9. "
  + "Then why it was done, in plain words, from the request and the code only. Don't guess: leave out what you can't explain. No praise.";

export const STEPS_LIMIT = 30;
const TITLE_LIMIT = 120, WHY_LIMIT = 4_000, RANGES_LIMIT = 60, FILES_READ = 200;

// ---- The change it is written for

/** One file of the change, as the diff showed it. */
export interface ChangePart extends Pick<ChangedFile, "path" | "change" | "from"> {
  hunks: DiffHunk[];
  /** Why it has no lines to show ("binary", "tooLarge"); null when it has. */
  reason: string | null;
}

/** The exact diff a walkthrough is about. `version` is equal only for the same files with the same lines. */
export interface ChangeSnapshot {
  files: ChangePart[];
  truncated: boolean;
  version: string;
}

/** How the change on screen is read: its files, then one file's diff at a time. */
export interface ChangeReader {
  list: () => Promise<ChangeList>;
  file: (path: string) => Promise<{ diff?: string; reason?: string }>;
}

/** The change, whole. A file that can't be read fails it all: a walkthrough is only ever about lines Vix Code has. */
export async function readChange(reader: ChangeReader): Promise<ChangeSnapshot> {
  const { files, truncated } = await reader.list();
  const listed = files.slice(0, FILES_READ);
  const texts: { diff?: string; reason?: string }[] = new Array(listed.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, listed.length) }, async () => {
    while (next < listed.length) {
      const at = next++;
      texts[at] = await reader.file(listed[at]!.path);
    }
  }));
  const parts = listed.map(({ path, change, from }, at): ChangePart => {
    const hunks = texts[at]!.diff ? parseUnifiedDiff(texts[at]!.diff!) : [];
    return { path, change, from, hunks, reason: hunks.length ? null : texts[at]!.reason ?? "noText" };
  });
  return {
    files: parts, truncated: truncated || files.length > listed.length,
    version: JSON.stringify([truncated, files.length, ...listed.map(({ path, change, from }, at) => [path, change, from, texts[at]!.diff ?? null, texts[at]!.reason ?? null])]),
  };
}

// ---- The steps

/** Changed lines of one file, by their numbers on each side, in order. */
export interface CoveredFile { path: string; old: number[]; new: number[] }

export interface WalkthroughStep {
  number: number;
  title: string;
  why: string;
  files: CoveredFile[];
}

type Side = "old" | "new";
const RANGE = /^`?([+-])(\d{1,7})(?:[-–](\d{1,7}))?`?[,;]?(?=\s|$)/;
const NUMBERED = /^(\d{1,2})[.)]\s+(\S.*)$/;

/** The ranges a body starts with, and the words after them; null when it doesn't start with one. */
function rangesOf(body: string): { ranges: { side: Side; from: number; to: number }[]; why: string } | null {
  const ranges: { side: Side; from: number; to: number }[] = [];
  let rest = body.trimStart();
  for (let found = RANGE.exec(rest); found; found = RANGE.exec(rest)) {
    const from = Number(found[2]), to = Number(found[3] ?? found[2]);
    if (from < 1 || to < from || ranges.length >= RANGES_LIMIT) return null;
    ranges.push({ side: found[1] === "+" ? "new" : "old", from, to });
    rest = rest.slice(found[0].length).trimStart();
  }
  return ranges.length ? { ranges, why: rest.trim() } : null;
}

/** The changed lines the ranges cover, or null when one of them leaves the lines the diff shows. */
function covered(part: ChangePart, ranges: readonly { side: Side; from: number; to: number }[]): CoveredFile | null {
  const shown = { old: new Set<number>(), new: new Set<number>() }, changed = { old: new Set<number>(), new: new Set<number>() };
  for (const line of part.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.old !== null) shown.old.add(line.old);
    if (line.new !== null) shown.new.add(line.new);
    if (line.kind === "removed") changed.old.add(line.old!);
    if (line.kind === "added") changed.new.add(line.new!);
  }
  const found = { old: new Set<number>(), new: new Set<number>() };
  for (const { side, from, to } of ranges) {
    if (to - from >= shown[side].size) return null;
    for (let line = from; line <= to; line++) {
      if (!shown[side].has(line)) return null;
      if (changed[side].has(line)) found[side].add(line);
    }
  }
  const sorted = (lines: Set<number>) => [...lines].sort((a, b) => a - b);
  return found.old.size || found.new.size ? { path: part.path, old: sorted(found.old), new: sorted(found.new) } : null;
}

/** The agent's answer as steps, in its order and numbered from 1, and how many it left behind: a step is dropped whole
 *  when any part of it isn't in the asked shape, names a file outside the change, or points at a line that isn't in it. */
export function parseSteps(findings: readonly Pick<AiFinding, "file" | "title" | "body">[], change: ChangeSnapshot): { steps: WalkthroughStep[]; dropped: number } {
  const parts = new Map(change.files.map((part) => [part.path, part]));
  const steps = new Map<number, WalkthroughStep & { bad: boolean }>();
  let shapeless = 0;
  for (const finding of findings) {
    const title = NUMBERED.exec(finding.title.trim());
    if (!title) { shapeless += 1; continue; }
    const number = Number(title[1]);
    const step = steps.get(number) ?? { number, title: title[2]!.slice(0, TITLE_LIMIT), why: "", files: [], bad: false };
    steps.set(number, step);
    const part = parts.get(finding.file), body = rangesOf(finding.body);
    const lines = part && body && covered(part, body.ranges);
    if (!lines) { step.bad = true; continue; }
    const before = step.files.find((file) => file.path === lines.path);
    if (before) for (const side of ["old", "new"] as const) before[side] = [...new Set([...before[side], ...lines[side]])].sort((a, b) => a - b);
    else step.files.push(lines);
    if (body!.why && !step.why.includes(body!.why)) step.why = `${step.why}${step.why ? "\n\n" : ""}${body!.why}`.slice(0, WHY_LIMIT);
  }
  const all = [...steps.values()].sort((a, b) => a.number - b.number);
  const kept = all.filter((step) => !step.bad && step.why && step.files.length).slice(0, STEPS_LIMIT);
  return { steps: kept.map(({ title, why, files }, at) => ({ number: at + 1, title, why, files })), dropped: shapeless + all.length - kept.length };
}

/** The changed lines no step covers, and the files with no lines anyone could cover. */
export interface Unexplained {
  files: CoveredFile[];
  /** Changed files without lines to show (a picture, a file too large, a rename): never covered, so always listed. */
  noLines: ChangePart[];
  lines: number;
  /** Every changed line. */
  of: number;
}

export function unexplained(change: ChangeSnapshot, steps: readonly WalkthroughStep[]): Unexplained {
  const files: CoveredFile[] = [];
  let lines = 0, of = 0;
  for (const part of change.files) {
    const mine = steps.flatMap((step) => step.files.filter((file) => file.path === part.path));
    const said = { old: new Set(mine.flatMap((file) => file.old)), new: new Set(mine.flatMap((file) => file.new)) };
    const left: CoveredFile = { path: part.path, old: [], new: [] };
    for (const line of part.hunks.flatMap((hunk) => hunk.lines)) {
      if (line.kind === "context") continue;
      of += 1;
      const side = line.kind === "added" ? "new" : "old";
      if (!said[side].has(line[side]!)) left[side].push(line[side]!);
    }
    lines += left.old.length + left.new.length;
    if (left.old.length || left.new.length) files.push(left);
  }
  return { files, noLines: change.files.filter((part) => part.reason !== null), lines, of };
}

/** Which steps each changed line of a file belongs to, by `lineKey`. A line in no step isn't there. */
export function stepsByLine(steps: readonly WalkthroughStep[], path: string): Map<string, number[]> {
  const by = new Map<string, number[]>();
  for (const step of steps) for (const file of step.files) if (file.path === path) for (const side of ["old", "new"] as const) {
    for (const line of file[side]) by.set(lineKey(side, line), [...(by.get(lineKey(side, line)) ?? []), step.number]);
  }
  return by;
}
export const lineKey = (side: Side, line: number) => `${side}:${line}`;

/** The hunks cut to the lines covered and a little around each, to show a step's lines and not the whole file. */
export function excerpt(hunks: readonly DiffHunk[], lines: CoveredFile, around = 2): (DiffHunk & { index: number })[] {
  const wanted = { old: new Set(lines.old), new: new Set(lines.new) };
  const cut: (DiffHunk & { index: number })[] = [];
  for (const hunk of hunks) {
    const keep = new Set<number>();
    hunk.lines.forEach((line, at) => {
      if (!(line.kind === "added" ? wanted.new.has(line.new!) : line.kind === "removed" && wanted.old.has(line.old!))) return;
      for (let near = Math.max(0, at - around); near <= Math.min(hunk.lines.length - 1, at + around); near++) keep.add(near);
    });
    let run: DiffHunk["lines"] = [];
    const close = () => {
      if (!run.length) return;
      const first = (side: Side) => run.find((line) => line[side] !== null)?.[side] ?? 0;
      const size = (side: Side) => run.filter((line) => line[side] !== null).length;
      cut.push({ index: cut.length, header: `@@ -${first("old")},${size("old")} +${first("new")},${size("new")} @@`, lines: run });
      run = [];
    };
    hunk.lines.forEach((line, at) => { if (keep.has(at)) run.push(line); else close(); });
    close();
  }
  return cut;
}

/** "12–20, 24": line numbers in order, as ranges. */
export function rangeWords(lines: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges.map(([from, to]) => from === to ? String(from) : `${from}–${to}`).join(", ");
}

/** "lines 12–20, removed 8–9", for a file's covered lines. */
export function coveredWords(file: CoveredFile): string {
  const added = file.new.length ? `${file.new.length === 1 ? "line" : "lines"} ${rangeWords(file.new)}` : "";
  const removed = file.old.length ? `removed ${rangeWords(file.old)}` : "";
  return [added, removed].filter(Boolean).join(", ");
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : one + "s"}`;

/** "14 of 96 changed lines, and 1 file without lines to show"; null when every line is in a step. */
export function unexplainedWords(left: Unexplained): string | null {
  const files = left.noLines.length ? `${plural(left.noLines.length, "file")} without lines to show` : "";
  if (!left.lines) return files || null;
  return `${left.lines.toLocaleString("en-US")} of ${plural(left.of, "changed line")}${files ? `, and ${files}` : ""}`;
}

/** The walkthrough as Markdown for a pull request's description: what nobody explained is in it too. */
export function walkthroughMarkdown(change: ChangeSnapshot, steps: readonly WalkthroughStep[]): string {
  const code = (path: string) => "`" + path.replaceAll("`", "") + "`";
  const files = (list: readonly CoveredFile[]) => list.map((file) => `- ${code(file.path)}: ${coveredWords(file)}`).join("\n");
  const left = unexplained(change, steps), words = unexplainedWords(left);
  return [
    "## Walkthrough",
    ...steps.map((step) => `### ${step.number}. ${step.title}\n\n${step.why}\n\n${files(step.files)}`),
    ...(words ? [`### Not explained\n\n${words}.\n\n${[files(left.files), left.noLines.map((part) => `- ${code(part.path)}`).join("\n")].filter(Boolean).join("\n")}`] : []),
  ].join("\n\n") + "\n";
}

// ---- Who changed a file

/** A turn that changed a file, and the message it answered, as the lane's own record has them. */
export interface FileTurn {
  turn: number;
  /** The start of the message, on one line; null when the lane's record no longer holds it. */
  message: string | null;
  /** The message was the planner's, not the person's. */
  planner: boolean;
  /** Messages sent while the turn went on. */
  more: number;
}

const MESSAGE_LIMIT = 160;

/** The turns whose checkpoint lists the file, newest first. Nothing is guessed: a file no checkpoint lists has none, a
 *  turn a rewind left behind isn't counted, and a message is named only when the conversation still holds the turn whole. */
export function fileTurns({ items, earlier }: Pick<Thread, "items" | "earlier">, turns: LaneTurns | undefined, path: string): FileTurn[] {
  return (turns?.turns ?? []).filter((turn) => turn.state === "current" && turn.files.some((file) => file.path === path)).reverse().map((turn) => {
    const end = items.findIndex((item) => item.kind === "turn" && item.number === turn.number);
    let start = end;
    while (start > 0 && items[start - 1]!.kind !== "turn") start -= 1;
    // Where the turn began: the divider of the turn before it, or the conversation's own start.
    const before = items[start - 1];
    const whole = before?.kind === "turn" ? before.number === turn.number - 1 : turn.number === 1 && !earlier;
    const said = end < 0 || !whole ? [] : items.slice(start, end).flatMap((item) => item.kind === "you" ? [item] : []);
    const text = said[0]?.text.replace(/\s+/g, " ").trim() ?? "";
    return {
      turn: turn.number, message: text ? (text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT - 1).trimEnd()}…` : text) : null,
      planner: said[0]?.from === "coordinator", more: Math.max(0, said.length - 1),
    };
  });
}

// ---- One lane's run

export interface WalkthroughTarget {
  /** The lane whose agent writes it (in the whole request, the lane followed). */
  thread: string;
  scope: AiReviewScope;
  turn: number | null;
  /** With the whole request: its local writers, this lane among them. */
  threads?: string[];
}

/** A finished walkthrough and the diff it was written for. */
export interface Written {
  change: ChangeSnapshot;
  steps: WalkthroughStep[];
  dropped: number;
  model: string | null;
  usage: AiReviewUsage | null;
}

/** The walkthrough of one change on screen, for this session: never saved, as a review isn't. */
export interface WalkthroughRun {
  thread: string;
  /** The engine's id for the run on its way. */
  review: string | null;
  /** idle: nothing on its way; starting: the change is read and the agent asked; writing: the agent reads. */
  status: "idle" | "starting" | "writing" | "stopped" | "failed";
  reads: number;
  model: string | null;
  /** What the last run that wrote nothing reported it cost. */
  usage: AiReviewUsage | null;
  /** Why the last run wrote nothing, in plain words. */
  problem: string | null;
  /** The diff the run on its way is about. */
  change: ChangeSnapshot | null;
  /** The run's answer won't be used, and why: the change moved while it started. */
  discard: string | null;
  /** The last finished one; it stays while another is written. */
  written: Written | null;
  /** Whether the change is still the one `written` is about; unknown when it can't be read now. */
  now: "same" | "moved" | "unknown";
}

export const MOVED_AT_START = "The change moved on while the walkthrough started, so it was stopped. Write it again.";
export const NOTHING_TO_EXPLAIN = "There are no changes to explain.";
export const ENGINE_STOPPED = "The engine stopped, so the walkthrough ended. Write it again once it’s running.";
export const NO_STEPS = "Claude Code finished without steps Vix Code could read.";

/** Where a change's walkthrough is kept: its scope and lane, and for a turn its number. */
export function walkthroughKey({ thread, scope, turn, threads }: WalkthroughTarget): string {
  return scope === "whole" ? `whole:${[...(threads ?? [thread])].sort().join(",")}` : `${scope}:${thread}${scope === "turn" ? `:${turn}` : ""}`;
}

export const inFlight = (run: WalkthroughRun | undefined): boolean => run?.status === "starting" || run?.status === "writing";

/** Asked: the last finished walkthrough stays on screen until another replaces it. */
export function starting(thread: string, before?: WalkthroughRun): WalkthroughRun {
  return { thread, review: null, status: "starting", reads: 0, model: null, usage: null, problem: null, change: null, discard: null,
    written: before?.written ?? null, now: before?.now ?? "same" };
}

export function failed(run: WalkthroughRun, problem: string): WalkthroughRun {
  return { ...run, status: "failed", review: null, change: null, discard: null, problem };
}

const END_WORDS: Record<string, string> = {
  timedOut: "The walkthrough took too long, so it was stopped.",
  notSignedIn: "Claude Code isn’t signed in. Check its sign-in in Settings › AI accounts, then write it again.",
  usageLimited: "Claude Code’s usage limit was reached. Write it again later.",
  modelUnavailable: "That model isn’t available to your Claude Code.",
  guardViolation: "The run used a tool Vix Code’s guard didn’t see, so it was stopped.",
  agentUnavailable: "Claude Code couldn’t start.",
  noAnswer: NO_STEPS,
};

/** Why a walkthrough couldn't start, in plain words. */
export function refusalWords(reason: string, message: string): string {
  switch (reason) {
    case "aiReviewUnavailable": return "Walkthroughs work with Claude Code lanes.";
    case "aiReviewBusy": return "A review is already running in this lane. Stop it or wait for it to finish.";
    case "threadNotFound": return "This lane isn’t running in the engine any more, so its change can’t be explained.";
    case "emptyChange": return NOTHING_TO_EXPLAIN;
    case "protocolMismatch": return "Update the engine to have your agent explain a change.";
    default: return message || "The walkthrough couldn’t start.";
  }
}

/** The engine's activity for the run on its way: progress, or its end. Another run's activity changes nothing. */
export function walkthroughActivity(run: WalkthroughRun, activity: AiReviewActivity): WalkthroughRun {
  // Before the change was read there is no run in the engine yet: nothing that arrives is this one's.
  if (!inFlight(run) || !run.change || (run.review && run.review !== activity.review)) return run;
  if (activity.kind === "progress") return { ...run, review: activity.review, status: "writing", reads: Math.max(run.reads, activity.reads ?? 0) };
  const model = activity.model ?? run.model, ended = { ...run, model, usage: activity.usage };
  if (run.discard) return failed(ended, run.discard);
  if (activity.reason === "stopped") return { ...failed(ended, ""), status: "stopped", problem: null };
  if (!activity.succeeded) return failed(ended, END_WORDS[activity.reason ?? ""] ?? "The walkthrough couldn’t finish.");
  const { steps, dropped } = parseSteps(activity.findings, run.change);
  // Words that aren't steps at all are no walkthrough; steps that point outside the change are said to be left out.
  if (!steps.length && !activity.findings.some((finding) => NUMBERED.test(finding.title.trim()))) return failed(ended, NO_STEPS);
  return { ...run, review: null, status: "idle", change: null, reads: 0, problem: null, usage: null, now: "same",
    written: { change: run.change, steps, dropped: dropped + activity.dropped, model, usage: activity.usage } };
}
