// Teammates' guidance for runs this computer hosts. A teammate suggests words for a hosted run on the web; the work's
// driver (or an approver while the driver is away) accepts or declines them (`steerSnapshot`, `steerDecide`, the same
// actions the web and a cloud lane use). Once accepted, the engine's own inbox for the hosted run carries them into the
// agent at its next safe step (`InstructionInbox` in the engine); nothing here sends words to an agent.
import type { CloudSteering } from "./cloudWatch.ts";
import { hostedFinished, type HostedRun } from "./host.ts";
import { moveText } from "./move.ts";

export interface HostedGuidance {
  id: string;
  revision: number;
  body: string;
  author: string;
  status: string;
  /** Whether this person may accept or decline it (the server's `authority.canDecide`). */
  canDecide: boolean;
  /** Who decides when this person can't, as the server names them. */
  driverName: string;
}

/** What a guidance's state says, in the web's words. */
export const GUIDANCE_WORDS: Readonly<Record<string, string>> = {
  received: "Waiting for you",
  accepted: "Accepted",
  queued: "Queued for the agent",
  applied: "Sent to the agent",
  rejected: "Declined",
  declined: "Declined",
  withdrawn: "Withdrawn",
  expired: "Expired",
};

/**
 * The guidance a hosted run shows, oldest first: the work's guidance for this run's agent (or for the whole request),
 * and for this run (or no run in particular). A request to move the lane to the cloud is the move card's, not this.
 */
export function hostedGuidance(run: Pick<HostedRun, "run" | "agentId">, steering: CloudSteering): HostedGuidance[] {
  return steering.instructions.flatMap((item) =>
    item.body !== moveText && (item.agent === null || item.agent === (run.agentId || null)) &&
    (item.run === null || item.run === run.run)
      ? [{ id: item.id, revision: item.revision, body: item.body, author: item.authorName, status: item.status,
          canDecide: item.status === "received" && steering.canDecide, driverName: steering.driverName }]
      : []);
}

/** The guidance still waiting for a decision. */
export function pendingGuidance(run: Pick<HostedRun, "run" | "agentId">, steering: CloudSteering): HostedGuidance[] {
  return hostedGuidance(run, steering).filter((item) => item.status === "received");
}

/**
 * What accepting does, in plain words. A finished run can't take words any more: a teammate's request continues only
 * in its next run (the engine never continues someone else's task between runs), so the guidance waits for that.
 */
export function guidanceOutcome(run: Pick<HostedRun, "state" | "status">): string {
  return hostedFinished(run)
    ? "This run has finished. If you accept, the guidance waits for the next run of this request."
    : "If you accept, the agent gets it at its next step.";
}

/**
 * Who decides guidance this person may not, from the server's own answer (`steerSnapshot`'s authority): the driver it
 * names, or, with nobody driving, an approver (the web's words). Accept and Decline show only when the server says
 * `canDecide`, so a button here is one the server takes.
 */
export function guidanceWaiting(item: Pick<HostedGuidance, "driverName">): string {
  return item.driverName ? `Waiting for ${item.driverName}` : "Waiting for an approver";
}

/** A refusal of `steerDecide`, in plain words. */
export function guidanceError(error: unknown): string {
  switch ((error as { reason?: unknown } | null)?.reason) {
    case "stale_instruction":
    case "instruction_closed":
      return "This guidance changed meanwhile. It shows as it is now.";
    case "steer_not_allowed":
    case "not_driver":
      return "Only the request’s driver can decide this guidance.";
    case "offline":
      return "Can’t reach your team. Check your connection and try again.";
    default:
      return "Vix Code couldn’t send your answer. Try again.";
  }
}
