// Development only: two agents of a request changed the same lines (`?preview=review&conflict=…`), with the engine
// answered here.
//   (any word)  the check finds the conflict, Review offers whose agent resolves it; choosing one leaves markers
//   clean       choosing one leaves nothing to resolve      unfinished  bringing it in was cut short
//   edited      a file was edited in the copy               old         an engine without laneConflictsV1
//   &join=1     the later agent has the other's change already

import type { JoinAnswer, LaneConflicts } from "../model/laneConflicts.ts";
import type { LaneJoin } from "../model/publication.ts";

const params = () => new URLSearchParams(location.search);
const wait = <T>(value: T) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), 250); });

export const LANE_CONFLICT_COMMANDS = ["thread_lane_conflicts", "thread_join_lanes", "thread_undo_join"];

let join: LaneJoin | null | undefined;

function current(threads: string[], files: string[]): LaneJoin | null {
  if (join === undefined) {
    const [from, into] = threads;
    join = params().get("conflict") === "unfinished" ? { from: from!, into: into!, conflicts: [], unfinished: "join" }
      : params().has("join") ? { from: from!, into: into!, conflicts: files.slice(0, 1), undo: true } : null;
  }
  return join;
}

/** What the preflight says: the conflict as its refusal, or the change that was brought in. */
export function previewJoins(threads: string[], files: string[]): LaneJoin[] | undefined {
  const joined = current(threads, files);
  if (joined) return [joined];
  if (params().has("conflict")) throw { reason: "integrationConflict", message: "Two agents changed the same lines.", files: files.slice(0, 1) };
  return undefined;
}

export function previewLaneConflicts(command: string, a: Record<string, unknown>, changed: string[]): Promise<LaneConflicts | JoinAnswer> {
  const threads = a.threads as string[];
  const files = changed.slice(0, 1);
  const pair: [string, string] = [threads[0]!, threads[1]!];
  if (command === "thread_lane_conflicts") {
    return wait(current(threads, changed) ? { conflicts: [], joins: [join!] } : { conflicts: [{ threads: pair, files, resolvers: [pair[1], pair[0]] }] });
  }
  const into = String(a.into);
  if (command === "thread_undo_join") {
    const from = join?.from ?? pair[0];
    join = null;
    return wait({ state: "undone", into, from, conflicts: [] });
  }
  if (params().get("conflict") === "edited") {
    return Promise.reject({ reason: "editedInLane", message: "Files in the lane's copy changed after the agent's last edit, so nothing was merged over them.", files });
  }
  const from = String(a.from);
  join = { into, from, conflicts: params().get("conflict") === "clean" || params().get("conflict") === "unfinished" ? [] : files, undo: true };
  return wait({ state: "joined", into, from, conflicts: join.conflicts });
}
