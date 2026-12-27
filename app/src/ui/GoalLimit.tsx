import { Button } from "@vixentio/ui";
import { Gauge } from "lucide-react";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { AFTER_LIMIT, goalUse, limitReached, uncountedWords, useWords, type GoalUse } from "../model/goalLimit.ts";
import { goalRequests, type Goal } from "../model/goals.ts";
import { isRunning } from "../model/thread.ts";
import { withRemoved } from "../removeProject.ts";
import { usage } from "./usageRead.ts";
import { useStore } from "./useStore.ts";

/** What a goal with a limit has used: its agents' reported costs are read when it shows, and again after each turn.
 *  `reading`: a dollar limit's costs haven't been read once yet. */
export function useGoalUse(goal: Goal | null): { use: GoalUse; reached: string | null; reading: boolean } | null {
  const [{ requests: here, removedRequests }] = useStore();
  const requests = useMemo(() => withRemoved({ requests: here, removedRequests }), [here, removedRequests]);
  const { lanes, loadedAt } = useSyncExternalStore(usage.subscribe, usage.get);
  const dollars = goal?.limit?.dollars ?? null;
  const working = goal && dollars !== null
    ? goalRequests(goal).flatMap((id) => requests[id]?.lanes ?? []).filter((lane) => lane.thread && isRunning(lane.thread)).map((lane) => lane.threadId).join(" ") : null;
  useEffect(() => { if (working !== null) void usage.load(true); }, [working]);
  return useMemo(() => {
    if (!goal?.limit) return null;
    const use = goalUse(goal, requests, lanes);
    return { use, reached: limitReached(goal.limit, use), reading: dollars !== null && loadedAt === null };
  }, [goal, requests, lanes, loadedAt, dollars]);
}

/** On a goal's page: how much of its limit is used, what the dollars leave out, and what happens at it. */
export function GoalLimitLine({ goal }: { goal: Goal }) {
  const [{ goals }, store] = useStore();
  const read = useGoalUse(goal);
  if (!goal.limit || !read) return null;
  const { use, reached, reading } = read;
  const uncounted = uncountedWords(goal.limit, use);
  return (
    <div role="group" aria-label="Limit" className="mt-2 flex items-start gap-1.5 text-xs text-fg-secondary">
      <Gauge size={12} aria-hidden className={`mt-0.5 shrink-0 ${reached ? "text-warning" : "text-fg-tertiary"}`} />
      <div className="min-w-0">
        <p className="tabular-nums">{reading && !reached ? "Reading what its agents reported…" : useWords(goal.limit, use).join(" · ")}</p>
        {uncounted && <p className="text-fg-tertiary">{uncounted}</p>}
        {reached && <p role="status" className="text-warning">{reached} {AFTER_LIMIT}</p>}
      </div>
      {reached && !goals.locked && <Button size="sm" className="ml-1 shrink-0" onClick={() => store.goals.sheet({ kind: "edit", id: goal.id })}>Raise the limit…</Button>}
    </div>
  );
}
