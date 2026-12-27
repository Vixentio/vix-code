// A lane's turns and their checkpoints (engine protocol 1.6, `checkpointsV1`; design § 4.4, § 6.2, § 8.4). Pure:
// the engine's answers are checked here, and the words the turn dividers, the rewind confirmation and the palette
// show are made here from them. Nothing is invented: a turn exists only because the engine recorded its checkpoint.

import { timestamp } from "./thread.ts";

export interface TurnFile {
  path: string;
  change: "created" | "modified" | "deleted";
  added: number | null;
  removed: number | null;
}

export interface Turn {
  /** 1 for the first turn; a turn after a rewind takes the next free number. */
  number: number;
  /** The checkpoint the turn began from (0: before the first turn). */
  base: number;
  /** When it ended, in milliseconds. */
  at: number;
  /** abandoned: a rewind went back past it; it can still be rewound to until `expires`. */
  state: "current" | "abandoned";
  expires: number | null;
  files: TurnFile[];
  filesChanged: number;
  added: number;
  removed: number;
  truncated: boolean;
}

export interface LaneTurns {
  turns: Turn[];
  /** The checkpoint the lane's copy is at. */
  current: number;
  /** Why checkpoints aren't being taken: the copy can't keep them, or the lane reached the engine's limit. */
  reason: "checkpointsUnavailable" | "turnLimit" | null;
  /** Files reverted in Review since the latest turn, whose revert can still be undone, oldest first (`revertFileV1`). */
  reverted?: string[];
}

export interface RewindOutcome {
  turn: number;
  preview: boolean;
  restored: string[];
  kept: string[];
  restoredCount: number;
  keptCount: number;
}

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
const date = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};
const paths = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((p): p is string => typeof p === "string" && p.length > 0).map((p) => p.slice(0, 1024)) : [];
const CHANGES = new Set(["created", "modified", "deleted"]);

/** One changed file as the engine lists it, checked. */
export function turnFile(value: unknown): TurnFile | null {
  const raw = object(value);
  if (typeof raw.path !== "string" || !raw.path || !CHANGES.has(String(raw.change))) return null;
  return { path: raw.path.slice(0, 1024), change: raw.change as TurnFile["change"], added: count(raw.added), removed: count(raw.removed) };
}

function turn(value: unknown): Turn | null {
  const raw = object(value);
  const number = count(raw.number);
  const base = count(raw.base);
  const at = timestamp(raw.atMs).at ?? date(raw.at);
  if (number === null || number < 1 || base === null || base >= number || at === null) return null;
  const files = Array.isArray(raw.files) ? raw.files.flatMap((file) => turnFile(file) ?? []) : [];
  return {
    number, base, at,
    state: raw.state === "abandoned" ? "abandoned" : "current",
    expires: date(raw.expires),
    files,
    filesChanged: Math.max(count(raw.filesChanged) ?? files.length, files.length),
    added: count(raw.added) ?? 0,
    removed: count(raw.removed) ?? 0,
    truncated: raw.truncated === true,
  };
}

/** `thread.turns`' answer or a `thread.checkpoints` notification, checked; null when it isn't one. */
export function parseTurns(value: unknown): LaneTurns | null {
  const raw = object(value);
  if (!Array.isArray(raw.turns)) return null;
  const seen = new Set<number>();
  const turns = raw.turns.flatMap((item) => {
    const parsed = turn(item);
    if (!parsed || seen.has(parsed.number)) return [];
    seen.add(parsed.number);
    return [parsed];
  }).sort((a, b) => a.number - b.number);
  const current = count(raw.current) ?? 0;
  const reason = raw.reason === "checkpointsUnavailable" || raw.reason === "turnLimit" ? raw.reason : null;
  const reverted = paths(raw.reverted);
  return { turns, current, reason, ...(reverted.length ? { reverted } : {}) };
}

/** `thread.rewind`'s answer, checked. */
export function parseRewind(value: unknown): RewindOutcome | null {
  const raw = object(value);
  const turn = count(raw.turn);
  if (turn === null) return null;
  const restored = paths(raw.restored);
  const kept = paths(raw.kept);
  return {
    turn, preview: raw.preview === true, restored, kept,
    restoredCount: Math.max(count(raw.restoredCount) ?? 0, restored.length),
    keptCount: Math.max(count(raw.keptCount) ?? 0, kept.length),
  };
}

/** The clock time in this computer's time and its own way of writing it ("2:10 PM" or "14:10"), as messages show theirs. */
export function timeOfDay(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** "Turn 2 · 14:10 · 3 files", the divider's words. */
export function turnLine(turn: Turn, time: (at: number) => string = timeOfDay): string {
  const files = turn.filesChanged ? plural(turn.filesChanged, "file") : "no file changes";
  return `Turn ${turn.number} · ${time(turn.at)} · ${files}`;
}

/** The turn's words on its work line, its time left to the title: "Turn 9 · no file changes". */
export function turnTag(turn: Turn, say = { files: true, number: true }): string {
  const files = turn.filesChanged ? plural(turn.filesChanged, "file") : say.number ? "no file changes" : "No file changes";
  return [say.number && `Turn ${turn.number}`, say.files && files].filter(Boolean).join(" · ");
}

export function findTurn(lane: LaneTurns | undefined, number: number): Turn | undefined {
  return lane?.turns.find((turn) => turn.number === number);
}

/** The turn shown in the Diff tab's "This turn" scope: the one the lane is at (or the latest one), unless chosen. */
export function shownTurn(lane: LaneTurns | undefined, chosen?: number | null): Turn | undefined {
  if (!lane?.turns.length) return undefined;
  return (chosen ? findTurn(lane, chosen) : undefined) ?? findTurn(lane, lane.current) ?? lane.turns.at(-1);
}

/** The task states in which the engine rewinds (the orchestrator's idle states). */
const IDLE = new Set(["readyForReview", "interrupted", "cancelled", "failed", "stoppedByGuard"]);

export interface RewindContext {
  lane: LaneTurns | undefined;
  /** The engine answered protocolMismatch: it keeps no checkpoints. */
  unsupported: boolean;
  /** The lane's task state (`thread.task.state`), or null before the engine said. */
  taskState: string | null;
  /** A rewind or its preview is on its way. */
  busy: boolean;
}

/** Why Rewind to here can't run now, in a few words; null when it can. */
export function rewindBlocker(context: RewindContext, target: number): string | null {
  const { lane, unsupported, taskState, busy } = context;
  if (unsupported) return "Update Vix Code's engine to rewind";
  if (!lane) return "No checkpoint yet";
  if (lane.reason === "checkpointsUnavailable") return "Checkpoints aren't available for this agent";
  if (target !== 0 && !findTurn(lane, target)) return "That checkpoint is gone";
  if (busy) return "Rewinding";
  if (taskState === null || !IDLE.has(taskState)) {
    if (taskState === "accepted" || taskState === "publishing") return "Accepted for publishing";
    if (taskState === "awaitingPlanApproval") return "Approve or change the plan first";
    if (taskState === "undone" || taskState === "undoConflict" || taskState === "undoing") return "The change was undone";
    return "Wait for the turn to end, or stop the agent";
  }
  if (lane.current === target) return "It’s already here";
  return null;
}

/** The checkpoint "Rewind last turn" goes back to: where the lane's current turn began. */
export function previousCheckpoint(lane: LaneTurns | undefined): number | null {
  if (!lane) return null;
  const at = findTurn(lane, lane.current);
  return at ? at.base : null;
}

/** A list has no rewind log. Only a single abandoned chain starting at the current checkpoint
 * identifies a destination. Separate expiry dates can mean separate rewinds. */
export function undoDestination(lane: LaneTurns, now: number): number | null {
  if (lane.reason === "checkpointsUnavailable") return null;
  let current = 0;
  let tip: Turn | undefined;
  for (const turn of lane.turns) {
    if (turn.state === "current") {
      if (tip || turn.base !== current) return null;
      current = turn.number;
    } else {
      if (turn.base !== (tip?.number ?? current) || (tip && tip.expires !== turn.expires)) return null;
      if (turn.expires !== null && turn.expires <= now) return null;
      tip = turn;
    }
  }
  return current === lane.current && tip ? tip.number : null;
}

/** "Rewound to turn 2 · 3 files put back · 1 kept", after a rewind. */
export function rewindLine(outcome: RewindOutcome | Pick<RewindOutcome, "turn">): string {
  const where = outcome.turn === 0 ? "Rewound to the start" : `Rewound to turn ${outcome.turn}`;
  // thread.turns says where the lane is, not which files the rewind put back or kept.
  if (!("restoredCount" in outcome)) return where;
  const parts = [where, outcome.restoredCount ? `${plural(outcome.restoredCount, "file")} put back` : "no files needed to change"];
  if (outcome.keptCount) parts.push(`${outcome.keptCount} kept`);
  return parts.join(" · ");
}

/** "Until Dec 19", for a turn a rewind left behind. */
export function keptUntil(expires: number | null): string | null {
  if (expires === null) return null;
  return "Kept until " + new Date(expires).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
