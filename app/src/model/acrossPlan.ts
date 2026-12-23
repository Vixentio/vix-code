// One plan across repositories (engine `planAcrossV1`, docs/architecture.md › One plan across repositories): Claude Code
// reads two to four of the person's projects on this computer, changes nothing, and proposes one part for each project
// that needs one. The person reads, edits and approves the parts; each is then an ordinary request in its own project
// (model/across.ts). What the plan holds came from the repositories: it's shown as text, and nothing starts from it by
// itself. Pure.

import { ACROSS_MOST } from "./across.ts";
import { cleanName, TITLE_LENGTH, withPlanError, type Request } from "./request.ts";
import { idOf } from "./thread.ts";
import { withPlanCost } from "./usage.ts";
import { MODES, type ModeID } from "./words.ts";

/** The most a part's words hold, with the files the plan named under them. */
export const PART_WORDS = 16_000;
export const PART_TITLE = TITLE_LENGTH;
const FILES_MOST = 20;
const SUMMARY_LIMIT = 4_000;

export interface PlannedProject {
  id: string;
  name: string;
  /** The project's own mode, as New request showed it. */
  mode: ModeID;
}

/** One project's part, as its agent gets it. */
export interface PlannedPart {
  project: string;
  title: string;
  words: string;
  /** The request it started, once approved. */
  request?: string;
}

export interface AcrossPlan {
  /** The engine's run. A new one each time the person asks again. */
  id: string;
  projects: PlannedProject[];
  /** Files it has read so far. */
  reads: number;
  summary: string;
  parts: PlannedPart[];
  /** Why the approved parts didn't start, the last time. Not saved. */
  problem?: string;
}

export const newAcrossPlan = (id: string, projects: PlannedProject[]): AcrossPlan => ({ id, projects, reads: 0, summary: "", parts: [] });

const isModeID = (value: unknown): value is ModeID => MODES.some((mode) => mode.id === value);
const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060-\u206f\ufeff]/u;
const shown = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit && !HIDDEN.test(value);

/** The plan's parts, or null for all of it: each names one of the chosen projects, once, and files only inside it. Rust
 *  and the engine checked the same before. */
function plannedParts(value: unknown, projects: readonly PlannedProject[]): PlannedPart[] | null {
  if (!Array.isArray(value) || !value.length || value.length > projects.length) return null;
  const parts: PlannedPart[] = [];
  for (const each of value as unknown[]) {
    const raw = object(each);
    const project = projects.find(({ id }) => id === raw?.project);
    if (!raw || !project || parts.some((part) => part.project === project.id)) return null;
    const files = raw.files;
    if (!shown(raw.title, 1_000) || !shown(raw.words, 24_000) || !Array.isArray(files) || files.length > FILES_MOST) return null;
    if (!files.every((file): file is string => shown(file, 1_024) && !!file && !/^[/~]|\\|[\r\n]/u.test(file) && !file.split("/").some((name) => !name || name === "." || name === ".." || name.toLowerCase() === ".git"))) return null;
    const title = cleanName(raw.title);
    if (!title || !raw.words.trim()) return null;
    // The files are part of the words the person reads and edits, so nothing they didn't see is sent.
    parts.push({ project: project.id, title, words: [raw.words.trim(), files.length ? `Files: ${files.join(", ")}` : ""].filter(Boolean).join("\n\n").slice(0, PART_WORDS) });
  }
  return parts;
}

const END_WORDS: Record<string, string> = {
  stopped: "The plan was stopped.",
  timedOut: "Claude Code took too long to plan this, so it was stopped. Try a smaller request or fewer projects.",
  notSignedIn: "Claude Code isn’t signed in on this computer. Check its sign-in in Settings › AI accounts, then try again.",
  usageLimited: "Claude Code reached its usage limit. Try again once it resets.",
  modelUnavailable: "That model isn’t available to your Claude Code.",
  guardViolation: "The planner tried a step its guard doesn’t allow, so it was stopped. Nothing changed.",
  agentUnavailable: "Claude Code isn’t available on this computer.",
  noAnswer: "Claude Code finished without a plan Vix Code could read.",
  refusedPlan: "Vix Code refused the plan: it named a project you didn’t choose, something outside a part’s own project, or text it can’t show as it is. Nothing changed.",
};
export const PLAN_STOPPED_WITH_ENGINE = "The engine stopped, so the plan did too. Try again once it’s running.";
export const PLAN_STOPPED_WITH_APP = "Vix Code closed before the plan was ready.";

const failed = (request: Request, reason: string, message: string, now: number) => withPlanError(request, { reason, message }, now);

/** Whether the planner is still at work on this request. */
export const planningAcross = (request: Pick<Request, "acrossPlan" | "phase">) => !!request.acrossPlan && request.phase === "planning";

/** `plan.acrossActivity`, folded into the request whose plan it is. Anything else changes nothing. */
export function foldPlanActivity(request: Request, params: Record<string, unknown>, now: number): Request {
  const plan = request.acrossPlan;
  if (!plan || idOf(params.plan) !== plan.id) return request;
  // A plan cancelled while it was made still cost what it cost.
  if (!planningAcross(request)) return params.kind === "end" && request.phase === "cancelled" ? withPlanCost(request, params.costUSD, now) : request;
  if (params.kind === "progress") {
    const { reads } = params;
    return typeof reads === "number" && Number.isSafeInteger(reads) && reads > plan.reads ? { ...request, acrossPlan: { ...plan, reads } } : request;
  }
  if (params.kind !== "end") return request;
  const ended = withPlanCost(request, params.costUSD, now);
  const summary = shown(params.summary, SUMMARY_LIMIT) ? params.summary.trim() : "";
  if (params.succeeded !== true) {
    const reason = typeof params.reason === "string" ? params.reason : "";
    const why = reason === "nothingToDo" ? `Claude Code found nothing to change in these projects.${summary ? ` ${summary}` : ""}`
      : Object.hasOwn(END_WORDS, reason) ? END_WORDS[reason]! : "Claude Code stopped with an error.";
    return failed(ended, reason || "failed", why, now);
  }
  const parts = plannedParts(params.parts, plan.projects);
  if (!parts) return failed(ended, "refusedPlan", END_WORDS.refusedPlan!, now);
  return { ...ended, phase: "awaitingApproval", planError: null, proposalAt: now, updatedAt: now, acrossPlan: { ...plan, summary, parts } };
}

/** The person's change to one part, before they approve. */
export function editPart(request: Request, project: string, change: Partial<Pick<PlannedPart, "title" | "words">>): Request {
  const plan = request.acrossPlan;
  if (!plan || request.phase !== "awaitingApproval") return request;
  const { problem: _, ...rest } = plan;
  return { ...request, acrossPlan: { ...rest, parts: plan.parts.map((part) => part.project === project ? {
    ...part, ...(change.title === undefined ? {} : { title: change.title.slice(0, PART_TITLE) }), ...(change.words === undefined ? {} : { words: change.words.slice(0, PART_WORDS) }),
  } : part) } };
}

/** The plan without one project's part. The last one stays: Cancel drops the plan. */
export function dropPart(request: Request, project: string): Request {
  const plan = request.acrossPlan;
  if (!plan || request.phase !== "awaitingApproval" || plan.parts.length < 2) return request;
  const { problem: _, ...rest } = plan;
  return { ...request, acrossPlan: { ...rest, parts: plan.parts.filter((part) => part.project !== project) } };
}

/** The other chosen projects a part's title or words name: one may be private and this one public, so the person is told. */
export function namesOthers(part: PlannedPart, projects: readonly PlannedProject[]): string[] {
  const words = `${part.title}\n${part.words}`.toLowerCase();
  const letter = /[\p{L}\p{N}]/u;
  return projects.filter(({ id, name }) => {
    const wanted = name.trim().toLowerCase();
    if (id === part.project || !wanted) return false;
    for (let at = words.indexOf(wanted); at >= 0; at = words.indexOf(wanted, at + 1)) {
      if (!letter.test(words[at - 1] ?? "") && !letter.test(words[at + wanted.length] ?? "")) return true;
    }
    return false;
  }).map(({ name }) => name);
}

/** Whether every part says something its agent can start from. */
export const partsReady = (plan: AcrossPlan) => plan.parts.length > 0 && plan.parts.every((part) => cleanName(part.title) && part.words.trim());

/** The plan once approved: it stays in the list with the request each part started. It has no agent of its own. */
export function planStarted(request: Request, started: Readonly<Record<string, string>>, now: number): Request {
  const { problem: _, ...plan } = request.acrossPlan!;
  return { ...request, phase: "active", updatedAt: now, acrossPlan: { ...plan, parts: plan.parts.map((part) => ({ ...part, request: started[part.project]! })) } };
}

/** As the window saved it, or null. */
export function parseAcrossPlan(value: unknown): AcrossPlan | null {
  const raw = object(value);
  const id = idOf(raw?.id);
  if (!raw || !id || !Array.isArray(raw.projects) || raw.projects.length < 2 || raw.projects.length > ACROSS_MOST) return null;
  const projects = (raw.projects as unknown[]).flatMap((each) => {
    const project = object(each);
    const mode = project?.mode;
    return project && typeof project.id === "string" && project.id && typeof project.name === "string" && isModeID(mode)
      ? [{ id: project.id, name: project.name.slice(0, 200), mode }] : [];
  });
  if (projects.length !== raw.projects.length || new Set(projects.map((project) => project.id)).size !== projects.length) return null;
  const parts = (Array.isArray(raw.parts) ? raw.parts.slice(0, ACROSS_MOST) : []).flatMap((each): PlannedPart[] => {
    const part = object(each);
    return part && projects.some((project) => project.id === part.project) && typeof part.title === "string" && typeof part.words === "string"
      ? [{ project: part.project as string, title: part.title.slice(0, PART_TITLE), words: part.words.slice(0, PART_WORDS), ...(idOf(part.request) ? { request: idOf(part.request)! } : {}) }] : [];
  });
  if (new Set(parts.map((part) => part.project)).size !== parts.length) return null;
  return {
    id, projects, reads: 0, summary: typeof raw.summary === "string" ? raw.summary.slice(0, SUMMARY_LIMIT) : "", parts,
  };
}

/** A restored request's plan: one still being made stopped with the app, and one that can't be read is cancelled. */
export function restoredPlan(request: Request, saved: unknown, now: number): Request {
  if (saved === undefined) {
    // One project's plan was only being made in this window too; a cloud run's is made in the cloud.
    return request.phase === "planning" && !request.cloud ? withPlanError(request, { reason: "stopped", message: PLAN_STOPPED_WITH_APP }, now) : request;
  }
  const acrossPlan = parseAcrossPlan(saved);
  if (!acrossPlan || (request.phase === "awaitingApproval" && !acrossPlan.parts.length)) return { ...request, phase: "cancelled" };
  const next = { ...request, acrossPlan };
  return request.phase === "planning" ? failed(next, "stopped", PLAN_STOPPED_WITH_APP, now) : next;
}

export const planStoppedWithEngine = (request: Request, now: number): Request =>
  planningAcross(request) ? failed(request, "stopped", PLAN_STOPPED_WITH_ENGINE, now) : request;
