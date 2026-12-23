// Disk (model/disk.ts, src-tauri/src/disk.rs): measures each copy, one at a time, while Settings › Workspaces shows
// them, and removes the ones that hold nothing of their own once the person says so. The core reads each copy again
// before it's removed; one that has changes by then is kept, with why.

import type { Failure } from "./ipc.ts";
import { copies, copyDiskOf, publishedCommit, removable, withoutCopies, type CopyDisk } from "./model/disk.ts";
import type { KeptUsage, Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export interface DiskState {
  copies: Record<string, CopyDisk>;
  measuring: boolean;
  /** The clean-up's sheet: the copies it would remove, fixed when it opened. */
  asking: { threads: string[]; bytes: number; busy: boolean; done: number } | null;
  /** What the last clean-up did, or why some copies stayed. */
  said: { tone: "done" | "problem"; text: string } | null;
}

export const EMPTY_DISK: DiskState = { copies: {}, measuring: false, asking: null, said: null };

export function createDisk(ports: Ports, read: () => State, set: (change: Partial<DiskState>) => void, failureOf: (error: unknown) => Failure, hooks: {
  save(request: Request): void;
  keepUsage(threads: readonly string[]): Promise<Record<string, KeptUsage>>;
  /** A copy went: what its teardown said, when it didn't finish. */
  wentAway(answer: unknown): void;
}) {
  const api = ports.workspaces;
  let round = 0;
  const running = (thread: string) => ["running", "starting"].includes(read().environments.lanes[thread]?.state ?? "");

  async function one(thread: string, request: Request) {
    try {
      const disk = copyDiskOf(await api!.disk(thread, publishedCommit(request)));
      if (disk) set({ copies: { ...read().disk.copies, [thread]: disk } });
    } catch { /* No copy any more, or the core can't read it: the row says it isn't measured. */ }
  }

  return {
    /** Measures every copy, the ones never measured first. A newer call takes over from an older one. */
    async measure() {
      if (!api) return;
      const mine = ++round;
      set({ measuring: true });
      const known = read().disk.copies;
      const all = copies(read().requests).sort((a, b) => Number(!!known[a.lane.threadId]) - Number(!!known[b.lane.threadId]));
      for (const { request, lane } of all) {
        if (mine !== round) return;
        await one(lane.threadId, request);
      }
      if (mine === round) set({ measuring: false });
    },
    /** The page closed: what's being measured is finished, nothing more is started. */
    stop() {
      round += 1;
      if (read().disk.measuring) set({ measuring: false });
    },
    ask() {
      const found = removable(copies(read().requests), read().disk.copies, running);
      if (found.copies.length) set({ asking: { threads: found.copies.map((copy) => copy.lane.threadId), bytes: found.bytes, busy: false, done: 0 }, said: null });
    },
    cancel() {
      if (!read().disk.asking?.busy) set({ asking: null });
    },
    async clean() {
      const asked = read().disk.asking;
      if (!api || !asked || asked.busy) return;
      set({ asking: { ...asked, busy: true } });
      const usage = await hooks.keepUsage(asked.threads);
      let bytes = 0, removed = 0;
      const kept: string[] = [];
      for (const thread of asked.threads) {
        const request = Object.values(read().requests).find((each) => each.lanes.some((lane) => lane.threadId === thread));
        // Something changed since the sheet opened: it isn't one of the copies the person agreed to any more.
        const still = request && removable(copies({ [request.id]: request }), read().disk.copies, running).copies.some((copy) => copy.lane.threadId === thread);
        if (!request || !still) { kept.push("It changed meanwhile."); continue; }
        try {
          hooks.wentAway(await api.clean(thread, publishedCommit(request)));
          bytes += read().disk.copies[thread]?.bytes ?? 0;
          removed += 1;
          const current = read().requests[request.id];
          if (current) hooks.save(withoutCopies(current, new Set([thread]), usage));
          const { [thread]: _, ...copiesLeft } = read().disk.copies;
          set({ copies: copiesLeft });
        } catch (error) {
          kept.push(failureOf(error).message);
          await one(thread, request);
        }
        const now = read().disk.asking;
        if (now) set({ asking: { ...now, done: now.done + 1 } });
      }
      set({ asking: null, said: kept.length
        ? { tone: "problem", text: `${removed ? `Removed ${removed}. ` : ""}Kept ${kept.length}: ${[...new Set(kept)].join(" ")}` }
        : { tone: "done", text: `Removed ${removed} ${removed === 1 ? "copy" : "copies"}` } });
      return bytes;
    },
    running,
  };
}
