import { Button } from "@vixentio/ui";
import { ChevronRight, Goal as GoalIcon, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { CONTEXT_LIMIT, goalContext, TEAM_CONTEXT_LIMIT, withContext } from "../model/goalContext.ts";
import { THIS_HOST } from "../model/words.ts";
import { AFTER_LIMIT } from "../model/goalLimit.ts";
import { contextProblem, type GoalStart } from "../goalStore.ts";
import { BeforeStart, useReadiness, type Chosen } from "./BeforeStart.tsx";
import { useGoalUse } from "./GoalLimit.tsx";
import { contextTasks, goalPulls, goalRows } from "./goalRows.ts";
import { useStore } from "./useStore.ts";

/** What New request needs for a request that starts in a goal; with no goal, everything passes through. */
export interface GoalForRequest {
  /** The block with its row, over the composer. */
  block: ReactNode;
  /** The block's characters, which the words can't use. */
  taken: number;
  coordinate: boolean;
  start: GoalStart | undefined;
  /** For the cloud or another computer there is one text to send: the person's words, then the block. */
  sent(text: string): string;
  /** Why it can't start with this block, or null. */
  problem: string | null;
}

/**
 * The goal New request was opened for. Its block is built from the goal as it is now until the person edits or removes
 * it. `team`: the request goes to a team, who can read every word sent.
 */
export function useGoalForRequest(team: string | null, chosen: Chosen): GoalForRequest {
  const [state, store] = useStore();
  const [prefill] = useState(state.requestPrefill?.goal ?? null);
  const [linked, setLinked] = useState(true);
  /** Undefined: built from the goal; null: removed; else the person's version. */
  const [own, setOwn] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const goal = linked && prefill ? state.goals.list.find((each) => each.id === prefill.id) ?? null : null;
  const limit = team === null ? CONTEXT_LIMIT : TEAM_CONTEXT_LIMIT;
  const built = useMemo(() => {
    if (!goal || !prefill) return "";
    // A coordinator already gets the goal's name and outcome as its words.
    return goalContext(prefill.coordinate ? { ...goal, outcome: "" } : goal, contextTasks(goalRows(goal, state, goalPulls(goal, state, state.goals.pulls)), prefill.tasks), limit);
  }, [goal, state.requests, state.work.items, state.goals.pulls, limit]);
  const used = useGoalUse(goal);
  const findings = useReadiness(!!goal, team === null, chosen);
  if (!goal || !prefill) return { block: null, taken: 0, coordinate: !!prefill?.coordinate, start: undefined, sent: (text) => text, problem: null };

  const context = own === undefined ? built : own;
  const taken = context?.trim() ? context.trim().length + 2 : 0;
  const reached = used?.reached ? `${used.reached} ${AFTER_LIMIT}` : used?.reading ? "Reading what the goal’s agents reported, to check its limit…" : null;
  const problem = reached ?? findings.find((finding) => finding.blocks)?.words ?? (context && context.length > limit
    ? `The goal’s context is ${(context.length - limit).toLocaleString()} characters too long for this place. Shorten it.` : contextProblem(context));
  const notes = goal.notes.filter((note) => note.include && note.text.trim()).length;
  const parts = [goal.outcome && !prefill.coordinate && "the outcome", notes && `${notes} ${notes === 1 ? "note" : "notes"}`, goal.tasks.length > prefill.tasks.length && "the other tasks"].filter(Boolean);
  const holds = own !== undefined ? "edited by you" : parts.length ? parts.join(", ").replace(/, ([^,]*)$/, " and $1") : "its name";
  return {
    taken, coordinate: !!prefill.coordinate, problem,
    start: { goal: goal.id, tasks: prefill.tasks, context },
    sent: (text) => withContext(text, context),
    block: (
      <div role="group" aria-label={`For the goal ${goal.name}`} className="mb-2 rounded-card border border-hairline text-xs">
        <div className="flex min-h-9 min-w-0 items-center gap-2 pr-1.5 pl-3">
          <GoalIcon size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
          <button type="button" className="min-w-0 truncate rounded-control text-[13px] text-fg hover:underline" title="Open the goal" onClick={() => store.show({ kind: "goal", id: goal.id })}>{goal.name}</button>
          {context === null ? <span className="min-w-0 flex-1 truncate text-fg-tertiary">Starts without the goal’s context</span> : (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-control px-1 text-left text-fg-secondary hover:text-fg">
              <ChevronRight size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
              <span className="truncate">The agent also gets {holds}</span>
            </button>
          )}
          {context === null ? <Button size="sm" variant="plain" onClick={() => setOwn(undefined)}>Add it back</Button>
            : <Button size="sm" variant="plain" title="The request stays in the goal; its agent gets only your words" onClick={() => { setOwn(null); setOpen(false); }}>Remove</Button>}
          <button type="button" aria-label="Not for this goal" title="Not for this goal" onClick={() => setLinked(false)}
            className="grid size-6 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={13} aria-hidden /></button>
        </div>
        {open && context !== null && (
          <div className="border-t border-hairline p-2">
            <textarea value={context} aria-label="What the agent also gets" spellCheck={false} onChange={(event) => setOwn(event.target.value)}
              className="selectable block h-[16vh] min-h-24 w-full resize-y rounded-control bg-surface-content px-2.5 py-2 font-mono text-[12px] leading-[18px] text-fg-secondary outline-none focus:text-fg" />
            <p className="mt-1.5 flex items-center gap-2 px-1 text-fg-tertiary">
              <span className="min-w-0 flex-1">{team === null ? `Added after your words, as background. Only agents on ${THIS_HOST.inSentence} get it.` : `Added after your words, as background. ${team || "The team"} can read it.`}</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">{context.length.toLocaleString()} / {limit.toLocaleString()}</span>
              {own !== undefined && <Button size="sm" onClick={() => setOwn(undefined)}>Reset</Button>}
            </p>
          </div>
        )}
        {reached ? (
          <div role="status" className="flex items-center gap-2 border-t border-hairline py-1.5 pr-1.5 pl-3">
            <p className={`min-w-0 flex-1 ${used?.reached ? "text-warning" : "text-fg-secondary"}`}>{reached}</p>
            {used?.reached && <Button size="sm" onClick={() => store.goals.sheet({ kind: "edit", id: goal.id })}>Raise the limit…</Button>}
          </div>
        ) : <>
          <BeforeStart findings={findings} startFrom={chosen.startFrom} />
          {problem && !findings.some((finding) => finding.blocks) && <p role="alert" className="px-3 pb-2 text-danger">{problem}</p>}
        </>}
      </div>
    ),
  };
}
