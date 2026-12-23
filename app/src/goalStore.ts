// The goals this computer keeps (model/goals.ts, src-tauri/src/goals.rs): every change shows at once and the whole list
// is written after it, one write at a time. Rust's file is the only copy of a goal of this computer; one shared with a
// team is in the same list, and its changes go through teamGoalStore.ts.

import type { PullSnapshot } from "./model/pullStatus.ts";
import type { Failure } from "./ipc.ts";
import { checkOutgoing } from "./model/cloud.ts";
import { addNote, addTask, editGoal, GOAL_LIMITS, goalOf, goalRequests, linkRequest, newGoal, parseGoals, recordGone, requestRemoved, setLimit, type Goal, type GoalLimit, type GoalState, type GoalWords, type NoteKind } from "./model/goals.ts";
import { parseTemplates, templateOf, TEMPLATES_KEPT, type GoalTemplate } from "./model/goalTemplates.ts";
import { requestCost, type CostRead } from "./model/usage.ts";
import type { Request } from "./model/request.ts";
import type { RequestPrefill, State } from "./store.ts";
import { requestTitle } from "./ui/selectors.ts";
import { forFile } from "./model/goalShare.ts";
import { createTeamGoals, EMPTY_TEAM_GOALS, teamGoalOpen, type TeamGoals } from "./teamGoalStore.ts";
import type { Sharing } from "./model/cloud.ts";

export interface GoalsPort {
  load(): Promise<unknown>;
  save(goals: readonly Goal[], templates: readonly GoalTemplate[]): Promise<void>;
}

/** A request on this computer or a teammate's, as a goal's task points at it. */
export interface GoalRequest { id: string; share: string | null; title: string }

/** What New request hands a start: the goal, the tasks it's for (none: it becomes one) and the block to go with it. */
export interface GoalStart { goal: string; tasks: readonly string[]; context: string | null }

export type GoalSheet =
  /** `request`: "Make this a goal", its first task. */
  | { kind: "new"; from: GoalWords; request?: GoalRequest; plan?: string }
  | { kind: "edit"; id: string }
  /** Save as template. */
  | { kind: "template"; id: string }
  /** The goal, or one note of it. A shared goal is archived for the team instead. */
  | { kind: "remove"; id: string; note?: string }
  /** Share with the team. */
  | { kind: "share"; id: string }
  /** The teams' archived goals. */
  | { kind: "archived" };

export interface GoalsState {
  list: readonly Goal[];
  /** The person's own templates. */
  templates: readonly GoalTemplate[];
  /** The file is a newer app's, or couldn't be read: nothing here can be changed. */
  locked: boolean;
  /** A damaged file was set aside at launch. */
  setAside: boolean;
  /** Why the last change isn't saved. */
  problem: string | null;
  sheet: GoalSheet | null;
  /** The pull requests' states a goal's page last read from GitHub, for what shows beside it. Not saved. */
  pulls: PullSnapshot["statuses"];
  /** What the teams' server says of the goals shared with them. */
  team: TeamGoals;
}

export const EMPTY_GOALS: GoalsState = { list: [], templates: [], locked: true, setAside: false, problem: null, sheet: null, pulls: {}, team: EMPTY_TEAM_GOALS };
/** Nothing in this goal can be changed now: a newer app's file, or a shared goal that isn't read or isn't theirs to change. */
export const goalLocked = (goals: Pick<GoalsState, "locked" | "team">, goal: Goal): boolean => goals.locked || !teamGoalOpen(goals.team, goal);
export const NO_WORDS: GoalWords = { name: "", outcome: "", due: null, project: null };
const LOCKED = "Your goals can’t be read by this version of Vix Code. The file is untouched; updating may open it.";
const FULL = `Vix Code keeps up to ${GOAL_LIMITS.goals} goals. Remove one you finished.`;

/** The team a request is shared with, when it is. */
export const shareOf = (request: Request): string | null => request.cloud?.share ?? request.localTeam?.share ?? null;
export const goalRequest = (request: Request): GoalRequest => ({ id: request.id, share: shareOf(request),
  // Its whole first line: a list's title is cut to fit one row.
  title: request.title || request.instruction.trim().split("\n")[0]! || requestTitle(request) });

/** A team request, named by its first line as the team's list names it. */
export const teamRequest = (id: string, share: string, instruction: string): GoalRequest => ({ id, share, title: [...instruction.split("\n")[0]!].slice(0, 200).join("").trim() });

/** Why a goal's block can't go with a request, or null. The same check as every text Vix Code sends. */
export function contextProblem(context: string | null): string | null {
  if (!context) return null;
  try {
    checkOutgoing(context);
    return null;
  } catch {
    return "The goal’s context looks like it holds a password or key. Take it out before starting.";
  }
}

export function createGoals(ports: { goals?: GoalsPort; sharing?: Sharing; now(): number; newID(): string }, read: () => State, set: (change: Partial<GoalsState>) => void,
  failureOf: (error: unknown) => Failure, hooks: { open(id: string): void; /** The page of a goal that's gone. */ leave(id: string): void; /** New request, with these words. */ begin(prefill: RequestPrefill): void }) {
  let writing = false, again = false;
  const team = createTeamGoals(ports, read, (change) => set(change), failureOf, () => void save());

  /** One write at a time; what changed meanwhile goes in one more after it. */
  async function save() {
    if (!ports.goals || read().goals.locked) return;
    if (writing) { again = true; return; }
    writing = true;
    try {
      do {
        again = false;
        try {
          await ports.goals.save(forFile(read().goals.list, team.kept, read().goals.team.reads), read().goals.templates);
          if (read().goals.problem) set({ problem: null });
        } catch (error) {
          set({ problem: failureOf(error).message });
        }
      } while (again);
    } finally {
      writing = false;
    }
  }

  function put(list: readonly Goal[]) {
    set({ list });
    void save();
  }
  const find = (id: string) => read().goals.list.find((goal) => goal.id === id) ?? null;

  function change(id: string, edit: (goal: Goal) => Goal) {
    const goal = find(id);
    if (!goal || goalLocked(read().goals, goal)) return;
    const next = edit(goal);
    if (next === goal) return;
    if (goal.share) team.changed(goal, next);
    else put(read().goals.list.map((each) => (each.id === id ? next : each)));
  }

  const spentBy = (request: Request | undefined, lanes: CostRead) => (request ? requestCost(request, lanes).dollars ?? 0 : 0);

  /** A request into a goal: false when it's in one already, or there's no room. */
  function add(id: string, request: GoalRequest, tasks: readonly string[] = []): boolean {
    if (goalOf(read().goals.list, request.id)) return false;
    const { goals } = read(), shared = goals.list.find((goal) => goal.id === id && goal.share);
    if (shared && !goals.team.reads[id]?.whole) {
      // Its tasks aren't read yet: read first, then add.
      void team.open(id).then(() => { if (read().goals.team.reads[id]?.whole) add(id, request, tasks); });
      return true;
    }
    change(id, (goal) => {
      const next = linkRequest(goal, tasks, request, ports.newID());
      // Starting a task again takes its earlier request's place; the limit still counts that one.
      const kept = goalRequests(next), gone = goalRequests(goal).filter((each) => !kept.includes(each));
      return recordGone(next, gone.length, gone.reduce((all, each) => all + spentBy(read().requests[each], {}), 0));
    });
    return goalOf(read().goals.list, request.id) !== null;
  }

  return {
    async load() {
      if (!ports.goals) return;
      try {
        const answer = (await ports.goals.load() ?? {}) as { goals?: unknown; templates?: unknown; setAside?: unknown; locked?: unknown };
        set({ list: [...parseGoals(answer.goals), ...read().goals.list.filter((goal) => goal.share)], templates: parseTemplates(answer.templates), locked: answer.locked === true, setAside: answer.setAside === true, problem: answer.locked === true ? LOCKED : null });
        team.loaded();
      } catch (error) {
        set({ locked: true, problem: failureOf(error).message });
      }
    },
    save,
    change,
    add,
    team,
    sheet: (sheet: GoalSheet | null) => set({ sheet }),
    /** A new goal, on screen; answers why there isn't one, or null. */
    create(words: GoalWords, request?: GoalRequest, plan?: string, more: { tasks?: readonly string[]; limit?: Pick<GoalLimit, "dollars" | "requests"> | null } = {}): string | null {
      const { list, locked } = read().goals;
      if (locked) return "Goals can’t be changed in this version of Vix Code.";
      if (list.filter((each) => !each.share).length >= GOAL_LIMITS.goals) return FULL;
      let goal = newGoal(ports.newID(), words, ports.now());
      if (!goal) return "Give the goal a name.";
      if (request && !goalOf(list, request.id)) goal = linkRequest(goal, [], request, ports.newID());
      for (const task of more.tasks ?? []) goal = addTask(goal, ports.newID(), task);
      if (more.limit) goal = setLimit(goal, more.limit);
      if (plan?.trim()) goal = addNote(goal, { id: ports.newID(), title: "Plan", text: plan, kind: "plan", include: true, from: null, at: ports.now() });
      set({ sheet: null });
      put([goal, ...list]);
      hooks.open(goal.id);
      return null;
    },
    edit(id: string, words: Partial<GoalWords>) { change(id, (goal) => editGoal(goal, words)); },
    limit(id: string, limit: Pick<GoalLimit, "dollars" | "requests"> | null) { change(id, (goal) => setLimit(goal, limit)); },
    /** Answers why it isn't kept, or null. */
    saveTemplate(id: string, name: string): string | null {
      const { templates, locked } = read().goals;
      const goal = find(id);
      if (!goal || locked) return "Goals can’t be changed in this version of Vix Code.";
      if (templates.length >= TEMPLATES_KEPT) return `Vix Code keeps up to ${TEMPLATES_KEPT} templates. Delete one in New goal.`;
      const template = templateOf(goal, ports.newID(), name);
      if (!template) return "Give the template a name.";
      set({ templates: [...templates, template], sheet: null });
      void save();
      return null;
    },
    removeTemplate(id: string) {
      if (read().goals.locked) return;
      set({ templates: read().goals.templates.filter((each) => each.id !== id) });
      void save();
    },
    /** The goal's page, tasks and notes go; every request stays as it is. A shared goal is archived for the team. */
    remove(id: string) {
      if (read().goals.locked) return;
      set({ sheet: null });
      if (find(id)?.share) { team.archive(id, true); return; }
      put(read().goals.list.filter((goal) => goal.id !== id));
      hooks.leave(id);
    },
    addTask(id: string, text: string) { change(id, (goal) => addTask(goal, ports.newID(), text)); },
    addNote(id: string, note: { title: string; text: string; kind: NoteKind; include: boolean; from?: { request: string; item: string } }): string {
      const note_ = ports.newID();
      // In a shared goal it stays on this computer until the person shares it.
      change(id, (goal) => addNote(goal, { ...note, id: note_, from: note.from ?? null, at: ports.now(), ...(goal.share ? { here: true as const } : {}) }));
      return note_;
    },
    /** Opens New request for the goal: for one of its tasks, for something new, or (`coordinate`) for every task not
     *  started yet, handed to a coordinator together. Nothing starts until the person sends it. */
    begin(id: string, task: string | null = null, coordinate = false) {
      const goal = find(id);
      if (!goal) return;
      const open = goal.tasks.filter((each) => !each.request && !each.hidden && each.set !== "done");
      const tasks = coordinate ? open.map((each) => each.id) : task ? [task] : [];
      const text = coordinate
        ? [goal.name, goal.outcome, open.length ? `Tasks:\n${open.map((each) => `- ${each.text.replace(/\s*\n\s*/gu, " ")}`).join("\n")}` : ""].filter(Boolean).join("\n\n")
        : goal.tasks.find((each) => each.id === task)?.text ?? "";
      hooks.begin({ text, project: goal.project, bot: "", suggestion: `goal:${ports.newID()}`, goal: { id, tasks, coordinate } });
    },
    saw(statuses: PullSnapshot["statuses"]) { if (Object.keys(statuses).length) set({ pulls: { ...read().goals.pulls, ...statuses } }); },
    /** A request started from New request with a goal. */
    started(start: GoalStart | undefined, request: GoalRequest) { if (start) add(start.goal, request, start.tasks); },
    /** Whether a request's goal has a limit, so what it cost is worth reading before it goes. */
    limited: (request: string) => !!goalOf(read().goals.list, request)?.limit,
    /** A request removed from this computer: its tasks keep their words, and the limit what it used. `state` null: a
     *  team request, which stays in the goal. */
    forget(request: Request, state: GoalState | null, lanes: CostRead = {}) {
      const goal = goalOf(read().goals.list, request.id);
      if (goal) change(goal.id, (each) => recordGone(state === null ? each : requestRemoved(each, request.id, state), state === null ? 0 : 1, spentBy(request, lanes)));
    },
  };
}
