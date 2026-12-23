// What an agent keeps going beside its conversation (engine `toolDetailV1`, `thread.activity` of kind `detail`): its
// to-do list, the subagents it starts and the commands it leaves running in the background. The engine reads them
// from the tool calls themselves (Claude Code's TodoWrite, Task and `run_in_background`; Gemini's write_todos), bounded
// and redacted, and sends one right after the call's `tool` activity. Pure: the thread folds them in here, and the lane
// draws them. Nothing is guessed: what a background command does after it started is shown only when the agent says so
// (`backgroundStopV1`, kind `background`; Claude Code does), and only such a one can be stopped on its own. A subagent's
// own tool calls are ordinary items of the conversation; the engine names the subagent each belongs to and passes on
// what it reported (`subagentStepsV1`, kinds `subagentStep` and `subagentReport`).

import { duration, timestamp, type ChatItem } from "./thread.ts";

export type TodoStatus = "pending" | "inProgress" | "completed";

export interface TodoItem {
  text: string;
  status: TodoStatus;
}

/** The agent's to-do list as it last wrote it: each new list replaces the one before, in place. */
export interface TodoList {
  /** The tool call that wrote it. */
  id: string;
  at?: number;
  items: TodoItem[];
}

/**
 * A subagent or a background command, by the tool call that started it.
 * - running: a subagent still working (its call hasn't returned); a background command whose call hasn't returned, or
 *   that the agent says still runs (`reported`).
 * - started: a background command that started; the agent CLI reports nothing more about it.
 * - done, failed: a subagent's call returned (or failed), or the agent says the command ended so.
 * - stopped: the command was stopped, by the person or by the agent.
 * - denied: the call was refused, so nothing ran.
 * - unknown: it was running when the turn ended or Vix Code restarted, so what happened next isn't known here.
 */
export type WorkState = "running" | "started" | "done" | "failed" | "stopped" | "denied" | "unknown";

export interface BackgroundWork {
  id: string;
  kind: "subagent" | "shell";
  /** A subagent's type ("general-purpose"); a command's words. */
  name: string;
  /** A subagent's task; empty for a command. */
  detail: string;
  at?: number;
  state: WorkState;
  durationMs?: number;
  /** A command whose agent says how it goes. */
  reported?: true;
  /** What a subagent told its agent when it finished. */
  report?: string;
}

export const TODO_LIMIT = 50;
export const WORK_LIMIT = 20;
/** The steps shown of one subagent, the newest. */
export const STEP_LIMIT = 50;
const TEXT = { todo: 300, name: 100, detail: 300, command: 600, report: 4_000 } as const;

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const words = (value: unknown, limit: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");
const STATUSES: readonly TodoStatus[] = ["pending", "inProgress", "completed"];
const STATES: readonly WorkState[] = ["running", "started", "done", "failed", "stopped", "denied", "unknown"];

function todos(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, TODO_LIMIT).flatMap((entry) => {
    const raw = object(entry);
    const text = words(raw?.text, TEXT.todo);
    if (!text) return [];
    const status = STATUSES.includes(raw?.status as TodoStatus) ? (raw!.status as TodoStatus) : "pending";
    return [{ text, status }];
  });
}

/** A `detail` activity's content, checked: a to-do list, or a subagent or command that started. Null when it's none. */
export function parseDetail(params: Raw): { todos: TodoItem[] } | { work: Omit<BackgroundWork, "id" | "at" | "state"> } | null {
  if (Array.isArray(params.todos)) {
    const list = todos(params.todos);
    return list.length ? { todos: list } : null;
  }
  const subagent = object(params.subagent);
  if (subagent) {
    const name = words(subagent.name, TEXT.name) || "general-purpose";
    return { work: { kind: "subagent", name, detail: words(subagent.description, TEXT.detail) } };
  }
  const background = object(params.background);
  const command = words(background?.command, TEXT.command);
  return command ? { work: { kind: "shell", name: command, detail: "" } } : null;
}

type Work = Pick<{ todos?: TodoList; background?: BackgroundWork[] }, "todos" | "background">;

/** The thread's work with one `detail` activity folded in. Unknown or empty details change nothing (`null`). */
export function withDetail<T extends Work>(thread: T, id: string, params: Raw): T | null {
  const detail = id ? parseDetail(params) : null;
  if (!detail) return null;
  const at = timestamp(params.at);
  if ("todos" in detail) return { ...thread, todos: { id, ...at, items: detail.todos } };
  const others = (thread.background ?? []).filter((work) => work.id !== id);
  const next: BackgroundWork = { id, ...at, ...detail.work, state: "running" };
  return { ...thread, background: [...others, next].slice(-WORK_LIMIT) };
}

function updateWork<T extends Work>(thread: T, id: string, change: (work: BackgroundWork) => BackgroundWork): T | null {
  const list = thread.background;
  const index = list?.findIndex((work) => work.id === id) ?? -1;
  if (!list || index < 0) return null;
  const next = list.slice();
  next[index] = change(list[index]!);
  return { ...thread, background: next };
}

/** The guard refused the call that would have started it: nothing runs. */
export function workDecided<T extends Work>(thread: T, id: string, allowed: boolean): T | null {
  return allowed ? null : updateWork(thread, id, (work) => ({ ...work, state: "denied" }));
}

/** Its call returned: a subagent finished (or failed); a background command started, and nothing more is reported. */
export function workFinished<T extends Work>(thread: T, id: string, succeeded: boolean, durationMs: unknown): T | null {
  return updateWork(thread, id, (work) => {
    if (work.state === "denied" || work.reported) return work;
    if (work.kind === "shell") return { ...work, state: succeeded ? "started" : "failed" };
    return { ...work, state: succeeded ? "done" : "failed", ...duration(durationMs) };
  });
}

const REPORTED: Record<string, WorkState> = { running: "running", completed: "done", failed: "failed", stopped: "stopped" };

/** The agent says how a background command goes. One that ended stays ended. */
export function workReported<T extends Work>(thread: T, id: string, state: unknown): T | null {
  const said = typeof state === "string" && Object.hasOwn(REPORTED, state) ? REPORTED[state]! : null;
  const work = thread.background?.find((item) => item.id === id);
  if (!said || work?.kind !== "shell" || work.state === "denied" || (work.reported && work.state !== "running")) return null;
  return updateWork(thread, id, (item) => ({ ...item, state: said, reported: true }));
}

/** What a subagent told its agent when it finished, its lines kept. */
export function workReport<T extends Work>(thread: T, id: string, value: unknown): T | null {
  const report = reportOf(value);
  if (!report || thread.background?.find((work) => work.id === id)?.kind !== "subagent") return null;
  return updateWork(thread, id, (work) => ({ ...work, report }));
}

const reportOf = (value: unknown): string => (typeof value === "string" ? value.trim().slice(0, TEXT.report) : "");

export type WorkStep = Extract<ChatItem, { kind: "tool" }>;

/** Each subagent's own tool calls, oldest first, by the id of the call that started it. */
export function subagentSteps(items: readonly ChatItem[]): Map<string, WorkStep[]> {
  const steps = new Map<string, WorkStep[]>();
  for (const item of items) {
    if (item.kind !== "tool" || !item.subagent) continue;
    const own = steps.get(item.subagent);
    if (own) own.push(item);
    else steps.set(item.subagent, [item]);
  }
  return steps;
}

/** Whether Vix Code can stop it on its own: a command the agent says runs now. */
export const canStop = (work: BackgroundWork): boolean => work.kind === "shell" && work.reported === true && work.state === "running";

/** When the agent's turn ends, what still ran under it has ended with it: a subagent (its call can't outlive the run)
 *  and a command the agent was reporting on. */
export function turnOver<T extends Work>(thread: T): T {
  const cut = (work: BackgroundWork) => work.state === "running" && (work.kind === "subagent" || work.reported === true);
  if (!thread.background?.some(cut)) return thread;
  return { ...thread, background: thread.background.map((work) => (cut(work) ? { ...work, state: "unknown" as const } : work)) };
}

/** Saved work read back after a restart: checked and bounded, and whatever was running is no longer known. */
export function restoredWork(todosValue: unknown, workValue: unknown): Work {
  const out: Work = {};
  const list = object(todosValue);
  const items = todos(list?.items);
  if (list && typeof list.id === "string" && list.id && items.length) out.todos = { id: list.id.slice(0, 200), ...timestamp(list.at), items };
  if (Array.isArray(workValue)) {
    const work = workValue.slice(-WORK_LIMIT).flatMap((entry): BackgroundWork[] => {
      const raw = object(entry);
      const id = typeof raw?.id === "string" ? raw.id.slice(0, 200) : "";
      const kind = raw?.kind === "subagent" || raw?.kind === "shell" ? raw.kind : null;
      const name = words(raw?.name, kind === "shell" ? TEXT.command : TEXT.name);
      if (!raw || !id || !kind || !name) return [];
      const saved = STATES.includes(raw.state as WorkState) ? (raw.state as WorkState) : "unknown";
      const state: WorkState = saved === "running" ? "unknown" : saved;
      return [{ id, kind, name, detail: words(raw.detail, TEXT.detail), ...timestamp(raw.at), state, ...duration(raw.durationMs),
        ...(kind === "subagent" && reportOf(raw.report) ? { report: reportOf(raw.report) } : {}) }];
    });
    if (work.length) out.background = work;
  }
  return out;
}

/** "2 of 5 done", the checklist's head. */
export function todoProgress(items: readonly TodoItem[]): string {
  const done = items.filter((item) => item.status === "completed").length;
  return `${done} of ${items.length} done`;
}

/** The item being worked on now, if the list says one. */
export const currentTodo = (items: readonly TodoItem[]): TodoItem | undefined => items.find((item) => item.status === "inProgress");

export const WORK_WORDS: Record<WorkState, string> = {
  running: "Running",
  started: "Started",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  denied: "Denied",
  unknown: "Not known",
};

/** Why a background item has no Stop, said once under the list. */
export const READ_ONLY_WORK =
  "Shown as the agent reported them. Vix Code can’t stop a subagent or a background command on its own: stop the agent to end them.";

/** The same line when one of the commands has a Stop. */
export const STOPPABLE_WORK =
  "Shown as the agent reported them. Stop ends one command and the agent goes on. A subagent ends only with its agent.";

/** The to-do list as plain text, for a mention in a message ("- [x] Write tests"). */
export function todoText(items: readonly TodoItem[]): string {
  return items.map((item) => `- [${item.status === "completed" ? "x" : item.status === "inProgress" ? "~" : " "}] ${item.text}`).join("\n");
}
