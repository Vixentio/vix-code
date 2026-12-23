// The Usage page's figures: what local agents did, how long they worked and what they themselves reported it cost, and
// each team's Vix this month. Pure: the engine's `usage` (thread.list's lanes, engine `usageV1`) and the requests the app
// already holds in, rows and totals out. Local agents run on the person's own subscription or key and Vix Code charges
// nothing for them, so a dollar figure is only ever what an agent reported, named as such, and never a bill or a guess.

import { agentName, type AgentKind } from "./agents.ts";
import { CREDIT_NAME, formatVix, modelLabel } from "./cloud.ts";
import { laneAgent, type KeptUsage, type Lane, type Request, type ReviewCost } from "./request.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const dollars = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e7 ? value : null;
const words = (value: unknown, max = 80) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** One model call the engine measured (`thread.usage`'s invocations). */
export interface Invocation {
  model: string | null;
  step: string | null;
  startedAt: number | null;
  durationMs: number | null;
  costUSD: number | null;
  /** The tokens the agent reported for this call (engine `usageTokensV1`); absent when it reported none. */
  tokens?: TokenCounts;
}

/** Tokens as the agent reported them. Input never includes the cached ones, which are counted on their own. */
export interface TokenCounts {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

/** The counts a row reports, as a field to spread: nothing when it reports none (an older engine). */
function tokenCounts(raw: Row): { tokens?: TokenCounts } {
  const tokens = { input: count(raw.inputTokens), output: count(raw.outputTokens), cacheRead: count(raw.cacheReadTokens), cacheWrite: count(raw.cacheWriteTokens) };
  return reportedTokens(tokens) ? { tokens } : {};
}

/** What the engine says one lane used. Every figure is optional: null where the engine didn't say. */
export interface LaneUsage {
  activeMs: number | null;
  costUSD: number | null;
  turns: number | null;
  invocations: Invocation[];
  /** The lane's token totals, as the engine summed what its agent reported; absent when none was reported. */
  tokens?: TokenCounts;
  /** How full the agent's session is, both figures as the agent said them; absent when it didn't say both. */
  context?: ContextUse;
}

export interface ContextUse { used: number; window: number }

/** `context` (engine `contextUsageV1`): both figures, or nothing. */
function contextUse(raw: Row): { context?: ContextUse } {
  const context = row(raw.context);
  const used = count(context?.usedTokens);
  const window = count(context?.windowTokens);
  return used && window ? { context: { used, window } } : {};
}

/** `thread.usage`'s answer, or a `thread.list` lane's `usage`, narrowed. Null when it isn't an object. */
export function parseUsage(value: unknown): LaneUsage | null {
  const raw = row(value);
  if (!raw) return null;
  const invocations = Array.isArray(raw.invocations) ? raw.invocations.slice(0, 500).flatMap((item) => {
    const call = row(item);
    if (!call) return [];
    return [{
      model: words(call.model), step: words(call.step),
      startedAt: count(call.startedAt), durationMs: count(call.durationMs), costUSD: dollars(call.costUSD), ...tokenCounts(call),
    }];
  }) : [];
  return { activeMs: count(raw.activeMs), costUSD: dollars(raw.costUSD), turns: count(raw.turns), invocations, ...tokenCounts(raw), ...contextUse(raw) };
}

/** Whether this engine says what its agents used: it does (`reports`), it's older and doesn't (`older`), it couldn't be
 *  asked (`unavailable`), or nothing says yet (`unknown`). The engine's `usageV1` word comes with its status
 *  (src-tauri/src/features.rs); only before the engine first answered is it told from the lanes themselves. */
export type EngineUsage = "reports" | "older" | "unavailable" | "unknown";

export interface UsageRead {
  engine: EngineUsage;
  /** By thread id (lowercase). */
  lanes: Record<string, LaneUsage>;
}

/** `requests_restore`'s answer (restore.rs: the engine's lanes, live ones and orphans), read for each lane's usage.
 *  `word`: the engine's `usage` feature from its status, when it has said one. */
export function usageFromRestore(answer: unknown, word?: string | null): UsageRead {
  const raw = row(answer) ?? {};
  if (raw.engine !== true) return { engine: "unavailable", lanes: {} };
  const listed: Row[] = [];
  for (const entry of Object.values(row(raw.lanes) ?? {})) {
    const status = row(entry);
    const lane = status?.status === "live" ? row(status.lane) : null;
    if (lane) listed.push(lane);
  }
  for (const orphan of Array.isArray(raw.orphans) ? raw.orphans : []) {
    const lane = row(orphan);
    if (lane) listed.push(lane);
  }
  const lanes: Record<string, LaneUsage> = {};
  let carried = false;
  for (const lane of listed) {
    const thread = words(lane.thread, 64)?.toLowerCase();
    const usage = parseUsage(lane.usage);
    if (usage) carried = true;
    if (thread && usage) lanes[thread] = usage;
  }
  if (word === "available") return { engine: "reports", lanes };
  if (word === "engine" || word === "platform") return { engine: "older", lanes };
  return { engine: carried ? "reports" : listed.length ? "older" : "unknown", lanes };
}

/** A lane's figures to keep with its request before it's freed (`thread.usage`'s answer, or a saved lane's `usage`):
 *  only what the engine reported; null when it reported nothing. */
export function keptUsage(value: unknown): KeptUsage | null {
  const usage = parseUsage(value);
  if (!usage) return null;
  const kept = { activeMs: usage.activeMs, costUSD: usage.costUSD, turns: usage.turns };
  return kept.activeMs === null && kept.costUSD === null && kept.turns === null ? null : kept;
}

export const REVIEW_COSTS_KEPT = 50;

/** A saved lane's AI review costs, checked: only reported dollar figures with a time, the newest `REVIEW_COSTS_KEPT`. */
export function reviewCostsOf(value: unknown): ReviewCost[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const raw = row(item);
    const at = count(raw?.at);
    const costUSD = dollars(raw?.costUSD);
    return at !== null && costUSD !== null ? [{ at, costUSD, ...(raw?.what === "walkthrough" ? { what: "walkthrough" as const } : {}) }] : [];
  }).slice(-REVIEW_COSTS_KEPT);
}

/** The request with what one of its planning runs reported it cost; unchanged when the run didn't say. */
export function withPlanCost(request: Request, cost: unknown, at: number): Request {
  const costUSD = dollars(cost);
  return costUSD === null ? request : { ...request, planCosts: [...(request.planCosts ?? []), { at, costUSD }].slice(-REVIEW_COSTS_KEPT) };
}

/** `thread.usage`'s calls, newest first; null when the answer isn't one. */
export function parseCalls(answer: unknown): Invocation[] | null {
  const usage = row(answer) && Array.isArray(row(answer)!.invocations) ? parseUsage(answer) : null;
  return usage ? [...usage.invocations].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)) : null;
}

const STEPS: Record<string, string> = {
  analyze: "Planning", reviseAnalysis: "Revising the plan", execute: "Making changes", correct: "Fixing what checks found",
  refine: "Follow-up", askWhy: "Answering a question", summarise: "Summarising to make room", publish: "Publishing",
  memoryPass: "Reading it for the team’s memory",
};

/** A call's step in plain words ("Making changes"); an unknown step is shown as the engine named it. */
export function stepWords(step: string | null): string {
  return step ? STEPS[step] ?? step : "A call";
}

// The window

export type UsageWindow = "today" | "week" | "month";

export const WINDOWS: readonly { value: UsageWindow; label: string; since: string }[] = [
  { value: "today", label: "Today", since: "today" },
  { value: "week", label: "7 days", since: "in the last 7 days" },
  { value: "month", label: "30 days", since: "in the last 30 days" },
];

/** Where a window starts: midnight in this computer's own time zone, today, 6 days ago or 29 days ago (so "7 days" is
 *  today and the six before it). Calendar days, not 24-hour steps, so a daylight-saving change moves nothing. */
export function windowStart(window: UsageWindow, now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (window === "week") day.setDate(day.getDate() - 6);
  if (window === "month") day.setDate(day.getDate() - 29);
  return day.getTime();
}

// This computer

export interface LaneLine {
  threadId: string;
  name: string;
  agent: AgentKind;
  model: string | null;
  startedAt: number;
  /** Turns as the engine counted them, else the turns it recorded a checkpoint for; null when neither says. */
  turns: number | null;
  activeMs: number | null;
  files: number | null;
  costUSD: number | null;
  /** The models the engine saw this lane call, in order of first use. */
  models: string[];
  /** The lane's calls in the window, newest first, once the page read them (`thread.usage`); null until then. */
  calls: Invocation[] | null;
}

/** A cost a request's agents reported for work that isn't a lane's: planning it here, its coordinator's own run, or an AI
 *  review of one of its lanes. Counted in the request's cost, named as what it was. */
export interface ExtraCost {
  kind: "planning" | "coordinator" | "aiReview";
  agent: AgentKind;
  /** "Planning", "Coordinator", "AI review of Schema". */
  label: string;
  at: number;
  costUSD: number;
}

export interface RequestLine {
  requestId: string;
  title: string;
  projectName: string;
  startedAt: number;
  lanes: LaneLine[];
  /** Its planning's, its coordinator's and its AI reviews' reported costs in the window. */
  extras: ExtraCost[];
  /** Sums over the lanes that said (the cost with the extras too); null when none did. */
  activeMs: number | null;
  files: number | null;
  costUSD: number | null;
  /** Lanes that reported a cost, of `lanes.length`. */
  reported: number;
}

export interface UsageTotals {
  requests: number;
  agents: number;
  activeMs: number | null;
  /** Agents whose time is in `activeMs`. */
  timed: number;
  files: number;
  /** The lanes' reported cost with the extras'; null when nothing reported one. */
  costUSD: number | null;
  /** Agents that reported a cost. */
  reported: number;
  /** Of `costUSD`: what planning, coordinators and AI reviews reported; null when none did. */
  planningUSD: number | null;
  coordinatorUSD: number | null;
  reviewUSD: number | null;
}

const sum = (values: (number | null)[]) => values.some((v) => v !== null) ? values.reduce<number>((a, v) => a + (v ?? 0), 0) : null;

/** A local lane that ran here: started, and neither a cloud agent nor one moved to the cloud. */
function ranHere(lane: Lane): boolean {
  return lane.started && !!lane.thread && !lane.cloud && !lane.thread.cloud;
}

/** A call counts in the window when it started there. */
const inWindow = (call: Invocation, since: number, now: number) => call.startedAt !== null && call.startedAt >= since && call.startedAt <= now;

/** What a lane's figures are: the engine's while it lists the lane, else what was kept when it was freed. */
function usageOf(lane: Lane, usage: LaneUsage | undefined): LaneUsage | undefined {
  return usage ?? (lane.usage ? { ...lane.usage, invocations: [] } : undefined);
}

/** A request's planning, coordinator and AI review costs that fall in the window. Only what was reported; never an estimate. */
function extrasOf(request: Request, since: number, now: number): ExtraCost[] {
  const extras: ExtraCost[] = [];
  const within = (at: number) => at >= since && at <= now;
  for (const { at, costUSD } of request.planCosts ?? []) if (within(at)) extras.push({ kind: "planning", agent: "claudeCode", label: "Planning", at, costUSD });
  const coordinator = request.coordinator;
  const spent = coordinator?.end?.usage?.costUSD;
  const at = coordinator?.endedAt ?? coordinator?.startedAt;
  if (coordinator && spent !== undefined && at !== undefined && within(at)) {
    extras.push({ kind: "coordinator", agent: "claudeCode", label: "Coordinator", at, costUSD: spent });
  }
  for (const lane of request.lanes) {
    if (!ranHere(lane)) continue;
    for (const review of lane.reviewCosts ?? []) {
      if (within(review.at)) extras.push({ kind: "aiReview", agent: laneAgent(lane), label: `${review.what === "walkthrough" ? "Walkthrough" : "AI review"} of ${lane.name}`, at: review.at, costUSD: review.costUSD });
    }
  }
  return extras;
}

/** Lanes' reported costs, by thread (lowercase). */
export type CostRead = Readonly<Record<string, Pick<LaneUsage, "costUSD">>>;

/** What a request's agents reported it cost in all, its planning, its coordinator's run and AI reviews with it (null when none said),
 *  and the agents that worked here and said nothing. */
export function requestCost(request: Request, lanes: CostRead): { dollars: number | null; silent: AgentKind[] } {
  const here = request.lanes.filter(ranHere).map((lane) => ({ agent: laneAgent(lane), cost: lanes[lane.threadId.toLowerCase()]?.costUSD ?? lane.usage?.costUSD ?? null }));
  return {
    dollars: sum([...here.map((lane) => lane.cost), ...extrasOf(request, 0, Number.MAX_SAFE_INTEGER).map((extra) => extra.costUSD)]),
    silent: [...new Set(here.filter((lane) => lane.cost === null).map((lane) => lane.agent))],
  };
}

function laneLine(lane: Lane, usage: LaneUsage | undefined, read: Invocation[] | undefined, since: number, now: number): LaneLine {
  const thread = lane.thread!;
  const checkpoints = thread.items.filter((item) => item.kind === "turn").length;
  const models: string[] = [];
  for (const call of read ?? usage?.invocations ?? []) if (call.model && !models.includes(call.model)) models.push(call.model);
  if (read) {
    // With the calls in hand, time and cost belong to the days the calls ran, not the day the request started.
    const calls = read.filter((call) => inWindow(call, since, now));
    return {
      threadId: lane.threadId, name: lane.name, agent: laneAgent(lane), model: thread.task?.model ?? lane.model ?? models[0] ?? null,
      startedAt: thread.createdAt, turns: usage?.turns ?? (checkpoints || null),
      activeMs: sum(calls.map((call) => call.durationMs)), files: thread.task ? thread.task.files : null,
      costUSD: sum(calls.map((call) => call.costUSD)), models, calls,
    };
  }
  return {
    threadId: lane.threadId,
    name: lane.name,
    agent: laneAgent(lane),
    model: thread.task?.model ?? lane.model ?? models[0] ?? null,
    startedAt: thread.createdAt,
    turns: usage?.turns ?? (checkpoints || null),
    activeMs: usage?.activeMs ?? sum(usage?.invocations.map((call) => call.durationMs) ?? []),
    files: thread.task ? thread.task.files : null,
    costUSD: usage?.costUSD ?? null,
    models,
    calls: null,
  };
}

/** The local requests in the window, newest first, each with its lanes that ran here. Without a lane's calls, a request
 *  counts on the day it started with its lanes' whole figures as the engine reports them. With the calls the page read
 *  (`calls`, by thread), a lane's time and cost are its calls' in the window, and a request started earlier counts
 *  when one of its calls ran in the window. */
export function localUsage(requests: Iterable<Request>, usage: Record<string, LaneUsage>, window: UsageWindow, now: number,
  calls: Record<string, Invocation[]> = {}): RequestLine[] {
  const since = windowStart(window, now);
  const lines: RequestLine[] = [];
  for (const request of requests) {
    if (request.cloud || request.createdAt > now) continue;
    const started = request.createdAt >= since;
    const lanes = request.lanes.filter(ranHere).flatMap((lane) => {
      const read = calls[lane.threadId.toLowerCase()];
      if (!started && !read?.some((call) => inWindow(call, since, now))) return [];
      return [laneLine(lane, usageOf(lane, usage[lane.threadId.toLowerCase()]), read, since, now)];
    });
    const extras = extrasOf(request, since, now);
    if (!lanes.length && !extras.length) continue;
    lines.push({
      requestId: request.id,
      title: request.title || request.instruction,
      projectName: request.projectName,
      startedAt: request.createdAt,
      lanes,
      extras,
      activeMs: sum(lanes.map((l) => l.activeMs)),
      files: sum(lanes.map((l) => l.files)),
      costUSD: sum([...lanes.map((l) => l.costUSD), ...extras.map((e) => e.costUSD)]),
      reported: lanes.filter((l) => l.costUSD !== null).length,
    });
  }
  return lines.sort((a, b) => b.startedAt - a.startedAt);
}

export function usageTotals(lines: readonly RequestLine[]): UsageTotals {
  const lanes = lines.flatMap((line) => line.lanes);
  const extras = lines.flatMap((line) => line.extras);
  const of = (kind: ExtraCost["kind"]) => sum(extras.filter((e) => e.kind === kind).map((e) => e.costUSD));
  return {
    requests: lines.length,
    agents: lanes.length,
    activeMs: sum(lanes.map((l) => l.activeMs)),
    timed: lanes.filter((l) => l.activeMs !== null).length,
    files: lanes.reduce((a, l) => a + (l.files ?? 0), 0),
    costUSD: sum([...lanes.map((l) => l.costUSD), ...extras.map((e) => e.costUSD)]),
    reported: lanes.filter((l) => l.costUSD !== null).length,
    planningUSD: of("planning"),
    coordinatorUSD: of("coordinator"),
    reviewUSD: of("aiReview"),
  };
}

// Words

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "45 s", "12 min", "1 h 12 min": time an agent spent working, rounded to the second, then the minute. */
export function durationWords(ms: number): string {
  const seconds = Math.round(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

/** Dollars to the cent ("$1.84"); a figure that rounds to nothing but isn't nothing reads "under $0.01". */
export function dollarWords(usd: number): string {
  if (usd > 0 && usd < 0.005) return "under $0.01";
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Who reported a cost: one agent by name ("Claude Code"), else "the agents". */
export function reporterWords(lanes: readonly Pick<LaneLine, "agent" | "costUSD">[]): string {
  const kinds = [...new Set(lanes.filter((l) => l.costUSD !== null).map((l) => l.agent))];
  return kinds.length === 1 ? agentName(kinds[0]!) : "the agents";
}

/** A local agent's cost cell: the reported figure and who reported it, else the subscription it ran on. With a request's
 *  extras (its planning, its coordinator, its AI reviews), their reported cost is in the figure too. */
export function costCell(lanes: readonly Pick<LaneLine, "agent" | "costUSD">[], extras: readonly Pick<ExtraCost, "agent" | "costUSD">[] = []):
  { figure: string; by: string } | null {
  const all = [...lanes, ...extras];
  const reported = sum(all.map((l) => l.costUSD));
  return reported === null ? null : { figure: dollarWords(reported), by: `reported by ${reporterWords(all)}` };
}

export const ON_YOUR_SUBSCRIPTION = "On your subscription";
export const LOCAL_IS_FREE = "Local agents run on your own subscription or key. Vix Code charges nothing for them.";

/** "Claude Code · Sonnet 5.5 · 3 turns · 4 files": what one lane was, as far as anything says. */
export function laneWords(lane: LaneLine): string {
  const model = lane.model ? modelLabel(lane.model) : null;
  return [
    agentName(lane.agent),
    model && model !== "Auto" ? model : null,
    lane.turns !== null ? plural(lane.turns, "turn") : null,
    lane.files !== null ? plural(lane.files, "file") : null,
  ].filter(Boolean).join(" · ");
}

/** A request with several agents: "3 agents · 9 files". */
export function requestWords(line: RequestLine): string {
  if (line.lanes.length === 1) return laneWords(line.lanes[0]!);
  return [plural(line.lanes.length, "agent"), line.files !== null ? plural(line.files, "file") : null].filter(Boolean).join(" · ");
}

/** The summary line's parts: "4 requests", "6 agents", "1 h 12 min of agent time", "23 files changed". */
export function totalsWords(totals: UsageTotals): string[] {
  const time = totals.activeMs === null ? null
    : totals.timed < totals.agents ? `${durationWords(totals.activeMs)} of agent time from ${totals.timed} of ${totals.agents} agents`
    : `${durationWords(totals.activeMs)} of agent time`;
  return [plural(totals.requests, "request"), plural(totals.agents, "agent"), time, `${plural(totals.files, "file")} changed`]
    .filter((part): part is string => !!part);
}

/** "Includes $0.40 for coordinators and $0.12 for AI reviews": what of a reported figure wasn't a lane's; null when none. */
export function extraWords({ planningUSD, coordinatorUSD, reviewUSD }: Pick<UsageTotals, "planningUSD" | "coordinatorUSD" | "reviewUSD">): string | null {
  const parts = [
    planningUSD !== null ? `${dollarWords(planningUSD)} for planning` : null,
    coordinatorUSD !== null ? `${dollarWords(coordinatorUSD)} for coordinators` : null,
    reviewUSD !== null ? `${dollarWords(reviewUSD)} for AI reviews` : null,
  ].filter(Boolean);
  return parts.length ? `Includes ${parts.join(", ").replace(/, ([^,]*)$/, " and $1")}` : null;
}

/** "$1.84 reported by agents", "2 of 6 agents reported a cost" and what of it planning, coordinators and AI reviews reported, or
 *  null when none did. */
export function reportedWords(totals: UsageTotals): { figure: string; of: string; extra: string | null } | null {
  if (totals.costUSD === null) return null;
  return {
    figure: `${dollarWords(totals.costUSD)} reported by agents`,
    of: `${totals.reported} of ${plural(totals.agents, "agent")} reported a cost`,
    extra: extraWords(totals),
  };
}

/** "2:14 PM" today, "Tue 2:14 PM" this week, "Dec 3" before, in this computer's own time. */
export function startedWords(at: number, now: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (at >= windowStart("today", now)) return time;
  if (at >= windowStart("week", now)) return `${when.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
  return when.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Teams' Vix this month

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Resets on January 1": the server counts Vix by calendar month, so the next month's first day. */
export function resetWords(month: string): string | null {
  const index = MONTHS.indexOf(month);
  return index < 0 ? null : `Resets on ${MONTHS[(index + 1) % 12]} 1`;
}

export interface CloudLine {
  requestId: string;
  title: string;
  startedAt: number;
  runs: number;
  /** The Vix the runs reported, in milli-Vix; null when none has reported yet. */
  costMilli: number | null;
}

/** A team's cloud requests this month (the server's month is UTC) that the app holds, with the Vix their runs reported. */
export function teamCloudUsage(requests: Iterable<Request>, share: string, now: number): CloudLine[] {
  const today = new Date(now);
  const since = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1);
  const lines: CloudLine[] = [];
  for (const request of requests) {
    if (request.cloud?.share !== share || request.createdAt < since) continue;
    const runs = request.lanes.filter((lane) => lane.started && (lane.cloud || lane.thread?.cloud || request.cloud));
    const costs = runs.map((lane) => count(lane.thread?.cloud?.costMilli));
    lines.push({ requestId: request.id, title: request.title || request.instruction, startedAt: request.createdAt, runs: runs.length, costMilli: sum(costs) });
  }
  return lines.sort((a, b) => b.startedAt - a.startedAt);
}

/** "12.4 Vix", rounded up to one decimal; "No Vix reported yet" while a run hasn't said. */
export function cloudCostWords(costMilli: number | null): string {
  return costMilli === null ? `No ${CREDIT_NAME} reported yet` : formatVix(costMilli);
}

// The status bar: each agent's day

/** What one agent did on this computer today, as the agents themselves reported it. */
export interface AgentDay {
  agent: AgentKind;
  /** Agent time from the lanes that reported it; null when none did. */
  activeMs: number | null;
  /** The cost the lanes reported, with its planning's, coordinators' and AI reviews'; null when none did (never 0 for "didn't say"). */
  costUSD: number | null;
  /** Of `costUSD`: what planning, coordinators and AI reviews reported; null when none did. */
  planningUSD: number | null;
  coordinatorUSD: number | null;
  reviewUSD: number | null;
}

/** Each agent that ran here today with something reported (its time or a cost), the most time first. Lanes that
 *  reported nothing add nothing: the status bar never shows an agent with no figure, and never estimates one. */
export function agentsToday(requests: Iterable<Request>, usage: Record<string, LaneUsage>, now: number): AgentDay[] {
  const byAgent = new Map<AgentKind, { time: (number | null)[]; cost: (number | null)[]; extras: Record<ExtraCost["kind"], number[]> }>();
  const entry = (agent: AgentKind) => {
    const found = byAgent.get(agent) ?? { time: [], cost: [], extras: { planning: [], coordinator: [], aiReview: [] } };
    byAgent.set(agent, found);
    return found;
  };
  for (const line of localUsage(requests, usage, "today", now)) {
    for (const lane of line.lanes) {
      if (lane.activeMs === null && lane.costUSD === null) continue;
      entry(lane.agent).time.push(lane.activeMs);
      entry(lane.agent).cost.push(lane.costUSD);
    }
    for (const extra of line.extras) entry(extra.agent).extras[extra.kind].push(extra.costUSD);
  }
  return [...byAgent].map(([agent, { time, cost, extras }]) => ({
    agent, activeMs: sum(time), costUSD: sum([...cost, ...Object.values(extras).flat()]),
    planningUSD: sum(extras.planning), coordinatorUSD: sum(extras.coordinator), reviewUSD: sum(extras.aiReview),
  })).sort((a, b) => (b.activeMs ?? 0) - (a.activeMs ?? 0));
}

/** The status bar's "Used": nothing until usage was read once, then today up to `now` (never only up to the read), so a
 *  plan, a coordinator or an AI review that ends after the last read counts at once. */
export function usedToday(requests: Iterable<Request>, usage: Record<string, LaneUsage>, loadedAt: number | null, now: number): AgentDay[] {
  return loadedAt === null ? [] : agentsToday(requests, usage, Math.max(loadedAt, now));
}

export interface AgentWindow {
  agent: AgentKind;
  /** Its lanes in the window. */
  lanes: number;
  /** Summed over the lanes that said; null when none did. */
  activeMs: number | null;
  /** Lanes whose time is in `activeMs`. */
  timed: number;
  files: number | null;
  costUSD: number | null;
  /** Lanes that reported a cost. */
  reported: number;
  /** Of `costUSD`: what its planning, coordinators and AI reviews reported; null when none did. */
  planningUSD: number | null;
  coordinatorUSD: number | null;
  reviewUSD: number | null;
}

/** The Usage page's agents: each agent that ran a lane (or a plan, a coordinator or an AI review) in the window, with only what
 *  it reported, busiest first. */
export function agentsInWindow(lines: readonly RequestLine[]): AgentWindow[] {
  const byAgent = new Map<AgentKind, { lanes: LaneLine[]; extras: ExtraCost[] }>();
  const entry = (agent: AgentKind) => {
    const found = byAgent.get(agent) ?? { lanes: [], extras: [] };
    byAgent.set(agent, found);
    return found;
  };
  for (const lane of lines.flatMap((line) => line.lanes)) entry(lane.agent).lanes.push(lane);
  for (const extra of lines.flatMap((line) => line.extras)) entry(extra.agent).extras.push(extra);
  return [...byAgent].map(([agent, { lanes, extras }]) => ({
    agent,
    lanes: lanes.length,
    activeMs: sum(lanes.map((l) => l.activeMs)),
    timed: lanes.filter((l) => l.activeMs !== null).length,
    files: sum(lanes.map((l) => l.files)),
    costUSD: sum([...lanes.map((l) => l.costUSD), ...extras.map((e) => e.costUSD)]),
    reported: lanes.filter((l) => l.costUSD !== null).length,
    planningUSD: sum(extras.filter((e) => e.kind === "planning").map((e) => e.costUSD)),
    coordinatorUSD: sum(extras.filter((e) => e.kind === "coordinator").map((e) => e.costUSD)),
    reviewUSD: sum(extras.filter((e) => e.kind === "aiReview").map((e) => e.costUSD)),
  })).sort((a, b) => (b.activeMs ?? 0) - (a.activeMs ?? 0) || b.lanes - a.lanes);
}

/** "Claude Code · 41 min · $1.20 reported", "Codex · 7 min": an agent's day in the status bar. */
export function agentDayWords(day: AgentDay): string {
  return [
    agentName(day.agent),
    day.activeMs !== null ? durationWords(day.activeMs) : null,
    day.costUSD !== null ? `${dollarWords(day.costUSD)} reported` : null,
    extraWords(day)?.replace(/^Includes/, "including"),
  ].filter(Boolean).join(" · ");
}

// MARK: - The lane's token meter

/** Whether any of the counts was reported. */
export const reportedTokens = (tokens: TokenCounts | null | undefined): tokens is TokenCounts =>
  !!tokens && (tokens.input !== null || tokens.output !== null || tokens.cacheRead !== null || tokens.cacheWrite !== null);

/** "1.2k", "34k", "1.4M": a count as the meter writes it. Exact under a thousand. */
export function tokenWords(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export interface TokenMeter {
  /** The short line beside the composer ("Tokens 12k in · 3.4k out"), or the honest "Tokens not reported". */
  line: string;
  /** Every reported figure, one per line, for the meter's details. */
  details: string[];
}

const NOT_REPORTED = "not reported";
const figure = (n: number | null) => (n === null ? NOT_REPORTED : n.toLocaleString("en-US"));

/**
 * The lane's meter, from `thread.usage` (engine `usageTokensV1`): its totals and its latest call's, only as the agent
 * reported them. How full the context window is comes from the agent too (`contextMeter`), and is said to be not reported
 * rather than worked out from what the runs used.
 */
export function tokenMeter(usage: LaneUsage | null | undefined): TokenMeter {
  const context = usage?.context;
  const window = context ? `Context window: ${figure(context.used)} of ${figure(context.window)} tokens` : `Context window: ${NOT_REPORTED} by the agent`;
  if (!usage || !reportedTokens(usage.tokens)) return { line: `Tokens ${NOT_REPORTED}`, details: [`Tokens: ${NOT_REPORTED} by the agent`, window] };
  const { input, output, cacheRead, cacheWrite } = usage.tokens;
  const parts = [input !== null ? `${tokenWords(input)} in` : null, output !== null ? `${tokenWords(output)} out` : null,
    cacheRead !== null ? `${tokenWords(cacheRead)} cached` : null].filter(Boolean);
  const details = [
    `Input: ${figure(input)}`, `Output: ${figure(output)}`, `Read from cache: ${figure(cacheRead)}`, `Written to cache: ${figure(cacheWrite)}`,
  ];
  const latest = [...usage.invocations].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
  if (latest?.tokens) {
    details.push(`Latest run: ${figure(latest.tokens.input)} in, ${figure(latest.tokens.output)} out, ${figure(latest.tokens.cacheRead)} from cache`);
  }
  details.push(window);
  return { line: `Tokens ${parts.join(" · ")}`, details };
}

/** How full the conversation is: `plain` until it matters, `near` from 80%, `full` from 95%. */
export interface ContextMeter {
  percent: number;
  tone: "plain" | "near" | "full";
  /** "Context 62% full": the words beside the composer, which say it without the colour. */
  line: string;
  /** What to do about it; null while there's nothing to do. */
  advice: string | null;
}

const NEAR = 80;
const FULL = 95;

/** The lane's context meter, only from what its agent said (`LaneUsage.context`); null when it didn't say both figures.
 *  `summarises`: the popover offers to have the agent make room, so the advice doesn't send the person elsewhere. */
export function contextMeter(usage: LaneUsage | null | undefined, summarises = false): ContextMeter | null {
  const context = usage?.context;
  if (!context) return null;
  // Rounded down, so it never says a stage before it's reached; an agent can report a little more than its window.
  const percent = Math.min(100, Math.floor((context.used / context.window) * 100));
  const tone = percent >= FULL ? "full" : percent >= NEAR ? "near" : "plain";
  const next = summarises ? "" : " Ask for a short summary and start a new request with it.";
  return {
    percent, tone,
    line: percent < 1 ? "Context under 1% full" : `Context ${percent}% full`,
    advice: tone === "full" ? `This conversation is almost out of room, so the agent may lose track of its start.${next}`
      : tone === "near" ? `This conversation is getting long.${next}` : null,
  };
}
