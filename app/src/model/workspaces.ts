// A lane's copy as a place to work (gaps 1.2, 1.9, 1.12, 1.18, 1.19, 1.21): the words for a lane whose copy is being
// made, pins, manual order and unread marks in the sidebar, archiving, run actions and shared dependencies. Pure: the
// stores call these and React reads the results. Every value comes from state the core reported; nothing is invented.

import type { Request, Lane } from "./request.ts";
import { isRunning, type Thread } from "./thread.ts";
import type { StateWord } from "./words.ts";

// MARK: Run actions (`.vixentio/project.json`'s `runs` with an engine that takes them, else `.vixentio/runs.json`;
// src-tauri/src/workspaces.rs)

export type RunMode = "exclusive" | "concurrent";
export interface RunAction { name: string; command: string; mode: RunMode }
export interface RunsFile {
  sha256: string;
  actions: RunAction[];
  /** Which file they came from: the project file's (`projectRunsV1`, trusted with it) or `runs.json`. */
  source?: "projectFile" | "runsFile";
}

/** The inspection's run actions as Rust read them; undefined for anything else. */
export function runsOf(value: unknown): RunsFile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.sha256) || !Array.isArray(raw.actions)) return undefined;
  const actions: RunAction[] = [];
  for (const item of raw.actions.slice(0, 12)) {
    const action = (item ?? {}) as Record<string, unknown>;
    if (typeof action.name !== "string" || typeof action.command !== "string") return undefined;
    actions.push({ name: action.name.slice(0, 40), command: action.command.slice(0, 300), mode: action.mode === "concurrent" ? "concurrent" : "exclusive" });
  }
  const source: Pick<RunsFile, "source"> = raw.source === "projectFile" || raw.source === "runsFile" ? { source: raw.source } : {};
  return { sha256: raw.sha256, actions, ...source };
}

/** How a run action reads in its row: its mode in words. */
export function runModeWords(mode: RunMode): string {
  return mode === "concurrent" ? "Runs alongside earlier runs" : "Restarts if it’s running";
}

// MARK: A lane whose copy is being made (1.2)

/** Set on a lane's thread while `thread_start` makes its copy (and runs setup); never saved past a restart. */
export interface Creating {
  since: number;
  /** The trusted project file runs setup in the new copy. */
  setup: boolean;
  /** Cancel was pressed: the copy goes as soon as the engine has made it. */
  cancelling?: boolean;
  /** The engine stops the copy or setup at once (`startProgressV1`), rather than once its copy is made. */
  stopping?: boolean;
  /** Where the start is, as the engine says (`startProgressV1`): making the copy, then running setup. */
  step?: StartStep;
  /** A lane a coordinator is starting (model/coordinator.ts): the engine started it, so there is no Cancel here. */
  coordinated?: boolean;
  /** A freed lane coming back with its saved changes (`restorePatchV1`). */
  restoring?: boolean;
}

export type StartStep = "copying" | "setup";

/** `thread.startProgress`'s step; null for anything else. */
export function startStepOf(value: unknown): StartStep | null {
  return value === "copying" || value === "setup" ? value : null;
}

/** m:ss from milliseconds. */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The progress row's words: what is happening, and the elapsed time. */
export function creationWords(creating: Creating, now: number): { word: string; detail: string; elapsed: string } {
  const elapsed = elapsedText(now - creating.since);
  if (creating.cancelling) {
    return creating.stopping
      ? { word: "Cancelling", detail: "Stopping and removing the copy.", elapsed }
      : { word: "Cancelling", detail: "The copy is removed as soon as it’s made.", elapsed };
  }
  if (creating.restoring) return { word: "Bringing it back", detail: "Making a new copy with the changes saved when it was archived.", elapsed };
  if (creating.step === "setup") return { word: "Running setup", detail: "Setting up the copy with the project’s setup command.", elapsed };
  return creating.setup
    ? { word: "Making the copy", detail: "Copying the project, then running its setup.", elapsed }
    : { word: "Making the copy", detail: "Copying the project for this agent.", elapsed };
}

/** A lane that failed before its agent began (the copy, includes or setup): it can be started again. */
export function startFailed(lane: Pick<Lane, "started" | "thread" | "cloud" | "gone">): boolean {
  const thread = lane.thread;
  if (!lane.started || !thread || lane.cloud || thread.cloud || lane.gone || thread.task || thread.creating || thread.forkWaiting) return false;
  return thread.items.some((item) => item.kind === "notice" && item.tone === "failed");
}

/** What an engine without `retryFailed` takes back up too. */
const TAKEN_BACK_UP = new Set(["usageLimited", "noCredit", "notSignedIn", "signInNotSaved"]);
/** The run ended by itself in the middle of its work, for no reason the person has to do something about. */
const BROKE_OFF = new Set(["agentExited", "agentFailed", "agentDidNotStart"]);

/** Whether Try again is there for an agent that failed: one that never began starts again, and a run that failed goes on in
 *  its own copy. `retries`: the engine's `retryFailed`. A stop by the engine's own guard stays one. */
export function canTryAgain(lane: Pick<Lane, "started" | "thread" | "cloud" | "gone">, retries: boolean): boolean {
  if (startFailed(lane)) return true;
  const task = lane.thread?.task;
  return task?.status === "failed" && task.state !== "stoppedByGuard" && !lane.gone && !lane.cloud && !lane.thread!.cloud && (retries || TAKEN_BACK_UP.has(task.failure?.code ?? ""));
}

/** Whether the person's words take up an agent whose turn failed, with an engine that has `collab1`: they go on from there. */
export const takesWordsAgain = (lane: Lane, here: boolean): boolean => here && canTryAgain(lane, true) && !startFailed(lane);

/** Whether Vix Code tries it again by itself, with an engine that has `retryFailed`: once for each agent, ever. One whose
 *  turns ran out goes on from where it is, the same way. */
export const triesAgain = (lane: Lane): boolean => !lane.retried && canTryAgain(lane, true) && (BROKE_OFF.has(lane.thread!.task?.failure?.code ?? "") || lane.thread!.task?.failure?.code === "maxTurns");

/** The sentence over a failed start, with what to do about setup when that's what failed. */
export function startFailureHint(thread: Thread): string | null {
  const failed = thread.items.findLast((item) => item.kind === "notice" && item.tone === "failed");
  if (!failed || failed.kind !== "notice") return null;
  return /setup/i.test(failed.text) ? "Check the setup command in .vixentio/project.json, then start the agent again." : null;
}

// MARK: Sidebar: pins, order, unread (1.9)

/** Pinned first, each part in its own order (a stable partition). */
export function pinnedFirst<T extends { pinned?: boolean }>(list: readonly T[]): T[] {
  return [...list.filter((item) => item.pinned), ...list.filter((item) => !item.pinned)];
}

/** The requests that share a place in the sidebar with `request`: the same project, the same pin state, local. */
function siblings(order: readonly string[], requests: Record<string, Request>, request: Request): string[] {
  return order.filter((id) => {
    const other = requests[id];
    return !!other && !other.archived && !other.cloud === !request.cloud && other.projectId === request.projectId && !!other.pinned === !!request.pinned;
  });
}

/** The order with `id` moved one place up (-1) or down (1) among its siblings; the same order when it can't move. */
export function moveRequest(order: readonly string[], requests: Record<string, Request>, id: string, delta: -1 | 1): readonly string[] {
  const request = requests[id];
  if (!request) return order;
  const list = siblings(order, requests, request);
  const at = list.indexOf(id);
  const other = list[at + delta];
  if (at < 0 || !other) return order;
  const next = [...order];
  const i = next.indexOf(id), j = next.indexOf(other);
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** The order with `id` placed just before `before` (a drop on that row), when both are siblings. */
export function moveBefore(order: readonly string[], requests: Record<string, Request>, id: string, before: string): readonly string[] {
  const request = requests[id];
  if (!request || id === before || !siblings(order, requests, request).includes(before)) return order;
  const next = order.filter((each) => each !== id);
  next.splice(next.indexOf(before), 0, id);
  return next;
}

/** ⌥⇧↑ and ⌥⇧↓ on a focused request move it up and down among its project's; null for any other key. */
export function reorderKey(event: { key: string; altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): -1 | 1 | null {
  if (!event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey) return null;
  return event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
}

/** A lane has news the person hasn't seen: its agent stopped (finished, asks, failed) after they last looked. */
export function laneUnread(request: Pick<Request, "seenAt" | "createdAt">, lane: Pick<Lane, "thread" | "gone">): boolean {
  const thread = lane.thread;
  if (!thread || lane.gone || thread.creating || isRunning(thread)) return false;
  return thread.updatedAt > (request.seenAt ?? request.createdAt);
}

export function requestUnread(request: Request): boolean {
  return !request.archived && request.lanes.some((lane) => laneUnread(request, lane));
}

// MARK: Archive (1.12)

/** What happened to an archived lane's copy: kept (removed after the set days), freed with its changes saved as a
 *  patch, freed with nothing to save, or never had one on this computer. */
export type ArchivedLane = "kept" | "patch" | "clean" | "none";

export interface Archived {
  at: number;
  lanes: Record<string, ArchivedLane>;
  /** Archived because its pull request merged. */
  merged?: boolean;
}

/** Local lanes whose copies the engine has on this computer (a cloud lane, a lane that never started or is gone has none). */
export function copiedLanes(request: Request): Lane[] {
  return request.lanes.filter((lane) => lane.started && lane.thread && !lane.cloud && !lane.thread.cloud && !lane.gone);
}

/** The lanes still working, by name: they stop first. */
export function workingLanes(request: Request): string[] {
  return copiedLanes(request).filter((lane) => lane.thread && (isRunning(lane.thread) || lane.thread.creating)).map((lane) => lane.name);
}

/** The lanes of an archived request whose copies were freed with their changes saved as a patch: with an engine that
 *  takes a saved patch (`restorePatchV1`), Restore brings them back as lanes waiting for a message. */
export function restorableLanes(request: Request): string[] {
  const archived = request.archived;
  if (!archived) return [];
  return request.lanes
    .filter((lane) => archived.lanes[lane.threadId] === "patch" && lane.gone === "copy" && !lane.cloud && !!lane.thread && !lane.thread.cloud)
    .map((lane) => lane.threadId);
}

/** Archived with every copy kept. */
export function archiveRecord(request: Request, now: number, merged = false): Archived {
  return { at: now, lanes: Object.fromEntries(request.lanes.map((lane) => [lane.threadId, copiedLanes(request).includes(lane) ? "kept" : "none"])), ...(merged ? { merged } : {}) };
}

export const DAY_MS = 86_400_000;

const ARCHIVED_LANES = new Set<ArchivedLane>(["kept", "patch", "clean", "none"]);

/** A saved archive record, checked; undefined for anything else. */
export function archivedOf(value: unknown): Archived | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.at !== "number" || !Number.isSafeInteger(raw.at) || raw.at < 0 || !raw.lanes || typeof raw.lanes !== "object") return undefined;
  const lanes: Record<string, ArchivedLane> = {};
  for (const [thread, state] of Object.entries(raw.lanes as Record<string, unknown>).slice(0, 16)) {
    if (/^[0-9a-f-]{36}$/.test(thread) && ARCHIVED_LANES.has(state as ArchivedLane)) lanes[thread] = state as ArchivedLane;
  }
  return { at: raw.at, lanes, ...(raw.merged === true ? { merged: true } : {}) };
}

/** The kept copies of archived requests whose days have passed: `[request, thread]` pairs. */
export function dueCopies(requests: Record<string, Request>, now: number, days: number): [string, string][] {
  const due: [string, string][] = [];
  for (const request of Object.values(requests)) {
    const archived = request.archived;
    if (!archived || now - archived.at < days * DAY_MS) continue;
    for (const [thread, state] of Object.entries(archived.lanes)) if (state === "kept") due.push([request.id, thread]);
  }
  return due;
}

/** When the kept copies of an archive go, as a date-free phrase ("in 6 days", "today"). */
export function removalPhrase(archived: Archived, now: number, days: number): string | null {
  if (!Object.values(archived.lanes).includes("kept")) return null;
  const left = Math.ceil((archived.at + days * DAY_MS - now) / DAY_MS);
  return left <= 0 ? "Copies are removed today" : left === 1 ? "Copies are removed tomorrow" : `Copies are removed in ${left} days`;
}

/** The archive list: newest first. */
export function archivedRequests(requests: Record<string, Request>): Request[] {
  return Object.values(requests).filter((request) => request.archived).sort((a, b) => b.archived!.at - a.archived!.at);
}

/** An archived request's lanes in a few words: what's kept, what's saved. */
export function archiveSummary(archived: Archived): string {
  const values = Object.values(archived.lanes);
  const count = (state: ArchivedLane) => values.filter((value) => value === state).length;
  const parts: string[] = [];
  const kept = count("kept"), patch = count("patch"), clean = count("clean");
  if (kept) parts.push(kept === 1 ? "Copy kept" : `${kept} copies kept`);
  if (patch) parts.push(patch === 1 ? "Changes saved as a patch" : `${patch} agents’ changes saved as patches`);
  if (clean) parts.push(clean === 1 ? "Copy removed, nothing to save" : `${clean} copies removed, nothing to save`);
  return parts.join(" · ") || "No copies on this computer";
}

// MARK: Dependencies (1.18)

export type Dependencies =
  | { state: "none" | "off" | "unlocked" }
  | { state: "differs" | "shared" | "cloned" | "missing"; lockfile: string };

export function dependenciesOf(value: unknown): Dependencies | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.state === "none" || raw.state === "off" || raw.state === "unlocked") return { state: raw.state };
  if (["differs", "shared", "cloned", "missing"].includes(raw.state as string) && typeof raw.lockfile === "string") {
    return { state: raw.state as "differs", lockfile: raw.lockfile.slice(0, 64) };
  }
  return undefined;
}

/** The Dependencies row's state and its line; null when the project has no package.json (nothing to say). */
export function dependencyWords(dependencies: Dependencies): { status: StateWord; line: string } | null {
  switch (dependencies.state) {
    case "none": return null;
    case "off": return { status: { word: "Not shared", tone: "waiting" }, line: "Sharing is off for this project (Settings, Workspaces)." };
    case "unlocked": return { status: { word: "Not shared", tone: "waiting" }, line: "The project has no lockfile, so nothing says the copy needs the same packages." };
    case "differs": return { status: { word: "Not shared", tone: "waiting" }, line: `This copy’s ${dependencies.lockfile} differs from your project folder’s, so its packages aren’t shared.` };
    case "shared": return { status: { word: "Shared", tone: "review" }, line: `node_modules came with the copy; ${dependencies.lockfile} matches your project folder’s.` };
    case "cloned": return { status: { word: "Shared", tone: "review" }, line: `node_modules was cloned from your project folder (copy on write); ${dependencies.lockfile} matches.` };
    case "missing": return { status: { word: "Not installed", tone: "waiting" }, line: `${dependencies.lockfile} matches, but there’s no node_modules to share. Run setup to install.` };
  }
}

/** A thread with no creating mark (it never survives a restart: the engine either made the lane or it's gone). */
export function withoutCreating(thread: Thread): Thread {
  if (!thread.creating) return thread;
  const { creating: _, ...rest } = thread;
  return rest;
}
