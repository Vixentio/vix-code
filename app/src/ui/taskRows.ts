// Tasks starts with saved publications and overlays GitHub status where a pull request address is known.
import { pullPlace } from "../model/codeHost.ts";
import { mergePlace } from "../model/mergeRequest.ts";
import type { ProjectPulls, PullList } from "../model/projectPulls.ts";
import { pullWords, type PullSnapshot, type PullStatus } from "../model/pullStatus.ts";
import { resumable } from "../model/restore.ts";
import { canSteer } from "../model/steering.ts";
import { laneAgent, summariseRequest, type Request } from "../model/request.ts";
import { idOf } from "../model/thread.ts";
import type { WorkItem } from "../model/work.ts";
import { sectionOf, workStateWord, type Section, type StateWord } from "../model/words.ts";
import { delivered } from "../model/pushOnly.ts";
import { requestTitle } from "./selectors.ts";

export type TasksTab = "pulls" | "requests" | "board" | "night";
export const TASKS_TABS: readonly { value: TasksTab; label: string }[] = [
  { value: "pulls", label: "Pull requests" },
  { value: "requests", label: "Requests" },
  { value: "board", label: "Board" },
  { value: "night", label: "Night shift" },
];

export type TaskState = "all" | Section;
export const TASK_STATES: readonly { value: TaskState; label: string }[] = [
  { value: "all", label: "Any state" },
  { value: "needs-you", label: "Needs you" },
  { value: "running", label: "In progress" },
  { value: "done", label: "Done" },
];

export type TaskOpen = { kind: "request"; id: string } | { kind: "work"; item: WorkItem }
  /** A pull request with a checked address opens its page in Vix Code; no request when none here published it. */
  | { kind: "pull"; url: string; request: string | null };

export interface TaskRow {
  key: string;
  /** The pull request's number, when there is one. */
  number: number | null;
  /** A GitLab merge request, whose number is written `!7`. */
  merge?: boolean;
  title: string;
  /** The project's name ("" when the server didn't say). */
  project: string;
  /** The team it belongs to; null for a request only on this computer. */
  where: string | null;
  /** The branch its change was pushed to (mono). */
  branch: string | null;
  /** Who asked, for the team's requests: "You" or their name. */
  by: string | null;
  state: StateWord;
  url?: string;
  live?: PullStatus | null;
  words?: ReturnType<typeof pullWords>;
  steer?: string;
  /** A published request's required checks, as Publish read them; null where nothing was read. */
  checks: string | null;
  checksTitle: string | null;
  /** The agents a request runs, by kind, in order, once each. */
  agents: string[];
  updatedAt: number;
  open: TaskOpen;
}

const PUBLISHED: StateWord = { word: "Published", tone: "done" };
const PUBLISHED_DRAFT: StateWord = { word: "Published as draft", tone: "done" };

const time = (iso: string | undefined) => Date.parse(iso || "") || 0;
const newestFirst = (rows: TaskRow[]) => rows.sort((a, b) => b.updatedAt - a.updatedAt);

/** A request's last change: its own, or a lane's newer one (an agent's turn doesn't touch the request). */
function changedAt(request: Request): number {
  return request.lanes.reduce((latest, lane) => Math.max(latest, lane.thread?.updatedAt ?? 0), request.updatedAt);
}

function teamOf(request: Request): string | null {
  if (request.cloud) return request.cloud.teamTitle || null;
  return request.localTeam?.status === "shared" ? request.localTeam.teamTitle || null : null;
}

/** The team's item is also a request on this computer (shared from here, or started here in the cloud). */
function isHere(item: WorkItem, requests: readonly Request[]): boolean {
  const id = idOf(item.id), share = idOf(item.share);
  return requests.some((request) =>
    (request.id === id && request.localTeam?.status === "shared" && idOf(request.localTeam.share) === share) ||
    (request.cloud?.work !== undefined && idOf(request.cloud.work) === id && idOf(request.cloud.share) === share));
}

function checksOf(required: string[] | undefined): { checks: string | null; checksTitle: string | null } {
  if (!required) return { checks: null, checksTitle: null };
  if (!required.length) return { checks: "None required", checksTitle: "The branch requires no checks before merging" };
  return { checks: `${required.length} required`, checksTitle: `Required before merging: ${required.join(", ")}` };
}

function workRow(item: WorkItem, me: string | null, state: StateWord = workStateWord(item.state)): TaskRow {
  const mine = !!me && item.createdBy === me;
  return {
    key: `work:${item.share}:${item.id}`, number: null, title: item.title, project: item.projectName, where: item.teamTitle || null,
    branch: null, by: mine ? "You" : item.createdByName || null, state, checks: null, checksTitle: null, agents: [],
    updatedAt: time(item.updatedAt), open: { kind: "work", item },
  };
}

function pullDetails(request: Request, pull: { number: number; url: string }, statuses: PullSnapshot["statuses"]) {
  // GitLab's state is read with a project's own list, not here.
  if (mergePlace(pull.url)?.number === pull.number) return { merge: true, open: { kind: "pull", url: pull.url, request: request.id } as TaskOpen };
  if (pullPlace(pull.url)?.number !== pull.number) return {};
  const url = pull.url;
  const live = statuses[url];
  const open: TaskOpen = { kind: "pull", url, request: request.id };
  if (!live) return { url, live, open };
  const words = pullWords(live);
  // store.steer accepts cloud guidance or Resume before it refuses a published local request.
  const eligible = request.lanes.filter(lane => !lane.gone && canSteer(lane) &&
    (lane.thread?.cloud ? lane.thread.cloud.pullRequest?.url === url : request.publication?.pullRequest?.url === url && resumable(lane)));
  const lane = eligible.find(lane => lane.threadId === request.followed) ?? (eligible.length === 1 ? eligible[0] : undefined);
  const steer = live.failures.length && (live.state === "open" || live.state === "draft") ? lane?.threadId : undefined;
  return { url, live, words, steer, state: words.state, open };
}

/**
 * Pull requests, newest first: each request published from here (its number, branch and required checks), each cloud
 * lane the server says got one, and the team's published work that isn't one of those (its number isn't in the list).
 */
export function pullRequestRows(requests: readonly Request[], work: readonly WorkItem[], me: string | null = null,
  statuses: PullSnapshot["statuses"] = {}): TaskRow[] {
  const rows: TaskRow[] = [];
  for (const request of requests) {
    const base = {
      title: requestTitle(request), project: request.projectName, where: teamOf(request), by: null, agents: [],
      updatedAt: changedAt(request), open: { kind: "request", id: request.id } as TaskOpen,
    };
    const publication = request.publication;
    if (publication?.pullRequest) {
      rows.push({ ...base, key: `pull:${request.id}`, number: publication.pullRequest.number, branch: publication.pullRequest.branch || null,
        state: publication.draft ? PUBLISHED_DRAFT : PUBLISHED, ...checksOf(publication.requiredChecks),
        ...pullDetails(request, publication.pullRequest, statuses) });
      continue;
    }
    const seen = new Set<string>();
    for (const lane of request.lanes) {
      const pull = lane.thread?.cloud?.pullRequest;
      if (!pull || seen.has(pull.url)) continue;
      seen.add(pull.url);
      rows.push({ ...base, key: `pull:${request.id}:${pull.url}`, number: pull.number, branch: null, state: PUBLISHED, checks: null, checksTitle: null,
        ...pullDetails(request, pull, statuses) });
    }
  }
  for (const item of work) {
    if (item.state === "delivered" && !isHere(item, requests)) rows.push(workRow(item, me, PUBLISHED));
  }
  return newestFirst(rows);
}

/**
 * One of GitHub's lists of a project, newest first. A pull request a request here published keeps that request (its page,
 * its failing checks and Send to the agent); the others open their page alone.
 */
export function projectPullRows(read: ProjectPulls, list: PullList, requests: readonly Request[]): TaskRow[] {
  const statuses = Object.fromEntries(read.pulls.map((pull) => [pull.url, pull.status]));
  const here = new Map(pullRequestRows(requests, [], null, statuses).flatMap((row) => (row.open.kind === "pull" ? [[row.open.url, row] as const] : [])));
  const chosen = new Set(read.lists[list]);
  return newestFirst(read.pulls.filter((pull) => chosen.has(pull.number)).map((pull) => {
    // GitLab's list says nothing about pipelines or reviews, so neither does the row.
    const words = read.gitlab ? { ...pullWords(pull.status), review: null, checks: [] } : pullWords(pull.status);
    return {
      checks: null, checksTitle: null, agents: [], where: null, open: { kind: "pull", url: pull.url, request: null }, ...here.get(pull.url),
      key: `github:${pull.url}`, number: pull.number, title: pull.title, project: "", branch: pull.branch, by: pull.author, url: pull.url, merge: read.gitlab,
      state: words.state, words, updatedAt: pull.updatedAt,
    };
  }));
}

/** Requests, newest first: this computer's, and the team's that aren't also here, each with its state word. */
export function requestRows(requests: readonly Request[], work: readonly WorkItem[], me: string | null): TaskRow[] {
  const rows: TaskRow[] = requests.map((request) => ({
    key: `request:${request.id}`, number: null, title: requestTitle(request), project: request.projectName, where: teamOf(request),
    branch: delivered(request.publication)?.branch || null, by: null, state: summariseRequest(request).state,
    checks: null, checksTitle: null, agents: [...new Set(request.lanes.map((lane) => laneAgent(lane)))],
    updatedAt: changedAt(request), open: { kind: "request", id: request.id },
  }));
  for (const item of work) if (!isHere(item, requests)) rows.push(workRow(item, me));
  return newestFirst(rows);
}

export interface TaskFilter { query: string; state: TaskState; project: string | null }

/** The rows a search (title, project, branch, team, who asked; any case) and the state and project filters keep. */
export function filterTasks(rows: readonly TaskRow[], { query, state, project }: TaskFilter): TaskRow[] {
  const words = query.trim().toLowerCase();
  return rows.filter((row) =>
    (state === "all" || (row.words?.needsYou ? "needs-you" : sectionOf(row.state.tone)) === state) &&
    (project === null || row.project === project) &&
    (!words || [row.title, row.project, row.branch, row.where, row.by, row.number === null ? null : `${row.merge ? "!" : "#"}${row.number}`]
      .some((field) => field?.toLowerCase().includes(words))));
}

/** The projects the rows name, for the project filter, in alphabetical order. */
export function taskProjects(rows: readonly TaskRow[]): string[] {
  return [...new Set(rows.map((row) => row.project).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
