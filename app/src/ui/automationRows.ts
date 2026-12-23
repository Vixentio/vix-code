// The Automations page's rows (AutomationsPage.tsx): this computer's bots that run on a schedule and the team's
// routines, then their runs with four counters. Everything comes from what the window holds (the engine's bot list and
// the runs it saw, a bot's conversation once read, the routines' lists and the runs read for them); a cell the records
// don't fill stays empty.

import type { Tone } from "@vixentio/ui";

import { botState, costWord, fromWord, lastWord, runWord, type LastEvent, type RoutineRun, type TeamBots } from "../model/bots.ts";
import {
  botStateWord, cadenceWord, outcomeWord, recentRuns, sourceName, type BotMessage, type BotRun, type LocalBot,
} from "../model/localBots.ts";
import type { StateWord } from "../model/words.ts";

export type AutomationsTab = "automations" | "runs";
export const AUTOMATIONS_TABS: readonly { value: AutomationsTab; label: string }[] = [
  { value: "automations", label: "Automations" },
  { value: "runs", label: "Runs" },
];

/** Where an automation runs: this computer's bots, or a team's routines (the server's). */
export type Where = "all" | "here" | "team";
export const WHERE: readonly { value: Where; label: string }[] = [
  { value: "all", label: "Everywhere" },
  { value: "here", label: "This computer" },
  { value: "team", label: "Teams" },
];

export type RunResult = "success" | "failure" | "other";
export const RESULTS: readonly { value: "all" | RunResult; label: string }[] = [
  { value: "all", label: "Any result" },
  { value: "success", label: "Successful" },
  { value: "failure", label: "Failed" },
  { value: "other", label: "Skipped or stopped" },
];

export type AutomationOpen = { kind: "bot"; id: string } | { kind: "routine"; id: string };
/** A face to draw: a bot here by its own choice, or a team's routine by its id (as the palette and Bots draw them). */
export type AutomationFace = { bot: LocalBot["face"] } | { seed: string };

export interface AutomationRow {
  key: string;
  name: string;
  face: AutomationFace;
  /** What it does, in a line: a bot's purpose (its owner's words) or what it reads; a routine's start. */
  does: string;
  /** When it runs. */
  when: string;
  last: { word: string; tone: Tone; at: number } | null;
  project: string | null;
  /** The team, for a routine; null for a bot on this computer. */
  where: string | null;
  state: StateWord;
  open: AutomationOpen;
}

export interface RunRow {
  key: string;
  at: number;
  /** How it fired, where the record says ("Schedule", "Run now by Mira"). */
  how: string | null;
  automation: string;
  face: AutomationFace;
  result: StateWord;
  outcome: RunResult;
  project: string | null;
  where: string | null;
  /** What it cost, where it was charged in Vix; runs here use the person's own agent and report none. */
  cost: string | null;
  open: AutomationOpen;
}

const parsed = (iso: string | null) => (iso ? Date.parse(iso) || null : null);

function lastTone(event: LastEvent): Tone {
  if (event.outcome === "created") return event.start === "start_failed" ? "failed" : "review";
  return event.outcome === "paused" ? "waiting" : "done";
}

function doesOf(bot: LocalBot): string {
  if (bot.purpose.trim()) return bot.purpose.trim();
  return bot.sources.length ? `Reads ${bot.sources.map(sourceName).join(", ")}` : "";
}

/** Bots on a schedule here, then each team's routines, in the order each list keeps. A bot that runs only when asked
 *  isn't an automation; it stays on its own page. A team's agents aren't either (they act when asked). */
export function automationRows(bots: readonly LocalBot[], teams: readonly TeamBots[], now: number): AutomationRow[] {
  const here: AutomationRow[] = bots.filter((bot) => bot.schedule.cadence !== "manual").map((bot) => {
    const state = botStateWord(bot, now);
    return {
      key: `bot:${bot.id}`, name: bot.name, face: { bot: bot.face }, does: doesOf(bot), when: cadenceWord(bot.schedule),
      last: bot.lastRunAt !== null && bot.lastOutcome ? { ...outcomeWord(bot.lastOutcome), at: bot.lastRunAt } : null,
      project: bot.project?.name ?? null, where: null, state: { word: state.word, tone: state.tone }, open: { kind: "bot", id: bot.id },
    };
  });
  const team: AutomationRow[] = teams.flatMap((t) => t.routines.map((routine) => {
    const at = routine.last ? parsed(routine.last.at) : null;
    return {
      key: `routine:${routine.id}`, name: routine.title, face: { seed: routine.id },
      does: routine.autoStart ? "Starts its request by itself" : "Makes a request for the team",
      when: routine.when, last: routine.last && at !== null ? { word: lastWord(routine.last), tone: lastTone(routine.last), at } : null,
      project: routine.projectName || null, where: t.teamTitle || null, state: botState(routine, t.pause), open: { kind: "routine", id: routine.id },
    };
  }));
  return [...here, ...team];
}

const matches = (query: string, fields: (string | null)[]) => {
  const words = query.trim().toLowerCase();
  return !words || fields.some((field) => field?.toLowerCase().includes(words));
};
const inPlace = (where: Where, team: string | null) => where === "all" || (where === "here") === (team === null);

export function filterAutomations(rows: readonly AutomationRow[], { query, where }: { query: string; where: Where }): AutomationRow[] {
  return rows.filter((row) => inPlace(where, row.where) && matches(query, [row.name, row.does, row.project, row.where]));
}

function localOutcome(run: BotRun): RunResult {
  if (run.outcome === "message" || run.outcome === "quiet") return "success";
  return run.outcome === "failed" || run.outcome === "timedOut" ? "failure" : "other";
}

function routineOutcome(run: RoutineRun, word: StateWord): RunResult {
  if (word.tone === "failed") return "failure";
  return run.outcome === "created" ? "success" : "other";
}

/** What the window holds of this computer's bots' runs: the conversations read so far and the runs it saw end. */
export interface LocalRunsRead { messages: Record<string, readonly BotMessage[]>; observed: Record<string, readonly BotRun[]> }

/** At most this many runs of one bot are listed (the engine keeps its last; the rest are what this window saw). */
const RUNS_PER_BOT = 50;

/** Every run the window knows of, newest first: each bot's (its digests, the runs seen ending, the engine's last) and
 *  each routine's read history. A run without a time isn't listed: its place in the list would be a guess. */
export function runRows(bots: readonly LocalBot[], local: LocalRunsRead, teams: readonly TeamBots[],
  routineRuns: Record<string, { runs: RoutineRun[] } | undefined>): RunRow[] {
  const rows: RunRow[] = [];
  for (const bot of bots) {
    for (const run of recentRuns(bot, local.messages[bot.id] ?? [], local.observed[bot.id] ?? [], RUNS_PER_BOT)) {
      rows.push({
        key: `bot:${bot.id}:${run.at}:${run.outcome}`, at: run.at, how: null, automation: bot.name, face: { bot: bot.face },
        result: outcomeWord(run.outcome), outcome: localOutcome(run), project: bot.project?.name ?? null, where: null, cost: null,
        open: { kind: "bot", id: bot.id },
      });
    }
  }
  for (const team of teams) {
    for (const routine of team.routines) {
      for (const run of routineRuns[routine.id]?.runs ?? []) {
        const at = parsed(run.at);
        if (at === null) continue;
        const result = runWord(run);
        rows.push({
          key: `routine:${routine.id}:${run.id}`, at, how: fromWord(run), automation: routine.title, face: { seed: routine.id }, result,
          outcome: routineOutcome(run, result), project: routine.projectName || null, where: team.teamTitle || null, cost: costWord(run.costMilli),
          open: { kind: "routine", id: routine.id },
        });
      }
    }
  }
  return rows.sort((a, b) => b.at - a.at);
}

export function filterRuns(rows: readonly RunRow[], { query, where, result }: { query: string; where: Where; result: "all" | RunResult }): RunRow[] {
  return rows.filter((row) => inPlace(where, row.where) && (result === "all" || row.outcome === result) &&
    matches(query, [row.automation, row.project, row.where, row.result.word]));
}

/** Successful and failed runs in the last 24 hours and 7 days. Skipped and stopped runs count in neither. */
export function runCounts(rows: readonly RunRow[], now: number): { ok24: number; failed24: number; ok7: number; failed7: number } {
  const count = (outcome: RunResult, ms: number) => rows.filter((row) => row.outcome === outcome && now - row.at <= ms).length;
  const day = 86_400_000;
  return { ok24: count("success", day), failed24: count("failure", day), ok7: count("success", 7 * day), failed7: count("failure", 7 * day) };
}
