// Night shift (docs/night-shift.md): one queue of drafts and goal tasks that runs in order between two times, and what
// came of it. Everything here is pure: `decide` takes the queue, what each of its requests shows now and the time, and
// answers the queue as it is next and what to do. It only ever starts, continues or stops a request of its own;
// accepting, publishing and merging stay with the person.

import { DEFAULT_AGENT, modeProblem, type AgentKind } from "./agents.ts";
import type { ModeID } from "./words.ts";

/** As src-tauri/src/night.rs has them. */
export const NIGHT_LIMITS = { items: 50, atOnce: 4, title: 200, cost: 10_000 } as const;
/** The queue hears the time every 15 seconds. This long without it means the computer slept. */
export const SLEPT_MS = 5 * 60_000;
/** A lane goes on this long after the reset its agent gave, as Resume at reset does. */
const AFTER_RESET_MS = 60_000;

export type NightPhase = "draft" | "on" | "paused" | "done";
export type NightWhy = "all" | "end" | "cost" | "requests" | "limit" | "person" | "restarted" | "slept" | "engine";
export type NightStage = "running" | "waiting" | "review" | "done" | "failed" | "stopped";
/** Why the queue stopped a request, or never started it. `gone`: its draft or task isn't there any more; `secret`: its
 *  goal's notes look like they hold a password or key, which New request refuses to send too. */
export type NightStop = "end" | "cost" | "requests" | "limit" | "person" | "gone" | "secret" | "goal" | "shared";

export interface NightItem {
  id: string;
  todo: string | null;
  goal: string | null;
  task: string | null;
  project: string;
  title: string;
  mode: ModeID;
  agent: AgentKind;
  /** The agent it ran on when the queue's other agent took it. */
  ran: AgentKind | null;
  request: string | null;
  thread: string | null;
  startedAt: number | null;
  endedAt: number | null;
  /** What its agent reported, in dollars; null when it reports none. */
  cost: number | null;
  activeMs: number | null;
  /** Where it was when the queue last looked. */
  stage: NightStage | null;
  /** It goes on at this time: its agent's limit resets then. */
  waitUntil: number | null;
  stop: NightStop | null;
}

export interface Night {
  id: string;
  phase: NightPhase;
  items: NightItem[];
  /** "now", or a time today (`HH:MM`). */
  start: string;
  end: string;
  atOnce: number;
  maxRequests: number;
  maxCost: number | null;
  /** The agent the queue may go on with when a request's own is at its limit; null: never another. */
  other: AgentKind | null;
  startAt: number | null;
  endAt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  /** When the queue last looked. */
  seenAt: number | null;
  why: NightWhy | null;
  /** Marked done in Needs you. */
  read: boolean;
}

export const newNight = (id: string): Night => ({
  id, phase: "draft", items: [], start: "now", end: "07:00", atOnce: 1, maxRequests: 10, maxCost: null, other: null,
  startAt: null, endAt: null, startedAt: null, endedAt: null, seenAt: null, why: null, read: false,
});

export type NightSource = { todo: string } | { goal: string; task: string };

export function newItem(id: string, source: NightSource, project: string, words: string, mode: ModeID, agent: AgentKind = DEFAULT_AGENT): NightItem {
  const title = words.trim().split("\n")[0]!.trim().slice(0, 120).replace(/[\ud800-\udbff]$/u, "") || "Untitled";
  return {
    id, todo: "todo" in source ? source.todo : null, goal: "goal" in source ? source.goal : null, task: "task" in source ? source.task : null,
    project, title, mode, agent, ran: null, request: null, thread: null, startedAt: null, endedAt: null, cost: null, activeMs: null, stage: null, waitUntil: null, stop: null,
  };
}

const sourceKey = (item: Pick<NightItem, "todo" | "task">) => item.todo ?? item.task;
export const holds = (night: Night | null, source: string) => !!night && night.phase !== "done" && night.items.some((item) => !item.request && !item.stop && sourceKey(item) === source);

// MARK: Reading the file

const PHASES: readonly string[] = ["draft", "on", "paused", "done"];
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** Rust's answer, checked already; anything unexpected is no night shift. */
export function parseNight(raw: unknown): Night | null {
  const night = raw as Partial<Night> | null;
  if (!night || typeof night !== "object" || !text(night.id) || !PHASES.includes(night.phase as string) || !Array.isArray(night.items)) return null;
  const items = night.items.filter((item) => !!item && !!text(item.id) && !!text(item.project) && !!text(item.title) && !!text(item.agent) && !!sourceKey(item));
  if (items.length !== night.items.length) return null;
  return {
    ...newNight(night.id!), ...night, items, start: text(night.start) ?? "now", end: text(night.end) ?? "07:00",
    atOnce: Math.min(NIGHT_LIMITS.atOnce, Math.max(1, Math.trunc(night.atOnce ?? 1))), read: night.read === true,
  } as Night;
}

/** A queue that was on when Vix Code closed: it says so and waits. Nothing starts by itself. */
export function afterRestart(night: Night): Night {
  return night.phase === "on" ? { ...night, phase: "paused", why: "restarted" } : night;
}

// MARK: Times

/** Today at `HH:MM`. */
export function todayAt(time: string, now: number): number | null {
  const [, hours, minutes] = /^(\d\d):(\d\d)$/.exec(time) ?? [];
  if (hours === undefined || minutes === undefined || +hours > 23 || +minutes > 59) return null;
  const date = new Date(now);
  date.setHours(+hours, +minutes, 0, 0);
  return date.getTime();
}

/** The next time the clock shows `HH:MM` after `from`. */
export function nextAt(time: string, from: number): number | null {
  const today = todayAt(time, from);
  if (today === null || today > from) return today;
  const date = new Date(today);
  date.setDate(date.getDate() + 1);
  return date.getTime();
}

/** When it would start and end, or why it can't start. */
export function nightTimes(night: Pick<Night, "start" | "end">, now: number): { startAt: number; endAt: number } | { problem: string } {
  const startAt = night.start === "now" ? now : todayAt(night.start, now);
  if (startAt === null) return { problem: "Choose a start time." };
  if (night.start !== "now" && startAt < now) return { problem: "That start time has passed today. Choose a later one, or start now." };
  const endAt = nextAt(night.end, startAt);
  return endAt === null ? { problem: "Choose an end time." } : { startAt, endAt };
}

export function startProblem(night: Night, now: number): string | null {
  if (!night.items.length) return "Add a draft or a goal’s task.";
  if (night.maxCost !== null && !(night.maxCost > 0 && night.maxCost <= NIGHT_LIMITS.cost)) return "Spending needs an amount above zero.";
  const times = nightTimes(night, now);
  return "problem" in times ? times.problem : null;
}

/** Why a request can't run on an agent the queue could give it: one that works without asking never takes Always Ask. */
export function pairProblem(items: readonly Pick<NightItem, "agent" | "mode">[], other: AgentKind | null): string | null {
  for (const { agent, mode } of items) {
    const problem = modeProblem(agent, mode) ?? (other && modeProblem(other, mode));
    if (problem) return problem;
  }
  return null;
}

/** On, from the draft: the times are fixed now. */
export function begin(night: Night, now: number): Night {
  const times = nightTimes(night, now);
  if ("problem" in times) return night;
  return { ...night, phase: "on", ...times, startedAt: now, seenAt: now, endedAt: null, why: null, read: false };
}

// MARK: What it does next

/** What one of its requests shows now. */
export interface NightFact {
  stage: NightStage;
  thread: string | null;
  /** It stopped on its agent's usage limit (after the engine tried the agent's other sign-ins): the reset the agent gave,
   *  or null when it gave none. Absent: it didn't. */
  limit?: number | null;
  cost: number | null;
  activeMs: number | null;
}

export type NightAction = { kind: "start"; item: string; agent: AgentKind } | { kind: "resume" | "stop"; item: string; thread: string };

export const agentOf = (item: Pick<NightItem, "ran" | "agent">) => item.ran ?? item.agent;
const overBudget = (night: Night) => night.maxCost !== null && (nightSpent(night) ?? 0) >= night.maxCost;
/** The end time and the spending limit hold: while it's on, and after a sleep while it waits for the person. */
export const onTheClock = (night: Night | null) => night?.phase === "on" || (night?.phase === "paused" && night.why === "slept" && night.endAt !== null);
/** Started, and not something the queue is finished with. */
const goesOn = (item: NightItem) => !!item.request && !item.stop && item.stage === "running" && item.waitUntil === null;
const queued = (item: NightItem) => !item.request && !item.stop;
const unfinished = (item: NightItem) => goesOn(item) || queued(item) || item.waitUntil !== null;
export const nightSpent = (night: Night): number | null => {
  const costs = night.items.flatMap((item) => item.cost ?? []);
  return costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : null;
};
const ENDED: readonly NightStage[] = ["review", "done", "failed", "stopped"];

/** Each item as its request is now. A figure an agent reported once is kept when it can't be read any more. */
export function withFacts(night: Night, facts: Readonly<Record<string, NightFact>>, now: number): Night {
  let changed = false;
  const items = night.items.map((item) => {
    const fact = item.request ? facts[item.id] : undefined;
    if (!fact) return item;
    const ended = ENDED.includes(fact.stage);
    const next: NightItem = {
      ...item, stage: fact.stage, thread: fact.thread ?? item.thread, cost: fact.cost ?? item.cost, activeMs: fact.activeMs ?? item.activeMs,
      endedAt: ended ? item.endedAt ?? now : null,
    };
    if ((Object.keys(next) as (keyof NightItem)[]).every((key) => next[key] === item[key])) return item;
    changed = true;
    return next;
  });
  return changed ? { ...night, items } : night;
}

/** Everything the queue still had under way or before it stops, for one reason. */
function finish(night: Night, why: NightWhy, stop: NightStop, now: number): { night: Night; actions: NightAction[] } {
  const actions: NightAction[] = [];
  const items = night.items.map((item) => {
    if (goesOn(item) && item.thread) actions.push({ kind: "stop", item: item.id, thread: item.thread });
    // A request that waits for its agent's reset stopped on the limit, whatever ended the queue.
    if (item.waitUntil !== null) return { ...item, waitUntil: null, stop: "limit" as const };
    if (goesOn(item)) return { ...item, stop, stage: "stopped" as const, endedAt: now };
    return queued(item) ? { ...item, stop } : item;
  });
  return { night: { ...night, items, phase: "done", why, endedAt: now }, actions };
}

/**
 * The queue's next step. In this order: it slept (it waits for the person), the end time, the spending limit, requests
 * at a usage limit, then new starts while there's room. `engineReady`: false while the engine isn't running here.
 */
export function decide(before: Night, facts: Readonly<Record<string, NightFact>>, now: number, engineReady = true): { night: Night; actions: NightAction[] } {
  if (!onTheClock(before) || before.startAt === null || before.endAt === null) return { night: before, actions: [] };
  const slept = before.phase === "paused" || (before.seenAt !== null && now - before.seenAt > SLEPT_MS);
  if (slept) {
    // What ran before the sleep goes on after it by itself, so the end time and the spending limit still stop it.
    // The queue doesn't go on.
    const woken = withFacts(before, facts, now);
    if (overBudget(woken)) return finish(woken, "cost", "cost", now);
    if (!woken.items.some(unfinished)) return { night: { ...woken, phase: "done", why: "all", endedAt: now }, actions: [] };
    const paused = { ...before, phase: "paused" as const, why: "slept" as const };
    // Past its end it's off the clock, and Continue asks for a new end time.
    return now >= before.endAt ? { night: { ...paused, endAt: null }, actions: finish(woken, "slept", "end", now).actions } : { night: paused, actions: [] };
  }
  if (!engineReady) return { night: { ...before, phase: "paused", why: "engine" }, actions: [] };
  let night: Night = { ...withFacts(before, facts, now), seenAt: now };
  const endAt = before.endAt;
  if (now >= endAt) return finish(night, "end", "end", now);
  if (overBudget(night)) return finish(night, "cost", "cost", now);
  if (now < before.startAt) return { night, actions: [] };

  const actions: NightAction[] = [];
  const items = night.items.map((item) => ({ ...item }));
  // Each agent at its limit: when it can go on, or null when that's unknown or after the end.
  const limited = new Map<AgentKind, number | null>();
  for (const item of items) {
    const fact = facts[item.id];
    if (item.stop || !fact || fact.limit === undefined) {
      if (fact && fact.limit === undefined) item.waitUntil = null;
      continue;
    }
    const at = fact.limit === null ? null : fact.limit + AFTER_RESET_MS;
    // A reset that had passed when it was read isn't one to wait for: the same answer would come again and again.
    if (at === null || at >= endAt || (item.waitUntil === null && at <= now)) {
      item.waitUntil = null;
      item.stop = "limit";
      limited.set(agentOf(item), null);
    } else {
      item.waitUntil = at;
      if (at > now && limited.get(agentOf(item)) !== null) limited.set(agentOf(item), Math.max(at, limited.get(agentOf(item)) ?? 0));
    }
  }
  // An agent whose limit ended an earlier request stays out until a reset it gave has passed: with none, for this queue.
  for (const item of items) if (item.stop === "limit" && item.request) limited.set(agentOf(item), null);

  let running = items.filter(goesOn).length;
  for (const item of items) {
    if (item.waitUntil === null || item.waitUntil > now || running >= night.atOnce || !item.thread) continue;
    actions.push({ kind: "resume", item: item.id, thread: item.thread });
    item.waitUntil = null;
    item.stage = "running";
    item.endedAt = null;
    running += 1;
  }
  let started = items.filter((item) => item.request).length;
  for (const item of items) {
    if (!queued(item)) continue;
    if (started >= night.maxRequests) { item.stop = "requests"; continue; }
    let agent = item.agent;
    if (limited.has(agent)) {
      if (night.other && night.other !== agent && !limited.has(night.other)) agent = night.other;
      else if (limited.get(agent) === null && !(night.other && limited.get(night.other))) { item.stop = "limit"; continue; }
      else continue;
    }
    if (running >= night.atOnce) continue;
    actions.push({ kind: "start", item: item.id, agent });
    running += 1;
    started += 1;
  }
  night = { ...night, items };
  if (actions.length > 0 || items.some(unfinished)) return { night, actions };
  const why: NightWhy = items.some((item) => item.stop === "requests") ? "requests" : items.some((item) => item.stop === "limit") ? "limit" : "all";
  return { night: { ...night, phase: "done", why, endedAt: now }, actions };
}

/** Stop, by the person: what runs stops where it is, and nothing else starts. */
export const stopNight = (night: Night, now: number) => finish(night, "person", "person", now);

/**
 * Continue, by the person, after a restart, sleep or an engine that stopped: requests that were running and were
 * stopped with it go on where they were, then the queue. `end`: a new end time, for one that has passed.
 */
export function continueNight(before: Night, facts: Readonly<Record<string, NightFact>>, now: number, end = before.end): { night: Night; actions: NightAction[] } | { problem: string } {
  if (before.phase !== "paused") return { night: before, actions: [] };
  const endAt = end === before.end && before.endAt !== null && before.endAt > now ? before.endAt : nextAt(end, now);
  if (endAt === null) return { problem: "Choose an end time." };
  const actions: NightAction[] = [];
  const cut = new Set(before.items.filter((item) => goesOn(item) && facts[item.id]?.stage === "stopped").map((item) => item.id));
  const night = withFacts(before, facts, now);
  const items = night.items.map((item) => {
    const thread = item.thread;
    if (!cut.has(item.id) || !thread) return item;
    actions.push({ kind: "resume", item: item.id, thread });
    return { ...item, stage: "running" as const, endedAt: null };
  });
  return { night: { ...night, items, phase: "on", why: null, end, endAt, startAt: Math.min(before.startAt ?? now, endAt), seenAt: now, read: false }, actions };
}

// MARK: The report

export type NightGroup = "working" | "done" | "waiting" | "stopped" | "left";
export type NightPress = "review" | "open" | "answer" | "continue" | "draft" | "goal";

export interface NightLine {
  item: NightItem;
  group: NightGroup;
  /** What came of it, in one line. */
  words: string;
  press: NightPress;
  label: string;
  ms: number | null;
}

const STOP_WORDS: Record<NightStop, string> = {
  end: "Stopped at the end time", cost: "Stopped at the spending limit", requests: "Not started: the number of requests was reached",
  limit: "Stopped at its agent’s usage limit", person: "Stopped by you", gone: "Not started: its draft or task isn’t there any more",
  secret: "Not started: its goal’s notes look like they hold a password or key",
  goal: "Not started: its goal has used its limit",
  shared: "Not started: its goal is shared, and a teammate could change its words while you’re away",
};
const LEFT_WORDS: Partial<Record<NightStop, string>> = {
  end: "Not started: the end time came first", cost: "Not started: the spending limit was reached", limit: "Not started: its agent was at its usage limit",
  person: "Not started: you stopped the night shift",
};

/** One line for each item as it is now, with its next press. */
export function nightLine(item: NightItem, now: number): NightLine {
  const ms = item.startedAt === null ? null : item.activeMs ?? Math.max(0, (item.endedAt ?? now) - item.startedAt);
  const line = (group: NightGroup, words: string, press: NightPress, label: string): NightLine => ({ item, group, words, press, label, ms });
  if (!item.request) {
    const words = item.stop ? LEFT_WORDS[item.stop] ?? STOP_WORDS[item.stop] : "Not started yet";
    return line("left", words, item.goal ? "goal" : "draft", item.goal ? "Open goal" : "Open drafts");
  }
  if (item.waitUntil !== null) return line("working", "Waits for its agent’s usage limit to reset", "open", "Open");
  switch (item.stage) {
    case "review": return line("done", "Finished, ready for your review", "review", "Review");
    case "done": return line("done", "Finished without changes", "open", "Open");
    case "waiting": return line("waiting", "Waits for your answer", "answer", "Answer");
    case "failed": return item.stop === "limit"
      ? line("stopped", STOP_WORDS.limit, "continue", "Continue") : line("stopped", "Failed", "open", "Open");
    case "stopped": return line("stopped", item.stop ? STOP_WORDS[item.stop] : "Stopped before it finished", "continue", "Continue");
    default: return line("working", "Working", "open", "Open");
  }
}

export const NIGHT_GROUPS: readonly { id: NightGroup; label: string }[] = [
  { id: "waiting", label: "Waiting for you" }, { id: "working", label: "Under way" }, { id: "done", label: "Done" }, { id: "stopped", label: "Stopped" }, { id: "left", label: "Not started" },
];

export function nightReport(night: Night, now: number) {
  const lines = night.items.map((item) => nightLine(item, now));
  const count = (group: NightGroup) => lines.filter((line) => line.group === group).length;
  const parts = [[count("working"), "under way"], [count("done"), "done"], [count("waiting"), "waiting for you"], [count("stopped"), "stopped"], [count("left"), "not started"]] as const;
  return {
    lines, words: parts.filter(([n]) => n > 0).map(([n, words]) => `${n} ${words}`).join(", ") || "Nothing ran",
    ms: night.startedAt === null ? null : Math.max(0, (night.endedAt ?? night.seenAt ?? now) - Math.max(night.startedAt, night.startAt ?? 0)),
    cost: nightSpent(night), reported: night.items.filter((item) => item.cost !== null).length, ran: night.items.filter((item) => item.request).length,
  };
}

/** Why the queue ended or waits, as a sentence. `at`: the time words of when it last looked. */
export function whyWords(night: Night, at: string, computer: string): string {
  switch (night.why) {
    case "end": return "It reached its end time.";
    case "cost": return "It reached your spending limit.";
    case "requests": return "It started as many requests as you allowed.";
    case "limit": return "Its agents reached their usage limits.";
    case "person": return "You stopped it.";
    case "restarted": return `Vix Code closed during the night shift. It last ran at ${at}.`;
    case "slept": return `${computer} was asleep during the night shift. It last ran at ${at}.`;
    case "engine": return `The engine stopped during the night shift, at ${at}.`;
    default: return "It got through the queue.";
  }
}
