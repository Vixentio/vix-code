// What a team's merged pull requests cost, as the server counts it from its own ledger (`costsRead`; the Vixentio
// repository's docs/plans/2026-12-03-costs-design.md): every agent run billed in the period, the failed and stopped ones
// too, divided by the pull requests its cloud runs got merged in it. The words and the rounding are the web app's
// (`costs.ts` there). Nothing here is estimated: what the server doesn't say reads "Not reported".

import { formatVix } from "./cloud.ts";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CostDays = 7 | 30 | 90;
export const COST_DAYS: readonly { value: CostDays; label: string }[] = [{ value: 7, label: "7 days" }, { value: 30, label: "30 days" }, { value: 90, label: "90 days" }];
export const NOT_REPORTED = "Not reported";

export interface MergedChange {
  /** The request it came from, when this person may see it. */
  work: string | null;
  title: string | null;
  number: number | null;
  at: number | null;
  reverted: boolean;
  agent: string | null;
  runs: number | null;
  /** What the request's runs were billed; null when it ran where Vix isn't counted. */
  vixMilli: number | null;
}

export interface TeamCosts {
  days: CostDays;
  /** The price table's rate; null when the server didn't say, so no dollars are shown. */
  milliPerUSD: number | null;
  vixMilli: number;
  merged: number;
  /** Merged from a member's computer or a runner, where no Vix is billed: not in the figure. */
  mergedNoVix: number;
  ownKeyRuns: number;
  reverted: number;
  otherVixMilli: number;
  before: { vixMilli: number; merged: number } | null;
  merges: MergedChange[];
}

function merge(value: unknown): MergedChange | null {
  if (!isRow(value)) return null;
  const work = typeof value.work === "string" && ID.test(value.work) ? value.work.toLowerCase() : null;
  const title = typeof value.workTitle === "string" ? value.workTitle.replace(/\s+/g, " ").trim() : "";
  const at = typeof value.at === "string" ? Date.parse(value.at) : NaN;
  return { work, title: work && title ? title : null, number: count(value.number) || null, at: Number.isNaN(at) ? null : at, reverted: value.reverted === true,
    agent: typeof value.agent === "string" && /^[a-z0-9-]{1,32}$/.test(value.agent) ? value.agent : null, runs: count(value.runs),
    vixMilli: value.onVix === true ? count(value.vixMilli) : null };
}

/** The answer read, or null when it lacks the two numbers the figure is made of. */
export function parseTeamCosts(answer: unknown): TeamCosts | null {
  const costs = isRow(answer) && isRow(answer.costs) ? answer.costs : null;
  if (!costs || !isRow(costs.totals)) return null;
  const totals = costs.totals, previous = isRow(costs.previous) ? costs.previous : {};
  const days = COST_DAYS.find((each) => each.value === costs.days)?.value;
  const vixMilli = count(totals.vixMilli), merged = count(totals.merged);
  if (!days || vixMilli === null || merged === null) return null;
  const was = count(previous.vixMilli), mergedBefore = count(previous.merged);
  return {
    days, milliPerUSD: count(costs.milliPerUSD) || null, vixMilli, merged, mergedNoVix: count(totals.mergedNoVix) ?? 0, ownKeyRuns: count(totals.ownKeyRuns) ?? 0,
    reverted: count(totals.reverted) ?? 0, otherVixMilli: count(totals.otherVixMilli) ?? 0,
    before: was === null || mergedBefore === null ? null : { vixMilli: was, merged: mergedBefore },
    merges: (Array.isArray(costs.merges) ? costs.merges : []).map(merge).filter((each): each is MergedChange => each !== null).slice(0, 50),
  };
}

/** Milli-Vix a merge, rounded up as the ledger rounds; null when none merged. */
export const perMerge = (milli: number, merged: number): number | null => (merged > 0 ? Math.ceil(milli / merged) : null);

/** "42 Vix ($0.84)": the price table's rate, to the cent, rounded up like Vix. Vix alone when the rate is unknown. */
export function vixAndDollars(milli: number | null, milliPerUSD: number | null): string {
  if (milli === null) return NOT_REPORTED;
  if (!milliPerUSD) return formatVix(milli);
  const cents = Math.ceil((Math.max(0, milli) * 100) / milliPerUSD);
  return `${formatVix(milli)} ($${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
}

const changes = (n: number) => `${n} merged pull ${n === 1 ? "request" : "requests"}`;

/** The figure and what it's of. */
export function perMergeWords(costs: TeamCosts): { figure: string; of: string } {
  const each = perMerge(costs.vixMilli, costs.merged);
  if (each !== null) return { figure: vixAndDollars(each, costs.milliPerUSD), of: `across ${changes(costs.merged)}` };
  if (costs.mergedNoVix > 0) return { figure: NOT_REPORTED, of: `${changes(costs.mergedNoVix)}, none from a cloud run` };
  return { figure: "None merged yet", of: costs.vixMilli > 0 ? `${vixAndDollars(costs.vixMilli, costs.milliPerUSD)} spent on runs` : "No Vix spent on runs" };
}

/** "Down 12% on the 30 days before"; null when either period has none. */
export function costTrend(costs: TeamCosts): string | null {
  const now = perMerge(costs.vixMilli, costs.merged), before = costs.before && perMerge(costs.before.vixMilli, costs.before.merged);
  if (now === null || !before) return null;
  const change = Math.round(((now - before) * 100) / before);
  const period = `the ${costs.days} days before`;
  return change === 0 ? `Same as ${period}` : `${change > 0 ? "Up" : "Down"} ${Math.abs(change)}% on ${period}`;
}

/** What the figure leaves out or counts in part; empty when nothing. */
export function costNotes(costs: TeamCosts): string[] {
  const merges = (n: number) => `${n} ${n === 1 ? "merge" : "merges"}`;
  return [
    costs.mergedNoVix > 0 && costs.merged > 0 ? `${merges(costs.mergedNoVix)} from members’ computers or runners ${costs.mergedNoVix === 1 ? "isn’t" : "aren’t"} counted: no Vix is billed there.` : null,
    costs.ownKeyRuns > 0 ? `${costs.ownKeyRuns} ${costs.ownKeyRuns === 1 ? "run" : "runs"} on the team’s own key ${costs.ownKeyRuns === 1 ? "counts" : "count"} without the model, which the team pays for directly.` : null,
    costs.reverted > 0 ? `${merges(costs.reverted)} reverted within 14 days ${costs.reverted === 1 ? "isn’t" : "aren’t"} counted.` : null,
    costs.otherVixMilli > 0 ? `${formatVix(costs.otherVixMilli)} for answering questions and building environments isn’t in it.` : null,
  ].filter((note): note is string => note !== null);
}
