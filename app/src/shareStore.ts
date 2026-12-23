// "Share this session…" (model/shareSession.ts, ui/ShareSession.tsx): the sheet's text, made again with every choice, and
// what became of it. The text is built once and kept; Share, Copy and Save all take the parts on screen. What was shared
// is known from Rust's own record (src-tauri/src/session_share.rs), so Remove works after a restart too.

import type { Failure } from "./ipc.ts";
import { textOff, type SecretFinding } from "./model/attachments.ts";
import type { Sharing, TeamProject } from "./model/cloud.ts";
import { changedFiles } from "./model/diff.ts";
import type { Request } from "./model/request.ts";
import { parseEarlier } from "./model/restore.ts";
import {
  fileNameOf, localLanes, markdownOf, SHARE_DEFAULTS, shareProblem, shareText, titleOf, type ShareFile, type ShareOptions, type ShareText,
} from "./model/shareSession.ts";
import { members } from "./model/team.ts";
import { withEarlier, type ChatItem } from "./model/thread.ts";
import type { State } from "./store.ts";

/** At most this many files are read for their code; the rest are named without it. */
export const SHARE_FILES = 100;
/** At most this many pages of a lane's earlier items; a share holds far fewer than they do. */
const PAGES = 50;

export interface SharePort {
  list(): Promise<unknown>;
  send(request: string, share: string, project: string, parts: readonly string[]): Promise<unknown>;
  remove(request: string): Promise<void>;
  save(name: string, text: string): Promise<boolean>;
}

/** What Rust keeps of a shared request. */
export interface SharedSession { request: string; share: string; project: string; messages: number; sent: number; at: number }

export interface ShareSheet {
  request: string;
  options: ShareOptions;
  /** The messages on screen; null while they're made, or when they can't be (`problem`). */
  text: ShareText | null;
  problem: string | null;
  /** Why the code can't go with it (the switch is off then). */
  codeOff: string | null;
  /** Where it can go; null: copy and save only, and `why` says so. */
  to: { share: string; project: string; team: string; name: string } | null;
  why: string | null;
  /** Everyone in the team, by name; null while that isn't known. */
  people: string[] | null;
  busy: "share" | "remove" | "save" | null;
  /** The last button's refusal. */
  error: string | null;
  /** What the last button did, in one line. */
  done: string | null;
}

export interface SharesState {
  sheet: ShareSheet | null;
  shared: Readonly<Record<string, SharedSession>>;
  /** Rust's record was read since this sign-in. */
  loaded: boolean;
}
export const EMPTY_SHARES: SharesState = { sheet: null, shared: {}, loaded: false };

export interface SharePorts {
  sessionShare?: SharePort;
  /** The engine's scanner over one text. */
  scan?(text: string): Promise<SecretFinding[]>;
  sharing?: Sharing;
  laneHistory?(thread: string, before: number): Promise<unknown>;
  changes?: {
    diff(thread: string): Promise<unknown>;
    fileDiff(thread: string, path: string): Promise<{ diff?: string }>;
  };
}

const row = (value: unknown): SharedSession | null => {
  const raw = (value ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof raw[key] === "string" ? raw[key] : "");
  const count = (key: string) => (typeof raw[key] === "number" ? raw[key] : 0);
  return text("request") && text("share") && text("project")
    ? { request: text("request"), share: text("share"), project: text("project"), messages: count("messages"), sent: count("sent"), at: count("at") } : null;
};

/** The team project a request's folder is, when the person may write in its chat (anyone but a viewer). */
export function shareTeam(request: Pick<Request, "projectId">, projects: readonly TeamProject[]): { to: ShareSheet["to"]; why: string | null } {
  const matches = projects.filter((each) => each.localProjectIds?.includes(request.projectId));
  const [only] = matches;
  if (!only) return { to: null, why: "This project isn’t linked to a team, so there is nobody to send it to. You can copy or save it." };
  if (matches.length > 1) return { to: null, why: "Several team projects use this folder, so Vix Code can’t tell which team to send it to. You can copy or save it." };
  if (only.role === "viewer") return { to: null, why: `Viewers can’t write in ${only.teamTitle}’s chat. You can copy or save it.` };
  return { to: { share: only.share, project: only.project, team: only.teamTitle, name: only.name }, why: null };
}

const UNCHECKED = "Vix Code couldn’t check this for passwords and keys, so nothing can be shared.";
const reasonOf = (error: unknown) => (error && typeof error === "object" && "reason" in error ? String((error as { reason: unknown }).reason) : "");

/** A lane's items with the ones only on disk, oldest first. */
export async function wholeHistory(ports: Pick<SharePorts, "laneHistory">, thread: NonNullable<Request["lanes"][number]["thread"]>, pages = PAGES): Promise<readonly ChatItem[]> {
  let whole = thread;
  for (let page = 0; whole.earlier && page < pages; page += 1) {
    const earlier = ports.laneHistory ? parseEarlier(await ports.laneHistory(whole.id, whole.earlier)) : null;
    if (!earlier) throw { reason: "history" };
    whole = withEarlier(whole, earlier.items, earlier.from);
  }
  return whole.items;
}

export function createShares(ports: SharePorts, read: () => State, set: (change: Partial<SharesState>) => void, failureOf: (error: unknown) => Failure) {
  /** Each text made is numbered: a slower earlier one never lands over a later choice's. */
  let making = 0;

  const sheet = () => read().shares.sheet;
  const patch = (id: string, change: Partial<ShareSheet>) => {
    const now = sheet();
    if (now?.request === id) set({ sheet: { ...now, ...change } });
  };

  async function codeOf(request: Request): Promise<{ files: ShareFile[]; more: boolean }> {
    if (!ports.changes) throw { reason: "code" };
    const files: ShareFile[] = [];
    let more = false;
    for (const { threadId } of localLanes(request)) {
      const list = changedFiles(await ports.changes.diff(threadId));
      more ||= list.truncated;
      for (const file of list.files) {
        const diff = files.length < SHARE_FILES ? (await ports.changes.fileDiff(threadId, file.path)).diff ?? null : null;
        files.push({ path: file.path, diff });
      }
    }
    return { files, more };
  }

  async function make(id: string, options: ShareOptions) {
    const turn = ++making;
    const current = () => turn === making && sheet()?.request === id;
    patch(id, { options, text: null, problem: null, error: null, done: null });
    const state = read();
    const request = state.requests[id];
    if (!request) return;
    const problem = shareProblem(request) ?? (textOff(state.engine.features?.attachmentSecrets) || !ports.scan ? UNCHECKED : null);
    if (problem) return patch(id, { problem });
    try {
      const items: Record<string, readonly ChatItem[]> = {};
      if (options.whole) for (const lane of localLanes(request)) items[lane.threadId] = await wholeHistory(ports, lane.thread!);
      const code = options.code ? await codeOf(request) : null;
      if (!current()) return;
      const root = state.projects.find((project) => project.id === request.projectId)?.root ?? "";
      const text = await shareText({ request, items, root, files: code?.files, moreFiles: code?.more,
        otherRoots: state.projects.filter((project) => project.id !== request.projectId).map((project) => project.root) }, options, ports.scan!);
      if (current()) patch(id, { text });
    } catch (error) {
      if (!current()) return;
      // Its code can't be read (the copy is gone, or too much of it): everything else still can.
      if (options.code && !["history", "scanFailed", "tooLong"].includes(reasonOf(error)) && !sheet()?.codeOff) {
        patch(id, { codeOff: "The agent’s copy can’t be read, so its code can’t go with this." });
        return make(id, { ...options, code: false });
      }
      patch(id, { problem: reasonOf(error) === "history" ? "The earlier messages can’t be read from this computer. Share the summary instead."
        : reasonOf(error) === "tooLong" ? "This is too long to share. Share the summary, or leave the code out." : UNCHECKED });
    }
  }

  async function load() {
    if (!ports.sessionShare || !read().account?.signedIn) return;
    const { account } = read();
    try {
      const answer = await ports.sessionShare.list();
      const rows = (Array.isArray(answer) ? answer : []).flatMap((value) => row(value) ?? []);
      if (read().account === account) set({ loaded: true, shared: Object.fromEntries(rows.map((each) => [each.request, each])) });
    } catch {
      // Not known; Rust still refuses a second share of the same request.
    }
  }

  async function readPeople(id: string, share: string) {
    try {
      const names = members(await ports.sharing!("teamMembers", { share })).map((member) => member.name);
      if (names.length && sheet()?.to?.share === share) patch(id, { people: names });
    } catch {
      // The team is still named.
    }
  }

  /** One button at a time, its refusal under them. */
  async function run(busy: NonNullable<ShareSheet["busy"]>, work: (sheet: ShareSheet, port: SharePort) => Promise<string | null>) {
    const now = sheet();
    if (!now || now.busy || !ports.sessionShare) return;
    patch(now.request, { busy, error: null, done: null });
    try {
      const done = await work(now, ports.sessionShare);
      patch(now.request, { busy: null, done });
    } catch (error) {
      patch(now.request, { busy: null, error: failureOf(error).message });
      if (busy !== "save") void load();
    }
  }

  return {
    load,
    open(id: string) {
      const state = read();
      const request = state.requests[id];
      if (!request) return;
      const place = !state.account?.signedIn ? { to: null, why: "Sign in to send this to your team. You can copy or save it without an account." }
        : ports.sessionShare && ports.sharing ? shareTeam(request, state.teamProjects) : { to: null, why: "This build can’t send to a team yet. You can copy or save it." };
      set({ sheet: { request: id, options: SHARE_DEFAULTS, text: null, problem: null, codeOff: null, ...place, people: null, busy: null, error: null, done: null } });
      if (place.to) void readPeople(id, place.to.share);
      void load();
      return make(id, SHARE_DEFAULTS);
    },
    close() {
      if (sheet()?.busy) return;
      making += 1;
      set({ sheet: null });
    },
    choose(change: Partial<ShareOptions>) {
      const now = sheet();
      if (!now || now.busy) return;
      return make(now.request, { ...now.options, ...change });
    },
    share: () => run("share", async ({ request, text, to }, port) => {
      if (!text || !to) return null;
      const sent = row(await port.send(request, to.share, to.project, text.parts));
      if (sent) set({ shared: { ...read().shares.shared, [request]: sent } });
      return `Shared with ${to.team}.`;
    }),
    remove: () => run("remove", async ({ request }, port) => {
      await port.remove(request);
      const { [request]: _gone, ...shared } = read().shares.shared;
      set({ shared });
      return "Removed from the team’s chat.";
    }),
    saveFile: () => run("save", async ({ request, text }, port) =>
      text && await port.save(fileNameOf(read().requests[request] ? titleOf(read().requests[request]!) : ""), markdownOf(text.parts)) ? "Saved." : null),
    /** After the clipboard took it. */
    copied: () => { const now = sheet(); if (now) patch(now.request, { done: "Copied.", error: null }); },
  };
}
