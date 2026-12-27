// How each agent's results fared in a project, from this computer's own requests: which were kept, which weren't, and
// what they took. Counts only; nothing is collected for it, stored or sent, and it is never about a person. Pure.

import type { AgentKind } from "./agents.ts";
import { agentVoice } from "./agents.ts";
import type { PlanResponsibility } from "./plan.ts";
import type { PullStatus } from "./pullStatus.ts";
import { raced, raceLoser } from "./race.ts";
import { laneAgent, type KeptUsage, type Lane, type Request } from "./request.ts";
import type { Ship } from "./shipIt.ts";
import { delivered } from "./pushOnly.ts";

/** Under this many decided results an agent has no figures yet. */
export const ENOUGH = 5;
/** The line in New request: at least this share kept, and this far ahead of every other agent with enough results. */
export const OFTEN = 0.7;
export const AHEAD = 0.2;

export interface RecordFacts {
  /** The engine's figures by thread, for lanes it still has; the others' were kept with the request. */
  usage?: Readonly<Record<string, KeptUsage | undefined>>;
  ships?: Readonly<Record<string, Pick<Ship, "answered"> | undefined>>;
  pulls?: Readonly<Record<string, { review?: PullStatus["review"] } | undefined>>;
  /** Threads whose changes the person took back in part, or rewound. */
  tookBack?: ReadonlySet<string>;
}

/** Kept: published, or picked in a race. Not used: lost a race, or archived without publishing. */
export type Outcome = "kept" | "notUsed";
/** A planned part's job; `whole` for a request that was one agent's from start to end (nobody said what kind it was). */
export type Kind = PlanResponsibility | "whole";

export interface Part<T> { key: T; kept: number; results: number }

export interface AgentRecord {
  agent: AgentKind;
  /** Decided results, and how many were kept. */
  results: number;
  kept: number;
  /** Finished with changes, and nothing decided yet. */
  waiting: number;
  /** Results the person sent back with a message, or took back in part. */
  changed: number;
  /** Results that became a pull request, those whose review this window has read, and those of them a review asked to
   *  change. One nobody read isn't a "no". */
  published: number;
  reviewed: number;
  reviewAsked: number;
  /** Sums, and how many results reported one. */
  activeMs: number;
  timed: number;
  costUSD: number;
  priced: number;
  models: Part<string | null>[];
  kinds: Part<Kind>[];
}

/** A lane that ran here and ended with changes. */
function finished(lane: Lane): boolean {
  const { thread } = lane;
  return lane.started && lane.writes && !!thread && !lane.cloud && !thread.cloud && !!thread.task?.files
    && (thread.task.status === "needsReview" || thread.task.status === "complete");
}

export function outcomeOf(request: Request, lane: Lane): Outcome | null {
  if (raceLoser(request, lane)) return "notUsed";
  if (delivered(request.publication) || request.archived?.merged) return "kept";
  if (request.archived) return "notUsed";
  return raced(request, lane) && request.race!.winner ? "kept" : null;
}

/** The person wrote to the agent after a finished turn. A coordinator's words, and Vix Code's own, aren't theirs. */
export function sentBack(lane: Pick<Lane, "thread">): boolean {
  const items = lane.thread?.items ?? [];
  const first = items.findIndex((item) => item.kind === "turn");
  return first >= 0 && items.slice(first).some((item) => item.kind === "you" && !item.from);
}

/** Whether a review asked for changes; null when this window hasn't read the pull request. */
function reviewAsked(request: Request, facts: RecordFacts): boolean | null {
  const url = request.publication?.pullRequest?.url ?? "";
  const review = facts.pulls?.[url]?.review, ship = facts.ships?.[url];
  if (!review && !ship) return null;
  return review === "changesRequested" || !!ship?.answered?.length;
}

const kindOf = (request: Request, lane: Lane): Kind => (request.proposal?.status === "planned" ? lane.responsibility as PlanResponsibility : "whole");

function add<T>(parts: Part<T>[], key: T, kept: boolean) {
  const part = parts.find((each) => each.key === key) ?? parts[parts.push({ key, kept: 0, results: 0 }) - 1]!;
  part.results += 1;
  if (kept) part.kept += 1;
}

/** One project's record, the agent with the most results first. Requests removed from this computer aren't in it. */
export function agentRecords(requests: Iterable<Request>, project: string, facts: RecordFacts = {}): AgentRecord[] {
  const records = new Map<AgentKind, AgentRecord>();
  for (const request of requests) {
    if (request.projectId !== project || request.cloud) continue;
    for (const lane of request.lanes) {
      if (!finished(lane)) continue;
      const agent = laneAgent(lane);
      const record = records.get(agent) ?? { agent, results: 0, kept: 0, waiting: 0, changed: 0, published: 0, reviewed: 0, reviewAsked: 0, activeMs: 0, timed: 0, costUSD: 0, priced: 0, models: [], kinds: [] };
      records.set(agent, record);
      const outcome = outcomeOf(request, lane);
      if (!outcome) { record.waiting += 1; continue; }
      const kept = outcome === "kept";
      record.results += 1;
      if (kept) record.kept += 1;
      if (sentBack(lane) || facts.tookBack?.has(lane.threadId)) record.changed += 1;
      if (kept && delivered(request.publication)) {
        record.published += 1;
        const asked = reviewAsked(request, facts);
        if (asked !== null) record.reviewed += 1;
        if (asked) record.reviewAsked += 1;
      }
      const usage = facts.usage?.[lane.threadId] ?? lane.usage;
      if (typeof usage?.activeMs === "number") { record.activeMs += usage.activeMs; record.timed += 1; }
      if (typeof usage?.costUSD === "number") { record.costUSD += usage.costUSD; record.priced += 1; }
      add(record.models, lane.thread?.task?.model ?? lane.model ?? null, kept);
      add(record.kinds, kindOf(request, lane), kept);
    }
  }
  const most = <T>(parts: Part<T>[]) => parts.sort((a, b) => b.results - a.results || String(a.key).localeCompare(String(b.key)));
  return [...records.values()].map((record) => ({ ...record, models: most(record.models), kinds: most(record.kinds) }))
    .sort((a, b) => b.results - a.results || a.agent.localeCompare(b.agent));
}

/** The agent whose results were clearly kept most often: enough results of its own and of at least one other, seven in
 *  ten kept, and twenty points ahead of every other that has enough. Else null, and nothing is said. */
export function mostKept(records: readonly AgentRecord[]): AgentRecord | null {
  const rate = (record: AgentRecord) => record.kept / record.results;
  const [first, second] = records.filter((record) => record.results >= ENOUGH).sort((a, b) => rate(b) - rate(a));
  // A hair of slack: 0.9 - 0.7 is a little under 0.2 in floating point.
  return first && second && rate(first) >= OFTEN && rate(first) - rate(second) >= AHEAD - 1e-9 ? first : null;
}

const of = (count: number, all: number) => `${count} of ${all}`;
/** "4 of 6 kept", or what is missing. */
export const keptWords = (record: Pick<AgentRecord, "kept" | "results">) =>
  record.results >= ENOUGH ? `${of(record.kept, record.results)} kept` : `Not enough yet (${record.results} of ${ENOUGH} results)`;
export const hintWords = (record: AgentRecord) => `${agentVoice(record.agent)}’s results were kept most often here (${of(record.kept, record.results)}).`;

const KINDS: Record<Kind, string> = { implement: "Implementing", test: "Tests", review: "Review", docs: "Documentation", investigate: "Investigating", whole: "Whole request" };
export const kindWords = (kind: Kind) => KINDS[kind] ?? "Whole request";
