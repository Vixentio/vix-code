// A finished request's change in one line: how many files, the lines, and its checks, each only when it's known. Pure.

import type { Proof } from "./proof.ts";
import { cloudReviewLanes, reviewable, writers } from "./publication.ts";
import type { Request } from "./request.ts";

export interface OneChange {
  /** One on this computer, where the agents' work is put together; in the cloud each agent holds its own. */
  changes: number;
  /** Files changed across the agents, or null when two may have changed the same ones and nobody has counted yet. */
  files: number | null;
  added: number;
  removed: number;
}

/** Null until every agent finished and something changed; in the cloud, until one holds its result. */
export function oneChange(request: Request): OneChange | null {
  const held = cloudReviewLanes(request);
  if (held.length) {
    const results = held.flatMap((lane) => lane.thread?.task ?? []);
    const [files, added, removed] = (["files", "added", "removed"] as const).map((key) => results.reduce((n, task) => n + task[key], 0));
    return { changes: held.length, files: held.length === 1 && files ? files : null, added: added!, removed: removed! };
  }
  if (!reviewable(request)) return null;
  const agents = writers(request);
  const tasks = agents.flatMap((lane) => lane.thread?.task ?? []);
  const lines = { changes: 1, added: tasks.reduce((n, task) => n + task.added, 0), removed: tasks.reduce((n, task) => n + task.removed, 0) };
  const { files, truncated, followUp } = request.publication ?? {};
  // Review already put the agents' work together: its own list is the change.
  if (files?.length && !truncated && !followUp && files.every((file) => file.added !== null && file.removed !== null)) {
    return { changes: 1, files: files.length, added: files.reduce((n, file) => n + file.added!, 0), removed: files.reduce((n, file) => n + file.removed!, 0) };
  }
  if (tasks.length === 1) return { files: tasks[0]!.files, ...lines };
  const named = agents.every((lane) => new Set(lane.thread!.written).size === lane.thread!.task!.files);
  return { files: named ? new Set(agents.flatMap((lane) => lane.thread!.written)).size : null, ...lines };
}

/** What the checks say of the change as it is now, across its agents; null when they didn't run on it, or not all did. */
export function checksWord(proofs: readonly (Proof | null)[]): "passed" | "failed" | null {
  const now = proofs.map((proof) => (proof && proof.checksVersion === "current" ? proof.checks : []));
  if (now.some((checks) => checks.some((check) => check.state === "failed"))) return "failed";
  return now.length > 0 && now.every((checks) => checks.length > 0 && checks.every((check) => check.state === "passed")) ? "passed" : null;
}
