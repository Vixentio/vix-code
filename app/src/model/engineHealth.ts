// The engine's health as the window shows it (src-tauri/src/health.rs decides). While the engine's child reaper isn't
// running, the engine starts nothing new until it restarts: Vix Code restarts it by itself once the agents working
// here finish ("waiting"), or the person does ("needed"). Pure: status in, words and a gate out.

import type { EngineStatus, Failure } from "../ipc.ts";
import { THIS_HOST } from "./words.ts";

/** The fixed sentence for a new agent while the reaper isn't running, whatever the engine's own words were. */
export const NEEDS_RESTART = "The engine needs a restart before it can start new agents.";
export const RESTART_WAITING = "The engine will restart when the running agents finish.";

export type EngineHealth = "ok" | "needsRestart" | "restartWaiting";

/** An engine without a reaper (an older one, Windows) is fine: only `unavailable` and `lost` need a restart. */
export function engineHealth(status: Pick<EngineStatus, "state" | "reaper" | "restart">): EngineHealth {
  if (status.state !== "ready" || (status.reaper !== "unavailable" && status.reaper !== "lost")) return "ok";
  return status.restart === "waiting" ? "restartWaiting" : "needsRestart";
}

/** Why a new request or a plan's Approve can't start agents now, or null when it can. */
export function newAgentsBlocked(status: Pick<EngineStatus, "state" | "reaper" | "restart">): string | null {
  return engineHealth(status) === "ok" ? null : NEEDS_RESTART;
}

/** The engine's refusal (`childReaperUnavailable`, as Rust's word or inside an engine's message) reads as the fixed sentence. */
export function engineFailure(failure: Failure): Failure {
  return failure.reason === "childReaperUnavailable" || failure.message.includes("childReaperUnavailable")
    ? { reason: "childReaperUnavailable", message: NEEDS_RESTART }
    : failure;
}

/** What Restart now… asks, naming how many agents stop. */
export function restartQuestion(localAgents: number): string {
  if (localAgents <= 0) return "Restarting the engine stops nothing that’s running.";
  const agents = localAgents === 1 ? "1 agent" : `${localAgents} agents`;
  return `Restarting the engine stops ${agents} working on ${THIS_HOST.inSentence}. ${localAgents === 1 ? "It comes" : "They come"} back stopped, with Resume, and ${localAgents === 1 ? "its" : "their"} changes so far are kept.`;
}

/** Why Restart engine can't run now (Rust refuses the same), or null. A Publish or a move to the cloud is never
 *  interrupted. An engine that stopped for good (or wasn't there) is started again: that's what the button is for. */
export function restartBlocked(input: {
  engine: Pick<EngineStatus, "state">;
  publishing: boolean;
  moving: boolean;
}): string | null {
  if (input.engine.state === "starting" || input.engine.state === "restarting") return "The engine is starting";
  if (input.publishing) return "A publish is running";
  if (input.moving) return "A move to the cloud is running";
  return null;
}
