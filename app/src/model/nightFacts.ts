// What a night shift's started requests show now, read from the window's own state (model/night.ts decides from it).

import type { State } from "../store.ts";
import { usageLimitReset } from "./laneOptions.ts";
import type { Night, NightFact, NightStage } from "./night.ts";
import { laneStage, type Request } from "./request.ts";

/** What an agent reported so far. */
export interface Figures { cost: number | null; activeMs: number | null }

/** What each started item's request shows now. One the window no longer holds has no fact: the queue's own record stays. */
export function nightFacts(state: Pick<State, "requests" | "environments">, night: Night, figures: Readonly<Record<string, Figures>> = {}): Record<string, NightFact> {
  const facts: Record<string, NightFact> = {};
  for (const item of night.items) {
    const request = item.request ? state.requests[item.request] : undefined;
    if (request) facts[item.id] = factOf(request, state.environments.prompts.some((prompt) => prompt.request === request.id), figures[item.id]);
  }
  return facts;
}

const STAGES: Record<ReturnType<typeof laneStage>, NightStage> = {
  waiting: "running", ready: "running", running: "running", blocked: "stopped", "needs-you": "waiting", review: "review", done: "done", failed: "failed", stopped: "stopped",
};

function factOf(request: Request, asked: boolean, figures: Figures | undefined): NightFact {
  const lane = request.lanes[0];
  const known = { cost: figures?.cost ?? null, activeMs: figures?.activeMs ?? null };
  // Not launched: a start that failed before its lane was made, or one that is being made now.
  if (!lane) return { stage: request.phase === "failed" || request.phase === "cancelled" ? "failed" : "running", thread: null, ...known };
  const stage = STAGES[laneStage(lane, request.lanes)];
  const limit = usageLimitReset(lane.thread?.task);
  return { stage: stage === "running" && asked ? "waiting" : stage, thread: lane.threadId, ...(limit === undefined ? {} : { limit }), ...known };
}
