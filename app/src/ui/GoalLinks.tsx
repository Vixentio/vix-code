import { MenuItem } from "@vixentio/ui";
import { Check, Goal as GoalIcon, NotebookPen } from "lucide-react";
import { use, useCallback, useSyncExternalStore } from "react";

import { goalOf, noteTitle, unlinkRequest } from "../model/goals.ts";
import type { Request } from "../model/request.ts";
import { goalLocked, goalRequest, NO_WORDS } from "../goalStore.ts";
import { StoreContext, useStore } from "./useStore.ts";

// Where a request meets its goal: a line over its words, entries in its menu, and a button on its agents' messages.

/** Over the request's own words: the goal it's in, and whether its agents started with the goal's block. */
export function GoalLine({ request }: { request: Request }) {
  const [{ goals }, store] = useStore();
  const goal = goalOf(goals.list, request.id);
  if (!goal && !request.goalContext) return null;
  return (
    <div className="mb-1.5 flex max-w-[80%] flex-col items-end text-xs text-fg-secondary" data-find-skip="">
      {goal && (
        <button type="button" title="Open the goal" onClick={() => store.show({ kind: "goal", id: goal.id })} className="flex max-w-full items-center gap-1.5 rounded-control hover:text-fg hover:underline">
          <GoalIcon aria-hidden size={12} className="shrink-0" /><span className="truncate">{goal.name}</span>
        </button>
      )}
      {request.goalContext && (
        <details className="max-w-full">
          <summary className="cursor-default rounded-row py-0.5 text-right text-fg-tertiary hover:text-fg">Started with the goal’s context</summary>
          <pre className="selectable mt-1 max-h-64 overflow-auto rounded-control border border-hairline px-3 py-2 text-left font-mono text-[11px] leading-4 whitespace-pre-wrap wrap-anywhere">{request.goalContext}</pre>
        </details>
      )}
    </div>
  );
}

/** The request menu's goal entries: the goal it's in, or a goal to put it in. */
export function GoalMenuItems({ request }: { request: Request }) {
  const [{ goals, projects }, store] = useStore();
  if (goals.locked) return null;
  const goal = goalOf(goals.list, request.id);
  if (goal) {
    return <>
      <MenuItem onClick={() => store.show({ kind: "goal", id: goal.id })}>Open its goal</MenuItem>
      <MenuItem disabled={goalLocked(goals, goal)} title="The request stays as it is" onClick={() => store.goals.change(goal.id, (each) => unlinkRequest(each, request.id))}>Take out of its goal</MenuItem>
    </>;
  }
  const make = () => {
    const { proposal, coordinator } = request;
    const plan = proposal?.status === "planned"
      ? [proposal.summary, ...request.lanes.map((lane) => `- **${lane.name.replace(/[*_`[\]\\]/gu, "\\$&")}**: ${lane.brief}`)].filter(Boolean).join("\n")
      : coordinator && request.lanes.length ? request.lanes.map((lane) => `- **${lane.name.replace(/[*_`[\]\\]/gu, "\\$&")}**: ${lane.brief}`).join("\n") : undefined;
    const from = goalRequest(request);
    store.goals.sheet({ kind: "new", request: from, plan, from: { ...NO_WORDS, name: noteTitle(from.title), outcome: request.instruction, project: projects.some((each) => each.id === request.projectId) ? request.projectId : null } });
  };
  return <>
    <MenuItem onClick={make}>Make this a goal…</MenuItem>
    {goals.list.filter((each) => !each.share || (goals.team.shares[each.share]?.canEdit && !goals.team.reads[each.id]?.archived)).slice(0, 5).map((each) => (
      <MenuItem key={each.id} title={`Add to “${each.name}”`} onClick={() => store.goals.add(each.id, goalRequest(request))}><span className="truncate">Add to {each.name}</span></MenuItem>
    ))}
  </>;
}

/** On an agent's message of a request in a goal: keeps its words in the goal's notes. The row reads only what it needs,
 *  so a long chat isn't drawn again for every change of the window. */
export function KeepInNotes({ thread, item, text }: { thread: string; item: string; text: string }) {
  const store = use(StoreContext)!;
  const read = useCallback(() => {
    const { goals, requests } = store.get();
    if (goals.locked || !goals.list.length) return "";
    for (const goal of goals.list) {
      if (goalLocked(goals, goal)) continue;
      for (const { request } of goal.tasks) {
        if (!request || !requests[request]?.lanes.some((lane) => lane.threadId === thread)) continue;
        return `${goal.notes.some((note) => note.from?.request === request && note.from.item === item) ? "kept" : "offer"} ${goal.id} ${request}`;
      }
    }
    return "";
  }, [store, thread, item]);
  const [state, goal, request] = useSyncExternalStore(store.subscribe, read).split(" ");
  if (!state) return null;
  const kept = state === "kept";
  return (
    <button type="button" disabled={kept} data-find-skip="" title={kept ? "In the goal’s notes" : "Add to the goal’s notes"} aria-label={kept ? "In the goal’s notes" : "Add to the goal’s notes"}
      onClick={() => store.goals.addNote(goal!, { title: "", text, kind: "finding", include: true, from: { request: request!, item } })}
      className="absolute top-0 right-0 grid size-6 place-items-center rounded-control bg-surface-content text-fg-tertiary opacity-0 group-hover/said:opacity-100 hover:text-fg focus-visible:opacity-100">
      {kept ? <Check size={13} aria-hidden /> : <NotebookPen size={13} aria-hidden />}
    </button>
  );
}
