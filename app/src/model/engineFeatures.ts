// What this engine can't do: hosting, Publish and Move to cloud. src-tauri/src/features.rs decides it from the
// engine's hello and the platform Rust was built for, and sends it with the engine's status. A Windows engine withholds
// all three until they're tested there ("platform"); elsewhere a missing one is an older engine ("engine"), whose own
// refusals say to update it. Pure: status in, a gate and words out. Never guessed from the user agent.

import type { EngineFeature, EngineStatus, LaneFeature } from "../ipc.ts";

type Status = Pick<EngineStatus, "features"> | null | undefined;

/** Why `feature` can't run with this engine, or null when it can or the engine hasn't said yet. */
export function unavailable(status: Status, feature: EngineFeature): "platform" | "engine" | null {
  const word = status?.features?.[feature];
  return word === "platform" || word === "engine" ? word : null;
}

/** Withheld on this platform (Windows): the window says so plainly instead of offering it. */
export const withheldHere = (status: Status, feature: EngineFeature) => unavailable(status, feature) === "platform";

export const NOT_ON_WINDOWS: Record<EngineFeature, string> = {
  hosting: "Hosting isn’t available on Windows yet.",
  publish: "Publish isn’t available on Windows yet.",
  move: "Moving an agent to the cloud isn’t available on Windows yet.",
  publishFollowUp: "Adding to a pull request isn’t available on Windows yet.",
  publishBaseRef: "Choosing where a pull request goes isn’t available on Windows yet.",
  updateBranch: "Updating a pull request’s branch here isn’t available on Windows yet.",
  syncBase: "Getting the latest base before Publish isn’t available on Windows yet.",
  laneConflicts: "Settling two agents’ changes to the same lines isn’t available on Windows yet.",
  macReview: "A team’s review before publishing isn’t available on Windows yet.",
  gitlabPublish: "Publish isn’t available on Windows yet.",
  pushOnlyPublish: "Publish isn’t available on Windows yet.",
};

/** Settings › Hosting on Windows, in place of the switch and the policies. */
export const HOSTING_ON_WINDOWS = `${NOT_ON_WINDOWS.hosting} You can run your own requests here, and teammates can still host on a Mac.`;

/** Beside the disabled Publish on Windows; the lane's Terminal only when it's there for this request. */
export function publishOnWindows(terminal: boolean): string {
  return terminal ? `${NOT_ON_WINDOWS.publish} Open Terminal to push from this copy yourself.` : NOT_ON_WINDOWS.publish;
}

/** The palette's and the native menu's few words for a command Rust would refuse, or undefined. */
export function commandBlocked(status: Status, feature: EngineFeature): string | undefined {
  const why = unavailable(status, feature);
  return why === "platform" ? "Not available on Windows yet" : why === "engine" ? "Update the engine first" : undefined;
}

/** The engine takes a follow-up on a published lane and adds it to the same pull request (`publishFollowUpV1`). An
 *  older engine, or Windows, keeps a published lane's turn finished. */
export function followUpsHere(status: Status): boolean {
  return status?.features?.publishFollowUp === "available";
}

/** The engine publishes a request started from another branch or a pull request on that start, and takes where its pull
 *  request goes (`publishBaseRefV1`). An older engine, or Windows, offers no choice and is sent none. */
export function publishBaseHere(status: Status): boolean {
  return status?.features?.publishBaseRef === "available";
}

/** The engine merges a pull request's newest base into its lanes' copies, and Publish commits that with two parents
 *  (`updateBranchV1`). Without it only GitHub's own update is offered, and a conflict stays the person's. */
export function updatesBranchHere(status: Status): boolean {
  return status?.features?.updateBranch === "available";
}

/** The engine brings the newest base into a request that isn't published yet, and takes it out again (`syncBaseV1`).
 *  Without it Review says nothing about the base. */
export function syncsBaseHere(status: Status): boolean {
  return status?.features?.syncBase === "available";
}

/** The engine brings one agent's change into another's copy when both changed the same lines (`laneConflictsV1`). Without
 *  it Review lists the files, and the person settles them in the copies. */
export const joinsLanesHere = (status: Status): boolean => status?.features?.laneConflicts === "available";

/** The engine asks the team's review rule before it publishes a result made here (`macReviewV1`). */
export const reviewsHere = (status: Status): boolean => status?.features?.macReview === "available";

/** A lane control the engine says it has (`sideChatV1`, `forkV1`, `pauseV1`, `usageV1`). Hidden until it says so. */
export function laneFeature(status: Status, feature: LaneFeature): boolean {
  return status?.features?.[feature] === "available";
}
