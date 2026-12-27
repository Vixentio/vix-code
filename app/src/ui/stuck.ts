// An agent that failed or stopped: who can't start because of it, and what the person can do about it. Pure.

import type { EngineStatus } from "../ipc.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { canGoOnWithout, isOver } from "../model/finish.ts";
import { isFinalPass, laneStage, resumable, type Lane, type Request } from "../model/request.ts";
import { canTryAgain } from "../model/workspaces.ts";
import { raced } from "../model/race.ts";

const names = new Intl.ListFormat("en", { type: "conjunction" });

/** The agents that haven't started and won't without this one: those that wait for it, and those that wait for them. */
export function waitingOn(lanes: readonly Lane[], lane: Lane): Lane[] {
  const held = new Set([lane.id]);
  for (let size = 0; size !== held.size;) {
    size = held.size;
    for (const each of lanes) if (!each.started && !each.cancelled && each.dependsOnLaneIds.some((id) => held.has(id))) held.add(each.id);
  }
  return lanes.filter((each) => each !== lane && held.has(each.id));
}

export interface Stuck {
  /** Who waits for it, in a sentence; empty when nobody does. */
  waits: string;
  /** What starts it again, in the word its own message box has for it; null when it can't. */
  again: "Try again" | "Resume" | null;
  /** The others can go on without its work. */
  without: boolean;
}

/** Null while the agent works, waits or is done, and for one that isn't decided here: a cloud run, a race, a final
 *  pass, and one Vix Code is trying again by itself. */
export function stuckAgent(request: Request, lane: Lane, engine: EngineStatus): Stuck | null {
  const stage = laneStage(lane, request.lanes);
  if ((stage !== "failed" && stage !== "stopped") || request.cloud || lane.cloud || lane.thread?.cloud || lane.thread?.again || isFinalPass(lane) || raced(request, lane) || isOver(request)) return null;
  // Nobody waits for one that was left out, and it can still be taken back.
  const waiting = lane.leftOut ? [] : waitingOn(request.lanes, lane).map(({ name }) => name);
  return {
    waits: waiting.length ? `${names.format(waiting.length > 3 ? [...waiting.slice(0, 2), `${waiting.length - 2} more`] : waiting)} ${waiting.length === 1 ? "waits" : "wait"} for it.` : "",
    again: canTryAgain(lane, laneFeature(engine, "retryFailed")) ? "Try again" : resumable(lane) ? "Resume" : null,
    without: canGoOnWithout(request, lane),
  };
}
