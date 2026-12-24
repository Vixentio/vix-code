// Two agents of one request that changed the same lines (`laneConflictsV1`): which of them can settle it in its own copy,
// and the words for it in Review. Pure: Rust's checked answers (lane_conflicts.rs) and the request in, words out.

import type { LaneJoin } from "./publication.ts";
import { reviewable } from "./publication.ts";
import type { Request } from "./request.ts";

/** Two lanes whose changes can't be put together: the earlier one, then the later one. */
export interface LaneConflict {
  threads: [string, string];
  files: string[];
  /** Which of the two can take the other's change. */
  resolvers: string[];
}

export interface LaneConflicts { conflicts: LaneConflict[]; joins?: LaneJoin[] }

export interface JoinAnswer { state: "joined" | "undone"; into: string; from: string; conflicts: string[] }

/** One request's conflicts, kept only while the window runs. */
export interface LaneConflictState {
  found?: LaneConflicts;
  busy?: { kind: "looking" | "joining" | "undoing" | "asking"; into?: string };
  error?: string;
  files?: string[];
  /** Counts the times a copy took another agent's change, or gave it back, so what Review read of them is read again. */
  moved: number;
}

/** The lanes can take each other's changes now: this computer's own, finished, and not being published. */
export const canJoin = (request: Request) => !request.cloud && request.publication?.status !== "publishing" && reviewable(request);

/** What a lane is called here: its name, with its place when another lane has the same one. */
export function laneLabel(request: Request, thread: string): string {
  const at = request.lanes.findIndex((lane) => lane.threadId === thread);
  const name = request.lanes[at]?.name ?? "Another agent";
  return request.lanes.filter((lane) => lane.name === name).length > 1 ? `${name} (${at + 1})` : name;
}

export function conflictWords(request: Request, { threads: [earlier, later], files }: LaneConflict): string {
  return `${laneLabel(request, earlier)} and ${laneLabel(request, later)} changed the same lines in ${files.length === 1 ? "1 file" : `${files.length} files`}.`;
}

/** The conflicts as files by agents, in the request's order: a cell is null for an agent not known to have changed the
 *  file. Only the agents and files a conflict names. */
export function conflictTable(request: Request, conflicts: readonly LaneConflict[]): {
  agents: string[]; rows: { file: string; cells: ("same lines" | "changed" | null)[] }[];
} {
  const lanes = request.lanes.filter((lane) => conflicts.some((conflict) => conflict.threads.includes(lane.threadId)));
  const files = [...new Set(conflicts.flatMap((conflict) => conflict.files))].sort();
  return {
    agents: lanes.map((lane) => lane.threadId),
    rows: files.map((file) => ({
      file,
      cells: lanes.map((lane) => conflicts.some((conflict) => conflict.threads.includes(lane.threadId) && conflict.files.includes(file)) ? "same lines"
        : lane.thread?.written.includes(file) ? "changed" : null),
    })),
  };
}

export function joinWords(request: Request, join: LaneJoin): string {
  const from = laneLabel(request, join.from), into = laneLabel(request, join.into);
  if (join.unfinished === "join") return `Bringing ${from}’s change into ${into}’s copy was interrupted. Finish it before you publish.`;
  if (join.unfinished === "undo") return `Taking ${from}’s change out of ${into}’s copy was interrupted. Finish it before you publish.`;
  const left = join.conflicts.length;
  return `${from}’s change is in ${into}’s copy.${!left ? "" : left === 1 ? " 1 file has conflict markers. Publish waits until it’s resolved."
    : ` ${left} files have conflict markers. Publish waits until they’re resolved.`}`;
}
