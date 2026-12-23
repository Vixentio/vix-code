// A goal's limit (docs/goals.md › A limit): dollars its agents reported, requests, or both. Only what an agent reported
// counts; the ones that report nothing are named, so the request count is known to be the only thing holding them.

import { agentName } from "./agents.ts";
import { goalRequests, type Goal, type GoalLimit } from "./goals.ts";
import type { Request } from "./request.ts";
import { dollarWords, requestCost, type CostRead } from "./usage.ts";

export interface GoalUse {
  /** Requests the goal has, and those that are gone from it. */
  requests: number;
  /** What agents reported; null when none did. */
  dollars: number | null;
  /** Agents that worked here and reported no cost. */
  silent: string[];
  /** Requests whose cost isn't in dollars, or isn't known here: the cloud's (paid in Vix) and teammates'. */
  elsewhere: number;
}

export function goalUse(goal: Goal, requests: Readonly<Record<string, Request>>, lanes: CostRead): GoalUse {
  const ids = goalRequests(goal);
  const { spent = 0, started = 0 } = goal.limit ?? {};
  let dollars = spent > 0 ? spent : null;
  const silent = new Set<string>();
  let elsewhere = 0;
  for (const id of ids) {
    const request = requests[id];
    if (!request || request.cloud || request.lanes.some((lane) => lane.cloud || lane.thread?.cloud)) elsewhere += 1;
    if (!request) continue;
    const cost = requestCost(request, lanes);
    if (cost.dollars !== null) dollars = (dollars ?? 0) + cost.dollars;
    for (const agent of cost.silent) silent.add(agent);
  }
  return { requests: ids.length + started, dollars, silent: [...silent], elsewhere };
}

const requestsWord = (count: number) => (count === 1 ? "request" : "requests");

/** Why nothing new starts from the goal, or null. */
export function limitReached(limit: GoalLimit | undefined, use: GoalUse): string | null {
  if (!limit) return null;
  if (limit.requests !== null && use.requests >= limit.requests) return `This goal has used its limit of ${limit.requests} ${requestsWord(limit.requests)}.`;
  if (limit.dollars !== null && use.dollars !== null && use.dollars >= limit.dollars) {
    return `This goal’s agents reported ${dollarWords(use.dollars)}, and its limit is ${dollarWords(limit.dollars)}.`;
  }
  return null;
}
export const AFTER_LIMIT = "Nothing new starts from it until you raise the limit. Agents already running go on.";

/** "3 of 8 requests", "$1.84 of $12.00 reported". */
export function useWords(limit: GoalLimit, use: GoalUse): string[] {
  return [
    ...(limit.requests !== null ? [`${use.requests} of ${limit.requests} ${requestsWord(limit.requests)}`] : []),
    ...(limit.dollars !== null ? [`${use.dollars === null ? "Nothing" : dollarWords(use.dollars)} of ${dollarWords(limit.dollars)} reported`] : []),
  ];
}

/** What the dollar figure leaves out, said beside it; null when it leaves nothing out, or no dollar limit is set. */
export function uncountedWords(limit: GoalLimit, use: GoalUse): string | null {
  if (limit.dollars === null) return null;
  const names = use.silent.map((kind) => agentName(kind));
  const left = [
    ...(names.length ? [`${names.join(", ").replace(/, ([^,]*)$/, " and $1")} ${names.length === 1 ? "reports" : "report"} no cost`] : []),
    ...(use.elsewhere ? [`${use.elsewhere} ${requestsWord(use.elsewhere)} ran in the cloud or on another computer`] : []),
  ];
  if (!left.length) return null;
  return `${left.join(", and ")}, so that isn’t in the dollars. ${limit.requests === null ? "Set a number of requests to cover it." : "The number of requests covers it."}`;
}

/** The limit's two fields as typed: a limit, none (both blank), or why not. */
export function readLimit(dollars: string, requests: string): { dollars: number | null; requests: number | null } | null | string {
  const money = dollars.trim().replace(/^\$/, ""), count = requests.trim();
  if (!money && !count) return null;
  if (money && !(/^\d{1,6}(\.\d{1,2})?$/.test(money) && Number(money) > 0 && Number(money) <= 100_000)) return "Write the dollars as a number, such as 20 or 12.50.";
  if (count && !(/^\d{1,4}$/.test(count) && Number(count) >= 1 && Number(count) <= 1_000)) return "Write the requests as a whole number from 1 to 1,000.";
  return { dollars: money ? Number(money) : null, requests: count ? Number(count) : null };
}
