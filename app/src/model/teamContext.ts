// What a team's lane started with and the memory pass after it (engine `teamContextV1`, `thread.team` kinds `context` and
// `memoryPass`): one plain line each, from the counts and figures the engine sends. Pure: the store keeps the lines as
// the lane's own notices.

import { dollarWords } from "./usage.ts";

type Params = Record<string, unknown>;

const count = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100_000 ? value : 0);
const counted = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** "Started with 12 team memories, the team's instructions and 3 skills.", then what didn't arrive; null for neither. */
export function contextLine(params: Params): string | null {
  const given = (params.given && typeof params.given === "object" ? params.given : {}) as Params;
  const parts = [
    ...counted(count(given.memory), "team memory", "team memories"),
    ...counted(count(given.personal), "memory of your own", "memories of your own"),
    ...counted(count(given.specs), "spec", "specs"),
    ...(count(given.instructions) ? ["the team’s instructions"] : []),
    ...counted(count(given.skills), "skill", "skills"),
  ];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const missing = typeof params.text === "string" ? params.text.trim().slice(0, 400) : "";
  return [list && `Started with ${list}.`, missing].filter(Boolean).join(" ") || null;
}

/** Said while the pass runs: it's another run of the person's own Claude Code. */
export const PASS_RUNNING = "Reading this work once more for what the team should remember. It uses your own Claude limit.";

/** What an ended pass took, and its cost only when Claude Code reported one. */
export function passLine(params: Params): string {
  const { durationMs: ms, costUSD: usd } = params;
  const took = typeof ms === "number" && ms >= 0 ? ` in ${ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`}` : "";
  const cost = typeof usd === "number" && usd >= 0 ? ` Claude reported ${dollarWords(usd)}.` : "";
  return `Read this work once more for the team’s memory${took}.${cost}`;
}
