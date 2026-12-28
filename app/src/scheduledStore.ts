// Scheduled tasks in the window (model/scheduled.ts decides, src-tauri/src/scheduled.rs keeps the file and tells the time).
// A due task starts the way New request starts one agent's, without leaving the page the person is on. It never accepts,
// publishes or merges anything.

import type { Failure } from "./ipc.ts";
import type { AgentKind } from "./model/agents.ts";
import { due, newTask, parseScheduled, ran, schedule, SCHEDULED_LIMITS, taskProblem, titleOf, type ScheduledTask } from "./model/scheduled.ts";
import type { ModeID } from "./model/words.ts";
import type { State } from "./store.ts";

export interface ScheduledPort { load(): Promise<unknown>; save(tasks: ScheduledTask[]): Promise<void> }

export interface ScheduledState {
  tasks: ScheduledTask[];
  loaded: boolean;
  /** The file is a newer app's, or couldn't be read: nothing here can be changed. */
  locked: boolean;
  problem: string | null;
  /** The task being written or changed. */
  sheet: { task: ScheduledTask; made: boolean; problem: string | null; saving: boolean } | null;
}
export const EMPTY_SCHEDULED: ScheduledState = { tasks: [], loaded: false, locked: true, problem: null, sheet: null };

const LOCKED = "Your scheduled tasks can’t be read by this version of Vix Code. The file is untouched; updating may open it.";

export function createScheduled(ports: { scheduled?: ScheduledPort; now(): number; newID(): string }, read: () => State, set: (change: Partial<ScheduledState>) => void,
  failureOf: (error: unknown) => Failure, hooks: {
    /** Makes and starts one agent's request without leaving the page the person is on; answers its id at once. */
    start(project: State["projects"][number], title: string, words: string, mode: ModeID, agent: AgentKind): string;
  }) {
  let saving: Promise<unknown> = Promise.resolve();

  /** What the list becomes is shown at once and written in order; a write that fails says so and keeps what's shown. */
  function put(tasks: ScheduledTask[]): Promise<boolean> {
    set({ tasks });
    const write = saving.then(async () => {
      try {
        await ports.scheduled?.save(tasks);
        if (read().scheduled.problem) set({ problem: null });
        return true;
      } catch (error) {
        set({ problem: failureOf(error).message });
        return false;
      }
    });
    saving = write;
    return write;
  }
  const change = (id: string, next: (task: ScheduledTask) => ScheduledTask) =>
    put(read().scheduled.tasks.map((task) => (task.id === id ? next(task) : task)));

  function start(task: ScheduledTask, now: number): ScheduledTask {
    const project = read().projects.find((each) => each.id === task.project);
    if (!project) return ran(task, { at: now, request: null, why: "gone" }, now);
    return ran(task, { at: now, request: hooks.start(project, task.title, task.text, task.mode, task.agent), why: null }, now);
  }

  return {
    async load() {
      if (!ports.scheduled) return;
      try {
        const { tasks, locked } = parseScheduled(await ports.scheduled.load());
        set({ loaded: true, locked, tasks, problem: locked ? LOCKED : null });
      } catch (error) {
        set({ loaded: true, locked: true, problem: failureOf(error).message });
      }
    },
    /** Starts what's due. Nothing is due until the engine, the projects and the requests are there. */
    tick() {
      const { scheduled, projects, requests, engine, loaded } = read();
      if (!loaded || scheduled.locked || !scheduled.tasks.length || engine.state !== "ready") return;
      const now = ports.now();
      let some = false;
      const tasks = scheduled.tasks.map((task) => {
        const act = due(task, now, projects, requests);
        if (!act) return task;
        some = true;
        return act.kind === "start" ? start(task, now) : ran(task, { at: now, request: null, why: act.why }, now);
      });
      if (some) void put(tasks);
    },
    /** Now, beside its schedule. Answers the request it made. */
    runNow(id: string): string | null {
      const { tasks, locked } = read().scheduled;
      const task = tasks.find((each) => each.id === id);
      if (!task || locked) return null;
      const next = start(task, ports.now());
      void change(id, () => next);
      return next.runs[0]!.request;
    },
    toggle(id: string) { return change(id, (task) => schedule({ ...task, enabled: !task.enabled }, ports.now())); },
    remove(id: string) { return put(read().scheduled.tasks.filter((task) => task.id !== id)); },
    /** A project's data was deleted: nothing could start there any more. */
    forgetProject(project: string) {
      const { tasks, locked } = read().scheduled;
      if (!locked && tasks.some((task) => task.project === project)) void put(tasks.filter((task) => task.project !== project));
    },
    full: () => read().scheduled.tasks.length >= SCHEDULED_LIMITS.tasks,

    openSheet(id?: string, start?: Partial<ScheduledTask>) {
      const { scheduled, projects } = read();
      const task = id ? scheduled.tasks.find((each) => each.id === id) : { ...newTask(ports.newID(), projects[0]?.id ?? "", ports.now()), ...start };
      if (task) set({ sheet: { task, made: !!id, problem: null, saving: false } });
    },
    editSheet(next: Partial<ScheduledTask>) {
      const { sheet } = read().scheduled;
      if (sheet) set({ sheet: { ...sheet, problem: null, task: { ...sheet.task, ...next } } });
    },
    closeSheet() { set({ sheet: null }); },
    async saveSheet(): Promise<boolean> {
      const { sheet, tasks, locked } = read().scheduled;
      if (!sheet || sheet.saving) return false;
      const problem = locked ? LOCKED : taskProblem(sheet.task, read().projects);
      if (problem) { set({ sheet: { ...sheet, problem } }); return false; }
      const now = ports.now();
      const task = schedule({ ...sheet.task, title: titleOf(sheet.task.title, sheet.task.text), text: sheet.task.text.trim() }, now);
      // Its runs and whether it's on may have moved while the sheet was open.
      const known = tasks.find((each) => each.id === task.id);
      set({ sheet: { ...sheet, saving: true } });
      const saved = await put(known ? tasks.map((each) => (each.id === task.id ? { ...task, runs: known.runs } : each)) : [task, ...tasks]);
      if (saved) set({ sheet: null });
      else {
        const { problem } = read().scheduled;
        set({ tasks, problem: null, sheet: { ...sheet, saving: false, problem } });
      }
      return saved;
    },
  };
}
