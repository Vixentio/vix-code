// Development only: the newest base of a request that isn't published yet (`?preview=review&newest=…`), with the engine
// answered here. Without `&newest` there is no news, so Review shows nothing about it.
//   behind      newer commits, two of them on files the request changed; Get brings them in
//   clean       newer commits, none on its files          conflicts  as behind, and Get leaves conflicts
//   rewritten | unpushed | local | offline                what Review says instead of a count
//   merged      the pull request it started from was squash-merged into main (with &start=pull)
//   slow        as behind, and Get never finishes      edited     a file was edited in the copy
//   unfinished  a sync that was cut short                 old        an engine without syncBaseV1
//   &get=1 presses Get the latest main.
//   &panel=git shows the Git panel instead (`&newest=published`: once published; `&remote=none`: no origin).
// `?preview=lanes&newest=waiting`: asked for while the agents work; `&newest=menu` opens the request's menu instead.

import type { BaseNews, BaseSync } from "../model/baseSync.ts";
import type { PendingMerge } from "../model/publication.ts";

const COMMIT = "7d41c0e9".repeat(5);
const BRANCH = "main";
const word = () => new URLSearchParams(location.search).get("newest");
const wait = <T>(value: T, ms = 250) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), ms); });

export const BASE_COMMANDS = ["thread_base_news", "thread_sync_base", "thread_undo_sync"];

let merge: PendingMerge | undefined = word() === "unfinished" ? { branch: BRANCH, commit: COMMIT, conflicts: [], unfinished: "sync" } : undefined;

/** The preflight's `merge`, as the engine says it. */
export const previewBaseMerge = () => merge;

export function previewBase(command: string, threads: string[], changed: string[]): Promise<BaseNews | BaseSync> {
  const files = changed.slice(0, 2);
  if (command === "thread_base_news") {
    if (merge) return wait({ state: "current", branch: BRANCH, commit: COMMIT, files: [] });
    const known = { branch: BRANCH, commit: COMMIT, files: [] };
    switch (word()) {
      case "behind": case "conflicts": case "edited": case "slow": return wait({ ...known, state: "behind", commits: 12, touching: 2, files });
      case "clean": return wait({ ...known, state: "behind", commits: 3, touching: 0 });
      case "rewritten": return wait({ ...known, state: "rewritten", files });
      case "merged": return wait({ ...known, state: "rewritten", files: [], mergedPullRequest: 412 });
      case "unpushed": return wait({ ...known, state: "unpushedCommits" });
      case "local": return wait({ state: "noCounterpart", branch: "partial-refunds", files: [] });
      case "offline": return Promise.reject({ reason: "baseUnavailable", message: "Vix Code couldn't fetch main from origin. Check your connection and sign-in, then try again." });
      default: return wait({ ...known, state: "current" });
    }
  }
  if (command === "thread_undo_sync") {
    merge = undefined;
    return wait({ state: "undone", branch: BRANCH, commit: COMMIT, conflicts: [] });
  }
  if (word() === "slow") return new Promise(() => {});
  if (word() === "edited") {
    return Promise.reject({ reason: "editedInLane", message: "Files in the lane's copy changed after the agent's last edit, so the newer base wasn't merged over them. Nothing was changed.", files: files.slice(0, 1) });
  }
  const conflicts = word() === "conflicts" ? files : [];
  merge = { branch: BRANCH, commit: COMMIT, conflicts, undo: true };
  return wait({ state: "synced", branch: BRANCH, commit: COMMIT, conflicts: conflicts.length ? [{ thread: threads[1] ?? threads[0]!, files: conflicts }] : [] });
}
