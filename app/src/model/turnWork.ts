// A conversation's tool work, turn by turn: each turn starts with one quiet line ("Working for 16s" while it runs, "Worked
// for 6m 12s" once it ends). What the agent did stays where it did it, folded into lines of its own (model/steps.ts).
// Pure: the list (ui/Events.tsx) asks where each line goes.

import { leftOpen } from "./answer.ts";
import { rowKey, type LaneRow } from "./findInLane.ts";
import { plainLine } from "./markdown.ts";
import { onlyLooks, onlyReads, runsTests, stepNow, stepsTools, stepsWords, stepTools } from "./steps.ts";
import type { ChatItem } from "./thread.ts";
import { inBrowser } from "./toolLine.ts";
import { isCheck, toolWork } from "./toolRows.ts";
import type { Invocation } from "./usage.ts";

/** One turn's work: where its line goes, the rows it folds and what the line can honestly say. */
export interface WorkGroup {
  /** The line's own row key: "work" and the key of the turn's first row, so it stays put as rows arrive. */
  key: string;
  /** The index in the rows the line is drawn before (the turn's first row). */
  at: number;
  /** Tool calls in the turn (a group of reads counts each read). */
  steps: number;
  /** The turn's number when its end was recorded as a checkpoint (a `turn` row), else null. */
  turn: number | null;
  /** The last turn of a thread that is still working: it has not ended. */
  running: boolean;
  /** The earliest time an item of the turn carries, or null when none does. */
  started: number | null;
  /** When it ended: the checkpoint's time, else the latest time an item carries (with its duration); null while running
   *  or when no item carries a time. Never estimated. */
  ended: number | null;
  /** The agent said or did something in it: a turn that was refused has no model that answered. */
  answered: boolean;
  /** Steps in it that a rule or the person refused. */
  denied: number;
}

/** The model that answered in an ended turn, as the agent reported it: the last run that was going between the turn's first
 *  row and its end. Null when nothing says. */
export function turnModel(group: Pick<WorkGroup, "running" | "started" | "ended" | "answered">, runs: readonly Invocation[] | undefined): string | null {
  const { started, ended } = group;
  if (group.running || !group.answered || started === null || ended === null) return null;
  return runs?.findLast((run) => run.model && NOT_A_TURN.every((step) => step !== run.step) && run.startedAt !== null && run.startedAt <= ended &&
    (run.durationMs === null || run.startedAt + run.durationMs >= started))?.model ?? null;
}

/** Runs of the agent that aren't the person's turn. */
const NOT_A_TURN = ["memoryPass", "summarise"];

/** When a turn ended: its checkpoint's time, unless that comes before the turn's own items (a checkpoint the engine
 *  listed out of order, from an earlier turn); then the latest time its items carry. Never before it started. */
function turnEnd(turnAt: number | null, started: number | null, latest: number | null): number | null {
  if (started === null) return null;
  if (turnAt !== null && turnAt >= started) return latest === null ? turnAt : Math.max(turnAt, latest);
  return latest;
}

/** Each turn of `rows` that has something to say on its line: tool work, a recorded end, or work still running. A turn
 *  is the rows after the person spoke (or after the last recorded end) up to the next one; a `turn` row closes it.
 *  `asked`: when they wrote what the first rows are for, which isn't among them. */
export function workGroups(rows: readonly LaneRow[], active: boolean, asked?: number): WorkGroup[] {
  const groups: WorkGroup[] = [];
  let start = 0;
  const close = (end: number, closedBy: "you" | "turn" | "end") => {
    if (end <= start) return;
    const span = rows.slice(start, end);
    let steps = 0;
    let denied = 0;
    let started: number | null = null;
    let latest: number | null = null;
    let turn: number | null = null;
    let turnAt: number | null = null;
    // A tool that never came back (the engine stopped mid-call) leaves the turn's end unknown: no time is said for it.
    let unfinished = false;
    const seen = (at: number | undefined, duration = 0) => {
      if (at === undefined) return;
      started = started === null ? at : Math.min(started, at);
      latest = latest === null ? at + duration : Math.max(latest, at + duration);
    };
    for (const row of span) {
      if (row.kind === "turn") { turn = row.number; turnAt = row.at ?? null; continue; }
      if (row.kind !== "steps") { seen(row.at); continue; }
      for (const tool of stepsTools(row)) {
        steps += 1;
        if (tool.allowed === false) denied += 1;
        seen(tool.at, tool.durationMs);
        if (typeof tool.succeeded !== "boolean" && tool.durationMs === undefined) unfinished = true;
      }
    }
    const running = active && closedBy === "end";
    if (!steps && turn === null && !running) return;
    // An answer alone has only the time it was whole: it began when the person wrote.
    if (!steps && !running) {
      const before = rows[start - 1];
      started = (start === 0 ? asked : before?.kind === "you" ? before.at : undefined) ?? started;
    }
    groups.push({
      key: "work" + rowKey(rows[start]!), at: start, steps, turn, running, started,
      ended: running ? null : turnEnd(turnAt, started, unfinished ? null : latest),
      answered: steps > 0 || span.some((row) => row.kind === "agent"), denied,
    });
  };
  rows.forEach((row, index) => {
    if (row.kind === "you") { close(index, "you"); start = index + 1; }
    else if (row.kind === "turn") { close(index + 1, "turn"); start = index + 1; }
  });
  close(rows.length, "end");
  return groups;
}

/** The line's words: "Working for 16s" / "Worked for 6m 12s", or, where no item carries a time, the steps instead of an
 *  invented duration ("Working", "Worked · 4 steps"). `clock` formats a span (selectors' `elapsed`). */
export function workLine(group: Pick<WorkGroup, "running" | "started" | "ended" | "steps">, now: number,
  clock: (span: { started: number; ended: number | null }, now: number) => string): string {
  const verb = group.running ? "Working" : "Worked";
  if (group.started !== null && (group.running || group.ended !== null)) {
    const time = clock({ started: group.started, ended: group.running ? null : group.ended }, now);
    return `${verb} for ${!group.running && time === "0s" ? "a moment" : time}`;
  }
  if (group.running) return verb;
  // A turn that ended with no tool work and no recorded time (its checkpoint alone) has nothing to say on the line.
  if (!group.steps) return "";
  return `${verb} · ${group.steps} ${group.steps === 1 ? "step" : "steps"}`;
}

/** Words shorter than this can be a mere sign-off ("All set. The list is up to date."), which takes a sentence or two; an
 *  answer with something to tell takes more. What an agent says between its steps is mostly shorter too, so little of the
 *  way there is taken for an answer. When in doubt more is shown: an answer nobody sees is worse than a line too many. */
const SIGN_OFF = 200;
/** After "Done." or "All set." even one line can be the answer: when it's this many times as long. */
const TIMES = 10;

/** Whether what an agent says while it works is a message to read, or a word on the way ("Now the edits."), which goes on its
 *  turn's line. */
export const isMessage = (text: string): boolean => text.length >= SIGN_OFF || /\n\s*\n\s*\S/.test(text.trimStart());

/** Whether a step may have changed a file: it edited one, or ran a command that is no check and doesn't only read. */
export function mayChange(tool: { summary: string; allowed?: boolean }): boolean {
  const { kind, target } = toolWork(tool.summary);
  return tool.allowed !== false && (kind === "edit" || (kind === "run" && !(isCheck(target) ? !/\s--(?:fix|write|update)\b|\s-u\b/.test(target) : onlyReads(target))));
}
/** Whether an agent would report on these steps: not when they only look, check or start something. */
const changes = (row: LaneRow): boolean => row.kind === "steps" && stepsTools(row).some((tool) => {
  const { kind, target } = toolWork(tool.summary);
  return tool.allowed !== false && (kind === "edit" || (kind === "run" && !isCheck(target) && !onlyLooks(target)));
});

/** What an agent's own steps show of its change since it last changed something: whether its tests passed (undefined: it can't
 *  be told from them), and whether it may have opened a page. Null when it changed nothing here. */
export function ownProof(items: readonly ChatItem[]): { tests?: boolean; opened: boolean } | null {
  const at = items.findLastIndex((item) => item.kind === "tool" && mayChange(item));
  if (at < 0) return null;
  const tools = (list: readonly ChatItem[]) => list.flatMap((item) => (item.kind === "tool" && item.allowed !== false ? [item] : [])), since = tools(items.slice(at + 1));
  const run = since.findLast(({ summary }) => toolWork(summary).kind === "run" && runsTests(toolWork(summary).target)), command = run && toolWork(run.summary).target;
  // Of several commands in one, or one whose result went through another, the end says nothing about the tests.
  const told = !!command && isCheck(command) && typeof run.succeeded === "boolean" && (run.succeeded || !command.includes("&&"));
  // Commands after a look at the page don't undo that it was looked at.
  const edited = items.findLastIndex((item) => item.kind === "tool" && item.allowed !== false && toolWork(item.summary).kind === "edit");
  return { ...(told ? { tests: run.succeeded } : {}), opened: tools(items.slice(edited + 1)).some(({ summary }) => !/\binstall\b/.test(summary) && (/\b(?:browser|playwright|puppeteer|cypress|chrome|chromium|screenshot)|_browser_/i.test(summary) || !!inBrowser(summary))) };
}

/** The answer of an ended turn, up to its row `end`: the agent's last words, and, when those are short, the last long ones
 *  before them (a list, a second paragraph, or a last word like "Done." makes shorter ones an answer too). Once something was
 *  changed in between, what was said before can't be the report of it: only of one last step it still is, when that was no
 *  edit or when it leaves something for the person. Nothing when it said nothing. */
function answerRows(rows: readonly LaneRow[], end: number): number[] {
  let newest = -1, last = 0, step: "command" | "edit" | null = null;
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "you" || (newest >= 0 && row.kind === "turn")) break;
    if (newest >= 0 && row.kind === "steps" && changes(row)) {
      if (step) break;
      step = stepsTools(row).some((tool) => toolWork(tool.summary).kind === "edit" && tool.allowed !== false) ? "edit" : "command";
    }
    if (row.kind !== "agent") continue;
    const text = row.text.trim();
    if (step) {
      if (!isMessage(text)) continue;
      return step === "command" || leftOpen(text).length ? [index, newest] : [newest];
    }
    if (newest >= 0 && (text.length >= SIGN_OFF || text.includes("\n") || text.length >= TIMES * last)) return [index, newest];
    if (newest < 0) [newest, last] = [index, text.length];
    if (last >= SIGN_OFF) break;
  }
  return newest < 0 ? [] : [newest];
}

/** Where the answer of an ended turn starts, up to its row `end`; -1 when it said nothing. */
export const answerAt = (rows: readonly LaneRow[], end = rows.length): number => answerRows(rows, end)[0] ?? -1;

const newestOf = (rows: readonly LaneRow[]): LaneRow | undefined => rows.findLast((row) => row.kind !== "notice");

/** What the line of a closed turn stands for, by its key: every row but the agent's answer and what went wrong. While the
 *  turn runs that is all but a message of some length that is the newest there is; what is said on the way is on the line
 *  (`stepUnderWay`). Nothing of a turn the agent never took up: that is all there is to see. `earlier`: of an earlier
 *  message, where passing news is history too. `writing`: the agent writes a message now, so the one before it isn't the
 *  newest any more. `over`: it is done, and only its turn's checks go on. */
export function foldedRows(rows: readonly LaneRow[], groups: readonly WorkGroup[], { earlier = false, writing = false, over = false } = {}): Map<string, number[]> {
  return new Map(groups.map(({ key, at, running, answered, turn }) => {
    const span: number[] = [];
    for (let index = at; answered && index < rows.length && rows[index]!.kind !== "you" && rows[index]!.kind !== "turn"; index += 1) span.push(index);
    const end = at + span.length, newest = newestOf(rows.slice(at, end));
    // The person wrote while it worked: its last words were on the way, not its answer.
    const cut = turn === null && rows[end]?.kind === "you" && newest?.kind === "steps";
    const stand = running && !over ? (!writing && newest?.kind === "agent" && isMessage(newest.text) ? [rows.lastIndexOf(newest)] : [])
      : answerRows(rows, end).filter((index) => !cut || isMessage((rows[index] as { text: string }).text));
    return [key, span.filter((index) => {
      const row = rows[index]!;
      return !stand.includes(index) && !(row.kind === "notice" && (row.tone === "failed" || !earlier));
    })];
  }));
}

/** What an agent says on the way, in one line: its first sentence, as plain words. */
export function remark(text: string): string {
  const line = plainLine(text);
  return /^.+?[.!?…](?=\s+["“'(]?[\p{Lu}\d])/u.exec(line)?.[0] ?? line;
}

/** What a turn under way is at, beside its closed line, from its newest row: the step it takes or the last one it took, or
 *  what its agent said on the way. Null when that row is a message, which stands under the line, and for a step that was
 *  denied. */
export function stepUnderWay(rows: readonly LaneRow[]): string | null {
  const row = newestOf(rows);
  if (row?.kind === "agent") return isMessage(row.text) ? null : remark(row.text);
  if (row?.kind !== "steps") return null;
  const last = row.rows.at(-1)!, tools = stepTools(last);
  if (tools.at(-1)!.allowed === false) return null;
  return tools.some((tool) => tool.allowed !== false && typeof tool.succeeded !== "boolean") ? stepNow(last) : stepsWords({ ...row, rows: [last] });
}
