// A conversation's tool work, turn by turn (design day, 2026-12-19): each turn's tool rows sit under one quiet line
// ("Working for 16s" while the turn runs, "Worked for 6m 12s" once it ends) and fold behind it when the turn ends.
// Pure: the list (ui/Events.tsx) asks where each line goes and which rows it folds.

import { rowKey, type LaneRow } from "./findInLane.ts";
import type { Invocation } from "./usage.ts";

/** One turn's work: where its line goes, the rows it folds and what the line can honestly say. */
export interface WorkGroup {
  /** The line's own row key: "work" and the key of the turn's first row, so it stays put as rows arrive. */
  key: string;
  /** The index in the rows the line is drawn before (the turn's first row). */
  at: number;
  /** The rows that fold behind the line: the turn's tool rows and groups of reads. */
  folds: string[];
  /** Tool calls in the turn (a group of reads counts each read). */
  steps: number;
  /** The turn's number when its end was recorded as a checkpoint (a `turn` row), else null. */
  turn: number | null;
  /** The last turn of a thread that is still working: it has not ended, so it doesn't fold. */
  running: boolean;
  /** The earliest time an item of the turn carries, or null when none does. */
  started: number | null;
  /** When it ended: the checkpoint's time, else the latest time an item carries (with its duration); null while running
   *  or when no item carries a time. Never estimated. */
  ended: number | null;
  /** The agent said or did something in it: a turn that was refused has no model that answered. */
  answered: boolean;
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

const isWork = (row: LaneRow) => row.kind === "tool" || row.kind === "reads";

/** When a turn ended: its checkpoint's time, unless that comes before the turn's own items (a checkpoint the engine
 *  listed out of order, from an earlier turn); then the latest time its items carry. Never before it started. */
function turnEnd(turnAt: number | null, started: number | null, latest: number | null): number | null {
  if (started === null) return null;
  if (turnAt !== null && turnAt >= started) return latest === null ? turnAt : Math.max(turnAt, latest);
  return latest;
}

/** Each turn of `rows` that has something to say on its line: tool work, a recorded end, or work still running. A turn
 *  is the rows after the person spoke (or after the last recorded end) up to the next one; a `turn` row closes it. */
export function workGroups(rows: readonly LaneRow[], active: boolean): WorkGroup[] {
  const groups: WorkGroup[] = [];
  let start = 0;
  const close = (end: number, closedBy: "you" | "turn" | "end") => {
    if (end <= start) return;
    const span = rows.slice(start, end);
    const folds: string[] = [];
    let steps = 0;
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
      if (row.kind === "reads") {
        folds.push(rowKey(row));
        steps += row.tools.length;
        for (const tool of row.tools) { seen(tool.at, tool.durationMs); if (typeof tool.succeeded !== "boolean" && tool.durationMs === undefined) unfinished = true; }
      } else {
        if (row.kind === "tool") { folds.push(rowKey(row)); steps += 1; seen(row.at, row.durationMs); if (typeof row.succeeded !== "boolean" && row.durationMs === undefined) unfinished = true; }
        else seen(row.at);
      }
    }
    const running = active && closedBy === "end";
    if (!steps && turn === null && !running) return;
    groups.push({
      key: "work" + rowKey(rows[start]!), at: start, folds, steps, turn, running, started,
      ended: running ? null : turnEnd(turnAt, started, unfinished ? null : latest),
      answered: steps > 0 || span.some((row) => row.kind === "agent"),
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

/** The group that folds the row with this key (a match find wants to show), or undefined. */
export function groupFolding(groups: readonly WorkGroup[], key: string): WorkGroup | undefined {
  return groups.find((group) => group.folds.includes(key));
}
