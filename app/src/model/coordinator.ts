// Coordinate (gap rows 4.2 and 4.3; engine protocol 1.15, `coordinateV1`; design § 20.5): New request's Coordinate
// starts a coordinator, a Claude Code run on this computer that starts, follows and steers worker lanes through five
// tools the engine answers. Its lanes are ordinary lanes of the request (each its own copy, task, guard and mode), so
// everything that works on a lane works on them. The request shows the coordinator's own words (its plan first), what it
// did with its tools, the lanes it runs, and its budget: lanes, messages and minutes, each used against what the person
// allowed. Reaching one ends it and says which. Its lanes are never stopped by its end, only by Stop with lanes or by the
// person.
//
// Pure: the store folds `coordinator.activity` through `foldActivity` and React reads the result. Everything that
// arrives is bounded here and treated as plain text or Markdown (never HTML).

import { agentWords } from "./agentWords.ts";
import { agentVoice, DEFAULT_AGENT, type AgentKind } from "./agents.ts";
import { enqueue, QUEUED_TEXT_LIMIT } from "./queue.ts";
import type { Lane, Request } from "./request.ts";
import { copyBranch, idOf, newThread, notice, said, type Thread } from "./thread.ts";
import type { StateWord } from "./words.ts";

/** The agents a coordinator may start lanes on (the engine's words). */
export const COORDINATOR_AGENTS = ["claudeCode", "codex", "gemini", "opencode"] as const;

export type LimitName = "lanes" | "messages" | "minutes";
export interface CoordinatorLimits { lanes: number; messages: number; minutes: number }

/** Each limit's range and default (protocol 1.15). */
export const LIMIT_RANGES: Record<LimitName, { min: number; max: number; default: number }> = {
  lanes: { min: 1, max: 8, default: 4 },
  messages: { min: 0, max: 50, default: 20 },
  minutes: { min: 5, max: 240, default: 60 },
};

export const DEFAULT_LIMITS: CoordinatorLimits = { lanes: 4, messages: 20, minutes: 60 };

/** A limit the person typed, kept whole and within its range (an empty or unreadable field is its default). */
export function clampLimit(name: LimitName, value: unknown): number {
  const range = LIMIT_RANGES[name];
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.round(number)));
}

/** Engine words for how a coordinator ended, plus the app's own: it never started, or the engine restarted under it. */
export type CoordinatorEndReason = "stopped" | "limit" | "timedOut" | "notSignedIn" | "usageLimited" | "modelUnavailable"
  | "guardViolation" | "agentUnavailable" | "failed" | "restarted" | "notStarted";
const END_REASONS = new Set<string>(["stopped", "limit", "timedOut", "notSignedIn", "usageLimited", "modelUnavailable", "guardViolation", "agentUnavailable", "failed"]);

export type BudgetLimit = "lanes" | "messages" | "time";
export type CoordinatorTool = "start_lane" | "message_lane" | "read_lane" | "stop_lane" | "wait";
const TOOLS = new Set<string>(["start_lane", "message_lane", "read_lane", "stop_lane", "wait"]);
export type Delivery = "steered" | "followUp" | "queued";

/** One row of what the coordinator did, in order: its words, a lane it started (or couldn't), a message it sent a lane,
 *  any other tool it used, a limit it reached. */
export type CoordinatorEntry = { id: string; at: number } & (
  | { kind: "message"; text: string }
  | { kind: "lane"; lane: string; name: string; agent: AgentKind }
  | { kind: "laneFailed"; lane: string; name: string; message: string }
  | { kind: "sent"; lane: string; delivery: Delivery; queued?: "full" | "tooLong" }
  | { kind: "tool"; tool: CoordinatorTool; lane?: string; ok: boolean; note?: string; seconds?: number }
  | { kind: "limit"; limit: BudgetLimit; allowed: number }
);

export interface CoordinatorEnd {
  reason: CoordinatorEndReason | null;
  succeeded: boolean;
  limit?: BudgetLimit;
  /** Its last words (Markdown), as the engine sent them. */
  summary?: string;
  /** Why it didn't start (the refusal's own sentence). */
  message?: string;
  usage?: { inputTokens?: number; outputTokens?: number; costUSD?: number };
  /** The person's Stop asked for its lanes to stop too. */
  lanesStopped?: boolean;
}

export interface Coordinator {
  id: string;
  /** The agents it may start lanes on, in the person's order (as the engine confirmed them once it started). */
  agents: AgentKind[];
  limits: CoordinatorLimits;
  /** Its own Claude Code model: what the person chose (null: Auto) until the engine says which one runs. */
  model: string | null;
  state: "starting" | "running" | "ended";
  /** When it started (the start answered); its minutes count from here. Before that, when the person asked. */
  startedAt: number;
  endedAt?: number;
  used: { lanes: number; messages: number };
  entries: CoordinatorEntry[];
  /** Stop was pressed and is on its way: keep its lanes, or stop them too. */
  stopping?: "keep" | "stop";
  end?: CoordinatorEnd;
}

/** What New request chose: the agents it may use, its limits and its own model ("" or null: Auto). */
export interface CoordinatorChoice {
  agents: AgentKind[];
  limits: CoordinatorLimits;
  model: string | null;
}

/** How many rows the request keeps, and how long one message may be (the engine's bound). */
export const ENTRY_LIMIT = 200;
const LANE_INSTRUCTION_CHARS = 20_000;
const NOTE_CHARS = 300;
const NAME_CHARS = 60;
/** A request holds up to sixteen lanes (src-tauri/src/restore.rs); a coordinator starts at most eight. */
const MOST_LANES = 16;

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const text = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : "");
const whole = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
const at = (value: unknown, fallback: number) => {
  const n = whole(value);
  return n !== null && n <= 8.64e15 ? n : fallback;
};

/** The agents New request offers: the engine's words, in its order, without repeats; Claude Code when none is left. */
export function coordinatorAgents(agents: readonly unknown[]): AgentKind[] {
  const known = COORDINATOR_AGENTS.filter((word) => agents.includes(word));
  const ordered = agents.filter((word): word is AgentKind => typeof word === "string" && (known as readonly string[]).includes(word));
  const distinct = [...new Set(ordered)].slice(0, 4);
  return distinct.length ? distinct : [DEFAULT_AGENT];
}

function limitsOf(value: unknown, fallback: CoordinatorLimits): CoordinatorLimits {
  const raw = object(value);
  if (!raw) return fallback;
  const one = (name: LimitName) => {
    const n = whole(raw[name]);
    const range = LIMIT_RANGES[name];
    return n !== null && n >= range.min && n <= range.max ? n : fallback[name];
  };
  return { lanes: one("lanes"), messages: one("messages"), minutes: one("minutes") };
}

const modelOf = (value: unknown): string | null => {
  const model = text(value, 100).trim();
  return model && /^[A-Za-z0-9._:-]+$/u.test(model) ? model : null;
};

export function newCoordinator(id: string, choice: CoordinatorChoice, now: number): Coordinator {
  return {
    id: idOf(id), agents: coordinatorAgents(choice.agents), limits: limitsOf(choice.limits, DEFAULT_LIMITS),
    model: modelOf(choice.model), state: "starting", startedAt: now, used: { lanes: 0, messages: 0 }, entries: [],
  };
}

/** The start answered: Claude Code is running, with the model, limits and agents the engine took. */
export function coordinatorStarted(coordinator: Coordinator, answer: unknown, now: number): Coordinator {
  if (coordinator.state !== "starting") return coordinator;
  const raw = object(answer);
  const agents = Array.isArray(raw?.agents) ? coordinatorAgents(raw.agents) : coordinator.agents;
  return {
    ...coordinator, state: "running", startedAt: now, agents,
    model: modelOf(raw?.model) ?? coordinator.model, limits: limitsOf(raw?.limits, coordinator.limits),
  };
}

/** The start was refused (or the engine went away before it answered): it never ran. */
export function coordinatorRefused(coordinator: Coordinator, failure: { message: string }, now: number): Coordinator {
  if (coordinator.state === "ended") return coordinator;
  return { ...coordinator, state: "ended", endedAt: now, end: { reason: "notStarted", succeeded: false, message: text(failure.message, 600) || "It couldn’t start." } };
}

/** Coordinators don't survive an engine restart: one that ran (or was starting) then is over, and says why. */
export function stoppedByRestart(coordinator: Coordinator, now: number): Coordinator {
  if (coordinator.state === "ended") return coordinator;
  const { stopping: _, ...rest } = coordinator;
  return { ...rest, state: "ended", endedAt: now, end: { reason: "restarted", succeeded: false } };
}

export const coordinatorActive = (request: Pick<Request, "coordinator">): boolean =>
  !!request.coordinator && request.coordinator.state !== "ended";

/** A coordinated request reads as several lanes even with one: its own words lead, its lanes are rows. */
export const oneAgent = (request: Pick<Request, "coordinator" | "lanes">): boolean => request.lanes.length === 1 && !request.coordinator;

// MARK: - Activity

export type CoordinatorActivity = { coordinator: string; at: number; used?: { lanes: number; messages: number } } & (
  | { kind: "message"; text: string }
  | { kind: "lane"; lane: string; name: string | null; agent: AgentKind; instruction: string }
  | { kind: "laneStarted"; lane: string; branch?: string; agent: AgentKind | null }
  | { kind: "laneFailed"; lane: string; message: string }
  | { kind: "sent"; lane: string; text: string; delivery: Delivery; deliver?: string }
  | { kind: "tool"; tool: CoordinatorTool; lane?: string; ok: boolean; note?: string; seconds?: number }
  | { kind: "limit"; limit: BudgetLimit; allowed: number }
  | { kind: "end"; succeeded: boolean; reason: CoordinatorEndReason | null; limit?: BudgetLimit; summary?: string; model: string | null;
      usage?: CoordinatorEnd["usage"] }
);

const LIMIT_WORDS = new Set<string>(["lanes", "messages", "time"]);
const isAgent = (value: unknown): value is AgentKind => typeof value === "string" && (COORDINATOR_AGENTS as readonly string[]).includes(value);

function usedOf(value: unknown): { lanes: number; messages: number } | undefined {
  const raw = object(value);
  const lanes = whole(raw?.lanes);
  const messages = whole(raw?.messages);
  return lanes !== null && messages !== null ? { lanes, messages } : undefined;
}

function usageOf(value: unknown): CoordinatorEnd["usage"] | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const usage: NonNullable<CoordinatorEnd["usage"]> = {};
  const input = whole(raw.inputTokens);
  const output = whole(raw.outputTokens);
  if (input !== null) usage.inputTokens = input;
  if (output !== null) usage.outputTokens = output;
  if (typeof raw.costUSD === "number" && Number.isFinite(raw.costUSD) && raw.costUSD >= 0) usage.costUSD = raw.costUSD;
  return Object.keys(usage).length ? usage : undefined;
}

/** One `coordinator.activity`, checked: null when it isn't one the protocol describes. */
export function parseActivity(params: Record<string, unknown>, now: number): CoordinatorActivity | null {
  const coordinator = idOf(params.coordinator);
  if (!coordinator) return null;
  const used = usedOf(params.used);
  const base = { coordinator, at: at(params.at, now), ...(used ? { used } : {}) };
  const lane = idOf(params.lane);
  switch (params.kind) {
    case "message": {
      const words = agentWords(params.text);
      return words.trim() ? { ...base, kind: "message", text: words } : null;
    }
    case "lane": {
      if (!lane || !isAgent(params.agent)) return null;
      const name = text(params.name, NAME_CHARS).replace(/\p{Cc}/gu, " ").trim();
      return { ...base, kind: "lane", lane, name: name || null, agent: params.agent, instruction: text(params.instruction, LANE_INSTRUCTION_CHARS) };
    }
    case "laneStarted":
      return lane ? { ...base, kind: "laneStarted", lane, ...copyBranch(params.branch), agent: isAgent(params.agent) ? params.agent : null } : null;
    case "laneFailed":
      return lane ? { ...base, kind: "laneFailed", lane, message: text(params.message, 600) } : null;
    case "sent": {
      const delivery = params.delivery;
      const words = text(params.text, 4_000);
      if (!lane || !words.trim() || (delivery !== "steered" && delivery !== "followUp" && delivery !== "queued")) return null;
      const deliver = delivery === "queued" ? text(params.deliver, 20_000) : "";
      if (delivery === "queued" && !deliver.trim()) return null;
      return { ...base, kind: "sent", lane, text: words, delivery, ...(deliver ? { deliver } : {}) };
    }
    case "tool": {
      if (typeof params.tool !== "string" || !TOOLS.has(params.tool) || typeof params.ok !== "boolean") return null;
      const note = text(params.note, NOTE_CHARS).trim();
      const seconds = whole(params.seconds);
      return { ...base, kind: "tool", tool: params.tool as CoordinatorTool, ok: params.ok, ...(lane ? { lane } : {}),
        ...(note ? { note } : {}), ...(seconds !== null ? { seconds } : {}) };
    }
    case "limit": {
      const allowed = whole(params.allowed);
      return typeof params.limit === "string" && LIMIT_WORDS.has(params.limit) && allowed !== null
        ? { ...base, kind: "limit", limit: params.limit as BudgetLimit, allowed } : null;
    }
    case "end": {
      const reason = typeof params.reason === "string" && END_REASONS.has(params.reason) ? (params.reason as CoordinatorEndReason) : null;
      const limit = typeof params.limit === "string" && LIMIT_WORDS.has(params.limit) ? (params.limit as BudgetLimit) : undefined;
      const summary = agentWords(params.summary).trim();
      const usage = usageOf(params.usage);
      return { ...base, kind: "end", succeeded: params.succeeded === true, reason, model: modelOf(params.model),
        ...(limit ? { limit } : {}), ...(summary ? { summary } : {}), ...(usage ? { usage } : {}) };
    }
    default:
      return null;
  }
}

/** A lane's name: the coordinator's, else its agent's voice, numbered when another lane already has it. */
export function coordinatedName(name: string | null, agent: AgentKind, lanes: readonly Pick<Lane, "name">[]): string {
  const wanted = name || agentVoice(agent);
  const taken = new Set(lanes.map((lane) => lane.name));
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n += 1) if (!taken.has(`${wanted} ${n}`)) return `${wanted} ${n}`;
}

/** A lane the coordinator is starting: an ordinary started lane of the request, its first words from the coordinator,
 *  its copy being made. */
export function coordinatedLane(request: Pick<Request, "projectId" | "projectName" | "lanes">, activity: Extract<CoordinatorActivity, { kind: "lane" }>, now: number): Lane {
  const name = coordinatedName(activity.name, activity.agent, request.lanes);
  const base = newThread(activity.lane, request.projectId, request.projectName, activity.instruction, now, activity.agent);
  const thread: Thread = {
    ...base,
    items: base.items.map((item) => (item.kind === "you" ? { ...item, from: "coordinator" as const, at: activity.at } : item)),
    creating: { since: now, setup: false, coordinated: true },
  };
  return {
    ...(activity.agent !== DEFAULT_AGENT ? { agent: activity.agent } : {}),
    id: activity.lane, threadId: activity.lane, name, responsibility: "implement", writes: true, brief: activity.instruction,
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread,
  };
}

/** Adds a row; its id counts on from the last row's, so it never repeats one, even after old rows are let go. */
type Row = CoordinatorEntry extends infer E ? (E extends unknown ? Omit<E, "id"> : never) : never;
function entry(coordinator: Coordinator, row: Row): CoordinatorEntry[] {
  const last = Number(coordinator.entries.at(-1)?.id.split(":").pop());
  const id = `${coordinator.id}:${Number.isSafeInteger(last) ? last + 1 : coordinator.entries.length}`;
  const entries = [...coordinator.entries, { ...row, id } as CoordinatorEntry];
  // The plan (its first words) always stays; the oldest rows after it go first.
  if (entries.length <= ENTRY_LIMIT) return entries;
  const firstMessage = entries.findIndex((item) => item.kind === "message");
  const keep = firstMessage >= 0 ? [entries[firstMessage]!] : [];
  return [...keep, ...entries.filter((_, index) => index !== firstMessage).slice(-(ENTRY_LIMIT - keep.length))];
}

function withLane(request: Request, threadId: string, change: (lane: Lane) => Lane): Request {
  const index = request.lanes.findIndex((lane) => lane.threadId === threadId);
  if (index < 0) return request;
  const lanes = request.lanes.slice();
  lanes[index] = change(request.lanes[index]!);
  return { ...request, lanes };
}

const laneName = (request: Request, threadId: string | undefined) =>
  threadId ? request.lanes.find((lane) => lane.threadId === threadId)?.name ?? null : null;

/** Folds one checked activity into its request (the request whose coordinator it is; any other is left as it was). */
export function foldActivity(request: Request, activity: CoordinatorActivity, now: number): Request {
  const coordinator = request.coordinator;
  if (!coordinator || coordinator.id !== activity.coordinator) return request;
  // A coordinator's words before its start answered mean it runs.
  let c: Coordinator = coordinator.state === "starting" && activity.kind !== "end" ? { ...coordinator, state: "running" } : coordinator;
  if (activity.used) c = { ...c, used: activity.used };
  let next: Request = request;
  const row = { at: activity.at };
  switch (activity.kind) {
    case "message":
      c = { ...c, entries: entry(c, { ...row, kind: "message", text: activity.text }) };
      break;
    case "lane": {
      if (request.lanes.some((lane) => lane.threadId === activity.lane) || request.lanes.length >= MOST_LANES) break;
      const lane = coordinatedLane(request, activity, now);
      next = { ...request, lanes: [...request.lanes, lane], followed: request.followed ?? lane.threadId };
      c = { ...c, entries: entry(c, { ...row, kind: "lane", lane: lane.threadId, name: lane.name, agent: activity.agent }) };
      break;
    }
    case "laneStarted":
      next = withLane(request, activity.lane, (lane) => {
        if (!lane.thread) return lane;
        const { creating: _, ...thread } = lane.thread;
        return { ...lane, thread: { ...thread, ...(activity.branch ? { branch: activity.branch } : {}) } };
      });
      break;
    case "laneFailed": {
      const name = laneName(request, activity.lane) ?? "An agent";
      next = withLane(request, activity.lane, (lane) => {
        if (!lane.thread) return lane;
        const { creating: _, ...thread } = lane.thread;
        return { ...lane, thread: notice(thread, "failed", activity.message || "The coordinator couldn’t start this agent.", now, activity.at) };
      });
      c = { ...c, entries: entry(c, { ...row, kind: "laneFailed", lane: activity.lane, name, message: activity.message }) };
      break;
    }
    case "sent": {
      let refused: "full" | "tooLong" | undefined;
      next = withLane(request, activity.lane, (lane) => {
        if (!lane.thread) return lane;
        if (activity.delivery !== "queued") return { ...lane, thread: said(lane.thread, activity.text.trim(), now, undefined, "coordinator") };
        const words = (activity.deliver ?? "").trim();
        const queued = words.length > QUEUED_TEXT_LIMIT ? { refused: "tooLong" as const }
          : enqueue(lane.queued, { id: `${c.id}:${activity.at}:${c.used.messages}`, text: words, at: activity.at, from: "coordinator" });
        if ("refused" in queued) {
          refused = queued.refused === "tooLong" ? "tooLong" : "full";
          return { ...lane, thread: notice(lane.thread, "info", refused === "full"
            ? "The coordinator’s message couldn’t wait in this agent’s queue: five already wait. Send or remove one."
            : "The coordinator’s message was too long to wait in this agent’s queue.", now, activity.at) };
        }
        return { ...lane, queued: queued.queue };
      });
      if (next === request) break;
      c = { ...c, entries: entry(c, { ...row, kind: "sent", lane: activity.lane, delivery: activity.delivery, ...(refused ? { queued: refused } : {}) }) };
      break;
    }
    case "tool": {
      const { kind: _k, coordinator: _c, at: _a, used: _u, ...tool } = activity;
      c = { ...c, entries: entry(c, { ...row, kind: "tool", ...tool }) };
      break;
    }
    case "limit":
      c = { ...c, entries: entry(c, { ...row, kind: "limit", limit: activity.limit, allowed: activity.allowed }) };
      break;
    case "end": {
      const { stopping, ...rest } = c;
      const limit = activity.limit ?? (activity.reason === "limit" ? lastLimit(c)?.limit : undefined);
      c = {
        ...rest, state: "ended", endedAt: activity.at, model: activity.model ?? c.model,
        end: { reason: activity.reason, succeeded: activity.succeeded, ...(limit ? { limit } : {}),
          ...(activity.summary ? { summary: activity.summary } : {}), ...(activity.usage ? { usage: activity.usage } : {}),
          ...(activity.reason === "stopped" && stopping === "stop" ? { lanesStopped: true } : {}) },
      };
      break;
    }
  }
  return { ...next, coordinator: c, updatedAt: Math.max(request.updatedAt, now) };
}

// MARK: - Words

export interface BudgetPart { used: number; allowed: number }
export interface Budget { lanes: BudgetPart; messages: BudgetPart; minutes: BudgetPart }

/** Used against allowed, each as the engine counted it; minutes from its start to now (or to its end). */
export function budget(coordinator: Coordinator, now: number): Budget {
  const end = coordinator.state === "ended" ? coordinator.endedAt ?? now : now;
  const minutes = coordinator.state === "starting" ? 0 : Math.max(0, Math.floor((end - coordinator.startedAt) / 60_000));
  return {
    lanes: { used: coordinator.used.lanes, allowed: coordinator.limits.lanes },
    messages: { used: coordinator.used.messages, allowed: coordinator.limits.messages },
    minutes: { used: Math.min(minutes, coordinator.limits.minutes), allowed: coordinator.limits.minutes },
  };
}

/** "2 of 4 agents · 3 of 20 messages · 12 of 60 min". */
export function budgetLine(coordinator: Coordinator, now: number): string {
  const { lanes, messages, minutes } = budget(coordinator, now);
  return `${lanes.used} of ${lanes.allowed} ${lanes.allowed === 1 ? "agent" : "agents"} · ${messages.used} of ${messages.allowed} ${messages.allowed === 1 ? "message" : "messages"} · ${minutes.used} of ${minutes.allowed} min`;
}

/** The limits as New request says them: "Up to 4 lanes, 20 messages and 60 minutes." */
export function limitsLine(limits: CoordinatorLimits): string {
  return `Up to ${limits.lanes} ${limits.lanes === 1 ? "agent" : "agents"}, ${limits.messages} ${limits.messages === 1 ? "message" : "messages"} to its agents and ${limits.minutes} minutes.`;
}

const UNIT: Record<BudgetLimit, (n: number) => string> = {
  lanes: (n) => `${n} ${n === 1 ? "agent" : "agents"}`,
  messages: (n) => `${n} ${n === 1 ? "message" : "messages"}`,
  time: (n) => `${n} minutes`,
};

function lastLimit(coordinator: Coordinator, limit?: BudgetLimit) {
  return coordinator.entries.findLast((item): item is Extract<CoordinatorEntry, { kind: "limit" }> => item.kind === "limit" && (!limit || item.limit === limit));
}

function allowedFor(coordinator: Coordinator, limit: BudgetLimit): number {
  return lastLimit(coordinator, limit)?.allowed ?? (limit === "time" ? coordinator.limits.minutes : coordinator.limits[limit]);
}

/** Its state as a dot and a word, from the app's vocabulary. */
export function coordinatorState(coordinator: Coordinator): StateWord {
  if (coordinator.state === "starting") return { word: "Starting", tone: "running" };
  if (coordinator.state === "running") return coordinator.stopping ? { word: "Stopping", tone: "waiting" } : { word: "Running", tone: "running" };
  const reason = coordinator.end?.reason;
  if (reason === "limit") return { word: "Reached a limit", tone: "done" };
  if (reason === "stopped" || reason === "restarted") return { word: "Stopped", tone: "done" };
  if (coordinator.end?.succeeded) return { word: "Done", tone: "done" };
  return { word: "Failed", tone: "failed" };
}

/** How it ended, said plainly: which limit, stopped by you, failed and why, or the restart. Null while it runs. */
export function endWords(coordinator: Coordinator): string | null {
  const end = coordinator.end;
  if (coordinator.state !== "ended" || !end) return null;
  switch (end.reason) {
    case "limit": {
      const limit = end.limit;
      return limit ? `It reached its limit of ${UNIT[limit](allowedFor(coordinator, limit))} and stopped. Its agents keep working.`
        : "It reached one of its limits and stopped. Its agents keep working.";
    }
    case "stopped":
      return end.lanesStopped ? "Stopped by you, with its agents. Their changes are kept." : "Stopped by you. Its agents keep working.";
    case "restarted":
      return "Stopped when the engine restarted. Its agents are kept.";
    case "notStarted":
      return `Didn’t start. ${end.message ?? ""}`.trim();
    case "timedOut":
      return "Failed: Claude Code stopped answering in time.";
    case "notSignedIn":
      return "Failed: Claude Code isn’t signed in on this computer. Check its sign-in in Settings › AI accounts, then start again.";
    case "usageLimited":
      return "Failed: Claude Code reached its usage limit. Start again once it resets.";
    case "modelUnavailable":
      return "Failed: its model isn’t available to your Claude Code.";
    case "guardViolation":
      return "Failed: it tried a step its guard doesn’t allow, so it was stopped.";
    case "agentUnavailable":
      return "Failed: Claude Code isn’t available on this computer.";
    case "failed":
      return "Failed: Claude Code stopped with an error.";
    default:
      return end.succeeded ? "Finished. Its agents keep their work for you to review." : "Failed: Claude Code stopped with an error.";
  }
}

/** The person pressed Stop: on its way, with what it asked for its lanes. */
export function stopping(coordinator: Coordinator, lanes: "keep" | "stop"): Coordinator {
  return coordinator.state === "ended" ? coordinator : { ...coordinator, stopping: lanes };
}

/** Stop answered: it has ended (its `end` comes first; if it didn't, it ended all the same). */
export function stopAnswered(coordinator: Coordinator, lanes: "keep" | "stop", now: number): Coordinator {
  if (coordinator.state === "ended") return coordinator;
  const { stopping: _, ...rest } = coordinator;
  return { ...rest, state: "ended", endedAt: now, end: { reason: "stopped", succeeded: false, ...(lanes === "stop" ? { lanesStopped: true } : {}) } };
}

/** Stop failed: it runs on, and Stop is offered again. */
export function stopFailed(coordinator: Coordinator): Coordinator {
  if (!coordinator.stopping) return coordinator;
  const { stopping: _, ...rest } = coordinator;
  return rest;
}

/** A tool row's words, with the lane's name where it has one. */
export function entryWords(row: CoordinatorEntry, lanes: readonly Pick<Lane, "threadId" | "name">[]): string {
  const name = (lane?: string) => (lane && lanes.find((each) => each.threadId === lane)?.name) || "an agent";
  switch (row.kind) {
    case "message": return row.text;
    case "lane": return `Started ${row.name} on ${agentVoice(row.agent)}`;
    case "laneFailed": return `Couldn’t start ${row.name}${row.message ? `: ${row.message}` : ""}`;
    case "sent": {
      if (row.queued) return `Messaged ${name(row.lane)}, but the agent couldn’t keep it`;
      const how = row.delivery === "steered" ? "while it worked" : row.delivery === "followUp" ? "as a follow-up" : "queued for its next turn";
      return `Messaged ${name(row.lane)} ${how}`;
    }
    case "tool": {
      const why = row.note ? `: ${row.note}` : "";
      switch (row.tool) {
        case "read_lane": return row.ok ? `Read ${name(row.lane)}` : `Couldn’t read ${name(row.lane)}${why}`;
        case "stop_lane": return row.ok ? `Stopped ${name(row.lane)}` : `Couldn’t stop ${name(row.lane)}${why}`;
        case "message_lane": return row.ok ? `Messaged ${name(row.lane)}` : `Couldn’t message ${name(row.lane)}${why}`;
        case "start_lane": return row.ok ? `Started ${name(row.lane)}` : `Couldn’t start an agent${why}`;
        case "wait": {
          const seconds = row.seconds ?? 0;
          const span = seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${seconds} s`;
          return row.seconds === undefined ? "Waited for its agents" : `Waited ${span} for its agents`;
        }
      }
      break;
    }
    case "limit": return `Reached its limit of ${UNIT[row.limit](row.allowed)}`;
  }
  return "";
}

// MARK: - Restore

const ENTRY_KINDS = new Set(["message", "lane", "laneFailed", "sent", "tool", "limit"]);

/** A saved coordinator, checked; one that ran when the app last closed ran in the engine that closed with it, so it
 *  comes back stopped by the restart. Null when it isn't one this window wrote. */
export function parseCoordinator(value: unknown, now: number): Coordinator | undefined {
  const raw = object(value);
  const id = idOf(raw?.id);
  if (!raw || !UUID.test(id) || (raw.state !== "starting" && raw.state !== "running" && raw.state !== "ended")) return undefined;
  const entries = (Array.isArray(raw.entries) ? raw.entries : []).flatMap((item): CoordinatorEntry[] => {
    const row = object(item);
    if (!row || typeof row.id !== "string" || !ENTRY_KINDS.has(String(row.kind))) return [];
    const when = at(row.at, 0);
    switch (row.kind) {
      case "message": return typeof row.text === "string" && row.text.trim() ? [{ id: row.id, at: when, kind: "message", text: agentWords(row.text) }] : [];
      case "lane": return idOf(row.lane) && isAgent(row.agent) ? [{ id: row.id, at: when, kind: "lane", lane: idOf(row.lane), name: text(row.name, NAME_CHARS), agent: row.agent }] : [];
      case "laneFailed": return idOf(row.lane) ? [{ id: row.id, at: when, kind: "laneFailed", lane: idOf(row.lane), name: text(row.name, NAME_CHARS), message: text(row.message, 600) }] : [];
      case "sent": {
        if (!idOf(row.lane) || (row.delivery !== "steered" && row.delivery !== "followUp" && row.delivery !== "queued")) return [];
        const queued = row.queued === "full" || row.queued === "tooLong" ? { queued: row.queued as "full" | "tooLong" } : {};
        return [{ id: row.id, at: when, kind: "sent", lane: idOf(row.lane), delivery: row.delivery, ...queued }];
      }
      case "tool": {
        if (typeof row.tool !== "string" || !TOOLS.has(row.tool) || typeof row.ok !== "boolean") return [];
        const seconds = whole(row.seconds);
        return [{ id: row.id, at: when, kind: "tool", tool: row.tool as CoordinatorTool, ok: row.ok, ...(idOf(row.lane) ? { lane: idOf(row.lane) } : {}),
          ...(typeof row.note === "string" && row.note ? { note: text(row.note, NOTE_CHARS) } : {}), ...(seconds !== null ? { seconds } : {}) }];
      }
      case "limit": {
        const allowed = whole(row.allowed);
        return typeof row.limit === "string" && LIMIT_WORDS.has(row.limit) && allowed !== null ? [{ id: row.id, at: when, kind: "limit", limit: row.limit as BudgetLimit, allowed }] : [];
      }
    }
    return [];
  }).slice(-ENTRY_LIMIT);
  const endRaw = object(raw.end);
  const reason = typeof endRaw?.reason === "string" && (END_REASONS.has(endRaw.reason) || endRaw.reason === "restarted" || endRaw.reason === "notStarted")
    ? (endRaw.reason as CoordinatorEndReason) : null;
  const limit = typeof endRaw?.limit === "string" && LIMIT_WORDS.has(endRaw.limit) ? (endRaw.limit as BudgetLimit) : undefined;
  const summary = agentWords(endRaw?.summary).trim();
  const message = text(endRaw?.message, 600).trim();
  const usage = usageOf(endRaw?.usage);
  const end: CoordinatorEnd | undefined = endRaw ? {
    reason, succeeded: endRaw.succeeded === true, ...(limit ? { limit } : {}), ...(summary ? { summary } : {}), ...(message ? { message } : {}),
    ...(usage ? { usage } : {}), ...(endRaw.lanesStopped === true ? { lanesStopped: true } : {}),
  } : undefined;
  const startedAt = at(raw.startedAt, now);
  const endedAt = whole(raw.endedAt);
  const restored: Coordinator = {
    id, agents: Array.isArray(raw.agents) ? coordinatorAgents(raw.agents) : [DEFAULT_AGENT], limits: limitsOf(raw.limits, DEFAULT_LIMITS),
    model: modelOf(raw.model), state: raw.state, startedAt, used: usedOf(raw.used) ?? { lanes: 0, messages: 0 }, entries,
    ...(endedAt !== null ? { endedAt } : {}), ...(end ? { end } : {}),
  };
  return restored.state === "ended" ? (restored.end ? restored : { ...restored, end: { reason: null, succeeded: false } }) : stoppedByRestart(restored, now);
}
