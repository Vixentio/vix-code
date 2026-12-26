// Whether a lane takes words now (the composer's Send, a diff line's comment), and whether it can queue them for its
// next turn (queue.ts). One rule for every place that steers, so they never disagree. Pure.

import type { Lane } from "./request.ts";
import { resumable } from "./restore.ts";
import { isRunning, type Thread } from "./thread.ts";

/** The agent works now: Stop applies, and a queued message waits for its turn to end. */
export function laneWorking(thread: Thread): boolean {
  const failedStart = !thread.task && thread.items.some((item) => item.kind === "notice" && item.tone === "failed");
  return !failedStart && !thread.cloud?.ended && isRunning(thread);
}

/** Words sent now reach the agent: guidance while it works, a follow-up once it waits for review or stopped mid-turn,
 *  and with `followUp` (publication.ts `takesFollowUp`) once its published change finished. With `plans` (the engine's
 *  `plans2`) also a change to the plan it waits with, or to one that was cancelled. */
export function canSteer(lane: Pick<Lane, "gone" | "thread" | "cloud">, followUp = false, plans = false): boolean {
  const thread = lane.thread;
  if (!thread) return false;
  const cloud = thread.cloud;
  if (cloud) return !thread.stopping && !cloud.ended && cloud.steering?.canPropose === true && thread.task?.attention !== "publishing";
  // A fork's first message starts it.
  if (thread.forkWaiting && !thread.task) return !thread.stopping && !lane.gone;
  return !!thread.task && !thread.stopping && !lane.gone &&
    (laneWorking(thread) || thread.task.status === "needsReview" || resumable(lane, plans) || (plans && thread.task.attention === "planApproval") ||
      (followUp && thread.task.status === "complete"));
}

/** A queue is for lanes on this computer whose agent is still there to take it. */
export function canQueue(lane: Pick<Lane, "gone" | "thread" | "cloud">): boolean {
  return !!lane.thread && !lane.thread.cloud && !lane.cloud && !lane.gone;
}

/**
 * What ⌥⏎ does on this lane: queue while the agent works (or can't take words now), but send at once when it waits
 * for a follow-up anyway: there's no turn to wait for.
 */
export function queueKey(lane: Pick<Lane, "gone" | "thread" | "cloud">, followUp = false, plans = false): "queue" | "send" | null {
  if (!canQueue(lane)) return null;
  return canSteer(lane, followUp, plans) && !laneWorking(lane.thread!) ? "send" : "queue";
}

/** Why a lane takes no words now, in a sentence (for a diff comment's field). */
export function steerBlocked(lane: Pick<Lane, "gone" | "thread" | "cloud" | "name">, followUp = false, plans = false): string | null {
  if (canSteer(lane, followUp, plans)) return null;
  const thread = lane.thread;
  if (!thread) return `${lane.name} hasn’t started yet.`;
  if (lane.gone) return `${lane.name} isn’t on this computer any more.`;
  if (thread.stopping) return `${lane.name} is stopping.`;
  if (thread.cloud) return thread.cloud.ended ? `${lane.name}’s run has ended.` : `You can’t guide ${lane.name} now.`;
  if (thread.task?.attention === "planApproval") return `${lane.name} is waiting for its plan to be approved.`;
  if (thread.task?.status === "failed") return `${lane.name}’s turn failed.`;
  return `${lane.name} doesn’t take guidance now.`;
}
