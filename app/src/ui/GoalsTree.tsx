import { Goal as GoalIcon, Plus, Users } from "lucide-react";
import { useMemo } from "react";

import { NO_WORDS } from "../goalStore.ts";
import { goalProgress, goalPulls, goalRows, goalWaits } from "./goalRows.ts";
import { SECTION_HEAD, SectionHead } from "./SectionHead.tsx";
import { rowName } from "./treeKeys.ts";
import { TreeItem, useFold } from "./Tree.tsx";
import { useStore } from "./useStore.ts";

/** The sidebar's goals, between the bots and the projects: each with how many of its asks wait on the person. */
export function GoalsTree() {
  const [state, store] = useStore();
  const fold = useFold("goals", true);
  const { list, locked, problem, setAside } = state.goals;
  const { requests, order, work, teamInbox, assigned, inboxDone, hostGuidance, computers, environments } = state;
  const rows = useMemo(() => list.filter((goal) => !state.goals.team.reads[goal.id]?.archived || (state.view.kind === "goal" && state.view.id === goal.id)).map((goal) => {
    const pulls = goalPulls(goal, state, state.goals.pulls), tasks = goalRows(goal, state, pulls);
    return { goal, progress: goalProgress(tasks).words, waiting: goalWaits(goal, state, tasks, pulls).filter((wait) => wait.who === "You").length };
  }), [list, state.goals.team.reads, state.view, state.goals.pulls, requests, order, work.items, teamInbox, assigned, inboxDone, hostGuidance, computers.requests, environments.prompts]);
  if (locked && !problem) return null;
  const notice = problem ?? (setAside ? "The file with your goals was damaged. A copy was kept, and goals start again." : null);
  const open = state.view.kind === "goal" ? state.view.id : null;
  return (
    <TreeItem id="goals" name={rowName("Goals", notice)} className="tree-quiet mt-3" rowClassName={`group ${SECTION_HEAD}`} fold={fold}
      row={<SectionHead label="Goals" fold={fold} action={locked ? undefined : { label: "New goal", run: () => store.goals.sheet({ kind: "new", from: NO_WORDS }), icon: <Plus size={14} /> }} />}>
      {notice && <TreeItem id="goals-notice" name={notice} title={notice} className="tree-quiet" rowClassName="pl-2! h-auto! py-1! text-xs text-fg-secondary" row={<span className="line-clamp-4 whitespace-normal">{notice}</span>} />}
      {rows.map(({ goal, progress, waiting }) => {
        const asks = waiting ? `${waiting} ${waiting === 1 ? "waits" : "wait"} on you` : null;
        return (
          <TreeItem key={goal.id} id={`goal:${goal.id}`} name={rowName(goal.name, goal.share ? "shared with the team" : null, progress, asks)} title={[goal.name, goal.share ? "Shared with the team" : null, progress, asks].filter(Boolean).join("\n")}
            current={open === goal.id} rowClassName="min-h-8! pl-2!" onActivate={() => store.show({ kind: "goal", id: goal.id })}
            row={<>
              <GoalIcon aria-hidden size={14} className="shrink-0 text-fg-tertiary" />
              <span className="min-w-0 flex-1 truncate">{goal.name}</span>
              {goal.share && <Users aria-hidden size={12} className="shrink-0 text-fg-tertiary" />}
              {waiting > 0 ? <span className="flex shrink-0 items-center gap-1.5"><span className="size-1.5 rounded-full bg-warning" /><span className="font-mono text-[11px] text-warning tabular-nums">{waiting}</span></span>
                : goal.tasks.length > 0 && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums">{progress.replace(/ done$/, "").replace(" of ", "/")}</span>}
            </>} />
        );
      })}
    </TreeItem>
  );
}
