import { useWindow } from "@vixentio/ui/window";
import { BusyRing, Button, StatusDot, type Tone } from "@vixentio/ui";
import { Bot, Check, ChevronRight, Circle, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { canStop, currentTodo, READ_ONLY_WORK, STEP_LIMIT, STOPPABLE_WORK, subagentSteps, todoProgress, WORK_WORDS, type BackgroundWork, type TodoList, type WorkState, type WorkStep } from "../model/agentWork.ts";
import type { ChatItem } from "../model/thread.ts";
import { ToolRow } from "./Events.tsx";
import { Markdown } from "./Markdown.tsx";
import { elapsed, toolDuration } from "./selectors.ts";

// Under the lane's latest turn, over its composer: the agent's to-do list as a checklist that updates in place, and
// the subagents and background commands it started, each with its state and time (model/agentWork.ts). A command the
// agent says still runs has a Stop when the engine can ask for it; the rest are read-only, and the last line says so.
// A subagent says what it is doing now, and opens to its own steps and what it reported.

const TONE: Record<WorkState, Tone> = {
  running: "running", started: "done", done: "done", failed: "failed", stopped: "done", denied: "failed", unknown: "waiting",
};

function useNow(ticking: boolean): number {
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [ticking, win]);
  return now;
}

export function TodoChecklist({ todos, working }: { todos: TodoList; working: boolean }) {
  const open = todos.items.some((item) => item.status !== "completed");
  const now = currentTodo(todos.items);
  return (
    <details className="group/todos" open={open || undefined} aria-label="The agent’s to-do list">
      <summary className="flex min-h-7 cursor-default list-none items-center gap-2 rounded-row px-2.5 text-xs text-fg-secondary hover:bg-hover [&::-webkit-details-marker]:hidden">
        <ChevronRight size={12} aria-hidden className="shrink-0 text-fg-tertiary transition-transform duration-150 group-open/todos:rotate-90" />
        <span className="shrink-0 text-fg">To-dos</span>
        <span className="shrink-0">{todoProgress(todos.items)}</span>
        {now && <span className="min-w-0 truncate text-fg-tertiary">· {now.text}</span>}
      </summary>
      <ol className="selectable px-2.5 pb-1">
        {todos.items.map((item, index) => (
          <li key={index} className="flex min-h-6 items-start gap-2 py-0.5 text-[13px]">
            <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
              {item.status === "completed" ? <Check size={13} aria-hidden className="text-fg-tertiary" />
                : item.status === "inProgress" ? (working ? <BusyRing /> : <Circle size={9} aria-hidden className="fill-current text-accent" />)
                : <Circle size={11} aria-hidden className="text-fg-tertiary" />}
            </span>
            <span className={item.status === "completed" ? "text-fg-tertiary line-through" : item.status === "inProgress" ? "text-fg" : "text-fg-secondary"}>
              <span className="sr-only">{item.status === "completed" ? "Done: " : item.status === "inProgress" ? "In progress: " : "To do: "}</span>
              {item.text}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** A subagent's own steps, the newest ones, and what it told its agent at the end. */
function SubagentWork({ steps, report, running }: { steps: readonly WorkStep[]; report?: string; running: boolean }) {
  const shown = steps.slice(-STEP_LIMIT);
  const earlier = steps.length - shown.length;
  return (
    <div className="max-h-64 overflow-x-hidden overflow-y-auto pr-1 pb-1.5 pl-6">
      {earlier > 0 && <p className="text-xs text-fg-tertiary">{earlier} earlier {earlier === 1 ? "step" : "steps"}, in the conversation.</p>}
      {shown.length > 0 && <ol aria-label="Its steps">{shown.map((step) => <li key={step.id}><ToolRow tool={step} active={running} /></li>)}</ol>}
      {report && (
        <section aria-label="Its result" className="selectable pt-1 text-[13px] text-fg">
          <p className="text-xs text-fg-tertiary">Result</p>
          <Markdown text={report} />
        </section>
      )}
    </div>
  );
}

export function BackgroundWorkList({ work, items = [], onStop }: { work: BackgroundWork[]; items?: readonly ChatItem[]; onStop?: (id: string) => Promise<void> }) {
  const now = useNow(work.some((item) => item.state === "running"));
  const steps = useMemo(() => subagentSteps(items), [items]);
  const [stopping, setStopping] = useState<readonly string[]>([]);
  async function stop(id: string) {
    setStopping((ids) => [...ids, id]);
    await onStop?.(id);
    setStopping((ids) => ids.filter((other) => other !== id));
  }
  return (
    <section aria-label="Subagents and background commands" className="px-2.5 pb-1">
      <ul>
        {work.map((item) => {
          const Icon = item.kind === "subagent" ? Bot : SquareTerminal;
          const time = item.state === "running" && item.at !== undefined ? elapsed({ started: item.at, ended: null }, now)
            : item.durationMs !== undefined ? toolDuration(item.durationMs) : null;
          const row = "flex min-h-7 min-w-0 items-center gap-2 text-[13px] text-fg-secondary";
          const line = (
            <>
              {item.state === "running" ? <BusyRing /> : <Icon size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
              <span className="shrink-0">{item.kind === "subagent" ? "Subagent" : "Background"}</span>
              {item.kind === "subagent" ? (
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <code className="shrink-0 font-mono text-xs text-fg">{item.name}</code>
                  {item.detail && <span className="truncate text-fg" title={item.detail}>{item.detail}</span>}
                </span>
              ) : <code className="truncate font-mono text-xs text-fg" title={item.name}>{item.name}</code>}
              <span className="ml-auto flex shrink-0 items-center gap-2 pl-3">
                <StatusDot tone={TONE[item.state]} word={WORK_WORDS[item.state]} className="text-xs" />
                {time && <span aria-hidden={item.state === "running" || undefined} className="font-mono text-[11px] text-fg-tertiary tabular-nums">{time}</span>}
                {onStop && canStop(item) && (
                  <Button size="sm" disabled={stopping.includes(item.id)} aria-busy={stopping.includes(item.id)} aria-label={`Stop ${item.name}`} onClick={() => void stop(item.id)}>Stop</Button>
                )}
              </span>
            </>
          );
          const own = steps.get(item.id) ?? [];
          if (item.kind !== "subagent" || (!own.length && !item.report)) return <li key={item.id} className={row}>{line}</li>;
          const latest = item.state === "running" ? own.at(-1) : undefined;
          return (
            <li key={item.id}>
              <details className="group/subagent">
                <summary className={`${row} -mx-1 cursor-default list-none rounded-row px-1 hover:bg-hover [&::-webkit-details-marker]:hidden`}>
                  {line}
                  <ChevronRight size={12} aria-hidden className="shrink-0 text-fg-tertiary transition-transform duration-150 group-open/subagent:rotate-90" />
                </summary>
                <SubagentWork steps={own} report={item.report} running={item.state === "running"} />
              </details>
              {latest && <p className="truncate pb-1 pl-6 text-xs text-fg-tertiary" title={latest.summary}>{latest.succeeded === undefined && latest.allowed !== false ? "Now" : "Last step"}: {latest.summary}</p>}
            </li>
          );
        })}
      </ul>
      <p className="pb-0.5 text-[11px] text-fg-tertiary">{onStop && work.some(canStop) ? STOPPABLE_WORK : READ_ONLY_WORK}</p>
    </section>
  );
}

/** Both, in one quiet object over the composer; nothing when the agent started neither. */
export function AgentWork({ todos, work, items, working, onStop }: { todos?: TodoList; work?: BackgroundWork[]; items?: readonly ChatItem[]; working: boolean; onStop?: (id: string) => Promise<void> }) {
  if (!todos && !work?.length) return null;
  return (
    <div className="mb-2 flex flex-col gap-0.5 rounded-panel border border-hairline bg-surface-raised py-1">
      {todos && <TodoChecklist todos={todos} working={working} />}
      {!!work?.length && <BackgroundWorkList work={work} items={items} onStop={onStop} />}
    </div>
  );
}
