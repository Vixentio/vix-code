// A goal shared with a team (docs/goals.md, "Shared with a team"). The team's server keeps its words, tasks and notes;
// this computer adds what only it knows: a request that isn't the team's, a limit, results passed over and notes the
// person hasn't shared. The page draws an ordinary Goal made of both (`mergeGoal`), and an edit of that Goal is sent as
// the smallest changes (`goalOps`), each naming the revision it was made from. Pure.

import { GOAL_LIMITS, GOAL_STATES, goalDay, NOTE_KINDS, object, uuid, type Goal, type GoalNote, type GoalState, type GoalTask, type NoteKind } from "./goals.ts";

export interface SharedTask { id: string; words: string; state: GoalState | null; work: string | null; hidden: boolean; revision: number; changedBy: string | null; changedByName: string }
export interface SharedNote {
  id: string; title: string; body: string; kind: NoteKind; include: boolean; work: string | null; revision: number;
  changedBy: string | null; changedByName: string; createdAt: number;
}
export interface SharedGoal {
  id: string;
  share: string;
  /** The team project's id and name. */
  project: string | null;
  projectName: string;
  name: string;
  outcome: string;
  due: string | null;
  revision: number;
  archived: boolean;
  changedBy: string | null;
  changedByName: string;
  updatedAt: string;
  tasks: SharedTask[];
  notes: SharedNote[];
  /** Tasks and notes that are gone, newest first. */
  removed: { id: string; by: string | null; byName: string }[];
  canEdit: boolean;
  /** Read whole; else from the team's list, which has no outcome, no notes and no task's words. */
  whole: boolean;
}

/** What stands for a task whose request the person may not see. */
export const HIDDEN_TASK = "A request you can’t see";

const REVISIONS = Number.MAX_SAFE_INTEGER;
const text = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : "");
const name = (value: unknown) => text(value, 200).replace(/\s+/gu, " ").trim().slice(0, 100);
const revision = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= REVISIONS ? value : 0);
const rows = (value: unknown, limit: number) => (Array.isArray(value) ? value.slice(0, limit) : []);
const when = (value: unknown) => { const at = typeof value === "string" ? Date.parse(value) : NaN; return Number.isFinite(at) ? at : 0; };

function readTask(value: unknown): SharedTask[] {
  const raw = object(value), id = uuid(raw?.id);
  if (!raw || !id) return [];
  const base = { id, revision: revision(raw.revision), changedBy: uuid(raw.changedBy), changedByName: name(raw.changedByName) };
  if (raw.hidden === true) return [{ ...base, words: "", state: null, work: null, hidden: true }];
  return [{ ...base, words: text(raw.words, 2 * GOAL_LIMITS.task), state: GOAL_STATES.find((each) => each.id === raw.state)?.id ?? null, work: uuid(raw.work), hidden: false }];
}

function readNote(value: unknown): SharedNote[] {
  const raw = object(value), id = uuid(raw?.id);
  if (!raw || !id) return [];
  return [{
    id, title: text(raw.title, 2 * GOAL_LIMITS.title) || "Note", body: text(raw.body, 2 * GOAL_LIMITS.note), kind: NOTE_KINDS.find((each) => each.id === raw.kind)?.id ?? "note",
    include: raw.include === true, work: uuid(raw.work), revision: revision(raw.revision), changedBy: uuid(raw.changedBy), changedByName: name(raw.changedByName), createdAt: when(raw.createdAt),
  }];
}

function readRow(raw: Record<string, unknown> | null, tasks: unknown, whole: boolean, canEdit: boolean): SharedGoal | null {
  const id = uuid(raw?.id), share = uuid(raw?.share);
  if (!raw || !id || !share || !revision(raw.revision) || !text(raw.name, 1)) return null;
  return {
    id, share, project: uuid(raw.project), projectName: name(raw.projectName), name: text(raw.name, 2 * GOAL_LIMITS.name), outcome: text(raw.outcome, 2 * GOAL_LIMITS.outcome),
    due: goalDay(text(raw.due, 10)), revision: revision(raw.revision), archived: raw.archived === true, changedBy: uuid(raw.changedBy), changedByName: name(raw.changedByName),
    updatedAt: text(raw.updatedAt, 40), tasks: rows(tasks, GOAL_LIMITS.tasks).flatMap(readTask), notes: [], removed: [], canEdit, whole,
  };
}

/** The answer of `goalRead` and of every write; throws for anything else. */
export function readSharedGoal(answer: unknown): SharedGoal {
  const raw = object(answer);
  const goal = readRow(object(raw?.goal), raw?.tasks, true, raw?.canEdit === true);
  if (!raw || !goal) throw { reason: "server", message: "Vixentio’s answer couldn’t be read. Try again in a moment." };
  return {
    ...goal, notes: rows(raw.notes, GOAL_LIMITS.notes).flatMap(readNote),
    removed: rows(raw.removed, 50).flatMap((each) => { const row = object(each), id = uuid(row?.id); return id ? [{ id, by: uuid(row!.by), byName: name(row!.byName) }] : []; }),
  };
}

/** `goalList`'s answer: a team's goals without their words. */
export function readSharedGoals(answer: unknown): { goals: SharedGoal[]; canEdit: boolean } {
  const raw = object(answer);
  if (!raw || !Array.isArray(raw.goals)) throw { reason: "server", message: "Vixentio’s answer couldn’t be read. Try again in a moment." };
  const canEdit = raw.canEdit === true;
  return { canEdit, goals: raw.goals.slice(0, 100).flatMap((each) => readRow(object(each), object(each)?.tasks, false, canEdit) ?? []) };
}

/** The goal the page draws: the team's, with what `now` (the same goal as this computer has it) adds. */
export function mergeGoal(shared: SharedGoal, now: Goal | undefined, project: string | null): Goal {
  const mine = new Map(now?.tasks.map((task) => [task.id, task]));
  const own = new Map(now?.notes.map((note) => [note.id, note]));
  const tasks = shared.tasks.map((task): GoalTask => {
    if (task.hidden) return { id: task.id, text: HIDDEN_TASK, request: null, share: null, set: null, hidden: true };
    const here = mine.get(task.id);
    // A request of this computer the team doesn't have stays its task's here; one the team had is the team's to say.
    const link = task.work ? { request: task.work, share: shared.share } : here?.request && here.share !== shared.share ? { request: here.request, share: here.share } : { request: null, share: null };
    return { id: task.id, text: task.words || (here?.hidden ? "" : here?.text) || "", ...link, set: task.state };
  });
  const notes = shared.notes.map((note): GoalNote => ({
    id: note.id, title: note.title, text: note.body, kind: note.kind, include: note.include, at: note.createdAt,
    from: own.get(note.id)?.from ?? (note.work ? { request: note.work, item: "" } : null),
  }));
  const kept = (now?.notes ?? []).filter((note) => (note.here || !shared.whole) && !shared.notes.some((each) => each.id === note.id));
  return {
    id: shared.id, name: shared.name, outcome: shared.whole ? shared.outcome : now?.outcome ?? "", due: shared.due, project: now?.project ?? project, at: now?.at ?? 0,
    tasks, notes: [...kept, ...notes], skipped: now?.skipped ?? [], ...(now?.limit ? { limit: now.limit } : {}), share: shared.share,
  };
}

// What goes to the team

/** The server takes no control characters but line breaks and tabs, and none in a name. */
const words = (value: string) => value.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, "").trim();
const line = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim();
const first = (value: string) => { const one = line(value.trim().split("\n")[0] ?? ""); return one.length > 80 ? `${one.slice(0, 80).trimEnd()}…` : one; };

export interface GoalOp {
  action: "goalSave" | "goalArchive" | "goalTaskSave" | "goalTaskMove" | "goalTaskRemove" | "goalNoteSave" | "goalNoteRemove";
  /** The goal's, the task's or the note's id: what the revision belongs to. */
  key: string;
  /** The revision the change was made from; 0 adds. */
  expected: number;
  body: Record<string, unknown>;
  what: { kind: "goal" | "task" | "note"; name: string };
  /** The person's own words, so a refused change isn't lost. */
  words: string | null;
  /** The same change on the goal the page draws, until the server's answer has it. */
  apply(goal: Goal): Goal;
}

/** The team's request a task follows, or null: `workOf` says whether a request of this computer is that team's. */
export type WorkOf = (task: Pick<GoalTask, "request" | "share">) => string | null;

const put = <T extends { id: string }>(list: readonly T[], item: T, front = false): T[] =>
  (list.some((each) => each.id === item.id) ? list.map((each) => (each.id === item.id ? item : each)) : front ? [item, ...list] : [...list, item]);

const taskBody = (task: GoalTask, workOf: WorkOf) => {
  const work = workOf(task);
  return { words: words(task.text), ...(task.set ? { state: task.set } : {}), ...(work ? { work } : {}) };
};
const noteBody = (note: GoalNote) => ({ title: line(note.title), body: words(note.text), kind: note.kind, include: note.include });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What an edit of the drawn goal changes for the team, in the order to send it. What only this computer has sends
 *  nothing. `workOf` a note's request: the team knows it only as one its goal's tasks follow. */
export function goalOps(before: Goal, after: Goal, shared: SharedGoal, workOf: WorkOf): GoalOp[] {
  const ops: GoalOp[] = [];
  const from = new Map([...shared.tasks, ...shared.notes].map((each) => [each.id, each.revision]));
  const at = (id: string) => from.get(id) ?? 0;
  const said = (goal: Goal) => ({ name: line(goal.name), outcome: words(goal.outcome), ...(goal.due ? { due: goal.due } : {}) });
  if (!same(said(before), said(after))) {
    const { name, outcome, due } = after;
    ops.push({
      action: "goalSave", key: after.id, expected: shared.revision, body: { share: shared.share, ...(shared.project ? { project: shared.project } : {}), ...said(after) },
      what: { kind: "goal", name: after.name }, words: after.outcome !== before.outcome ? after.outcome : null, apply: (goal) => ({ ...goal, name, outcome, due }),
    });
  }
  for (const task of before.tasks) {
    if (after.tasks.some((each) => each.id === task.id)) continue;
    ops.push({ action: "goalTaskRemove", key: task.id, expected: at(task.id), body: { task: task.id }, what: { kind: "task", name: first(task.text) }, words: null,
      apply: (goal) => ({ ...goal, tasks: goal.tasks.filter((each) => each.id !== task.id) }) });
  }
  for (const task of after.tasks) {
    const old = before.tasks.find((each) => each.id === task.id);
    if (task.hidden || (old && same(taskBody(old, workOf), taskBody(task, workOf)))) continue;
    ops.push({ action: "goalTaskSave", key: task.id, expected: old ? at(task.id) : 0, body: { task: task.id, ...taskBody(task, workOf) }, what: { kind: "task", name: first((old ?? task).text) },
      words: old?.text === task.text ? null : task.text, apply: (goal) => ({ ...goal, tasks: put(goal.tasks, task) }) });
  }
  const order = before.tasks.filter((task) => after.tasks.some((each) => each.id === task.id)).map((task) => task.id);
  order.push(...after.tasks.filter((task) => !order.includes(task.id)).map((task) => task.id));
  after.tasks.forEach((task, index) => {
    if (order[index] === task.id) return;
    order.splice(order.indexOf(task.id), 1);
    order.splice(index, 0, task.id);
    const previous = after.tasks[index - 1]?.id ?? null;
    ops.push({ action: "goalTaskMove", key: task.id, expected: at(task.id), body: { task: task.id, ...(previous ? { after: previous } : {}) }, what: { kind: "task", name: first(task.text) }, words: null,
      apply(goal) {
        const moved = goal.tasks.find((each) => each.id === task.id);
        if (!moved) return goal;
        const rest = goal.tasks.filter((each) => each !== moved);
        rest.splice(previous ? rest.findIndex((each) => each.id === previous) + 1 : 0, 0, moved);
        return { ...goal, tasks: rest };
      } });
  });
  for (const note of before.notes) {
    if (note.here || after.notes.some((each) => each.id === note.id)) continue;
    ops.push({ action: "goalNoteRemove", key: note.id, expected: at(note.id), body: { note: note.id }, what: { kind: "note", name: note.title }, words: null,
      apply: (goal) => ({ ...goal, notes: goal.notes.filter((each) => each.id !== note.id) }) });
  }
  for (const note of after.notes) {
    const old = before.notes.find((each) => each.id === note.id && !each.here);
    if (note.here || (old && same(noteBody(old), noteBody(note)))) continue;
    const work = !old && note.from ? workOf(after.tasks.find((task) => task.request === note.from!.request) ?? { request: null, share: null }) : null;
    ops.push({ action: "goalNoteSave", key: note.id, expected: old ? at(note.id) : 0, body: { note: note.id, ...noteBody(note), ...(work ? { work } : {}) }, what: { kind: "note", name: (old ?? note).title },
      words: old?.text === note.text ? null : note.text, apply: (goal) => ({ ...goal, notes: put(goal.notes, note, true) }) });
  }
  return ops;
}

/** Every text an op carries, for the check nothing with a password in it passes. */
export const opTexts = (body: Record<string, unknown>): string =>
  Object.values(body).flatMap((value) => (typeof value === "string" ? [value] : Array.isArray(value) ? [opTexts(value as unknown as Record<string, unknown>)] : object(value) ? [opTexts(object(value)!)] : [])).join("\n");

/** What "Share with the team" sends: the goal, its tasks and the notes the person chose. `done`: tasks whose request
 *  isn't the team's and is done, which the team would otherwise read as To do. */
export function shareBody(goal: Goal, share: string, project: string | null, notes: ReadonlySet<string>, done: ReadonlySet<string>, workOf: WorkOf): Record<string, unknown> {
  const due = goal.due ? { due: goal.due } : {};
  return {
    share, goal: goal.id, expected: 0, ...(project ? { project } : {}), name: line(goal.name), outcome: words(goal.outcome), ...due,
    tasks: goal.tasks.map((task) => {
      const body = taskBody(task, workOf);
      return { id: task.id, ...body, ...(!body.work && !body.state && done.has(task.id) ? { state: "done" } : {}) };
    }),
    notes: goal.notes.filter((note) => notes.has(note.id)).map((note) => {
      const work = note.from ? workOf(goal.tasks.find((task) => task.request === note.from!.request) ?? { request: null, share: null }) : null;
      return { id: note.id, ...noteBody(note), ...(work ? { work } : {}) };
    }),
  };
}

// The file

/** Whether a shared goal has something only this computer knows. */
export const hasOwnParts = (goal: Goal): boolean =>
  !!goal.limit || goal.skipped.length > 0 || goal.notes.some((note) => note.here || note.from?.item) || goal.tasks.some((task) => task.request && task.share !== goal.share);

/** Cut to what the file takes, never through a character. */
const clip = (value: string, limit: number) => value.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");

/** The goal without the server's copy beside it: a note the server never confirmed is this computer's. */
export const withoutRead = (goal: Goal, read: SharedGoal | undefined): Goal =>
  (read?.whole ? { ...goal, notes: goal.notes.map((note) => (read.notes.some((each) => each.id === note.id) ? note : { ...note, here: true as const })) } : goal);

/** What `goals.json` keeps: every goal of this computer, and the shared ones it has a part in, as last seen. A note not
 *  yet on the server stays this computer's, so quitting before it's sent loses nothing. */
export function forFile(list: readonly Goal[], kept: ReadonlySet<string>, reads: Readonly<Record<string, SharedGoal>>): Goal[] {
  const goals = [...list.filter((goal) => !goal.share), ...list.filter((goal) => goal.share && (kept.has(goal.id) || hasOwnParts(goal)))].slice(0, GOAL_LIMITS.goals);
  const taken = new Set<string>();
  return goals.map((goal) => {
    const mine = new Set(goal.tasks.flatMap((task) => (task.request && !taken.has(task.request) ? [task.request] : [])));
    for (const request of mine) taken.add(request);
    if (!goal.share) return goal;
    return {
      ...goal, name: clip(goal.name, GOAL_LIMITS.name), outcome: clip(goal.outcome, GOAL_LIMITS.outcome),
      // The file holds a request once, and this computer's own goals come first.
      tasks: goal.tasks.filter((task) => !task.hidden && task.text.trim()).map((task) => ({
        ...task, text: clip(task.text, GOAL_LIMITS.task), ...(task.request && !mine.has(task.request) ? { request: null, share: null } : {}),
      })),
      notes: withoutRead(goal, reads[goal.id]).notes.slice(0, GOAL_LIMITS.notes).map((note) => ({ ...note, title: clip(note.title, GOAL_LIMITS.title), text: clip(note.text, GOAL_LIMITS.note) })),
    };
  });
}

// Words

const NOT_SAVED = "so your change wasn’t saved.";
const REASONS: Record<string, string> = {
  secret: "That looks like it holds a password or key, so it wasn’t sent. Take it out and try again.",
  secret_in_text: "That looks like it holds a password or key, so it wasn’t sent. Take it out and try again.",
  goals_unavailable: "Team goals are turned off right now, so your change wasn’t saved.",
  goal_not_found: "This goal isn’t shared with you any more, so your change wasn’t saved.",
  goal_archived: "This goal was archived, so your change wasn’t saved.",
  goal_task_hidden: "That task follows a request you can’t see, so it wasn’t changed.",
  goal_request_taken: "That request is in another goal of this team. A request belongs to one goal.",
  work_not_found: "That request isn’t in this team any more, or you can’t see it.",
  project_not_found: "This goal’s project isn’t in the team any more.",
  too_many_goals: "This team has as many goals as it can hold. Archive one that is done.",
  too_many_goal_tasks: `A goal holds up to ${GOAL_LIMITS.tasks} tasks.`,
  too_many_goal_notes: `A goal holds up to ${GOAL_LIMITS.notes} shared notes.`,
  goal_too_large: "The tasks and notes of this goal are too long together. Shorten or remove some.",
  team_role_not_allowed: "Only the team’s owner and editors can change its goals.",
  not_in_team: "You aren’t in this team any more.",
};

/** Why a change isn't saved, naming who changed or removed the same thing (`now`: the goal read again; `me`: the person). */
export function refusalWords(reason: string, op: Pick<GoalOp, "key" | "what"> | null, now: SharedGoal | null, me: string | null): string {
  if (op && now && ["stale_revision", "goal_task_not_found", "goal_note_not_found"].includes(reason)) {
    const thing = op.what.kind === "goal" ? "this goal" : `the ${op.what.kind} “${op.what.name}”`;
    const gone = now.removed.find((each) => each.id === op.key);
    const task = now.tasks.find((each) => each.id === op.key);
    if (task?.hidden) return REASONS.goal_task_hidden!;
    const found = op.key === now.id ? now : task ?? now.notes.find((each) => each.id === op.key);
    const by = gone ? { id: gone.by, name: gone.byName } : { id: found?.changedBy ?? null, name: found?.changedByName ?? "" };
    if (!gone && !found) return `Someone removed ${thing}, ${NOT_SAVED}`;
    const what = gone ? "removed" : "changed";
    return by.id && by.id === me ? `You ${what} ${thing} somewhere else, ${NOT_SAVED}` : `${by.name || "Someone"} ${what} ${thing}, ${NOT_SAVED}`;
  }
  return REASONS[reason] ?? "Vixentio didn’t take that change, so it wasn’t saved.";
}

/** Whether a failure is worth sending the same change again: no answer, or the server is busy. */
export const worthRetry = (reason: string) => ["offline", "server", "rateLimited", "sessionEnded", "updateRequired", "busy", "feature_paused"].includes(reason);
