import { cloudWords } from "./cloudWords.ts";
import { NOT_ON_WINDOWS } from "./engineFeatures.ts";
import type { CloudSteering } from "./cloudWatch.ts";
import type { HostedRun } from "./host.ts";
import type { TeamProject } from "./cloud.ts";

export const moveText = "Move to cloud";

export interface MoveOption {
  sourceRun: string;
  link: TeamProject;
  capMilli: number;
  region: string;
  ownKey: boolean;
}

export interface MoveAsk {
  task: string;
  id: string;
  author: string;
  declineRevision: number | null;
}

export function moveLink(task: HostedRun, projects: TeamProject[]) {
  if (task.isDraft || !task.run || !task.work || !task.share || !task.teamProject || task.status?.tone !== "running") return;
  return projects.find(link => link.share === task.share && link.project === task.teamProject);
}

/** A pending suggestion can prompt the person. It can never grant consent or trigger a transfer. */
export function moveAsks(task: HostedRun, steering: CloudSteering, user: string): MoveAsk[] {
  return steering.instructions.flatMap(item =>
    item.author && item.author !== user.toLowerCase() && item.status === "received" && item.body === moveText &&
    item.run === task.run && item.agent === (task.agentId || null)
      ? [{ task: task.id, id: item.id, author: item.authorName, declineRevision: steering.canDecide ? item.revision : null }]
      : []);
}

export function moveError(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  switch (reason) {
    case "moveBusy": return "A move is already in progress. Wait for it to finish.";
    case "moveNotRunning": return "This agent is no longer running on this Mac.";
    case "moveUnsafe": return "The change isn’t ready to move. Wait for the agent to finish this step.";
    case "moveUnscannable": return "The change includes binary data that can’t be scanned for secrets. Leave it out before moving.";
    case "moveProtected": return "The change includes a protected settings file. Remove it before moving this agent.";
    case "protocolMismatch": return "Update the engine to move agents to the cloud.";
    case "notOnWindows": return NOT_ON_WINDOWS.move;
    case "moveFailed": return "The move couldn’t be confirmed. Check Team work before trying again.";
    case "moveSecrets": return "The safety scan found a possible secret. Remove it before moving this agent.";
    case "moveTooLarge": return "The sealed package is too large. Try a smaller change or leave out the conversation.";
    case "moveUnavailable": return "This agent can’t move right now. Check the project’s cloud settings.";
    case "moveUnconfirmed": return "Cloud takeover couldn’t be confirmed. Check Team work before trying again.";
    case "repository_mismatch": return "This project doesn’t match the cloud repository. Ask the owner to check the link.";
    case "not_source": return "This Mac no longer hosts that run. Check Team work for its current host.";
    case "remote_backend_unsupported": return "This agent can’t continue in the cloud.";
    case "too_many_remote_preparations": return "The team has too many pending moves. Wait for another move to finish.";
    case "storage_unavailable": return "The sealed change couldn’t be uploaded. Try again later.";
    case "execution_closed":
    case "remote_execution_not_found": return "This transfer has closed. Check Team work before starting another move.";
    case "checkpoint_not_staged":
    case "checkpoint_mismatch": return "The cloud host couldn’t verify the change. Try the move again.";
    case "receiver_launch_failed":
    case "receiver_unavailable": return "The cloud host isn’t ready. Try again later.";
    case "execution_open": return "There’s already a transfer for this request. Check Team work.";
    default: return cloudWords(error);
  }
}
