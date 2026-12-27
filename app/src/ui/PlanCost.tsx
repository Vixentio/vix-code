import type { Request } from "../model/request.ts";
import { dollarWords } from "../model/usage.ts";

/** What planning on this computer cost, after a plan's count; nothing when no run said. */
export function PlanCost({ request }: { request: Request }) {
  // Of this message's plans alone: the ones before it cost what they cost.
  const costs = request.planCosts?.filter(({ at }) => at >= request.createdAt) ?? [];
  if (!costs.length) return null;
  const cost = dollarWords(costs.reduce((total, each) => total + each.costUSD, 0));
  return <>
    <span className="min-w-0 truncate"><span className="font-mono text-[11px] tabular-nums">{cost}</span> to plan, as Claude Code reported it</span></>;
}
