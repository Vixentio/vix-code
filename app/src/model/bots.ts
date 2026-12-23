// Bots: a team's always-on automations, as the server keeps them. A routine is a trigger of kind `schedule` or
// `webhook` (the `sharing` function's `triggerList`, `routineRuns`; the Vixentio repository's
// docs/plans/2026-11-16-routines-v1-design.md); a team agent is a named member with its own key and grants
// (`teamAgents`; docs/plans/2026-11-17-f3-agent-teammates-design.md). This file reads their answers, defensively, and
// words them as the web does (the website's src/editor/routines/api.ts and src/editor/triggers/api.ts). Anything
// malformed is dropped, never guessed. The app also makes and changes a person's own daily and weekly schedule
// routines (`triggerSet`, in the form Rust checks: src-tauri/src/backend.rs `SCHEDULE_CONFIG`); webhooks, cron,
// auto-start and team agents are made and changed on the web.

import type { Tone } from "@vixentio/ui";

import { formatVix, type TeamProject } from "./cloud.ts";
import type { StateWord } from "./words.ts";

type Row = Record<string, unknown>;

export type RoutineKind = "schedule" | "webhook";
export type AutoStartTarget = "cloud" | "runners" | "playbook" | "plan";
export interface AutoStart { target: AutoStartTarget; capMilli: number | null; playbookTitle: string }

export type Preset = "dependencies" | "flaky_tests" | "custom";
/** A schedule as the server keeps it: daily or weekly at a UTC hour (weekday 0 is Sunday), or a cron line (web only). */
export type Schedule =
  | { cadence: "daily" | "weekly"; hour: number; weekday: number | null; preset: Preset | null }
  | { cadence: "cron"; cron: string; preset: Preset | null };

export type Outcome = "created" | "duplicate" | "already_open" | "rate_limited" | "refused" | "paused";

/** The routine's latest event in its project's recent list (`triggerList`'s `events`, newest first). */
export interface LastEvent { at: string | null; outcome: Outcome; code: string | null; start: string | null; startCode: string | null }

export interface Routine {
  kind: "routine";
  id: string;
  share: string;
  project: string;
  projectName: string;
  routineKind: RoutineKind;
  title: string;
  /** When it runs, in the server's terms ("Daily at 09:00 UTC", "When its webhook is called"). */
  when: string;
  enabled: boolean;
  /** Why it's off, in words: who paused it, or the reason it paused itself; null while it's on. */
  pausedWord: string | null;
  autoStart: AutoStart | null;
  /** Its owner's account id (whoever last turned it on), when the server said. */
  owner: string | null;
  ownerName: string;
  /** A schedule routine's schedule; null for a webhook or a schedule the server answered malformed. */
  schedule: Schedule | null;
  nextRunAt: string | null;
  lastFiredAt: string | null;
  last: LastEvent | null;
  today: { made: number; skipped: number };
}

export interface Reach { projectsRead: number; projectsWrite: number; memory: number; connections: number }

export interface TeamAgent {
  kind: "agent";
  id: string;
  share: string;
  name: string;
  role: string;
  ownerName: string;
  /** Its owner may still act in the team (`team_agent_owner_ok`). */
  active: boolean;
  hasKey: boolean;
  reach: Reach;
}

export type Bot = Routine | TeamAgent;

export interface PauseState {
  paused: { at: string | null; byName: string } | null;
  canPause: boolean;
  canResume: boolean;
}

export interface TeamBots {
  share: string;
  teamTitle: string;
  role: string;
  routines: Routine[];
  agents: TeamAgent[];
  /** Pause all: null when the server didn't answer it. */
  pause: PauseState | null;
  /** The person may Run now and Pause (an editor and above, as `triggerList`'s `canEdit` says). */
  canEdit: boolean;
  /** Parts the server refused or couldn't answer, in words (the rest of the team still shows). */
  problems: string[];
}

export interface RoutineRun {
  id: string;
  at: string | null;
  outcome: Outcome;
  code: string | null;
  from: "schedule" | "webhook" | "manual" | null;
  actorName: string;
  start: string | null;
  startCode: string | null;
  /** The request it made, when the reader may see it. */
  work: string | null;
  workTitle: string;
  workState: string | null;
  costMilli: number | null;
}

const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES: readonly Outcome[] = ["created", "duplicate", "already_open", "rate_limited", "refused", "paused"];
const TARGETS: readonly AutoStartTarget[] = ["cloud", "runners", "playbook", "plan"];
const PRESETS: readonly Preset[] = ["dependencies", "flaky_tests", "custom"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** At most this many of a list are read: the server's own lists are smaller. */
const MAXIMUM = 200;

function isObject(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value.slice(0, MAXIMUM) : [];
}
function uuid(value: unknown): string | null {
  return typeof value === "string" && uuidShape.test(value) ? value.toLowerCase() : null;
}
function text(value: unknown, limit: number): string {
  return typeof value === "string" ? [...value.replace(/\s+/g, " ").trim()].slice(0, limit).join("") : "";
}
function code(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z_]{1,40}$/.test(value) ? value : null;
}
function date(value: unknown): string | null {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value)) ? value : null;
}
function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function invalid(): never {
  throw { reason: "invalid_answer" };
}

// MARK: - Words (the web's)

const CODE_WORDS: Record<string, string> = {
  team_role_not_allowed: "the person isn’t an editor of the team",
  rate_limited: "limit reached",
  trigger_owner_not_allowed: "its owner left the team or isn’t an editor any more",
  trigger_auto_start_limit: "five auto-starts today already",
  trigger_start_expired: "it waited more than a day",
  cloud_unavailable: "cloud runs aren’t available",
  credit_insufficient: "not enough Vix",
  credit_monthly_limit: "the team’s monthly limit",
  member_credit_limit: "the person’s monthly limit",
  cloud_concurrency_limit: "three cloud runs are already running",
  cloud_run_grant_required: "the person can’t start cloud runs",
  agent_not_allowed: "the team’s agent policy",
  work_state_decided: "the Draft changed first",
  playbook_not_found: "the playbook was removed",
  playbook_disabled: "the playbook is turned off",
  team_rate_limited: "the team’s 200 requests a day from triggers and routines",
  budget_reached: "its budget for this month is used up",
  budget_limit: "its cap doesn’t fit what’s left of the budget",
  team_agents_paused: "the team’s agents are paused",
  schedule_ended: "its schedule has no more dates",
};

/** A server code in words; an unknown one reads as its own words, never as something else. */
export function codeWord(value: string | null): string {
  return value ? CODE_WORDS[value] ?? value.replace(/_/g, " ") : "";
}

function hourWord(hour: number, minute = 0): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} UTC`;
}

/** A cron line in words where it's a common shape; otherwise the line itself (always UTC). */
export function cronWord(cron: string): string {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return `Cron ${cron}`;
  const [minute = "", hour = "", dom = "", month = "", dow = ""] = fields;
  if (!/^\d{1,2}$/.test(minute)) return `Cron ${cron} (UTC)`;
  const at = (h: string) => hourWord(Number(h), Number(minute));
  if (dom === "*" && month === "*") {
    if (hour === "*") return `Every hour at :${minute.padStart(2, "0")}`;
    const step = /^\*\/(\d{1,2})$/.exec(hour);
    if (step && dow === "*") return `Every ${step[1]} hours at :${minute.padStart(2, "0")} UTC`;
    if (/^\d{1,2}$/.test(hour)) {
      if (dow === "*") return `Daily at ${at(hour)}`;
      if (dow === "1-5") return `Every weekday at ${at(hour)}`;
      if (/^[0-7]$/.test(dow)) return `Weekly on ${WEEKDAYS[Number(dow) % 7]} at ${at(hour)}`;
    }
  }
  if (dom === "1" && month === "*" && dow === "*" && /^\d{1,2}$/.test(hour)) return `Monthly on the 1st at ${at(hour)}`;
  return `Cron ${cron} (UTC)`;
}

/** When a routine runs, in words. */
export function whenWord(kind: RoutineKind, config: Row): string {
  if (kind === "webhook") return "When its webhook is called";
  if (config.cadence === "cron") return cronWord(typeof config.cron === "string" ? text(config.cron, 120) : "");
  const hour = typeof config.hour === "number" && Number.isSafeInteger(config.hour) && config.hour >= 0 && config.hour < 24 ? config.hour : 0;
  const weekday = typeof config.weekday === "number" ? WEEKDAYS[config.weekday] : undefined;
  return config.cadence === "weekly" && weekday ? `Weekly on ${weekday} at ${hourWord(hour)}` : `Daily at ${hourWord(hour)}`;
}

/** Whether a routine runs by itself: the team owner's auto-start, in the server's terms. */
export function runsByItselfWord(auto: AutoStart | null): string {
  if (!auto) return "Makes a Draft until the team’s owner lets it run by itself";
  if (auto.target === "runners") return "Runs by itself on the team’s runners";
  if (auto.target === "cloud") return `Runs by itself in the cloud, cap ${formatVix(auto.capMilli ?? 200_000)} a run`;
  if (auto.target === "playbook") return `Runs the playbook “${auto.playbookTitle || "Playbook"}”`;
  return "Starts a planning run";
}

/** What a routine's latest event became, in words. */
export function lastWord(event: LastEvent): string {
  switch (event.outcome) {
    case "created":
      if (event.start === "started") return "Made a request and started it";
      if (event.start === "pending") return "Made a request; starting";
      if (event.start === "start_failed") return `Made a request; not started: ${codeWord(event.startCode)}`;
      return "Made a Draft";
    case "duplicate": return "Same call again: no new request";
    case "already_open": return "Skipped: the last request is still open";
    case "rate_limited": return event.code === "team_rate_limited" ? "Skipped: the team’s daily limit" : "Skipped: limit";
    case "refused": return `Skipped: ${codeWord(event.code)}`;
    case "paused": return `Paused: ${codeWord(event.code)}`;
  }
}

/** What a run of the history became, in words. */
export function runWord(run: RoutineRun): StateWord {
  switch (run.outcome) {
    case "created": {
      switch (run.workState) {
        case "failed": return { word: "Run failed", tone: "failed" };
        case "accepted": return { word: "Accepted", tone: "done" };
        case "delivered": return { word: "Published", tone: "done" };
        case "cancelled": case "closed": return { word: "Closed", tone: "done" };
        case "needs_review": case "changes_requested": return { word: "In review", tone: "review" };
        case "in_progress": case "needs_input": return { word: "Running", tone: "running" };
      }
      if (run.start === "start_failed") return { word: `Not started: ${codeWord(run.startCode)}`, tone: "failed" };
      if (run.start === "pending") return { word: "Starting", tone: "waiting" };
      if (run.start === "started") return { word: "Started", tone: "running" };
      return { word: run.work ? "Waiting for a teammate to start it" : "Made a request", tone: "draft" };
    }
    case "duplicate": return { word: "Same call again: no new request", tone: "done" };
    case "already_open": return { word: "Skipped: the last request is still open", tone: "done" };
    case "rate_limited": return { word: run.code === "team_rate_limited" ? "Skipped: the team’s daily limit" : "Skipped: limit", tone: "done" };
    case "refused": return { word: `Skipped: ${codeWord(run.code)}`, tone: "done" };
    case "paused": return { word: `Paused: ${codeWord(run.code)}`, tone: "done" };
  }
}

/** How a run fired. */
export function fromWord(run: RoutineRun): string {
  if (run.from === "manual") return run.actorName ? `Run now by ${run.actorName}` : "Run now";
  if (run.from === "webhook") return "Webhook";
  return "Schedule";
}

/** A run's cost in Vix (rounded up to one decimal, as everywhere), or nothing when none was charged. */
export function costWord(costMilli: number | null): string | null {
  if (costMilli === null || costMilli === 0) return null;
  return `${(Math.ceil(costMilli / 100) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 })} Vix`;
}

/** What an agent may reach, in counts (never a key or a secret). */
export function reachWord(reach: Reach): string {
  const parts: string[] = [];
  const projects = (n: number) => `${n} ${n === 1 ? "project" : "projects"}`;
  if (reach.projectsWrite) parts.push(`writes ${projects(reach.projectsWrite)}`);
  if (reach.projectsRead) parts.push(`reads ${projects(reach.projectsRead)}`);
  if (reach.memory) parts.push(`${reach.memory} project ${reach.memory === 1 ? "memory" : "memories"}`);
  if (reach.connections) parts.push(`${reach.connections} ${reach.connections === 1 ? "connection" : "connections"}`);
  if (!parts.length) return "No access yet";
  const sentence = parts.join(", ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/**
 * A bot's state as a dot and a word: on, paused, or why it can't act. The team's Pause all holds its routines' fires
 * and its agents too, so every bot of a paused team reads Paused.
 */
export function botState(bot: Bot, pause: PauseState | null): StateWord {
  if (pause?.paused || (bot.kind === "routine" && !bot.enabled)) return { word: "Paused", tone: "done" };
  if (bot.kind === "routine") return { word: "On", tone: "review" };
  if (!bot.active) return { word: "Can’t act", tone: "failed" };
  if (!bot.hasKey) return { word: "No key", tone: "waiting" };
  return { word: "On", tone: "review" };
}

/** Whether a bot is on: in a team that isn't paused, a routine that isn't paused or a team agent with a key whose owner may act. */
export function isOn(bot: Bot, pause: PauseState | null): boolean {
  return botState(bot, pause).word === "On";
}

/** The sidebar's number: the bots that are on, across the person's teams (Needs you keeps its own count). */
export function botsOn(teams: TeamBots[]): number {
  return teams.reduce((sum, team) => sum + team.routines.filter((r) => isOn(r, team.pause)).length
    + team.agents.filter((a) => isOn(a, team.pause)).length, 0);
}

/**
 * "Today 09:00", "Tomorrow 09:00", "Mon 09:00" within a week, else "Dec 24", in the person's own time zone: a schedule
 * is written in UTC, and its next run says when that is for the person reading.
 */
export function dayWord(iso: string, now: number, locale?: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(new Date(now))) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (Math.abs(days) < 7) return `${at.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// MARK: - Answers

function autoStart(value: unknown): AutoStart | null {
  if (!isObject(value)) return null;
  const target = TARGETS.find((t) => t === value.target);
  if (!target) return null;
  return { target, capMilli: typeof value.capMilli === "number" && Number.isSafeInteger(value.capMilli) ? value.capMilli : null,
    playbookTitle: text(value.playbookTitle, 120) };
}

function pausedWord(row: Row): string | null {
  if (row.enabled === true) return null;
  const reason = code(row.pausedReason);
  if (reason === "trigger_owner_not_allowed") return "Paused: its owner can’t own work here any more";
  if (reason) return `Paused: ${codeWord(reason)}`;
  const by = text(row.pausedByName, 100);
  return by ? `Paused by ${by}` : "Paused";
}

function whole(value: unknown, low: number, high: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= low && value <= high ? value : null;
}

/** A schedule's own config (`private.trigger_config_clean`'s shapes); null when it isn't one of them. */
export function scheduleOf(config: Row): Schedule | null {
  const preset = PRESETS.find((p) => p === config.preset) ?? null;
  if (config.cadence === "cron") {
    const cron = typeof config.cron === "string" ? config.cron.trim() : "";
    return cron && cron.length <= 100 ? { cadence: "cron", cron, preset } : null;
  }
  const hour = whole(config.hour, 0, 23);
  if (hour === null) return null;
  if (config.cadence === "daily") return { cadence: "daily", hour, weekday: null, preset };
  const weekday = whole(config.weekday, 0, 6);
  return config.cadence === "weekly" && weekday !== null ? { cadence: "weekly", hour, weekday, preset } : null;
}

/** One routine of `trigger_json`, in its team project; other trigger kinds (issues, checks, reviews) aren't bots. */
export function parseRoutine(row: unknown, link: TeamProject, events: Map<string, LastEvent>): Routine | null {
  if (!isObject(row) || !isObject(row.config) || typeof row.enabled !== "boolean") return null;
  const id = uuid(row.id);
  const routineKind = row.kind === "schedule" || row.kind === "webhook" ? row.kind : null;
  if (!id || !routineKind) return null;
  const today = isObject(row.today) ? row.today : {};
  return {
    kind: "routine", id, share: link.share, project: link.project, projectName: link.name, routineKind,
    title: text(row.config.title, 200) || (routineKind === "schedule" ? "Scheduled work" : "Webhook routine"),
    when: whenWord(routineKind, row.config), enabled: row.enabled, pausedWord: pausedWord(row), autoStart: autoStart(row.autoStart),
    owner: uuid(row.owner), ownerName: text(row.ownerName, 100), schedule: routineKind === "schedule" ? scheduleOf(row.config) : null,
    nextRunAt: row.enabled ? date(row.nextRunAt) : null, lastFiredAt: date(row.lastFiredAt),
    last: events.get(id) ?? null, today: { made: count(today.made), skipped: count(today.skipped) },
  };
}

/** A project's routines from `triggerList` (`{triggers, events, canEdit}`). */
export function parseRoutines(answer: unknown, link: TeamProject): { routines: Routine[]; canEdit: boolean } {
  if (!isObject(answer) || !Array.isArray(answer.triggers)) invalid();
  const last = new Map<string, LastEvent>();
  for (const event of rows(answer.events)) {
    if (!isObject(event)) continue;
    const trigger = uuid(event.trigger), outcome = OUTCOMES.find((o) => o === event.outcome);
    // Newest first: the first one seen for a routine is its latest.
    if (!trigger || !outcome || last.has(trigger)) continue;
    last.set(trigger, { at: date(event.at), outcome, code: code(event.code), start: code(event.start), startCode: code(event.startCode) });
  }
  return {
    routines: rows(answer.triggers).map((row) => parseRoutine(row, link, last)).filter((r): r is Routine => r !== null),
    canEdit: answer.canEdit === true,
  };
}

function reachOf(grants: unknown): Reach {
  const reach: Reach = { projectsRead: 0, projectsWrite: 0, memory: 0, connections: 0 };
  for (const grant of rows(grants)) {
    if (!isObject(grant) || (grant.access !== "read" && grant.access !== "write")) continue;
    if (grant.kind === "project") grant.access === "write" ? reach.projectsWrite++ : reach.projectsRead++;
    else if (grant.kind === "memory") reach.memory++;
    else if (grant.kind === "connection") reach.connections++;
  }
  return reach;
}

/** A team's agents from `teamAgents` (`{agents}`): name, role, owner and what they reach; never a key. */
export function parseTeamAgents(answer: unknown, share: string): TeamAgent[] {
  if (!isObject(answer) || !Array.isArray(answer.agents)) invalid();
  return rows(answer.agents).flatMap((row) => {
    if (!isObject(row)) return [];
    const id = uuid(row.id), name = text(row.name, 60);
    if (!id || !name || (row.share !== undefined && uuid(row.share) !== share)) return [];
    return [{
      kind: "agent" as const, id, share, name, role: text(row.role, 280), ownerName: text(row.ownerName, 100),
      active: row.active !== false, hasKey: row.hasKey === true, reach: reachOf(row.grants),
    }];
  });
}

/** Pause all's state from `budgetsRead`, `teamAgentsPause` or `teamAgentsResume` (Rust keeps only this part). */
export function parsePause(answer: unknown): PauseState {
  const budgets = isObject(answer) && isObject(answer.budgets) ? answer.budgets : invalid();
  const paused = isObject(budgets.paused) ? { at: date(budgets.paused.at), byName: text(budgets.paused.byName, 100) } : null;
  return { paused, canPause: budgets.canPause === true, canResume: budgets.canResume === true };
}

/** One row of `routineRuns`. */
export function parseRoutineRun(row: unknown): RoutineRun | null {
  if (!isObject(row)) return null;
  const id = uuid(row.id), outcome = OUTCOMES.find((o) => o === row.outcome);
  if (!id || !outcome) return null;
  const from = row.from === "schedule" || row.from === "webhook" || row.from === "manual" ? row.from : null;
  return {
    id, at: date(row.at), outcome, code: code(row.code), from, actorName: text(row.actorName, 100),
    start: code(row.start), startCode: code(row.startCode), work: uuid(row.work), workTitle: text(row.workTitle, 200),
    workState: code(row.workState),
    costMilli: typeof row.costMilli === "number" && Number.isSafeInteger(row.costMilli) && row.costMilli >= 0 ? row.costMilli : null,
  };
}

/** `routineRuns`' answer: the routine's runs, newest first. */
export function parseRoutineRuns(answer: unknown): RoutineRun[] {
  if (!isObject(answer) || !Array.isArray(answer.runs)) invalid();
  return rows(answer.runs).map(parseRoutineRun).filter((r): r is RoutineRun => r !== null);
}

/** What Run now did, in words, and the request it made when there is one. */
export function runNowWord(answer: unknown): { word: string; tone: Tone; work: string | null } {
  if (!isObject(answer)) invalid();
  const outcome = [...OUTCOMES, "ignored" as const].find((o) => o === answer.outcome) ?? invalid();
  const work = uuid(answer.work);
  if (outcome === "created") {
    const start = code(answer.start);
    if (start === "started") return { word: "Made a request and started it.", tone: "running", work };
    if (start === "start_failed") return { word: `Made a request, but it didn’t start: ${codeWord(code(answer.startCode))}.`, tone: "failed", work };
    if (start === "pending") return { word: "Made a request; it’s starting.", tone: "waiting", work };
    return { word: "Made a Draft for a teammate to start.", tone: "draft", work };
  }
  if (outcome === "already_open") return { word: "Its last request is still open, so no new one was made.", tone: "done", work };
  if (outcome === "duplicate" || outcome === "ignored") return { word: "That was already done. No new request.", tone: "done", work };
  if (outcome === "rate_limited") return { word: "Skipped: the team reached its limit for today.", tone: "done", work };
  return { word: `Skipped: ${codeWord(code(answer.code)) || "the server refused it"}.`, tone: "done", work };
}

/** Teams from the person's team projects, in the order they arrive, each with its projects. */
export function teamsOf(links: TeamProject[]): { share: string; teamTitle: string; role: string; projects: TeamProject[] }[] {
  const teams = new Map<string, { share: string; teamTitle: string; role: string; projects: TeamProject[] }>();
  for (const link of links) {
    const team = teams.get(link.share) ?? { share: link.share, teamTitle: link.teamTitle, role: link.role, projects: [] };
    team.projects.push(link);
    teams.set(link.share, team);
  }
  return [...teams.values()];
}

/** The bots' refusals, in plain words; anything else reads through the cloud's words (cloudWords.ts). */
export function botRefusal(error: unknown): string | null {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  switch (reason) {
    case "routine_paused": return "This routine is paused. Resume it on the web first.";
    case "routine_not_found": return "This routine is gone. Refresh to see the team’s bots.";
    case "team_agents_owner_only": return "Only the team’s owner resumes the team’s agents.";
    case "team_role_not_allowed": return "Only the team’s editors and owner do that.";
    case "not_in_team": return "You’re no longer in this team. Refresh to see your teams.";
    case "invalid_trigger": return "Vixentio didn’t take that request. Refresh and try again.";
    case "trigger_not_found": return "This routine is gone. Refresh to see the team’s bots.";
    case "trigger_owner_only": return "Only its owner or the team’s owner changes it.";
    case "trigger_auto_start_owner_only": return "Only the team’s owner changes whether it runs by itself. Change it on the web.";
    case "too_many_triggers": return "This project already has 10 schedule routines. Delete one first.";
    case "project_not_found": return "That project isn’t in the team any more. Refresh and choose another.";
    case "secret_in_text": return "The title or brief looks like it holds a secret. Take it out, then save again.";
    case "runs_by_itself": return "It runs by itself now, so it’s changed on the web.";
    case "schedule_is_cron": return "This schedule was written as cron on the web. Change it there.";
    default: return null;
  }
}
