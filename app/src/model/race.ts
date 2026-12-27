// Race several agents on one prompt (gap 4.7): New request's "Race N agents" (2 to 4) starts N lanes of one request,
// each running the same words in its own copy, with no planner and nothing between them. When they've finished, Compare
// shows their changes side by side with the checks each ran and the tokens each reported, and the person picks a
// winner. The others are freed through the archive path (their changes saved as a patch, `workspace_free`), and the
// request goes on as the winner's alone: only its changes are reviewed and published. Pure: the store and the views
// read these.

import { agentVoice } from "./agents.ts";
import { DEFAULT_AGENT } from "./agentRegistry.ts";
import type { ArchivedLane } from "./workspaces.ts";
import { setAside, type Lane, type LaneAgentChoice, type Request } from "./request.ts";
import { isRunning, type Thread } from "./thread.ts";

export const RACE_MIN = 2;
export const RACE_MAX = 4;

export interface Race {
  /** How many lanes it started with. */
  lanes: number;
  /** The lane the person picked; absent while they compare. */
  winner?: string;
  decidedAt?: number;
  /** What happened to each other lane's copy when the winner was picked (the archive path's words). */
  archived?: Record<string, ArchivedLane>;
}

/** A count New request offers: 2 to 4, anything else none. */
export function raceCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= RACE_MIN && value <= RACE_MAX ? value : null;
}

/** Each lane's name: its agent's voice, numbered when two run on the same agent ("Claude", "Claude 2", "Codex"). */
export function raceNames(agents: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return agents.map((agent) => {
    const voice = agentVoice(agent);
    const count = (seen.get(voice) ?? 0) + 1;
    seen.set(voice, count);
    const total = agents.filter((other) => agentVoice(other) === voice).length;
    return total > 1 ? `${voice} ${count}` : voice;
  });
}

/** N lanes of the same words: no dependencies, each writes in its own copy, ids `race-1` … `race-N`. */
export function raceLanes(instruction: string, choices: readonly LaneAgentChoice[], newID: () => string): Lane[] {
  const names = raceNames(choices.map((choice) => choice.agent ?? DEFAULT_AGENT));
  return choices.slice(0, RACE_MAX).map((choice, index) => ({
    ...(choice.agent && choice.agent !== DEFAULT_AGENT ? { agent: choice.agent } : {}),
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.options ? { options: choice.options } : {}),
    id: `race-${index + 1}`,
    threadId: newID().toLowerCase(),
    name: names[index]!,
    responsibility: "implement" as const,
    writes: true,
    brief: instruction.trim(),
    dependsOn: [],
    dependsOnLaneIds: [],
    areas: [],
    started: false,
    thread: null,
  }));
}

/** Still comparing: a race whose winner isn't picked. */
export function racing(request: Pick<Request, "race">): boolean {
  return !!request.race && !request.race.winner;
}

/** One of those that did the same work. The person's later messages have agents of their own, which build on the winner's. */
export const raced = (request: Pick<Request, "race">, lane: Pick<Lane, "exchange">): boolean => !!request.race && !lane.exchange;

/** A race lane the person didn't pick. */
export const raceLoser = (request: Pick<Request, "race">, lane: Pick<Lane, "id" | "exchange">): boolean => raced(request, lane) && !!request.race!.winner && request.race!.winner !== lane.id;

/** The lanes that count for Review and Publish: of a decided race its winner alone, and every other lane but a final pass
 *  that didn't get done or was replaced. */
export const contenders = (request: Pick<Request, "race" | "lanes">): Lane[] =>
  request.lanes.filter((lane) => (raced(request, lane) && request.race!.winner ? lane.id === request.race!.winner : !setAside(lane)));

const settled = (thread: Thread | null) => !!thread && !thread.creating && !isRunning(thread);

/** Compare is open once no lane is still working and at least one changed something. */
export function raceComparable(request: Request): boolean {
  if (!racing(request) || request.cloud) return false;
  const started = request.lanes.filter((lane) => lane.started && !lane.cancelled);
  return started.length > 0 && started.every((lane) => !lane.thread || lane.gone || settled(lane.thread))
    && started.some((lane) => !lane.gone && (lane.thread?.task?.files ?? 0) > 0);
}

/** A lane that can win: it changed something, is still on this computer and has finished. */
export function canWin(lane: Lane): boolean {
  return !lane.gone && !lane.cloud && settled(lane.thread) && (lane.thread?.task?.files ?? 0) > 0;
}

// A command the agent ran that reads as a check: tests, a type check, a linter, a build.
const CHECK = /\b(test|tests|vitest|jest|pytest|mocha|rspec|typecheck|tsc|lint|eslint|clippy|cargo (?:test|check|build)|go (?:test|vet|build)|build|check)\b/i;

export interface LaneChecks {
  passed: number;
  failed: number;
  /** The checks in the order they ran, each "passed" or "failed", with the agent's own summary of the command. */
  list: { summary: string; passed: boolean }[];
}

/** The checks a lane's agent ran, from its own tool rows: commands that finished and read as tests, builds or linters. */
export function laneChecks(thread: Thread | null): LaneChecks {
  const list: LaneChecks["list"] = [];
  for (const item of thread?.items ?? []) {
    if (item.kind !== "tool" || item.succeeded === undefined || item.allowed === false) continue;
    if (!/^\s*(run|ran)\b/i.test(item.summary) || !CHECK.test(item.summary)) continue;
    list.push({ summary: item.summary, passed: item.succeeded });
  }
  return { passed: list.filter((check) => check.passed).length, failed: list.filter((check) => !check.passed).length, list: list.slice(-20) };
}

/** "3 passed · 1 failed", "No checks run". */
export function checksWords(checks: Pick<LaneChecks, "passed" | "failed">): string {
  if (!checks.passed && !checks.failed) return "No checks run";
  return [checks.passed ? `${checks.passed} passed` : null, checks.failed ? `${checks.failed} failed` : null].filter(Boolean).join(" · ");
}

/** The pick's confirmation: what happens to the others. */
export function pickWords(request: Request, winner: Lane): string {
  const others = request.lanes.filter((lane) => lane.id !== winner.id && lane.started && !lane.gone && !lane.cloud);
  if (!others.length) return `Keep ${winner.name}’s changes.`;
  const names = others.map((lane) => lane.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Keep ${winner.name}’s changes. ${list} ${others.length === 1 ? "is" : "are"} archived: ${others.length === 1 ? "its copy is" : "their copies are"} removed and ${others.length === 1 ? "its" : "their"} changes saved as a patch.`;
}

const ARCHIVED = new Set<ArchivedLane>(["kept", "patch", "clean", "none"]);

/** A saved request's race, checked; undefined for anything else. */
export function parseRace(value: unknown, laneIds: readonly string[]): Race | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const lanes = raceCount(raw.lanes);
  if (lanes === null) return undefined;
  const winner = typeof raw.winner === "string" && laneIds.includes(raw.winner) ? raw.winner : undefined;
  const decidedAt = typeof raw.decidedAt === "number" && Number.isSafeInteger(raw.decidedAt) && raw.decidedAt > 0 ? raw.decidedAt : undefined;
  const archived = raw.archived && typeof raw.archived === "object" && !Array.isArray(raw.archived)
    ? Object.fromEntries(Object.entries(raw.archived as Record<string, unknown>).filter((entry): entry is [string, ArchivedLane] => ARCHIVED.has(entry[1] as ArchivedLane)))
    : undefined;
  return { lanes, ...(winner ? { winner } : {}), ...(winner && decidedAt ? { decidedAt } : {}), ...(winner && archived ? { archived } : {}) };
}
