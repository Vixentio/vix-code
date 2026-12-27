import { Button, ICON_TRIGGER, PaneTabs, Select, StateGlyph } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { ChevronDown, FileDiff, PanelRightClose, PanelRightOpen } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { agentName } from "../model/agents.ts";
import { exchangeAt, exchangeNow } from "../model/exchange.ts";
import { firstLine } from "../model/queue.ts";
import { laneAgent, type Lane, type Request } from "../model/request.ts";
import { changesByAgent, groupOf, requestTasks, taskGroups, tasksByGroup, type RequestTask, type TaskGroupID } from "../model/requestTasks.ts";
import { THIS_HOST } from "../model/words.ts";
import { laneView } from "../terminal/laneView.ts";
import { agentRow } from "./agentRow.ts";
import { EmptyState } from "./EmptyState.tsx";
import { useOneByOne } from "./motion.ts";
import type { Frame } from "./Review.tsx";
import { rightPanel, type PanelList } from "./rightPanel.ts";
import { HOST, laneHost } from "./selectors.ts";
import { LaneFaces } from "./Team.tsx";
import { useStore } from "./useStore.ts";

/** The newest of the request's exchanges that has agents, and all of those that do. */
function withAgents(request: Request): { newest: number; all: number[] } {
  const now = exchangeNow(request);
  const all = Array.from({ length: now + 1 }, (_, index) => index).filter((index) => exchangeAt(request, index).lanes.length > 0);
  return { newest: all.at(-1) ?? now, all };
}

const isList = (tab: string): tab is PanelList => ["tasks", "agents", "changes"].includes(tab);

/** Beside the conversation of a request several agents work on: its tasks, its agents and what they changed, each a list
 *  that updates in place. A row opens that agent in the panel's own place, and Back returns here. The tasks and agents are
 *  those of the person's newest message; an earlier one's are a press away. */
export function RequestPanel({ request, onReview, onHide, leading, beside }: {
  request: Request;
  /** Review (or Compare, or the pull request), where there's something to review. */
  onReview?: { label: string; run: () => void };
  onHide: () => void;
  /** The window's own controls, when this panel is the first of the top row. */
  leading?: ReactNode;
  /** The window's terminals and browser tabs, then too. */
  beside?: Frame["beside"];
}) {
  const [{ agents: known }] = useStore();
  useSyncExternalStore(rightPanel.subscribe, rightPanel.version);
  const shown = rightPanel.list(request.id);
  const { newest, all } = withAgents(request), now = exchangeNow(request);
  // What the person chose to look at, until something new begins.
  const [chosen, choose] = useState<{ newest: number; at: number } | null>(null);
  const at = chosen?.newest === newest && all.includes(chosen.at) ? chosen.at : newest;
  const view = exchangeAt(request, at);
  const groups = taskGroups(view);
  const changes = changesByAgent(request);
  // A plan just made: its tasks go into the list one after another, so it's clear what it became.
  const { shown: count, animated } = useOneByOne(view.lanes.length, rightPanel.isNew(request.id), () => rightPanel.shown(request.id));
  const there = new Set(view.lanes.slice(0, count));
  const has = (task: RequestTask) => task.lanes.some((lane) => there.has(lane));
  return (
    <section className="@container flex h-full min-h-0 flex-col" aria-label="The request’s tasks and agents">
      {/* A very narrow panel (large text): the names stay whole and their counts go. */}
      <PaneTabs<string> label="Tasks and agents" value={shown} onChange={(tab) => (isList(tab) ? rightPanel.show(request.id, tab) : beside?.choose(tab))} drag leading={leading} className="[&>div:has([role=tablist])]:pl-2.5 @max-[17rem]:[&_[data-count]]:hidden @max-[17rem]:[&_[role=tab]]:px-1.5"
        tabs={[{ value: "tasks", label: "Tasks", count: requestTasks(view).filter(has).length }, { value: "agents", label: "Agents", count }, { value: "changes", label: "Changes", count: changes.count ?? undefined }, ...beside?.tabs ?? []]}
        trailing={<Tooltip><button type="button" data-panel-hide="" className={ICON_TRIGGER} aria-label="Hide tasks and agents" onClick={onHide}><PanelRightClose size={15} aria-hidden /></button></Tooltip>} />
      <div role="tabpanel" aria-label={shown === "tasks" ? "Tasks" : shown === "agents" ? "Agents" : "Changes"} className="min-h-0 flex-1 overflow-y-auto pb-4">
        {shown !== "changes" && all.length > 1 && (
          <div className="px-2.5 pt-3">
            <Select label="Which message’s tasks" value={at} onChange={(next) => choose({ newest, at: next })} width="w-64" title={exchangeAt(request, at).instruction}
              triggerClassName="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-row px-2 text-left text-xs text-fg-secondary hover:bg-hover hover:text-fg"
              trigger={<><span className="min-w-0 flex-1 truncate">{at === now ? "Newest" : at === newest ? "Before this" : "Earlier"}: {firstLine(view.instruction)}</span><ChevronDown size={12} aria-hidden className="shrink-0" /></>}
              options={all.toReversed().map((index) => ({ value: index, label: firstLine(exchangeAt(request, index).instruction) }))} />
          </div>
        )}
        {shown === "changes" ? <Changes request={request} changes={changes.agents} onReview={onReview} /> : shown === "tasks" ? (
          tasksByGroup(view).map((group) => ({ ...group, tasks: group.tasks.filter(has) })).filter(({ tasks }) => tasks.length).map(({ id, label, tasks }) => (
            <section key={id} aria-labelledby={`${request.id}-${id}`} className="px-2.5 pt-4">
              <GroupHead id={`${request.id}-${id}`} label={label} count={tasks.length} />
              <ol>
                {tasks.map((task) => task.lanes.length > 1
                  ? <SharedTask key={task.id} enters={animated} request={view} task={task} group={id} />
                  : <Row key={task.id} enters={animated} request={view} lane={task.lanes[0]!} task={task.title} aside={null} />)}
              </ol>
            </section>
          ))
        ) : groups.map((group) => ({ ...group, lanes: group.lanes.filter((lane) => there.has(lane)) })).filter(({ lanes }) => lanes.length).map(({ id, label, lanes }) => (
          <section key={id} aria-labelledby={`${request.id}-${id}`} className="px-2.5 pt-4">
            <GroupHead id={`${request.id}-${id}`} label={label} count={lanes.length} />
            <ol>
              {lanes.map((lane) => <Row key={lane.id} enters={animated} request={view} lane={lane} task={null} aside={`${agentName(laneAgent(lane), known)}, ${place(request, lane)}`} />)}
            </ol>
          </section>
        ))}
      </div>
    </section>
  );
}

const place = (request: Request, lane: Lane) => {
  const host = laneHost(request, lane);
  return host === HOST ? THIS_HOST.inSentence : host;
};

function GroupHead({ id, label, count }: { id: string; label: string; count: number }) {
  return <h2 id={id} className="flex gap-1.5 px-2 pb-1 text-xs"><span className="font-semibold">{label}</span><span className="text-fg-tertiary tabular-nums">{count}</span></h2>;
}

function Lines({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return (
    <span className="flex shrink-0 gap-1.5 text-xs tabular-nums">
      {added > 0 && <span className="text-success"><span className="sr-only">Lines added </span>+{added}</span>}
      {removed > 0 && <span className="text-danger"><span className="sr-only">Lines removed </span>−{removed}</span>}
    </span>
  );
}

/** A task several agents work on: what it is, then each of them with what it does now. */
function SharedTask({ request, task, group, enters }: { request: Request; task: RequestTask; group: TaskGroupID; enters: boolean }) {
  // It stands where the agent that put it in this group does.
  const at = task.lanes.find((lane) => groupOf(request, lane) === group) ?? task.lanes[0]!;
  return (
    <li className={enters ? "animate-vx-enter" : undefined}>
      <div className="grid grid-cols-[14px_minmax(0,1fr)_auto] gap-x-2.5 px-2 pt-2 pb-0.5">
        <StateGlyph kind={agentRow(request, at).state.tone} className="mt-[3px]" />
        <strong className="line-clamp-2 min-w-0 font-semibold">{task.title}</strong>
        <span className="text-xs leading-5 text-fg-tertiary">{task.lanes.length} agents</span>
      </div>
      <ol className="ml-6" aria-label={`Agents on ${task.title}`}>
        {task.lanes.map((lane) => <Row key={lane.id} enters={false} request={request} lane={lane} task={null} aside={null} />)}
      </ol>
    </li>
  );
}

/** One agent, as its task (what it was asked, then who does it) or as itself (its program and where it runs). Under
 *  either, what it does now. */
function Row({ request, lane, task, aside, enters }: { request: Request; lane: Lane; enters: boolean; task: string | null; aside: string | null }) {
  const [state, store] = useStore();
  const paused = state.laneControls[lane.threadId]?.pause === "held";
  const { name, state: status, doing, code, added, removed } = agentRow(request, lane, paused);
  // Its words fade in once when its state changes; one that was so when it was first drawn stays still.
  const first = useRef(status.word);
  const changed = first.current !== status.word;
  return (
    <li className={enters ? "animate-vx-enter" : undefined}>
      <button type="button" data-agent-row={lane.threadId} title={task && lane.brief !== task ? lane.brief : undefined} onClick={() => rightPanel.openAgent(store, request.id, lane.threadId)}
        className="grid w-full grid-cols-[14px_minmax(0,1fr)_auto] gap-x-2.5 rounded-row p-2 text-left hover:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] focus-visible:outline-none">
        <StateGlyph kind={paused ? "paused" : status.tone} className="mt-[3px]" />
        <span className="flex min-w-0 items-center gap-2">
          <strong className={`font-semibold ${task ? "line-clamp-2" : "truncate"}`}>{task ?? name}</strong>
          {request.cloud && !task && <LaneFaces lane={lane} />}
        </span>
        {aside ? <span className="max-w-44 truncate text-xs leading-5 text-fg-tertiary">{aside}</span> : <span className="leading-5"><Lines added={added} removed={removed} /></span>}
        <span key={status.word} className={`col-span-2 col-start-2 flex min-w-0 gap-2 text-xs text-fg-secondary ${changed ? "animate-vx-fade" : ""}`}>
          {task && task !== name && <span className="max-w-[45%] shrink-0 truncate text-fg-tertiary">{name}</span>}
          <span className="min-w-0 truncate"><span className="sr-only">{status.word}. </span>{doing}{code && <> <code className="font-mono text-[11px]">{code}</code></>}</span>
        </span>
      </button>
    </li>
  );
}

/** What each agent changed, a file a row; a file opens in its agent's Changes. */
function Changes({ request, changes, onReview }: { request: Request; changes: ReturnType<typeof changesByAgent>["agents"]; onReview?: { label: string; run: () => void } }) {
  const [, store] = useStore();
  const open = (lane: Lane, file?: string) => {
    laneView.setTab(lane.threadId, lane.thread?.cloud ? "Activity" : "Diff");
    if (file) laneView.openFile(lane.threadId, file);
    rightPanel.openAgent(store, request.id, lane.threadId);
  };
  return <>
    {onReview && <div className="px-4 pt-3"><Button className="w-full dark:border dark:border-edge" onClick={onReview.run}><FileDiff size={14} aria-hidden />{onReview.label}</Button></div>}
    {!changes.length && <EmptyState size="column" icon={FileDiff} title="No changed files yet" className="px-6 pt-12 pb-6">Each file the agents change is listed here.</EmptyState>}
    {changes.map(({ lane, files, added, removed }) => (
      <section key={lane.id} aria-label={lane.name} className="px-2.5 pt-4">
        <h2 className="flex items-center gap-2 px-2 pb-1 text-xs">
          <button type="button" className="min-w-0 truncate font-semibold hover:underline" onClick={() => open(lane)}>{lane.name}</button>
          <span className="ml-auto"><Lines added={added} removed={removed} /></span>
        </h2>
        <ul>
          {files.map((file) => {
            const slash = file.lastIndexOf("/");
            return (
              <li key={file}>
                <button type="button" title={file} onClick={() => open(lane, file)}
                  className="flex h-7 w-full min-w-0 items-center gap-2 rounded-row px-2 text-left hover:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] focus-visible:outline-none">
                  <span className="max-w-[70%] shrink-0 truncate">{file.slice(slash + 1)}</span>
                  {slash > 0 && <span className="min-w-0 truncate text-xs text-fg-tertiary">{file.slice(0, slash)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    ))}
  </>;
}

/** Brings the panel back, at the conversation's top right, where it hides to. */
export function TasksToggle({ request, onShow }: { request: Request; onShow: () => void }) {
  return (
    <button type="button" aria-expanded={false} data-panel-show="" onClick={onShow} title="Show tasks and agents"
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 text-[13px] text-fg-secondary hover:bg-hover hover:text-fg">
      <PanelRightOpen size={15} aria-hidden />Tasks <span className="text-fg-tertiary tabular-nums">{requestTasks(exchangeAt(request, withAgents(request).newest)).length}</span>
    </button>
  );
}
