// The night shift's queue in the window (model/night.ts decides, src-tauri/src/night.rs keeps the file, the computer
// awake and the time). It starts a request the way New request starts one agent's: the same words, goal block, lessons
// and mode, through the same command. It never accepts, publishes or merges anything.

import type { Failure } from "./ipc.ts";
import type { AgentKind } from "./model/agents.ts";
import { CONTEXT_LIMIT, goalContext } from "./model/goalContext.ts";
import { goalUse, limitReached } from "./model/goalLimit.ts";
import { goalRequests } from "./model/goals.ts";
import {
  afterRestart, begin, continueNight, decide, holds, newItem, newNight, NIGHT_LIMITS, onTheClock, pairProblem, parseNight, startProblem, stopNight, withFacts,
  type Night, type NightAction, type NightFact, type NightItem, type NightSource,
} from "./model/night.ts";
import { nightFacts, type Figures } from "./model/nightFacts.ts";
import { parseUsage } from "./model/usage.ts";
import { MODES, type ModeID } from "./model/words.ts";
import { contextProblem, type GoalStart } from "./goalStore.ts";
import { withRemoved } from "./removeProject.ts";
import type { State } from "./store.ts";
import { contextTasks, goalPulls, goalRows } from "./ui/goalRows.ts";

export interface NightPort {
  load(): Promise<unknown>;
  save(night: Night | null): Promise<void>;
  /** While on, the computer stays awake and `tick` is called every 15 seconds. */
  watch(on: boolean): Promise<void>;
}

export interface NightState {
  night: Night | null;
  /** Read from this computer; until then the page says nothing about it. */
  loaded: boolean;
  /** The file is a newer app's, or couldn't be read: nothing here can be changed. */
  locked: boolean;
  problem: string | null;
}
export const EMPTY_NIGHT: NightState = { night: null, loaded: false, locked: true, problem: null };
export type NightSettings = Partial<Pick<Night, "start" | "end" | "atOnce" | "maxRequests" | "maxCost" | "other">>;

const LOCKED = "Your night shift can’t be read by this version of Vix Code. The file is untouched; updating may open it.";
/** An agent's figures come from the engine; one that doesn't answer never holds the queue up. */
const FIGURES_MS = 3_000;
/** A queue that only looked and changed nothing writes its time this often. */
const SEEN_MS = 60_000;
/** A lane asked to go on has this long to say it does. */
const ANSWER_MS = 60_000;

export function createNight(ports: { night?: NightPort; now(): number; newID(): string; lanes?: { usage?(thread: string): Promise<unknown> } }, read: () => State,
  set: (change: Partial<NightState>) => void, failureOf: (error: unknown) => Failure, hooks: {
    /** Never ask's native yes for one project and agent. */
    confirm(project: string, mode: ModeID, agent: AgentKind): Promise<boolean>;
    /** Makes and starts one agent's request without leaving the page the person is on; answers its id at once. */
    start(project: State["projects"][number], words: string, mode: ModeID, agent: AgentKind, goal: GoalStart | undefined): string;
    dropTodo(id: string): void;
    resume(thread: string): void;
    stop(thread: string): void;
  }) {
  let writing = false, again = false, written = 0;
  let ticking = false, tickAgain = false;
  let looked = "";
  /** What the engine last said each lane reported, by item, and the items read after they ended. */
  const figures: Record<string, Figures> = {};
  const settled = new Set<string>();
  /** What each lane of a goal with a spending limit reported, by thread (lowercase). */
  const goalCosts: Record<string, { costUSD: number | null }> = {};
  /** Lanes asked to go on, with the state each had then. */
  const resumed = new Map<string, { task: unknown; at: number }>();

  /** What the queue decides from. A lane asked to go on still shows how it stopped until the engine answers. */
  function facts(night: Night): Record<string, NightFact> {
    const now = nightFacts(read(), night, figures);
    for (const [id, { task, at }] of resumed) {
      const fact = now[id];
      if (!fact?.thread) continue;
      if (read().threads[fact.thread]?.task !== task || ports.now() - at > ANSWER_MS) resumed.delete(id);
      else now[id] = { stage: "running", thread: fact.thread, cost: fact.cost, activeMs: fact.activeMs };
    }
    return now;
  }

  async function save() {
    if (!ports.night) return;
    if (writing) { again = true; return; }
    writing = true;
    try {
      do {
        again = false;
        written = ports.now();
        try {
          await ports.night.save(read().night.night);
          if (read().night.problem) set({ problem: null });
        } catch (error) {
          set({ problem: failureOf(error).message });
        }
      } while (again);
    } finally {
      writing = false;
    }
  }

  function put(night: Night | null) {
    const before = read().night.night;
    if (night === before) return;
    set({ night });
    const on = onTheClock(night);
    if (on !== onTheClock(before)) void ports.night?.watch(on).catch(() => undefined);
    // Only its time moved: written now and then, so a restart can say when it last ran.
    const { seenAt: _then, ...was } = before ?? { seenAt: null };
    const { seenAt: _now, ...is } = night ?? { seenAt: null };
    if (JSON.stringify(was) !== JSON.stringify(is) || ports.now() - written >= SEEN_MS) void save();
  }

  /** A change to the queue while it's being put together. */
  function edit(change: (night: Night) => Night) {
    const { night, locked } = read().night;
    if (locked || (night && night.phase !== "draft")) return;
    put(change(night ?? newNight(ports.newID())));
  }

  /** The words an item stands for now, or null when its draft or task is gone or was started elsewhere. */
  function words(item: NightItem): { text: string; goal?: GoalStart } | "secret" | "goal" | "shared" | null {
    const state = read();
    if (item.todo) {
      const todo = state.todos.find((each) => each.id === item.todo && each.project === item.project);
      return todo ? { text: todo.text } : null;
    }
    const goal = state.goals.list.find((each) => each.id === item.goal);
    const task = goal?.tasks.find((each) => each.id === item.task);
    if (!goal || !task || task.request || task.hidden || task.set === "done") return null;
    // A teammate can change a shared goal's words, and nobody reads them here before the agent does.
    if (goal.share) return "shared";
    // The goal's own limit holds here as it does in New request.
    if (limitReached(goal.limit, goalUse(goal, withRemoved(state), goalCosts))) return "goal";
    // The block New request would show for this task.
    const context = goalContext(goal, contextTasks(goalRows(goal, state, goalPulls(goal, state, state.goals.pulls)), [task.id]), CONTEXT_LIMIT);
    return contextProblem(context) ? "secret" : { text: task.text, goal: { goal: goal.id, tasks: [task.id], context } };
  }

  function change(id: string, next: Partial<NightItem>) {
    const { night } = read().night;
    if (night) put({ ...night, items: night.items.map((item) => (item.id === id ? { ...item, ...next } : item)) });
  }

  function act(actions: readonly NightAction[]) {
    for (const action of actions) {
      if (action.kind !== "start") {
        if (action.kind === "stop") hooks.stop(action.thread);
        else {
          resumed.set(action.item, { task: read().threads[action.thread]?.task, at: ports.now() });
          hooks.resume(action.thread);
        }
        continue;
      }
      const item = read().night.night?.items.find((each) => each.id === action.item);
      if (!item || item.request) continue;
      const project = read().projects.find((each) => each.id === item.project);
      const source = words(item);
      if (!project || !source) { change(item.id, { stop: "gone" }); continue; }
      if (typeof source === "string") { change(item.id, { stop: source }); continue; }
      const request = hooks.start(project, source.text, item.mode, action.agent, source.goal);
      if (item.todo) hooks.dropTodo(item.todo);
      change(item.id, { request, stage: "running", startedAt: ports.now(), ...(action.agent === item.agent ? {} : { ran: action.agent }) });
    }
  }

  /** What each lane reported so far; one that ended is read once more, then kept. */
  async function readFigures(night: Night) {
    const usage = ports.lanes?.usage;
    if (!usage || read().engine.features?.usage !== "available") return;
    const ask = async (thread: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer = await Promise.race([usage(thread), new Promise<null>((done) => { timer = setTimeout(() => done(null), FIGURES_MS); })]);
        return answer === null ? null : parseUsage(answer);
      } catch { return null; /* It reports nothing: requests still count. */ } finally {
        clearTimeout(timer);
      }
    };
    const known = facts(night);
    const { goals } = read(), requests = withRemoved(read());
    const waiting = new Set(night.items.filter((item) => !item.request && !item.stop).map((item) => item.goal));
    const spent = goals.list.filter((goal) => waiting.has(goal.id) && goal.limit && goal.limit.dollars !== null)
      .flatMap(goalRequests).flatMap((id) => requests[id]?.lanes ?? []).filter((lane) => lane.thread && !lane.cloud);
    await Promise.all([
      ...night.items.map(async (item) => {
        const fact = known[item.id];
        if (!fact?.thread || settled.has(item.id)) return;
        const told = await ask(fact.thread);
        if (!told) return;
        figures[item.id] = { cost: told.costUSD, activeMs: told.activeMs };
        if (["review", "done", "failed", "stopped"].includes(fact.stage) && fact.limit === undefined) settled.add(item.id);
      }),
      ...spent.map(async (lane) => {
        const told = await ask(lane.threadId);
        if (told) goalCosts[lane.threadId.toLowerCase()] = { costUSD: told.costUSD };
      }),
    ]);
  }

  async function tick() {
    if (ticking) { tickAgain = true; return; }
    ticking = true;
    try {
      do {
        tickAgain = false;
        const before = read().night.night;
        if (!before || !onTheClock(before)) return;
        await readFigures(before);
        // The person may have stopped it, or an answer changed it, while the figures were read.
        const night = read().night.night;
        if (!night || !onTheClock(night)) return;
        const next = decide(night, facts(night), ports.now(), read().engine.state === "ready");
        put(next.night);
        act(next.actions);
        if (next.night.phase === "done") void lastFigures();
      } while (tickAgain);
    } finally {
      ticking = false;
    }
  }

  /** What the lanes it stopped report as they stop, for the report. */
  async function lastFigures() {
    await new Promise((done) => setTimeout(done, 5_000));
    const { night } = read().night;
    if (night?.phase !== "done") return;
    await readFigures(night);
    const now = read().night.night;
    if (now?.id === night.id && now.phase === "done") put(withFacts(now, facts(now), ports.now()));
  }

  return {
    async load() {
      if (!ports.night) return;
      try {
        const answer = (await ports.night.load() ?? {}) as { night?: unknown; locked?: unknown };
        const locked = answer.locked === true;
        const saved = parseNight(answer.night);
        set({ loaded: true, locked, problem: locked ? LOCKED : null, night: saved && afterRestart(saved) });
        if (saved?.phase === "on") void save();
      } catch (error) {
        set({ loaded: true, locked: true, problem: failureOf(error).message });
      }
    },
    tick,
    /** After every change of the window's state: a request that ended or asks lets the queue go on at once. */
    sync() {
      const { night } = read().night;
      if (night?.phase !== "on") { looked = ""; return; }
      const known = facts(night);
      const now = `${read().engine.state}|${night.items.map((item) => `${known[item.id]?.stage ?? ""}${known[item.id]?.limit ?? ""}`).join(",")}`;
      if (now === looked) return;
      looked = now;
      // After this change is whole: an engine that stopped marks its lanes before it says so itself.
      setTimeout(() => void tick(), 0);
    },
    add(source: NightSource, project: string, text: string) {
      const { night } = read().night;
      const key = "todo" in source ? source.todo : source.task;
      if (holds(night, key) || (night?.items.length ?? 0) >= NIGHT_LIMITS.items) return;
      const last = night?.items.at(-1);
      edit((now) => ({ ...now, items: [...now.items, newItem(ports.newID(), source, project, text, last?.mode ?? "auto", last?.agent)] }));
    },
    /** A project's data was deleted: what was queued for it goes. */
    forgetProject(project: string) {
      const { night, locked } = read().night;
      if (!locked && night?.items.some((item) => item.project === project)) put({ ...night, items: night.items.filter((item) => item.project !== project) });
    },
    remove: (id: string) => edit((night) => ({ ...night, items: night.items.filter((item) => item.id !== id) })),
    move: (id: string, by: 1 | -1) => edit((night) => {
      const from = night.items.findIndex((item) => item.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= night.items.length) return night;
      const items = [...night.items];
      [items[from], items[to]] = [items[to]!, items[from]!];
      return { ...night, items };
    }),
    /** An item's agent or mode. Answers why the two don't go together, and then nothing changed; null when it's done. */
    choose(id: string, choice: Partial<Pick<NightItem, "mode" | "agent">>): string | null {
      const { night } = read().night;
      const item = night?.items.find((each) => each.id === id);
      const problem = item && pairProblem([{ ...item, ...choice }], night?.other ?? null);
      if (problem) return problem;
      edit((now) => ({ ...now, items: now.items.map((each) => (each.id === id ? { ...each, ...choice } : each)) }));
      return null;
    },
    /** As `choose`: the other agent has to be able to run every item in its mode. */
    settings(change: NightSettings): string | null {
      const problem = change.other ? pairProblem(read().night.night?.items ?? [], change.other) : null;
      if (problem) return problem;
      edit((night) => ({ ...night, ...change }));
      return null;
    },

    /** Start: the native question first, for each project and agent that would run without asking. Answers why it
     *  didn't start; null when it did, or when the person said no. */
    async start(): Promise<string | null> {
      const asked = read().night.night;
      if (asked?.phase !== "draft" || read().night.locked) return null;
      const problem = startProblem(asked, ports.now()) ?? pairProblem(asked.items, asked.other);
      if (problem) return problem;
      if (read().engine.state !== "ready") return "The engine isn’t ready yet. Try again in a moment.";
      const seen = new Set<string>();
      for (const item of asked.items) {
        if (!MODES.some((mode) => mode.id === item.mode)) return "Choose a mode for every request.";
        for (const agent of [item.agent, ...(asked.other ? [asked.other] : [])]) {
          const key = `${item.project}|${agent}`;
          if (item.mode !== "bypassPermissions" || seen.has(key)) continue;
          seen.add(key);
          if (!await hooks.confirm(item.project, item.mode, agent)) return null;
        }
      }
      // Still the queue that was asked about.
      if (read().night.night !== asked) return "The queue changed while you answered. Start it again.";
      const late = startProblem(asked, ports.now());
      if (late) return late;
      put(begin(asked, ports.now()));
      await tick();
      return null;
    },
    stop() {
      const { night } = read().night;
      if (night?.phase !== "on" && night?.phase !== "paused") return;
      const next = stopNight(withFacts(night, facts(night), ports.now()), ports.now());
      put(next.night);
      act(next.actions);
      void lastFigures();
    },
    /** Continue after a restart, sleep or an engine that stopped. Answers why not, or null. */
    async goOn(end?: string): Promise<string | null> {
      const { night } = read().night;
      if (night?.phase !== "paused") return null;
      if (read().engine.state !== "ready") return "The engine isn’t ready yet. Try again in a moment.";
      const next = continueNight(night, facts(night), ports.now(), end ? end : undefined);
      if ("problem" in next) return next.problem;
      put(next.night);
      act(next.actions);
      await tick();
      return null;
    },
    /** A new queue after a report: what never started stays in it, when its draft or task is still there. */
    again() {
      const { night, locked } = read().night;
      if (locked || (night && night.phase !== "done")) return;
      const next = newNight(ports.newID());
      if (night) {
        Object.assign(next, { start: night.start, end: night.end, atOnce: night.atOnce, maxRequests: night.maxRequests, maxCost: night.maxCost, other: night.other });
        next.items = night.items.filter((item) => !item.request && words(item) !== null).map((item) => ({ ...item, stop: null }));
      }
      put(next);
    },
    markRead() {
      const { night } = read().night;
      if (night?.phase === "done" && !night.read) put({ ...night, read: true });
    },
  };
}
