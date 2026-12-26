// A finished request's change in one line: how many files, the lines, and its checks, each only when it's known. Pure.

import { racing } from "./race.ts";
import type { ChangedFile } from "./diff.ts";
import type { CheckState, Proof, ProofVersion } from "./proof.ts";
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

/** What Vix Code's own checks say of the change as it is now, across its agents: "notRun" when an agent's work has some that
 *  didn't run on it. Null when that can't be read, when only some ran, or where there are none to run: an agent's own message
 *  says what it ran itself, and "Checks not run" under it would say the opposite. */
export function checksWord(proofs: readonly (Proof | null)[]): "passed" | "failed" | "notRun" | null {
  const now = proofs.map((proof) => (proof && proof.checksVersion === "current" ? proof.checks : []));
  if (now.some((checks) => checks.some((check) => check.state === "failed"))) return "failed";
  if (!now.length || proofs.some((proof) => !proof?.checks.length)) return null;
  const ran = (checks: Proof["checks"]) => checks.filter((check) => check.state === "passed").length;
  return now.every((checks) => checks.length > 0 && ran(checks) === checks.length) ? "passed" : now.some((checks) => !ran(checks)) ? "notRun" : null;
}

/** What an agent of the finished change said it did: its own last words, which it writes to whoever asked. */
export interface Overview { lane: string; name: string; text: string }

/** All of one agent's last message. */
export function lastWords(request: Pick<Request, "lanes">, thread: string | undefined): string {
  const text = request.lanes.find((lane) => lane.threadId === thread)?.thread?.items.findLast((item) => item.kind === "agent" && item.text.trim());
  return text?.kind === "agent" ? text.text.trim() : "";
}

/** One per agent that changed something and said so, in the request's order. */
export function overviews(request: Request): Overview[] {
  // Work that only answered changed no file: whoever wrote says what it found.
  const [lanes = []] = [cloudReviewLanes(request), writers(request), racing(request) ? [] : request.lanes].filter((each) => each.length);
  return lanes.flatMap((lane) => {
    const text = lane.thread?.items.findLast((item) => item.kind === "agent" && item.text.trim());
    return text?.kind === "agent" ? [{ lane: lane.threadId, name: lane.name, text: text.text.trim() }] : [];
  });
}

/** The agents' lists of changed files as one: a file two agents changed is one row, its lines added up. */
export function oneList(lists: readonly { lane: string; files: readonly ChangedFile[] }[]): (ChangedFile & { lane: string })[] {
  const all = new Map<string, ChangedFile & { lane: string }>();
  const sum = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  for (const { lane, files } of lists) for (const file of files) {
    const before = all.get(file.path);
    all.set(file.path, before ? { ...before, added: sum(before.added, file.added), removed: sum(before.removed, file.removed) } : { ...file, lane });
  }
  return [...all.values()];
}

/** Each check once, though several agents ran it: failed when one's failed, not run when one's didn't. */
export function oneOfEach(proofs: readonly (Proof | null)[]): { name: string; state: CheckState; failedBefore: boolean; version: ProofVersion }[] {
  const worst: Record<CheckState, number> = { passed: 0, notRun: 1, failed: 2 };
  const all = new Map<string, { name: string; state: CheckState; failedBefore: boolean; version: ProofVersion }>();
  for (const proof of proofs) for (const check of proof?.checks ?? []) {
    const before = all.get(check.name);
    if (!before || worst[check.state] > worst[before.state]) all.set(check.name, { ...check, version: proof!.checksVersion });
  }
  return [...all.values()];
}
