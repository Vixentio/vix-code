// Development only: reverts in Review (`?preview=review&revert=…`), answered as an engine with `revertFileV1` would.
// 1: each lane's file can be reverted by hunk or whole, and undone; the second lane has two turns. all: every file is
// already reverted. kept: a revert from an older engine in a file edited since. old: an engine without the capability.
// With `&newest=clean&get=1` (baseSync.ts) the newest base comes in first: its Undo is gone while something is reverted.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";
import { previewBaseMerge } from "./baseSync.ts";

interface Change { file: { path: string; change: string; added: number; removed: number }; diff: string }
interface Lane { path: string; head: string; hunks: string[]; before: string[][]; turns: number }

const lanes = new Map<string, Lane>();
export const revertScene = () => new URLSearchParams(location.search).get("revert");

const lines = (hunks: string[], sign: string) => hunks.join("\n").split("\n").filter((line) => line.startsWith(sign)).length;
const fileOf = (lane: Lane) => ({ path: lane.path, change: "modified", added: lines(lane.hunks, "+"), removed: lines(lane.hunks, "-") });
const filesOf = (lane: Lane) => (lane.hunks.length ? [fileOf(lane)] : []);

function turnsOf(thread: string, lane: Lane) {
  const files = filesOf(lane);
  return {
    thread, current: lane.turns, ...(lane.before.length ? { reverted: lane.before.map(() => lane.path) } : {}),
    turns: Array.from({ length: lane.turns }, (_, index) => ({
      number: index + 1, base: index, state: "current", atMs: Date.now() - (lane.turns - index) * 60_000, files, filesChanged: files.length,
      added: files[0]?.added ?? 0, removed: files[0]?.removed ?? 0, truncated: false,
    })),
  };
}

const notify = (method: string, params: Record<string, unknown>) => emit("engine://notification", { method, params });

async function moved(thread: string, lane: Lane, task: Record<string, unknown>) {
  const files = filesOf(lane);
  await notify("thread.checkpoints", turnsOf(thread, lane));
  await notify("thread.task", { thread, ...task, files: files.length, added: files[0]?.added ?? 0, removed: files[0]?.removed ?? 0 });
}

/** The commands a revert touches, or undefined for any other command and scene. */
export function previewRevert(command: string, args: Record<string, unknown>, task: Record<string, unknown>): unknown {
  const thread = String(args.thread);
  const lane = lanes.get(thread);
  if (command === "thread_publish_preflight" && lanes.size) {
    const files = [...lanes.values()].flatMap(filesOf);
    if (!files.length) throw { reason: "emptyChange", message: "There are no changes to publish." };
    const merge = previewBaseMerge();
    const undo = merge?.undo && ![...lanes.values()].some((each) => each.before.length);
    return { ...(merge && { merge: { ...merge, undo } }), branch: "vixentio/partial-refunds-for-eu-orders-73ad6a2f", remoteHost: "github.com", usesSSH: false,
      requiredChecks: ["Type check", "Unit tests"], files, truncated: false, gitHubStatus: "ready", blocker: null };
  }
  const shown = lane ?? (command === "thread_request_diff" ? [...lanes.values()].find((each) => each.path === args.path) : undefined);
  if (!shown) return undefined;
  switch (command) {
    case "thread_turns": return turnsOf(thread, shown);
    case "thread_diff": return { thread, files: filesOf(shown), truncated: false };
    case "thread_file_diff":
    case "thread_turn_file_diff":
    case "thread_request_diff": return { ...fileOf(shown), diff: shown.head + shown.hunks.join("\n") + "\n" };
    case "thread_revert": {
      const { hunk } = args.edit as { hunk: number | null };
      if (revertScene() !== "old") {
        shown.before.push(shown.hunks);
        shown.hunks = hunk === null ? [] : shown.hunks.filter((_, index) => index !== hunk);
        return moved(thread, shown, task).then(() => shown.turns);
      }
      return shown.turns;
    }
    case "thread_undo_revert":
      shown.hunks = shown.before.pop() ?? shown.hunks;
      return moved(thread, shown, task).then(() => null);
    case "thread_carry_revert": throw { reason: "changedSince", message: "This file changed since you opened it. Refresh, then try again." };
    default: return undefined;
  }
}

/** The lanes' files, before their agents finish. */
export function seedReverts(threads: string[], changes: readonly Change[]) {
  threads.forEach((thread, index) => {
    const { file, diff } = changes[index]!;
    const [head, ...hunks] = diff.trimEnd().split(/^(?=@@ )/m);
    lanes.set(thread, { path: file.path, head: head!, hunks: hunks.map((hunk) => hunk.trimEnd()), before: [], turns: index === 1 ? 2 : 1 });
    if (revertScene() === "kept" && index === 1) {
      localStorage.setItem(`vix.reverts.${thread}`, JSON.stringify([{ path: file.path, turn: 2, scope: "agent", hunk: 0 }]));
    }
  });
}

/** The second lane's follow-up: its description line comes after the first turn's. */
export function seedSecondTurn(store: Store, thread: string) {
  store.notification("thread.checkpoints", { ...turnsOf(thread, { ...lanes.get(thread)!, turns: 1 }) });
  store.notification("thread.activity", { thread, kind: "narration", text: "Added a summary line with what is left on the order after the refund." });
}

export async function revertAll(store: Store, threads: string[], task: Record<string, unknown>) {
  for (const thread of threads) {
    const lane = lanes.get(thread)!;
    lane.before.push(lane.hunks);
    lane.hunks = [];
    await moved(thread, lane, task);
    store.checkpoints.reverted(thread, { path: lane.path, turn: lane.turns, scope: "agent", hunk: null, diff: "" });
  }
}
