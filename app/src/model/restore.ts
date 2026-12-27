// Persist and restore (design § 10.5): what the window sends to Rust's request store, and how a saved request comes
// back after a restart, reconciled with the engine's lanes (engine protocol 1.8, `restoreV1`). Pure: the store calls
// these and React reads the result. The engine's state wins for a live lane; a lane it no longer has stays readable,
// marked as gone, and can be removed. Nothing here starts, resumes or deletes anything.

import { PLAN_WORDS } from "./plan.ts";
import { savedChanges } from "./commitFix.ts";
import { parseAcross } from "./across.ts";
import { restoredPlan } from "./acrossPlan.ts";
import { CONTEXT_LIMIT } from "./goalContext.ts";
import { LESSONS_BLOCK } from "./lessons.ts";
import { agentWords } from "./agentWords.ts";
import { toolLine } from "./toolLine.ts";
import { agentKindOf, agentVoice, DEFAULT_AGENT, type AgentKind } from "./agents.ts";
import { parseChoice, type LaneChoice } from "./laneOptions.ts";
import { cleanName, NOTES_LIMIT, PLAN_BEFORE, TOLD_KEPT, type Request, type Turn, type Lane, type RequestPhase } from "./request.ts";
import { copyBranch, duration, failedStart, idOf, isRunning, itemID, savedSender, taskInfo, timestamp, type ChatItem, type TaskInfo, type Thread } from "./thread.ts";
import { restoredQueue } from "./queue.ts";
import { parseIssueRef } from "./issues.ts";
import { parseRace } from "./race.ts";
import { parseCoordinator } from "./coordinator.ts";
import { MODES, THIS_HOST, type ModeID } from "./words.ts";
import { parseForkedFrom, parsePause, type PauseWord } from "./laneControls.ts";
import { savedAttachments } from "./attachments.ts";
import { restoredWork } from "./agentWork.ts";
import { keptUsage, reviewCostsOf } from "./usage.ts";
import { archivedOf } from "./workspaces.ts";
import { delivered } from "./pushOnly.ts";
import { withoutResult } from "./toolResults.ts";
import { savedFinish, VERSION_ROOM } from "./finish.ts";
import { savedReview } from "./findings.ts";
import { savedAsides } from "./asides.ts";
import type { Exchange, GoesOn } from "./exchange.ts";

export const SNAPSHOT_VERSION = 1;

/** The line a lane gets when the engine restarted while its agent worked (design § 10.2). */
export const RESTARTED = "The engine restarted; the agent stopped. Its changes so far are kept.";
/** The line instead when the person quit Vix Code while the agent worked (Rust's store says so once, on the next launch). */
export const QUIT = "Vix Code quit; the agent stopped. Its changes so far are kept.";
/** The line a working lane gets when the engine stops while the window stays open (it crashed, or is restarting). */
export const ENGINE_STOPPED = "The engine stopped, so the agent stopped. Its changes so far are kept.";
/** And a lane whose agent hadn't started yet. */
export const ENGINE_STOPPED_BEFORE_START = "The engine stopped before the agent started.";

export interface Snapshot {
  version: typeof SNAPSHOT_VERSION;
  requests: Request[];
  /** Always empty: how agents were laid out in earlier versions. Rust's file keeps the key. */
  layouts: Record<string, never>;
  /** The request on screen, opened again on launch. */
  selected: string | null;
}

/** What each call did (its changes, its output) stays in the window: never written with the request. */
function withoutResults(request: Request): Request {
  return { ...request, lanes: request.lanes.map((lane) => (lane.thread?.items.some((item) => item.kind === "tool" && item.result)
    ? { ...lane, thread: { ...lane.thread, items: lane.thread.items.map(withoutResult) } } : lane)) };
}

/** What the window keeps across a restart: every request in the tree's order, and the one on screen. */
/** A saved planning run: its id, and what it said and how long it thought when that was kept. */
function parseHerePlan(value: unknown): Request["herePlan"] {
  const raw = object(value);
  const id = idOf(raw?.id);
  if (!raw || !id) return undefined;
  return { id, ...(typeof raw.words === "string" && raw.words ? { words: raw.words.slice(0, PLAN_WORDS) } : {}),
    ...(Number.isSafeInteger(raw.seconds) && (raw.seconds as number) >= 0 ? { seconds: raw.seconds as number } : {}) };
}

export function snapshotOf(state: {
  requests: Record<string, Request>;
  order: readonly string[];
  view: { kind: string; id?: string };
}): Snapshot {
  const requests = state.order.flatMap((id) => (state.requests[id] ? [withoutResults(state.requests[id])] : []));
  const known = new Set(requests.map((request) => request.id));
  const selected = state.view.kind === "thread" && state.view.id && known.has(state.view.id) ? state.view.id : null;
  return { version: SNAPSHOT_VERSION, requests, layouts: {}, selected };
}

/** A lane as the engine lists it (`thread.list`). */
export interface ListedLane {
  branch?: string;
  thread: string;
  projectId: string;
  projectName: string;
  agentName: string | null;
  /** The agent the lane runs on (older engines don't say: Claude Code). */
  agent: AgentKind;
  createdAt: number;
  task: TaskInfo | null;
  missing: string | null;
  stoppedByRestart: boolean;
  question: { at?: number; id: string; summary: string; reason: string; offersAlwaysAllow: boolean } | null;
  /** A pause asked for or holding (engine `pauseV1`); null when none. */
  pause: PauseWord | null;
  /** Forked from another lane's turn (engine `forkV1`); without a task it waits for its first message. */
  forkedFrom: { thread: string; turn: number } | null;
  /** Brought back from its saved changes (engine `restorePatchV1`): without a task it waits for its first message. */
  waiting?: boolean;
  /** The lane's model and options (`laneOptionsV1`); absent from older engines. */
  choice?: LaneChoice;
  /** The sign-in the lane runs on (`agentProfilesV1`); absent: the person's usual one. */
  profile?: string;
  /** Its environment's port block, routed again by Rust after a relaunch (`coordinatorEnvironmentsV1`). */
  environmentPort?: number;
  /** Its copy, as the engine named it. */
  copy?: string;
}

export type LaneStatus =
  | { status: "live"; lane: ListedLane }
  | { status: "gone"; missing: string | null }
  | { status: "cloud" }
  | { status: "unknown" };

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const text = (value: unknown, limit = 600) => (typeof value === "string" ? value.slice(0, limit) : "");

export function parseListed(value: unknown): ListedLane | null {
  const raw = object(value);
  const thread = idOf(raw?.thread);
  if (!raw || !thread) return null;
  const project = object(raw.project);
  const state = object(raw.state);
  const question = object(raw.question);
  const created = Date.parse(text(raw.createdAt, 64));
  return {
    thread,
    ...copyBranch(raw.branch),
    projectId: idOf(project?.id),
    projectName: text(project?.name, 200),
    agentName: typeof raw.agentName === "string" ? raw.agentName.slice(0, 120) : null,
    agent: agentKindOf(raw.agent) ?? DEFAULT_AGENT,
    ...("model" in raw || "options" in raw ? { choice: parseChoice(raw.model, raw.options) } : {}),
    ...(typeof raw.profile === "string" && /^[0-9a-f-]{36}$/.test(raw.profile) ? { profile: raw.profile } : {}),
    createdAt: Number.isNaN(created) ? 0 : created,
    task: state ? taskInfo(state) : null,
    missing: typeof raw.missing === "string" ? raw.missing.slice(0, 16) : null,
    stoppedByRestart: raw.stoppedByRestart === true,
    question: question && idOf(question.question)
      ? { ...timestamp(question.at), id: idOf(question.question), summary: agentWords(question.summary), reason: agentWords(question.reason), offersAlwaysAllow: question.offersAlwaysAllow === true }
      : null,
    pause: parsePause(raw.pause),
    forkedFrom: (() => {
      const from = parseForkedFrom(raw.forkedFrom);
      return from ? { thread: from.thread, turn: from.turn } : null;
    })(),
    ...(raw.waiting === true ? { waiting: true } : {}),
    ...(typeof raw.environmentPort === "number" && Number.isInteger(raw.environmentPort) && raw.environmentPort >= 1024 && raw.environmentPort <= 65535
      ? { environmentPort: raw.environmentPort } : {}),
    ...(typeof raw.copy === "string" && raw.copy.trim() !== "" ? { copy: raw.copy.slice(0, 1_000) } : {}),
  };
}

/** Rust's answer for each saved lane, by thread id. Unknown words read as `unknown`. */
export function parseStatuses(value: unknown): Record<string, LaneStatus> {
  const result: Record<string, LaneStatus> = {};
  for (const [thread, entry] of Object.entries(object(value) ?? {})) {
    const raw = object(entry);
    const id = idOf(thread);
    if (!raw || !id) continue;
    if (raw.status === "live") {
      const lane = parseListed(raw.lane);
      result[id] = lane ? { status: "live", lane } : { status: "unknown" };
    } else if (raw.status === "gone") {
      result[id] = { status: "gone", missing: typeof raw.missing === "string" ? raw.missing : null };
    } else if (raw.status === "cloud") {
      result[id] = { status: "cloud" };
    } else {
      result[id] = { status: "unknown" };
    }
  }
  return result;
}

const isModeID = (value: unknown): value is ModeID => MODES.some((mode) => mode.id === value);
const PHASES = new Set<RequestPhase>(["planning", "unclear", "awaitingApproval", "active", "failed", "cancelled"]);
const ITEM_KINDS = new Set(["you", "agent", "tool", "question", "notice", "turn"]);
const finite = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** Earlier builds could save two items of one kind under one id (see `itemID`): the later one gets its own. */
function distinctID(seen: Set<string>) {
  return (item: ChatItem): ChatItem => {
    let id = item.id;
    for (let n = 2; seen.has(item.kind + id); n += 1) id = `${item.id}~${n}`;
    seen.add(item.kind + id);
    return id === item.id ? item : { ...item, id };
  };
}

/** Saved chat items, checked one by one: what isn't an item this window wrote is left out. */
export function savedItems(value: unknown): ChatItem[] {
  return (Array.isArray(value) ? value : []).filter((item): item is ChatItem => {
    const entry = object(item);
    return !!entry && ITEM_KINDS.has(String(entry.kind)) && typeof entry.id === "string";
  }).map((item): ChatItem => {
    const { at, durationMs, ...rest } = withoutResult(item) as ChatItem & { durationMs?: unknown };
    // A message's attachments come back only well formed (model/attachments.ts).
    if (rest.kind === "you") {
      const { attachments, from, ...words } = rest;
      const kept = savedAttachments(attachments);
      return { ...words, ...(kept ? { attachments: kept } : {}), ...(savedSender(from) ? { from: savedSender(from) } : {}), ...timestamp(at) };
    }
    return { ...rest, ...(rest.kind === "tool" ? { summary: toolLine(rest.summary) } : {}), ...timestamp(at), ...(rest.kind === "tool" && typeof rest.succeeded === "boolean" ? duration(durationMs) : {}) };
  });
}

/** A page of a lane's earlier items as Rust's store gave it back (`requests_history`): the items and where they start. */
export function parseEarlier(value: unknown): { items: ChatItem[]; from: number } | null {
  const raw = object(value);
  if (!raw || !Array.isArray(raw.items) || typeof raw.from !== "number" || !Number.isSafeInteger(raw.from) || raw.from < 0) return null;
  return { items: savedItems(raw.items), from: raw.from };
}

function savedThread(value: unknown, now: number): Thread | null {
  const raw = object(value);
  const id = idOf(raw?.id);
  if (!raw || !id) return null;
  const items = savedItems(raw.items).map(distinctID(new Set()));
  const earlier = typeof raw.earlier === "number" && Number.isSafeInteger(raw.earlier) && raw.earlier > 0 ? raw.earlier : 0;
  const task = object(raw.task);
  const agent = agentKindOf(raw.agent);
  const { agent: _agent, branch, turnStartedAt, forkWaiting: _waiting, earlier: _earlier, todos: _todos, background: _background, creating: _creating, memoryPass: _memoryPass, summarising: _summarising, setupLog: _setupLog, again: _again, wroteAt: _wrote, ...rest } = raw as unknown as Thread;
  return {
    ...rest,
    ...restoredWork(raw.todos, raw.background),
    ...(earlier ? { earlier } : {}),
    ...(raw.forkWaiting === true && !task ? { forkWaiting: true } : {}),
    ...copyBranch(branch),
    ...(typeof turnStartedAt === "number" && Number.isFinite(turnStartedAt) ? { turnStartedAt } : {}),
    ...(typeof raw.wroteAt === "number" && Number.isFinite(raw.wroteAt) ? { wroteAt: raw.wroteAt } : {}),
    ...(agent && agent !== DEFAULT_AGENT ? { agent } : {}),
    id,
    projectId: text(raw.projectId, 64),
    projectName: text(raw.projectName, 200),
    instruction: text(raw.instruction, 20_000),
    createdAt: finite(raw.createdAt, now),
    updatedAt: finite(raw.updatedAt, now),
    task: task ? taskInfo(task) : null,
    items,
    written: strings(raw.written).slice(-200),
    stopping: false,
  };
}

function savedLane(value: unknown, now: number): Lane | null {
  const raw = object(value);
  const threadId = idOf(raw?.threadId);
  if (!raw || !threadId || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  // Queued follow-ups come back held: nothing is sent on launch.
  const { queued: _queued, pinned: _pinned, usage: _usage, reviewCosts: _reviews, task: _task, told: _told, leftOut: _leftOut, retried: _retried, replaced: _replaced, counted: _counted, holds: _holds, asked: _asked, attached: _attached, exchange: _exchange, finished: _finished, review: _review, rechecks: _rechecks, ...lane } = raw as unknown as Lane;
  const review = savedReview(raw.review), rechecks = strings(raw.rechecks).filter((id) => /^F\d+$/.test(id));
  const attached = savedAttachments(raw.attached);
  const queued = restoredQueue(raw.queued);
  const usage = keptUsage(raw.usage);
  const reviewCosts = reviewCostsOf(raw.reviewCosts);
  return {
    ...lane,
    ...(queued ? { queued } : {}),
    ...(usage ? { usage } : {}),
    ...(reviewCosts.length ? { reviewCosts } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    threadId,
    dependsOn: strings(raw.dependsOn),
    dependsOnLaneIds: strings(raw.dependsOnLaneIds),
    ...(typeof raw.task === "string" && raw.task ? { task: text(raw.task, 80) } : {}),
    ...(strings(raw.told).length ? { told: strings(raw.told).slice(-TOLD_KEPT).map((words) => text(words, 4_000)) } : {}),
    ...(raw.leftOut === true || raw.leftOut === "stopped" ? { leftOut: raw.leftOut } : {}),
    ...(place(raw.exchange) ? { exchange: raw.exchange as number } : {}),
    ...(raw.finished === true ? { finished: true } : {}),
    ...(raw.retried === true ? { retried: true } : {}),
    ...(raw.replaced === true ? { replaced: true } : {}),
    ...(raw.counted === true ? { counted: true } : {}),
    ...(typeof raw.holds === "string" ? { holds: text(raw.holds, VERSION_ROOM) } : {}),
    ...(typeof raw.asked === "string" && raw.asked ? { asked: text(raw.asked, 20_000) } : {}),
    ...(attached ? { attached } : {}),
    ...(review ? { review } : {}),
    ...(rechecks.length ? { rechecks } : {}),
    areas: strings(raw.areas),
    started: raw.started === true,
    thread: raw.thread ? savedThread(raw.thread, now) : null,
  };
}

/** A place in a request's exchanges, after its first. */
const place = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0;

/** The earlier agents that worked on an exchange, with what each had changed by then. */
const savedGoesOn = (value: unknown): GoesOn[] => (Array.isArray(value) ? value : []).flatMap((each) => {
  const lane = object(each), thread = idOf(lane?.thread);
  return thread ? [{ thread, files: finite(lane!.files, 0), added: finite(lane!.added, 0), removed: finite(lane!.removed, 0), ...(typeof lane!.since === "number" ? { since: finite(lane!.since, 0) } : {}) }] : [];
});

/** What was said for a message before its agents began. */
function savedTurns(value: unknown, now: number): Pick<Request, "turns"> {
  const turns = (Array.isArray(value) ? value : []).flatMap((each): Turn[] => {
    const turn = object(each);
    return turn && (turn.by === "you" || turn.by === "app") && typeof turn.text === "string" ? [{ by: turn.by, text: turn.text.slice(0, 20_000), at: finite(turn.at, now) }] : [];
  });
  return turns.length > 1 ? { turns } : {};
}

/** A task as an exchange kept it when it ended. */
function savedExchange(value: unknown, now: number): Exchange | null {
  const raw = object(value);
  if (!raw || typeof raw.instruction !== "string") return null;
  const at = finite(raw.at, now), attachments = savedAttachments(raw.attachments), finish = savedFinish(raw.finish), plan = parseHerePlan(raw.herePlan), said = object(raw.said);
  const lanes = (Array.isArray(raw.lanes) ? raw.lanes : []).flatMap((each) => {
    const lane = object(each), thread = idOf(lane?.thread), task = object(lane?.task);
    return thread ? [{ thread, task: task ? taskInfo(task) : null, ...(typeof lane?.started === "boolean" ? { started: lane.started } : {}), ...(lane?.leftOut === true || lane?.leftOut === "stopped" ? { leftOut: lane.leftOut as true | "stopped" } : {}) }] : [];
  });
  const goesOn = savedGoesOn(raw.goesOn);
  return {
    at, endedAt: finite(raw.endedAt, at), instruction: raw.instruction.slice(0, 20_000), ...savedTurns(raw.turns, at), ...(attachments ? { attachments } : {}),
    phase: raw.phase === "active" || raw.phase === "failed" ? raw.phase : "cancelled",
    proposal: (raw.proposal ?? null) as Exchange["proposal"], ...(timestamp(raw.proposalAt).at !== undefined ? { proposalAt: raw.proposalAt as number } : {}),
    planError: (raw.planError ?? null) as Exchange["planError"], ...(plan ? { herePlan: plan } : {}), lanes, ...(goesOn.length ? { goesOn } : {}), ...(finish ? { finish } : {}),
    ...(said ? { said: { lead: text(said.lead, 200), words: text(said.words, 4_000) } } : {}), ...(raw.changed === true ? { changed: true } : {}), ...(raw.out === true ? { out: true } : {}), ...(raw.cut === true ? { cut: true } : {}),
  };
}

/** What a request keeps of its earlier messages, and of its newest since. One that can't be read back whole would put the
 *  agents under the wrong message, so then the request is one conversation, as before there were any. */
function savedExchanges(raw: Record<string, unknown>, now: number): Pick<Request, "exchanges" | "askedAt" | "goesOn" | "candidate"> {
  const all = Array.isArray(raw.exchanges) ? raw.exchanges.map((each) => savedExchange(each, now)) : [];
  if (!all.length || all.some((each) => !each)) return {};
  const goesOn = savedGoesOn(raw.goesOn);
  const candidate = object(raw.candidate), app = idOf(candidate?.app);
  return { exchanges: all as Exchange[], askedAt: finite(raw.askedAt, now), ...(goesOn.length ? { goesOn } : {}), ...(app ? { candidate: { app, of: text(candidate!.of, VERSION_ROOM) } } : {}) };
}

/** What the person wrote of the pull request, checked. */
function savedDraft(value: unknown): Request["described"] {
  const raw = object(value);
  return raw ? {
    ...(typeof raw.title === "string" ? { title: raw.title.slice(0, 256) } : {}),
    ...(typeof raw.body === "string" ? { body: raw.body.slice(0, 20_000) } : {}),
    ...(typeof raw.draft === "boolean" ? { draft: raw.draft } : {}),
    ...(Array.isArray(raw.leftOut) ? { leftOut: raw.leftOut.filter((path): path is string => typeof path === "string").slice(0, 1_000) } : {}),
  } : undefined;
}

/** A request as Rust's store gave it back, checked field by field; null when it isn't one this window wrote. */
export function parseSaved(value: unknown, now: number): Request | null {
  const raw = object(value);
  const id = idOf(raw?.id);
  if (!raw || !id || !Array.isArray(raw.lanes) || typeof raw.projectId !== "string" || typeof raw.instruction !== "string") return null;
  const lanes = raw.lanes.map((lane) => savedLane(lane, now));
  if (lanes.some((lane) => !lane)) return null;
  const phase = PHASES.has(raw.phase as RequestPhase) ? (raw.phase as RequestPhase) : "active";
  const followed = idOf(raw.followed);
  const asides = savedAsides(raw.asides);
  const { proposalAt, asides: _asides, forkedFrom: _from, planBefore: _before, attachments: _attached, turns: _turns, pinned: _pinned, talks: _talks, app: _app, finish: _finish, seenAt, archived: _archived, issue: _issue, race: _race, coordinator: _coordinator, goalContext: _goal, lessons: _lessons, name: _name, renamed: _renamed, notes: _notes, described: _described, across: _across, acrossPlan: _plan, herePlan: _here, planCosts: _costs, changes: _changes, exchanges: _exchanges, askedAt: _asked, goesOn: _on, candidate: _candidate, ...rest } = raw as unknown as Request;
  const race = parseRace(raw.race, lanes.map((lane) => lane!.id));
  // A coordinator that ran when the app closed ran in the engine that closed with it: it comes back stopped.
  const coordinator = parseCoordinator(raw.coordinator, now);
  const issue = parseIssueRef(raw.issue);
  const finish = savedFinish(raw.finish);
  const changes = savedChanges(raw.changes);
  const forkedFrom = parseForkedFrom(raw.forkedFrom);
  const attachments = savedAttachments(raw.attachments);
  const archived = archivedOf(raw.archived);
  const described = savedDraft(raw.described);
  const across = parseAcross(raw.across, id, raw.projectId);
  // A plan across projects kept its one cost with itself before `planCosts`.
  const planCosts = reviewCostsOf(raw.planCosts ?? [{ at: raw.updatedAt, costUSD: object(raw.acrossPlan)?.costUSD }]);
  const planRun = parseHerePlan(raw.herePlan);
  return restoredPlan({
    ...rest,
    ...(described ? { described } : {}),
    ...(typeof raw.goalContext === "string" && raw.goalContext ? { goalContext: raw.goalContext.slice(0, CONTEXT_LIMIT) } : {}),
    ...(typeof raw.lessons === "string" && raw.lessons ? { lessons: raw.lessons.slice(0, LESSONS_BLOCK) } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    ...(raw.talks === true ? { talks: true } : {}),
    ...(raw.app === true ? { app: true } : {}),
    ...(finish ? { finish } : {}),
    ...savedExchanges(raw, now),
    ...(asides.length ? { asides } : {}),
    ...savedTurns(raw.turns, now),
    ...(timestamp(seenAt).at !== undefined ? { seenAt } : {}),
    ...(archived ? { archived } : {}),
    ...(issue ? { issue } : {}),
    ...(changes ? { changes } : {}),
    ...(across ? { across } : {}),
    ...(planCosts.length ? { planCosts } : {}),
    ...(planRun ? { herePlan: planRun } : {}),
    ...(typeof raw.planBefore === "string" && raw.planBefore ? { planBefore: raw.planBefore.slice(0, PLAN_BEFORE) } : {}),
    ...(typeof raw.name === "string" && cleanName(raw.name) ? { name: cleanName(raw.name) } : {}),
    ...(typeof raw.renamed === "string" && cleanName(raw.renamed) ? { renamed: cleanName(raw.renamed) } : {}),
    ...(typeof raw.notes === "string" && raw.notes ? { notes: raw.notes.slice(0, NOTES_LIMIT) } : {}),
    ...(race ? { race } : {}),
    ...(coordinator ? { coordinator } : {}),
    ...(forkedFrom ? { forkedFrom } : {}),
    ...(attachments ? { attachments } : {}),
    ...(timestamp(proposalAt).at !== undefined ? { proposalAt } : {}),
    id,
    projectName: text(raw.projectName, 200),
    instruction: raw.instruction.slice(0, 20_000),
    title: text(raw.title, 400),
    createdAt: finite(raw.createdAt, now),
    updatedAt: finite(raw.updatedAt, now),
    phase,
    mode: isModeID(raw.mode) ? raw.mode : "auto",
    followed: lanes.some((lane) => lane!.threadId === followed) ? followed : null,
    handoffs: Array.isArray(raw.handoffs) ? (raw.handoffs as Request["handoffs"]) : [],
    interactionId: typeof raw.interactionId === "string" ? raw.interactionId : null,
    proposal: (raw.proposal ?? null) as Request["proposal"],
    planError: (raw.planError ?? null) as Request["planError"],
    lanes: lanes as Lane[],
  }, raw.acrossPlan, now);
}

/** Questions that were open when the engine stopped can't be answered: their agent stopped with it. */
function closeQuestions(items: ChatItem[], keep: string | null): ChatItem[] {
  return items.map((item) => (item.kind === "question" && !item.resolved && item.id !== keep ? { ...item, resolved: true } : item));
}

/**
 * One saved lane, put together again with what the engine says about it now. `quit`: the app last closed because
 * the person quit it, so a lane the engine stopped says that rather than that the engine restarted.
 */
export function reconcileLane(lane: Lane, status: LaneStatus | undefined, quit = false): Lane {
  const thread = lane.thread;
  // A start cancelled before its agent began has no lane in the engine by design: it stays as it was, not gone.
  if (!thread || !status || status.status === "cloud" || status.status === "unknown" || thread.startCancelled) return lane;
  if (status.status === "gone") {
    const gone = status.missing === "copy" || status.missing === "task" ? status.missing : "lane";
    return { ...lane, gone, thread: { ...thread, stopping: false, items: closeQuestions(thread.items, null) } };
  }
  const listed = status.lane;
  let items = closeQuestions(thread.items, listed.question?.id ?? null);
  if (listed.question && !items.some((item) => item.kind === "question" && item.id === listed.question!.id)) {
    items = [...items, { kind: "question", ...listed.question, resolved: false }];
  }
  // Once per stop: not again while no agent work came after the line (the engine restarted twice in a row).
  const lastWork = items.findLastIndex((item) => item.kind === "agent" || item.kind === "tool");
  const said = items.slice(lastWork + 1).some((item) => item.kind === "notice" && (item.text === RESTARTED || item.text === QUIT || item.text === ENGINE_STOPPED));
  if (listed.stoppedByRestart && !said) {
    items = [...items, { kind: "notice", id: itemID(thread.id, "notice", items, thread.earlier), tone: "info", text: quit ? QUIT : RESTARTED }];
  }
  const { gone: _, ...rest } = lane;
  const { agent: _agent, branch: _branch, forkWaiting: _waiting, profile: _profile, ...unchosen } = thread;
  const agent = listed.agent !== DEFAULT_AGENT ? { agent: listed.agent } : {};
  const chosen = { ...(listed.choice ? { choice: listed.choice } : {}), ...(listed.profile ? { profile: listed.profile } : {}) };
  const task = listed.task ?? thread.task;
  // A fork the engine lists without a task still waits for its first message.
  const waiting = (listed.forkedFrom || listed.waiting) && !listed.task ? { forkWaiting: true } : {};
  return holdIfStopped({ ...rest, thread: { ...unchosen, ...agent, ...chosen, ...waiting, ...copyBranch(listed.branch), task, items, stopping: false } });
}

/**
 * A lane whose agent isn't working any more (the engine stopped or restarted under it) keeps its queued follow-ups,
 * held: the turn end that would have sent them already happened, so the person sends them with Resume or removes them.
 */
export function holdIfStopped(lane: Lane): Lane {
  if (!lane.queued || lane.queued.held || !lane.thread || (isRunning(lane.thread) && !failedStart(lane.thread))) return lane;
  return { ...lane, queued: { ...lane.queued, held: "stopped" } };
}

export function reconcileRequest(request: Request, statuses: Record<string, LaneStatus>, quit = false): Request {
  const lanes = request.lanes.map((lane) => reconcileLane(lane, statuses[lane.threadId], quit));
  return lanes.every((lane, index) => lane === request.lanes[index]) ? request : { ...request, lanes };
}

/** A lane the engine has that no saved request names (the request file was lost): a request of its own, honestly bare. */
export function orphanRequest(listed: ListedLane, now: number, quit = false): Request {
  const title = listed.task?.title?.trim() || "Untitled request";
  const created = listed.createdAt || now;
  const thread: Thread = {
    id: listed.thread, projectId: listed.projectId, projectName: listed.projectName, instruction: "", createdAt: created, updatedAt: now,
    task: listed.task, stopping: false, written: [],
    ...(listed.agent !== DEFAULT_AGENT ? { agent: listed.agent } : {}),
    ...((listed.forkedFrom || listed.waiting) && !listed.task ? { forkWaiting: true } : {}),
    items: [{ kind: "notice", id: `${listed.thread}:notice:0`, tone: "info", text: `This request’s words weren’t saved on ${THIS_HOST.inSentence}. Its agent and changes are here.` }],
  };
  const lane: Lane = {
    id: "main", threadId: listed.thread, name: listed.agentName || agentVoice(listed.agent), responsibility: "implement", writes: true, brief: "",
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread,
  };
  return reconcileRequest({
    id: listed.thread, projectId: listed.projectId, projectName: listed.projectName, instruction: "", title, createdAt: created,
    updatedAt: now, phase: "active", mode: "auto", followed: listed.thread, handoffs: [], interactionId: null, proposal: null,
    planError: null, lanes: [lane],
  }, { [listed.thread]: { status: "live", lane: listed } }, quit);
}

/**
 * A local lane whose agent was working when the engine stopped under it, while the window stayed open: nothing runs
 * any more, so it reads stopped (Resume once the engine is back) and its open questions can't be answered. A lane that
 * hadn't started reads as a failed start. The engine's own list wins again once it's back (`reconcileLane`).
 */
export function stoppedWithEngine(lane: Thread): Thread {
  // A memory pass, a summary or another try went with it, on a lane that had already ended.
  const { memoryPass, summarising, again, ...rest } = lane;
  const thread = memoryPass || summarising || again ? rest : lane;
  // A start that was refused earlier never ran: it gets no line, however often the engine stops afterwards.
  if (thread.cloud || !isRunning(thread) || failedStart(thread)) return thread;
  const items = closeQuestions(thread.items, null);
  const notice = (tone: "failed" | "info", text: string): ChatItem => ({ kind: "notice", id: itemID(thread.id, "notice", items, thread.earlier), tone, text });
  if (!thread.task) return { ...thread, stopping: false, items: [...items, notice("failed", ENGINE_STOPPED_BEFORE_START)] };
  const task = { ...thread.task, state: "interrupted", status: "stopped", attention: null };
  return { ...thread, stopping: false, task, items: [...items, notice("info", ENGINE_STOPPED)] };
}

/** What Remove request deletes and what it leaves, in plain words for the confirmation. */
export function removalSummary(request: Request): { local: number; cloud: number; gone: number; published: boolean; running: string[] } {
  const started = request.lanes.filter((lane) => lane.started && lane.thread);
  const cloud = started.filter((lane) => lane.cloud || lane.thread?.cloud).length + (request.cloud ? request.lanes.filter((lane) => !lane.started).length : 0);
  const gone = started.filter((lane) => lane.gone).length;
  const running = started
    .filter((lane) => !lane.gone && !lane.cloud && !lane.thread?.cloud && lane.thread?.task && !["needsReview", "complete", "failed", "stopped"].includes(lane.thread.task.status))
    .map((lane) => lane.name);
  return { local: started.length - gone - started.filter((lane) => lane.cloud || lane.thread?.cloud).length, cloud, gone, published: !!delivered(request.publication), running };
}
