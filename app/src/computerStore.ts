// Run on another computer: the computers a team project can use, and the person's requests to them (model/computers.ts).
// A request is a shared request (`workCreate`) asked of one computer (`runRequestCreate`): from then on it's a team
// request like any other, and its page shows its run, its result and its guidance (teamRequest.ts). This store adds what
// comes before the run: waiting, accepted, declined, taken back. Everything is read from the server, nothing is saved.

import { teamRequest, type GoalRequest, type GoalStart } from "./goalStore.ts";
import type { AccountSummary } from "./ipc.ts";
import { createWork, type Sharing, type TeamProject } from "./model/cloud.ts";
import type { WatchTimers } from "./model/cloudWatch.ts";
import {
  askComputer, askWords, canWithdraw, computerRequest, computerRequests, hostComputers, requestOpen, type AgentPick,
  type AskedMode, type ComputerRequest, type HostComputer,
} from "./model/computers.ts";
import type { WorkItem } from "./model/work.ts";

export interface ComputersOf {
  /** Null until they were read once. */
  list: HostComputer[] | null;
  failure: string | null;
  loadedAt: number;
}

export interface RequestsOf {
  list: ComputerRequest[] | null;
  /** The last read failed while a request waits: its row may be out of date. */
  failure: string | null;
  busy: boolean;
  /** Why the last Cancel or Ask was refused. */
  problem: string | null;
}

export interface ComputersState {
  /** By team project (`projectKey`). */
  hosts: Record<string, ComputersOf>;
  /** By shared request (work id). */
  requests: Record<string, RequestsOf>;
  starting: boolean;
}

export const emptyComputers: ComputersState = { hosts: {}, requests: {}, starting: false };
const noRequests: RequestsOf = { list: null, failure: null, busy: false, problem: null };

export const projectKey = (link: Pick<TeamProject, "share" | "project">) => `${link.share}:${link.project}`;

/** A read this recent isn't repeated when New request opens. */
export const COMPUTERS_FRESH = 10_000;
const POLL = 5_000, RETRY = 15_000;

interface Context {
  account: AccountSummary | null;
  localOnly: boolean;
  view: { kind: string; item?: WorkItem };
  host: { device: string | null };
  computers: ComputersState;
}

export interface ComputerPorts {
  sharing?: Sharing;
  newID(): string;
  now(): number;
  watchTimers?: WatchTimers;
}

export function createComputers(ports: ComputerPorts, get: () => Context, patch: (change: Partial<ComputersState>) => void, hooks: {
  /** The team's work list again, after something here changed it. */
  refreshWork(): void;
  /** Opens the request that was just asked. */
  open(item: WorkItem): void;
  /** The request was saved for the team, for the goal it was started from. */
  saved(goal: GoalStart | undefined, request: GoalRequest): void;
  /** Says why a request wasn't asked, once the person left New request. */
  say(words: string): void;
}) {
  const { visibilityTarget = typeof document === "undefined" ? null : document, schedule = setTimeout, cancel: clear = clearTimeout } = ports.watchTimers ?? {};
  const loading = new Set<string>();
  // A timeout can mean the server committed the write: the next Send repeats it with its original ids.
  let attempt: { link: TeamProject; instruction: string; work: string; create: string; saved: boolean; asked: { key: string; id: string } | null } | null = null;
  let watching: { work: string; share: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  // Counts what was asked or taken back here: a list read meanwhile is older than that, and is read again.
  let changes = 0;

  const call = () => { const { account, localOnly } = get(); return account?.signedIn && !localOnly ? ports.sharing : undefined; };
  const requestsOf = (work: string) => get().computers.requests[work] ?? noRequests;
  const put = (work: string, change: Partial<RequestsOf>) =>
    patch({ requests: { ...get().computers.requests, [work]: { ...requestsOf(work), ...change } } });
  /** A request's newest answer, in its place in the list. */
  function keep(request: ComputerRequest) {
    changes += 1;
    const list = requestsOf(request.work).list ?? [];
    put(request.work, { list: [request, ...list.filter((each) => each.id !== request.id)].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)) });
  }

  async function load(link: TeamProject, force = false) {
    const sharing = call(), { account } = get(), key = projectKey(link);
    const before = get().computers.hosts[key];
    if (!sharing || loading.has(key) || (!force && before && ports.now() - before.loadedAt < COMPUTERS_FRESH)) return;
    loading.add(key);
    let next: ComputersOf;
    try {
      const answer = await sharing("teamProjectStatus", { share: link.share });
      next = { list: hostComputers(answer, link.project, account?.userId ?? null, get().host.device), failure: null, loadedAt: ports.now() };
    } catch {
      next = { list: before?.list ?? null, failure: "The team’s computers couldn’t be read. Trying again.", loadedAt: ports.now() };
    } finally {
      loading.delete(key);
    }
    if (get().account === account) patch({ hosts: { ...get().computers.hosts, [key]: next } });
  }

  async function read() {
    clear(timer);
    timer = undefined;
    const at = watching, sharing = call(), { account } = get();
    if (!at || !sharing || reading || visibilityTarget?.visibilityState === "hidden") return;
    reading = true;
    let again: number | null = null;
    const epoch = changes;
    try {
      const before = requestsOf(at.work).list;
      const list = computerRequests(await sharing("runRequestList", { share: at.share, work: at.work }), at.work);
      if (get().account !== account) return;
      if (epoch !== changes) { again = 0; return; }
      put(at.work, { list, failure: null });
      if (list.some(requestOpen)) again = POLL;
      // It started or ended since the last read: the team's list says so too.
      if (before?.some((request) => requestOpen(request) && !list.some((now) => now.id === request.id && requestOpen(now)))) hooks.refreshWork();
    } catch (error) {
      if (get().account !== account) return;
      const waits = requestsOf(at.work).list?.some(requestOpen);
      if (waits) put(at.work, { failure: askWords(error) });
      if (waits || requestsOf(at.work).list === null) again = RETRY;
    } finally {
      reading = false;
      // Another request opened while this one was read: read that one now.
      if (watching && watching !== at) void read();
      else if (watching && again !== null) timer = schedule(() => void read(), again);
    }
  }

  /** Follows the requests of the shared request on screen, while one waits. */
  function sync() {
    const { view } = get();
    const next = view.kind === "shared" && view.item && call() ? { work: view.item.id, share: view.item.share } : null;
    if (next?.work === watching?.work && next?.share === watching?.share) return;
    follow(next);
    if (next) void read();
  }
  const visible = () => void read();
  /** The one shared request followed now, if any; the window's visibility is watched only while there is one. */
  function follow(next: typeof watching) {
    clear(timer);
    timer = undefined;
    if (next && !watching) visibilityTarget?.addEventListener("visibilitychange", visible);
    if (!next && watching) visibilityTarget?.removeEventListener("visibilitychange", visible);
    watching = next;
  }

  /** The person's request this shared request already has, when an earlier answer never arrived or another client asked. */
  async function already(sharing: Sharing, share: string, work: string, counts: (request: ComputerRequest) => boolean) {
    return computerRequests(await sharing("runRequestList", { share, work }), work).find(counts);
  }

  return {
    load,
    sync,
    /** A new request for `computer`: saved for the team, then asked. Answers why it wasn't, or null once it was. */
    async start(link: TeamProject, text: string, computer: HostComputer, mode: AskedMode, goal?: GoalStart, pick: AgentPick | null = null): Promise<string | null> {
      const { account, view } = get(), sharing = call();
      if (get().computers.starting) return "Wait for the current start to finish.";
      if (!sharing) return "Sign in to ask another computer.";
      const instruction = text.trim();
      if (!attempt || projectKey(attempt.link) !== projectKey(link) || attempt.instruction !== instruction) {
        attempt = { link, instruction, work: ports.newID(), create: ports.newID(), saved: false, asked: null };
      }
      const current = attempt;
      patch({ starting: true });
      try {
        if (!current.saved) {
          await createWork(sharing, link, current.work, current.create, instruction, false);
          current.saved = true;
          hooks.saved(goal, teamRequest(current.work, link.share, instruction));
          hooks.refreshWork();
        }
        const key = [computer.key, mode, pick?.backend, pick?.model].join(":"), retried = current.asked !== null;
        if (current.asked?.key !== key) current.asked = { key, id: ports.newID() };
        const asked = (retried && await already(sharing, link.share, current.work, (request) => requestOpen(request) || request.status === "started"))
          || await askComputer(sharing, current.work, current.asked.id, computer, mode, pick);
        if (get().account !== account) return null;
        attempt = null;
        keep(asked);
        hooks.refreshWork();
        const at = new Date(ports.now()).toISOString();
        if (get().view === view) hooks.open({
          id: current.work, share: link.share, title: [...instruction.split("\n")[0]!].slice(0, 200).join("").trim(), state: "ready",
          project: link.project, projectName: link.name, teamTitle: link.teamTitle, updatedAt: at, createdAt: at,
          brief: instruction, createdBy: account?.userId ?? null, createdByName: "You",
        });
        return null;
      } catch (error) {
        const words = (current.saved ? "Team request saved. " : "") + askWords(error);
        if (get().account === account && get().view !== view) hooks.say(words);
        return words;
      } finally {
        if (get().account === account) patch({ starting: false });
      }
    },
    /** The same shared request, asked of another computer after one said no, failed or never answered. */
    async again(item: Pick<WorkItem, "id" | "share">, computer: HostComputer, mode: AskedMode, pick: AgentPick | null = null) {
      const sharing = call(), { account } = get();
      if (!sharing || requestsOf(item.id).busy) return;
      put(item.id, { busy: true, problem: null });
      try {
        const asked = await already(sharing, item.share, item.id, requestOpen) || await askComputer(sharing, item.id, ports.newID(), computer, mode, pick);
        if (get().account === account) keep(asked);
      } catch (error) {
        if (get().account === account) put(item.id, { problem: askWords(error) });
      } finally {
        if (get().account === account) put(item.id, { busy: false });
        void read();
      }
    },
    /** Reads once which computers a listed team request was asked of, for a page that shows it among others (a goal's). */
    async look(item: Pick<WorkItem, "id" | "share">) {
      const sharing = call(), { account } = get();
      if (!sharing || requestsOf(item.id).list) return;
      try {
        const list = computerRequests(await sharing("runRequestList", { share: item.share, work: item.id }), item.id);
        if (get().account === account && !requestsOf(item.id).list) put(item.id, { list });
      } catch { /* The page then names nobody. */ }
    },
    /** Takes a request back while its computer hasn't accepted it. */
    async cancel(request: ComputerRequest) {
      const sharing = call(), { account } = get();
      if (!sharing || !canWithdraw(request) || requestsOf(request.work).busy) return;
      put(request.work, { busy: true, problem: null });
      try {
        const answer = computerRequest(((await sharing("runRequestCancel", { request: request.id })) as { request?: unknown } | null)?.request);
        if (get().account !== account) return;
        if (answer) keep(answer);
        hooks.refreshWork();
      } catch (error) {
        if (get().account === account) put(request.work, { problem: askWords(error) });
      } finally {
        if (get().account === account) put(request.work, { busy: false });
        void read();
      }
    },
    /** The account left: nothing here belongs to the next one. */
    reset() { attempt = null; follow(null); },
    dispose() { follow(null); },
  };
}
