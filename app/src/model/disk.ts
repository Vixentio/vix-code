// Disk (gap 1.13): what each agent's copy takes, and which copies can go. Only a copy whose request is published or
// archived and that holds nothing of its own is ever offered; whether it does is git's answer, read by the core
// (src-tauri/src/disk.rs) and read again there before anything is removed.
import type { Lane, Request } from "./request.ts";
import { isRunning } from "./thread.ts";
import { copiedLanes } from "./workspaces.ts";
import { delivered } from "./pushOnly.ts";

export interface CopyDisk {
  /** What removing the copy gives back; files shared with the project folder don't count. */
  bytes: number;
  /** It takes at least that: measuring stopped early. */
  more: boolean;
  /** `nothing` changed in it, all of it is `published`, or it has changes that are nowhere else; null: git couldn't say. */
  holds: "nothing" | "published" | "unsaved" | null;
  /** A terminal is open in it. */
  open: boolean;
  /** Free space on its disk. */
  free: number | null;
}

/** `workspace_disk`'s answer, checked; null for anything else. */
export function copyDiskOf(value: unknown): CopyDisk | null {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || typeof raw.bytes !== "number" || !Number.isFinite(raw.bytes) || raw.bytes < 0) return null;
  const holds = raw.holds === "nothing" || raw.holds === "published" || raw.holds === "unsaved" ? raw.holds : null;
  return { bytes: raw.bytes, more: raw.more === true, holds, open: raw.open === true, free: typeof raw.free === "number" && raw.free >= 0 ? raw.free : null };
}

export interface Copy {
  request: Request;
  lane: Lane;
}

/** Every copy on this computer, archived requests' too. */
export function copies(requests: Readonly<Record<string, Request>>): Copy[] {
  return Object.values(requests).flatMap((request) => copiedLanes(request).filter((lane) => !lane.thread!.creating).map((lane) => ({ request, lane })));
}

/** The commit the request's pull request (or pushed branch) is at, as the last Publish answered it. */
export const publishedCommit = (request: Request): string | null => delivered(request.publication)?.head ?? null;

/** Why a copy stays, or null when it can go. In the order that matters to the person: what they'd lose, then what's in
 *  the way. */
export function whyKept({ request, lane }: Copy, disk: CopyDisk | undefined, serverRunning = false): string | null {
  const { publication } = request;
  if (lane.thread && isRunning(lane.thread)) return "Working";
  if (publication?.status === "publishing" || publication?.status === "recovering") return "Being published";
  if (disk?.holds === "unsaved") return delivered(publication) ? "Has changes since it was published" : "Has changes that aren’t published";
  if (!delivered(publication) && !request.archived) return "Not published or archived";
  if (!disk) return "Not measured yet";
  if (disk.holds === null) return "Vix Code couldn’t read its changes";
  if (disk.open) return "A terminal is open in it";
  if (serverRunning) return "Its dev server runs";
  if (lane.queued) return "A message waits for it";
  return null;
}

/** "3.2 GB", "840 MB", "12 KB": decimal, as the Finder counts. */
export function diskSize(bytes: number): string {
  if (bytes < 1_000) return "0 KB";
  for (const [unit, size] of [["GB", 1e9], ["MB", 1e6]] as const) {
    if (bytes >= size) return `${bytes >= size * 10 ? Math.round(bytes / size) : Math.round(bytes / size * 10) / 10} ${unit}`;
  }
  return `${Math.round(bytes / 1_000)} KB`;
}

/** One request's row: its copies together. */
export interface DiskRow {
  request: Request;
  copies: Copy[];
  bytes: number;
  /** Some copy is still being measured, or takes more than was counted. */
  partial: boolean;
  /** How many of its copies can go. */
  removable: number;
  /** Why the others stay (the first reason), or null. */
  kept: string | null;
}

export function diskRows(all: readonly Copy[], measured: Readonly<Record<string, CopyDisk>>, running: (thread: string) => boolean): DiskRow[] {
  const rows = new Map<string, DiskRow>();
  for (const copy of all) {
    const row = rows.get(copy.request.id) ?? { request: copy.request, copies: [], bytes: 0, partial: false, removable: 0, kept: null };
    const disk = measured[copy.lane.threadId];
    const why = whyKept(copy, disk, running(copy.lane.threadId));
    rows.set(copy.request.id, {
      ...row, copies: [...row.copies, copy], bytes: row.bytes + (disk?.bytes ?? 0), partial: row.partial || !disk || disk.more,
      removable: row.removable + (why ? 0 : 1), kept: row.kept ?? why,
    });
  }
  return [...rows.values()].sort((a, b) => b.bytes - a.bytes || b.request.updatedAt - a.request.updatedAt);
}

/** The copies a clean-up removes and what that gives back. */
export function removable(all: readonly Copy[], measured: Readonly<Record<string, CopyDisk>>, running: (thread: string) => boolean): { copies: Copy[]; bytes: number } {
  const found = all.filter((copy) => whyKept(copy, measured[copy.lane.threadId], running(copy.lane.threadId)) === null);
  return { copies: found, bytes: found.reduce((sum, copy) => sum + measured[copy.lane.threadId]!.bytes, 0) };
}

/** The request once these copies are gone: its chat stays, its lanes say their copy was removed. */
export function withoutCopies(request: Request, threads: ReadonlySet<string>, usage: Readonly<Record<string, Lane["usage"]>>): Request {
  const archived = request.archived && {
    ...request.archived,
    lanes: Object.fromEntries(Object.entries(request.archived.lanes).map(([thread, state]) => [thread, threads.has(thread) && state === "kept" ? "clean" as const : state])),
  };
  return {
    ...request, ...(archived ? { archived } : {}),
    lanes: request.lanes.map((lane) => threads.has(lane.threadId) ? { ...lane, gone: "copy" as const, ...(usage[lane.threadId] ? { usage: usage[lane.threadId] } : {}) } : lane),
  };
}
