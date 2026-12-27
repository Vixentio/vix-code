// What Vix Code notes about a request, so one that got stuck can be explained later (`request_note`, src-tauri/src/run_log.rs):
// how it was planned, and each agent's steps. Ids, places in the plan, numbers and fixed words only; never a name or anything
// someone wrote.

import { type PlanProposal, PlanValidationError } from "./plan.ts";
import { type Lane, laneStage, type Request, waitsOn } from "./request.ts";
import { startFailed } from "./workspaces.ts";

export type RunNote =
  | {
    step: "plan"; request: string; source: "here" | "server" | "none"; outcome: "one" | "several" | "unclear" | "answered" | "refused" | "failed"; code?: string;
    agents?: number; waits?: number; seconds?: number; planFirst?: true;
  }
  | { step: "lane"; request: string; lane: number; stage: string; code?: string; waitsFor?: number };

/** An engine's or a server's code as a note takes it: one plain word, or none. */
function codeWord(value: unknown): { code?: string } {
  const word = typeof value === "string" ? value.charAt(0).toLowerCase() + value.slice(1) : "";
  return /^[a-z][A-Za-z_]{1,39}$/.test(word) ? { code: word } : {};
}

type PlanNote = Omit<Extract<RunNote, { step: "plan" }>, "step" | "request" | "source">;

export const planOutcome = (proposal: PlanProposal): PlanNote => ({
  outcome: proposal.status === "planned" ? "several" : proposal.status === "one_agent" ? "one" : "unclear",
  ...(proposal.status === "planned" ? { agents: proposal.agents.length, waits: proposal.agents.filter(({ dependsOn }) => dependsOn.length).length } : {}),
  ...(proposal.status !== "unclear" && proposal.planFirst ? { planFirst: true } : {}),
});

/** An answer Vix Code can't use, or none: `reason` is the planner's own code when it gave one. */
export const planFailure = (error: unknown): PlanNote =>
  error instanceof PlanValidationError ? { outcome: "refused", code: error.code }
    : { outcome: "failed", ...codeWord(error && typeof error === "object" && "reason" in error ? error.reason : undefined) };

function laneStep(lane: Lane, lanes: readonly Lane[]): Omit<Extract<RunNote, { step: "lane" }>, "step" | "request" | "lane"> {
  const stage = laneStage(lane, lanes);
  if (stage === "waiting" || stage === "blocked") {
    const other = lanes.findIndex(({ id }) => id === waitsOn(lane, lanes));
    return { stage, ...(other < 0 ? {} : { waitsFor: other }) };
  }
  const task = lane.thread?.task;
  const why = stage === "failed" ? task?.failure?.code ?? (startFailed(lane) ? "startFailed" : task?.state)
    : stage === "stopped" ? (lane.leftOut ? "leftOut" : lane.gone ? "copyGone" : lane.cancelled ? "cancelled" : task?.state)
    : stage === "needs-you" ? (lane.baseConflict ? "baseConflict" : task?.attention) : undefined;
  return { stage: stage === "needs-you" ? "needsYou" : stage, ...codeWord(why) };
}

/** The steps the agents of a request took between two of its states. */
export function laneNotes(before: Request | undefined, now: Request): RunNote[] {
  if (before?.lanes === now.lanes) return [];
  return now.lanes.flatMap((lane, index) => {
    const old = before?.lanes.find(({ id }) => id === lane.id);
    const step = laneStep(lane, now.lanes);
    return old && JSON.stringify(laneStep(old, before!.lanes)) === JSON.stringify(step) ? [] : [{ step: "lane" as const, request: now.id, lane: index, ...step }];
  });
}
