import { Button, ICON_TRIGGER_SM, Menu, MenuItem, OBJECT, Segmented, Select, StatusDot } from "@vixentio/ui";
import { ChevronDown, Ellipsis, EyeOff, ListChecks, Play, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { editTask, GOAL_LIMITS, GOAL_STATES, goalOf, goalRequests, goalStateLabel, moveTask, removeTask, setTaskState, unlinkRequest, type Goal, type GoalState } from "../model/goals.ts";
import { reorderKey } from "../model/workspaces.ts";
import { goalLocked, goalRequest } from "../goalStore.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { GoalSection } from "./GoalPage.tsx";
import type { GoalRow } from "./goalRows.ts";
import { Glyph } from "./PageTable.tsx";
import { rightPanel } from "./rightPanel.ts";
import { requestRows } from "./taskRows.ts";
import { useStore } from "./useStore.ts";

type Look = "list" | "board";
const TONES = { todo: "draft", working: "running", review: "review", done: "done" } as const;

/** Words that grow with what's in them: ↩ keeps them, ⇧↩ is a new line, Esc leaves them as they were. */
export function GrowingWords({ value, edit, label, placeholder, focus = false, keep, leave, limit = GOAL_LIMITS.task, className = "" }: {
  value: string; edit: (text: string) => void; label: string; placeholder?: string; focus?: boolean; limit?: number; className?: string;
  keep: () => void; leave?: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!field.current) return;
    field.current.style.height = "auto";
    field.current.style.height = `${field.current.scrollHeight}px`;
  }, [value]);
  useEffect(() => {
    if (!focus) return;
    field.current?.focus();
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [focus]);
  return (
    <textarea ref={field} rows={1} value={value} aria-label={label} placeholder={placeholder} maxLength={limit} onChange={(event) => edit(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && leave) { event.stopPropagation(); leave(); }
        else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); keep(); }
      }}
      onBlur={leave ? keep : undefined}
      className={`selectable block max-h-[33vh] w-full resize-none bg-transparent text-[13px] leading-[18px] text-fg outline-none placeholder:text-fg-tertiary ${className}`} />
  );
}

export function GoalTasks({ goal, rows }: { goal: Goal; rows: readonly GoalRow[] }) {
  const [{ goals }, store] = useStore();
  const [look, setLook] = useState<Look>("list");
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    store.goals.addTask(goal.id, text);
    setText("");
  };
  const full = goal.tasks.length >= GOAL_LIMITS.tasks, locked = goalLocked(goals, goal);
  return (
    <GoalSection title="Tasks" count={rows.length} actions={<>
      {!locked && !full && <AddRequest goal={goal} />}
      <Segmented<Look> label="Show tasks as" value={look} onChange={setLook} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />
    </>}>
      {!rows.length && (
        <EmptyState icon={ListChecks} title="No tasks yet" className="py-8">
          Write what has to happen, one task at a time. Start an agent on a task whenever you like, or add a request you already have.
        </EmptyState>
      )}
      {look === "list" ? <ul className="mt-0.5">{rows.map((row) => <TaskRow key={row.task.id} goal={goal} row={row} />)}</ul> : (
        <div className="mt-2 grid grid-cols-4 gap-3 overflow-x-auto pb-1 @max-[760px]:grid-cols-[repeat(4,200px)]">
          {GOAL_STATES.map((column) => {
            const cards = rows.filter((row) => row.state === column.id);
            return (
              <section key={column.id} aria-label={column.label} className="min-w-0">
                <h3 className="flex h-7 items-center gap-1.5 px-1 text-xs text-fg-secondary">{column.label}
                  <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{cards.length}</span></h3>
                <ul className="flex flex-col gap-2">{cards.map((row) => <TaskCard key={row.task.id} goal={goal} row={row} />)}</ul>
              </section>
            );
          })}
        </div>
      )}
      {!locked && !full && (
        <div className="mt-1 flex min-h-9 items-start gap-2.5 rounded-row px-2.5 py-2 focus-within:bg-hover">
          <Plus size={14} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />
          <GrowingWords value={text} edit={setText} label="Add a task" placeholder={goal.share ? "Add a task for the team…" : "Add a task…"} keep={add} />
          {text.trim() && <Button size="sm" className="shrink-0" title="Add it (↩)" onClick={add}>Add</Button>}
        </div>
      )}
    </GoalSection>
  );
}

function useTask(goal: Goal, row: GoalRow) {
  const [{ goals }, store] = useStore();
  const { task, request, item } = row;
  return {
    locked: goalLocked(goals, goal), store,
    open: request ? () => store.show({ kind: "thread", id: request.id }) : item ? () => store.openWork(item) : null,
    start: () => store.goals.begin(goal.id, task.id),
    change: (edit: (goal: Goal) => Goal) => store.goals.change(goal.id, edit),
  };
}

/** The state, as a picker: a request's own is followed unless the person sets another. */
function StatePicker({ goal, row }: { goal: Goal; row: GoalRow }) {
  const { locked, change } = useTask(goal, row);
  const linked = !!row.task.request;
  if (row.task.hidden) return <span className="flex h-6 w-24 shrink-0 items-center gap-1.5 px-1.5 text-xs text-fg-tertiary"><EyeOff size={12} aria-hidden />Hidden</span>;
  return (
    <Select<GoalState | "follow"> label={`State of “${row.task.text.split("\n")[0]}”`} size="sm" disabled={locked} width="w-44"
      value={linked && !row.byHand ? "follow" : row.state} onChange={(next) => change((each) => setTaskState(each, row.task.id, next === "follow" ? null : next))}
      triggerClassName="flex h-6 w-24 items-center gap-1.5 rounded-control px-1.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg"
      trigger={<><Glyph tone={TONES[row.state]} /><span className="min-w-0 flex-1 truncate text-left">{goalStateLabel(row.state)}</span><ChevronDown size={11} aria-hidden className="shrink-0 text-fg-tertiary" /></>}
      options={[...(linked ? [{ value: "follow" as const, label: "Follow the request" }] : []), ...GOAL_STATES.map((each) => ({ value: each.id, label: each.label }))]} />
  );
}

function TaskMenu({ goal, row, edit }: { goal: Goal; row: GoalRow; edit: () => void }) {
  const { locked, open, start, change } = useTask(goal, row);
  const { task } = row;
  const at = goal.tasks.findIndex((each) => each.id === task.id);
  return (
    <Menu label={`Actions for “${task.text.split("\n")[0]}”`} triggerClassName={ICON_TRIGGER_SM} trigger={<Ellipsis size={14} />} place="below-right" width="w-52">
      {open && <MenuItem onClick={open}>Open the request</MenuItem>}
      {(!task.request || row.missing) && !task.hidden && <MenuItem disabled={locked} onClick={start}>Start a request…</MenuItem>}
      {!task.hidden && <MenuItem disabled={locked} onClick={edit}>Edit the words</MenuItem>}
      <MenuItem disabled={locked || at === 0} onClick={() => change((each) => moveTask(each, task.id, -1))}>Move up<kbd className="ml-auto">⌥⇧↑</kbd></MenuItem>
      <MenuItem disabled={locked || at === goal.tasks.length - 1} onClick={() => change((each) => moveTask(each, task.id, 1))}>Move down<kbd className="ml-auto">⌥⇧↓</kbd></MenuItem>
      {task.request && <MenuItem disabled={locked} title="The request stays as it is" onClick={() => change((each) => unlinkRequest(each, task.request!))}>Take the request out</MenuItem>}
      {!task.hidden && <MenuItem disabled={locked} title={task.request ? "The request stays as it is" : undefined} onClick={() => change((each) => removeTask(each, task.id))}>Delete the task</MenuItem>}
    </Menu>
  );
}

/** What the row says under its words: the request's own state, and what's different about the task. */
function facts(goal: Goal, row: GoalRow): string[] {
  return [
    ...(row.request && goal.share && row.task.share !== goal.share && !row.item ? ["Its request isn’t shared with the team"] : []),
    ...(row.missing ? ["Its request isn’t on this computer or in the team’s list"] : []),
    ...(row.byHand ? [goal.share ? "Set by hand" : "Set by you"] : []),
  ];
}

function TaskWords({ goal, row, editing, stop }: { goal: Goal; row: GoalRow; editing: boolean; stop: () => void }) {
  const { open, change, locked, store } = useTask(goal, row);
  const [words, setWords] = useState(row.task.text);
  // What the words were when the person began: a teammate's change meanwhile is never written over.
  const start = useRef(row.task.text);
  useEffect(() => {
    if (editing && goal.share) return;
    start.current = row.task.text;
    setWords(row.task.text);
  }, [row.task.text, editing, goal.share]);
  if (editing && !locked && !row.task.hidden) {
    return <GrowingWords value={words} edit={setWords} label="The task’s words" focus leave={() => { setWords(row.task.text); stop(); }}
      keep={() => {
        if (words !== start.current && row.task.text !== start.current) store.goals.team.outdated(goal.id, { key: row.task.id, what: { kind: "task", name: row.task.text.split("\n")[0]!.slice(0, 80) } }, words);
        else if (words !== row.task.text) change((each) => editTask(each, row.task.id, words));
        stop();
      }} />;
  }
  const line = <span className={`line-clamp-2 text-[13px] leading-[18px] whitespace-pre-wrap wrap-anywhere ${row.task.hidden ? "text-fg-tertiary" : row.state === "done" ? "text-fg-secondary" : "text-fg"}`}>{row.task.text}</span>;
  return open ? <button type="button" title="Open the request" onClick={open} className="block max-w-full rounded-control text-left hover:underline hover:decoration-fg-tertiary hover:underline-offset-4">{line}</button> : line;
}

function Agents({ row }: { row: GoalRow }) {
  return <>{row.agents.slice(0, 4).map((kind) => <ProductMark key={kind} kind={kind} size={13} tone="quiet" />)}</>;
}

function TaskRow({ goal, row }: { goal: Goal; row: GoalRow }) {
  const { locked, open, start, change, store } = useTask(goal, row);
  const [editing, setEditing] = useState(false);
  const said = facts(goal, row);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = reorderKey(event);
    if (!step || locked || editing) return;
    event.preventDefault();
    change((each) => moveTask(each, row.task.id, step));
  };
  return (
    <li onKeyDown={onKeyDown}>
      <div className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-row pr-1.5 pl-1 hover:bg-hover">
        <StatePicker goal={goal} row={row} />
        <span className="min-w-0 flex-1 py-1.5" onDoubleClick={() => !open && !row.task.hidden && setEditing(true)}>
          <TaskWords goal={goal} row={row} editing={editing} stop={() => setEditing(false)} />
          {said.length > 0 && <span className="block truncate text-xs text-fg-tertiary">{said.join(". ")}</span>}
        </span>
        {row.word && <span className="max-w-40 shrink-0 text-xs"><StatusDot {...row.word} /></span>}
        {row.checks && <span className="shrink-0 text-xs @max-[860px]:hidden"><StatusDot {...row.checks} /></span>}
        {row.pull && <span className="shrink-0 font-mono text-[11px] text-fg-secondary tabular-nums">#{row.pull.number}</span>}
        {row.agents.length > 0 && <span className="flex shrink-0 items-center gap-1 text-fg-tertiary"><Agents row={row} /></span>}
        {row.where && <span className="w-24 shrink-0 truncate text-right text-xs text-fg-tertiary @max-[620px]:hidden" title={row.where}>{row.where}</span>}
        {!row.task.request && !row.task.hidden && row.state !== "done" && (
          <Button size="sm" disabled={locked} className="shrink-0" title="Opens New request with these words, to choose the agent and send it" onClick={start}><Play size={10} fill="currentColor" aria-hidden />Start</Button>
        )}
        <TaskMenu goal={goal} row={row} edit={() => setEditing(true)} />
      </div>
      {row.lanes.length > 0 && (
        <ul aria-label="Its agents" className="mb-1 ml-[108px] border-l border-hairline pl-2.5">
          {row.lanes.map((lane) => (
            <li key={lane.key}>
              <button type="button" onClick={() => rightPanel.goTo(store, lane.request, lane.thread)} className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-row pr-9 pl-1.5 text-left text-xs hover:bg-hover">
                <ProductMark kind={lane.agent} size={12} tone="quiet" />
                <span className="min-w-0 flex-1 truncate text-fg-secondary">{lane.name}</span>
                <span className="shrink-0"><StatusDot {...lane.word} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function TaskCard({ goal, row }: { goal: Goal; row: GoalRow }) {
  const { locked, start } = useTask(goal, row);
  const [editing, setEditing] = useState(false);
  const said = facts(goal, row);
  return (
    <li className={`${OBJECT} min-w-0 p-2.5`}>
      <TaskWords goal={goal} row={row} editing={editing} stop={() => setEditing(false)} />
      {(row.word || said.length > 0) && <p className="mt-1.5 text-xs text-fg-tertiary">{row.word ? <StatusDot {...row.word} /> : said.join(". ")}</p>}
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-fg-tertiary">
        <Agents row={row} />
        <span className="min-w-0 flex-1 truncate">{row.where}</span>
        {row.pull && <span className="font-mono text-[11px] tabular-nums">#{row.pull.number}</span>}
        {!row.task.request && !row.task.hidden && row.state !== "done" && <Button size="sm" disabled={locked} onClick={start}>Start</Button>}
        <TaskMenu goal={goal} row={row} edit={() => setEditing(true)} />
      </div>
    </li>
  );
}

const SHOWN = 40;

/** A request that's already there, into this goal: one goal at most, so one of another goal's says which. */
function AddRequest({ goal }: { goal: Goal }) {
  const [state, store] = useStore();
  const { requests, order, work, account, goals } = state;
  const rows = useMemo(() => {
    const mine = new Set(goalRequests(goal));
    const here = order.flatMap((id) => (requests[id] && !requests[id].archived ? [requests[id]] : []));
    return requestRows(here, account?.signedIn ? work.items : [], account?.userId ?? null).flatMap((row) => {
      const request = row.open.kind === "request" ? requests[row.open.id] : undefined;
      const add = request ? goalRequest(request) : row.open.kind === "work" ? { id: row.open.item.id, share: row.open.item.share, title: row.title } : null;
      return add && !mine.has(add.id) ? [{ add, title: row.title, project: row.project, other: goalOf(goals.list, add.id)?.name ?? null }] : [];
    }).slice(0, SHOWN);
  }, [goal, goals.list, requests, order, work.items, account]);
  return (
    <Menu label="Add a request to this goal" triggerClassName="flex h-6 items-center gap-1 rounded-control px-1.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg"
      trigger={<><Plus size={12} aria-hidden />Add a request</>} place="below-right" width="w-80" panelClassName="max-h-80 overflow-auto">
      {rows.map(({ add, title, project, other }) => (
        <MenuItem key={add.id} disabled={!!other} title={other ? `In “${other}”. A request belongs to one goal.` : title} onClick={() => store.goals.add(goal.id, add)}>
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="max-w-28 shrink-0 truncate text-xs text-fg-tertiary">{other ? `In ${other}` : project}</span>
        </MenuItem>
      ))}
      {!rows.length && <p className="px-2 py-1.5 text-xs text-fg-secondary">Every request is already in this goal, or there are none yet.</p>}
    </Menu>
  );
}
