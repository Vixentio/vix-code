// Goals (docs/goals.md): one outcome that takes several requests, with its tasks and notes. Kept on this computer by
// Rust (src-tauri/src/goals.rs). Pure: every change makes a new goal, and a request's state is read from the request
// each time, never stored here.

export type GoalState = "todo" | "working" | "review" | "done";
export const GOAL_STATES: readonly { id: GoalState; label: string }[] = [
  { id: "todo", label: "To do" },
  { id: "working", label: "Working" },
  { id: "review", label: "In review" },
  { id: "done", label: "Done" },
];
export const goalStateLabel = (state: GoalState) => GOAL_STATES.find((each) => each.id === state)!.label;

export type NoteKind = "note" | "plan" | "decision" | "finding";
export const NOTE_KINDS: readonly { id: NoteKind; label: string }[] = [
  { id: "note", label: "Note" },
  { id: "plan", label: "Plan" },
  { id: "decision", label: "Decision" },
  { id: "finding", label: "Finding" },
];
export const noteKindLabel = (kind: NoteKind) => NOTE_KINDS.find((each) => each.id === kind)!.label;

export interface GoalTask {
  id: string;
  /** The person's words; a request added to the goal starts with its title. */
  text: string;
  /** The request that does it: its id here, which is also its id on the team's server. */
  request: string | null;
  /** The team it's shared with, so a teammate's request is found in the team's list. */
  share: string | null;
  /** Set by hand; null follows the request (or To do, without one). */
  set: GoalState | null;
  /** Of a shared goal: it follows a request this person may not see, so nothing else about it is known. */
  hidden?: true;
}

export interface GoalNote {
  id: string;
  title: string;
  /** Markdown. */
  text: string;
  kind: NoteKind;
  /** Goes with requests started in this goal. */
  include: boolean;
  /** The request it came from, and the message (a chat item's id), so a result is offered once. */
  from: { request: string; item: string } | null;
  at: number;
  /** Of a shared goal: only on this computer until the person shares it. */
  here?: true;
}

export interface Goal {
  id: string;
  name: string;
  outcome: string;
  /** A day, `YYYY-MM-DD`. */
  due: string | null;
  /** A project on this computer. */
  project: string | null;
  at: number;
  tasks: readonly GoalTask[];
  notes: readonly GoalNote[];
  /** Results the person didn't want kept (`findingKey`). */
  skipped: readonly string[];
  /** Absent without one. */
  limit?: GoalLimit;
  /** The team it's shared with (model/goalShare.ts); absent for a goal of this computer. */
  share?: string;
}

/** What the person lets the goal use (model/goalLimit.ts): dollars its agents report, requests, or both. */
export interface GoalLimit {
  dollars: number | null;
  requests: number | null;
  /** What requests gone from the goal had reported, and how many they were: removing one makes no room. */
  spent: number;
  started: number;
}

/** The same bounds as Rust's (goals.rs). */
export const GOAL_LIMITS = { goals: 100, tasks: 200, notes: 100, skipped: 200, name: 120, outcome: 4_000, task: 4_000, title: 120, note: 20_000 } as const;

const line = (text: string, limit: number) => text.replace(/\s+/gu, " ").trim().slice(0, limit).trim();
const words = (text: string, limit: number) => text.trim().slice(0, limit);

/** A day a calendar has, or null. */
export function goalDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value ? null : value;
}

export interface GoalWords { name: string; outcome: string; due: string | null; project: string | null }

export function newGoal(id: string, from: GoalWords, at: number): Goal | null {
  const name = line(from.name, GOAL_LIMITS.name);
  if (!name) return null;
  return { id, name, outcome: words(from.outcome, GOAL_LIMITS.outcome), due: goalDay(from.due), project: from.project, at, tasks: [], notes: [], skipped: [] };
}

/** New words for the goal; a blank name leaves the old one. */
export function editGoal(goal: Goal, change: Partial<GoalWords>): Goal {
  return {
    ...goal,
    name: change.name === undefined ? goal.name : line(change.name, GOAL_LIMITS.name) || goal.name,
    outcome: change.outcome === undefined ? goal.outcome : words(change.outcome, GOAL_LIMITS.outcome),
    due: change.due === undefined ? goal.due : goalDay(change.due),
    project: change.project === undefined ? goal.project : change.project,
  };
}

/** A new limit keeps what gone requests used; null takes it off. */
export function setLimit(goal: Goal, limit: Pick<GoalLimit, "dollars" | "requests"> | null): Goal {
  const { limit: before, ...rest } = goal;
  return limit ? { ...rest, limit: { spent: before?.spent ?? 0, started: before?.started ?? 0, ...limit } } : rest;
}

/** Requests that left the goal for good, on its limit's record. */
export const recordGone = (goal: Goal, requests: number, dollars: number): Goal =>
  (goal.limit && (requests || dollars) ? { ...goal, limit: { ...goal.limit, started: goal.limit.started + requests, spent: goal.limit.spent + dollars } } : goal);

// Tasks

/** With one more task at the end; the same goal when it has no words or there's no room. */
export function addTask(goal: Goal, id: string, text: string, request: { id: string; share: string | null } | null = null): Goal {
  const task = words(text, GOAL_LIMITS.task);
  if (!task || goal.tasks.length >= GOAL_LIMITS.tasks) return goal;
  return { ...goal, tasks: [...goal.tasks, { id, text: task, request: request?.id ?? null, share: request?.share ?? null, set: null }] };
}

const changeTask = (goal: Goal, id: string, change: (task: GoalTask) => GoalTask): Goal =>
  ({ ...goal, tasks: goal.tasks.map((task) => (task.id === id ? change(task) : task)) });

export const editTask = (goal: Goal, id: string, text: string): Goal =>
  changeTask(goal, id, (task) => ({ ...task, text: words(text, GOAL_LIMITS.task) || task.text }));
export const setTaskState = (goal: Goal, id: string, state: GoalState | null): Goal => changeTask(goal, id, (task) => ({ ...task, set: state }));
export const removeTask = (goal: Goal, id: string): Goal => ({ ...goal, tasks: goal.tasks.filter((task) => task.id !== id) });

/** Up or down by one; the same goal at the ends. */
export function moveTask(goal: Goal, id: string, step: -1 | 1): Goal {
  const from = goal.tasks.findIndex((task) => task.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= goal.tasks.length) return goal;
  const tasks = [...goal.tasks];
  [tasks[from], tasks[to]] = [tasks[to]!, tasks[from]!];
  return { ...goal, tasks };
}

/**
 * A request started for these tasks (or for none: it becomes a task of its own, with its title). Starting again
 * replaces the task's earlier request, and a state set by hand gives way to the request's.
 */
export function linkRequest(goal: Goal, tasks: readonly string[], request: { id: string; share: string | null; title: string }, id: string): Goal {
  if (goal.tasks.some((task) => task.request === request.id)) return goal;
  const known = goal.tasks.filter((task) => tasks.includes(task.id));
  if (!known.length) return addTask(goal, id, request.title || "Untitled request", request);
  return { ...goal, tasks: goal.tasks.map((task) => (known.includes(task) ? { ...task, request: request.id, share: request.share, set: null } : task)) };
}

/** Taken out of the goal: its tasks go, the request stays. */
export const unlinkRequest = (goal: Goal, request: string): Goal => ({ ...goal, tasks: goal.tasks.filter((task) => task.request !== request) });

/** The request was removed from this computer: its tasks keep their words, and one that was done stays done. */
export function requestRemoved(goal: Goal, request: string, state: GoalState): Goal {
  if (!goal.tasks.some((task) => task.request === request)) return goal;
  return {
    ...goal,
    tasks: goal.tasks.map((task) => (task.request === request
      ? { ...task, request: null, share: null, set: (task.set ?? state) === "done" ? "done" as const : null } : task)),
  };
}

export const goalRequests = (goal: Goal): string[] => [...new Set(goal.tasks.flatMap((task) => task.request ?? []))];
/** The goal a request belongs to: one at most. */
export const goalOf = (goals: readonly Goal[], request: string): Goal | null =>
  goals.find((goal) => goal.tasks.some((task) => task.request === request)) ?? null;

/** Where a request stands (the board's column), in a goal's four states. What needs a person is still under way:
 *  Waiting on says it. */
export function goalState(column: GoalState | "needs", cancelled = false): GoalState {
  if (cancelled) return "todo";
  return column === "needs" ? "working" : column;
}

export const progressWords = (states: readonly GoalState[]): string =>
  (states.length ? `${states.filter((state) => state === "done").length} of ${states.length} done` : "No tasks yet");

// Notes

export function addNote(goal: Goal, note: Omit<GoalNote, "title" | "text"> & { title: string; text: string }): Goal {
  const text = words(note.text, GOAL_LIMITS.note);
  const title = line(note.title, GOAL_LIMITS.title) || noteTitle(text) || noteKindLabel(note.kind);
  if (goal.notes.length >= GOAL_LIMITS.notes) return goal;
  return { ...goal, notes: [{ ...note, title, text }, ...goal.notes] };
}

export function editNote(goal: Goal, id: string, change: Partial<Pick<GoalNote, "title" | "text" | "kind" | "include">>): Goal {
  return {
    ...goal,
    notes: goal.notes.map((note) => (note.id !== id ? note : {
      ...note,
      ...change,
      title: change.title === undefined ? note.title : line(change.title, GOAL_LIMITS.title) || note.title,
      text: change.text === undefined ? note.text : words(change.text, GOAL_LIMITS.note),
    })),
  };
}

export const removeNote = (goal: Goal, id: string): Goal => ({ ...goal, notes: goal.notes.filter((note) => note.id !== id) });

/** A note's title from its first words, without Markdown's marks. */
export function noteTitle(text: string): string {
  const first = text.split("\n").find((each) => each.trim()) ?? "";
  const plain = line(first.replace(/^[\s>#*\-+]+/u, "").replace(/[*_`]/gu, ""), 400);
  if (plain.length <= 80) return plain;
  const cut = plain.slice(0, 80);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trimEnd()}…`;
}

export const findingKey = (request: string, item: string) => `${request}:${item}`;

/** Whether a message is already kept in the notes, or was passed over. */
export const findingSettled = (goal: Goal, request: string, item: string): boolean =>
  goal.skipped.includes(findingKey(request, item)) || goal.notes.some((note) => note.from?.request === request && note.from.item === item);

export const skipFinding = (goal: Goal, request: string, item: string): Goal =>
  (goal.skipped.includes(findingKey(request, item)) ? goal : { ...goal, skipped: [...goal.skipped, findingKey(request, item)].slice(-GOAL_LIMITS.skipped) });

// The saved file

type Raw = Record<string, unknown>;
export const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const text = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : "");
export const uuid = (value: unknown) => (typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value) ? value : null);
const at = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const array = (value: unknown, limit: number) => (Array.isArray(value) ? value.slice(0, limit) : []);

function parseTask(value: unknown): GoalTask[] {
  const raw = object(value), id = uuid(raw?.id);
  if (!raw || !id || !text(raw.text, 1)) return [];
  return [{ id, text: text(raw.text, GOAL_LIMITS.task), request: uuid(raw.request), share: uuid(raw.share), set: GOAL_STATES.find((each) => each.id === raw.set)?.id ?? null }];
}

function parseNote(value: unknown): GoalNote[] {
  const raw = object(value), id = uuid(raw?.id), from = object(raw?.from), request = uuid(from?.request);
  if (!raw || !id) return [];
  return [{
    id, title: text(raw.title, GOAL_LIMITS.title), text: text(raw.text, GOAL_LIMITS.note), at: at(raw.at),
    kind: NOTE_KINDS.find((each) => each.id === raw.kind)?.id ?? "note", include: raw.include === true,
    from: request ? { request, item: text(from?.item, 200) } : null, ...(raw.here === true ? { here: true as const } : {}),
  }];
}

function parseLimit(value: unknown): { limit?: GoalLimit } {
  const raw = object(value);
  const above = (each: unknown) => (typeof each === "number" && Number.isFinite(each) && each > 0 ? each : null);
  const dollars = above(raw?.dollars), requests = above(raw?.requests);
  return dollars || requests ? { limit: { dollars, requests, spent: above(raw?.spent) ?? 0, started: above(raw?.started) ?? 0 } } : {};
}

/** Rust's goals, checked again; what isn't a goal is left out. */
export function parseGoals(value: unknown): Goal[] {
  const seen = new Set<string>();
  return array(value, GOAL_LIMITS.goals).flatMap((each): Goal[] => {
    const raw = object(each), id = uuid(raw?.id);
    if (!raw || !id || seen.has(id) || !text(raw.name, 1)) return [];
    seen.add(id);
    return [{
      id, name: text(raw.name, GOAL_LIMITS.name), outcome: text(raw.outcome, GOAL_LIMITS.outcome), due: goalDay(text(raw.due, 10)), project: uuid(raw.project), at: at(raw.at),
      tasks: array(raw.tasks, GOAL_LIMITS.tasks).flatMap(parseTask), notes: array(raw.notes, GOAL_LIMITS.notes).flatMap(parseNote),
      skipped: array(raw.skipped, GOAL_LIMITS.skipped).filter((key): key is string => typeof key === "string"), ...parseLimit(raw.limit),
      ...(uuid(raw.share) ? { share: uuid(raw.share)! } : {}),
    }];
  });
}
