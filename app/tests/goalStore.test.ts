import assert from "node:assert/strict";
import test from "node:test";

import { contextProblem, goalRequest } from "../src/goalStore.ts";
import type { Goal } from "../src/model/goals.ts";
import { laneInstruction, newRequest } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "billing", root: "/work/billing" };
const WORDS = { name: "Move billing", outcome: "Every invoice uses it.", due: null, project: "p1" };

function harness(overrides: Partial<Ports> = {}, loaded: unknown = { goals: [] }) {
  let id = 0;
  const started: string[] = [], saved: Goal[][] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: false }), engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project],
    signOut: async () => {}, workList: async () => ({ work: [] }), planRequest: async () => ({ planner: "none" }),
    start: async (_thread: string, _project: string, instruction: string) => { started.push(instruction); return {}; },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}), archive: async () => {},
    newID: () => `t${++id}`, now: () => 1_000,
    goals: { load: async () => loaded, save: async (goals: readonly Goal[]) => { saved.push([...goals]); } },
    ...overrides,
  } as unknown as Ports);
  return { store, started, saved };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a goal is made, opened, written and removed; Back never returns to it", async () => {
  const { store, saved } = harness();
  await store.load();
  assert.equal(store.goals.create({ ...WORDS, name: " " }), "Give the goal a name.");
  assert.equal(store.goals.create(WORDS), null);
  const goal = store.get().goals.list[0]!;
  assert.deepEqual(store.get().view, { kind: "goal", id: goal.id });
  store.goals.addTask(goal.id, "Webhooks");
  await settled();
  assert.equal(saved.at(-1)![0]!.tasks[0]!.text, "Webhooks");
  store.goals.remove(goal.id);
  await settled();
  assert.deepEqual([store.get().goals.list, store.get().view.kind, saved.at(-1)], [[], "new", []]);
});

test("a request started in a goal is linked, and its agent gets the block after the person's words", async () => {
  const { store, started } = harness();
  await store.load();
  store.goals.create(WORDS);
  const { id } = store.get().goals.list[0]!;
  store.goals.addTask(id, "Webhooks");
  const task = store.get().goals.list[0]!.tasks[0]!.id;
  const race = await store.startRace(project, "Move the webhooks", "ask" as never, [{ agent: "claude" }, { agent: "claude" }] as never, undefined, undefined,
    { goal: { goal: id, tasks: [task], context: "Context.\nGoal: Move billing" } });
  await settled();
  assert.deepEqual(started, Array(2).fill("Move the webhooks\n\nContext.\nGoal: Move billing"));
  const request = store.get().requests[race!]!;
  assert.equal(request.instruction, "Move the webhooks");
  assert.equal(store.get().goals.list[0]!.tasks[0]!.request, race);
  // One goal at most.
  store.goals.create({ ...WORDS, name: "Another" });
  assert.equal(store.goals.add(store.get().goals.list[0]!.id, goalRequest(request)), false);
});

test("the planner never gets the goal's block", async () => {
  const asked: string[] = [];
  const { store } = harness({ accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }), planRequest: async (...given: unknown[]) => { asked.push(JSON.stringify(given)); return { planner: "none" }; } } as never);
  await store.load();
  store.goals.create(WORDS);
  await store.startRequest(project, "Move the webhooks", "ask" as never, false, undefined, undefined, undefined,
    { goal: { goal: store.get().goals.list[0]!.id, tasks: [], context: "Goal: Move billing" } });
  assert.ok(asked.length > 0 && asked.every((each) => !each.includes("Goal:")));
  assert.equal(store.get().goals.list[0]!.tasks[0]!.text, "Move the webhooks");
});

test("removing a request keeps its task's words; removing a goal keeps its requests", async () => {
  const { store } = harness();
  await store.load();
  store.goals.create(WORDS);
  const { id } = store.get().goals.list[0]!;
  const start = (words: string) => store.startRace(project, words, "ask" as never, [{ agent: "claude" }, { agent: "claude" }] as never, undefined, undefined, { goal: { goal: id, tasks: [], context: null } });
  const first = (await start("First"))!, second = (await start("Second"))!;
  store.goals.forget(store.get().requests[first]!, "working");
  assert.deepEqual(store.get().goals.list[0]!.tasks.map((task) => [task.text, task.request]), [["First", null], ["Second", second]]);
  store.goals.remove(id);
  assert.ok(store.get().requests[first] && store.get().requests[second]);
});

test("one write at a time, the newest last, and a refused one says why until it works", async () => {
  let finish: (() => void)[] = [], fail = false;
  const written: string[][] = [];
  const { store } = harness({ goals: { load: async () => ({ goals: [] }), save: (goals: readonly Goal[]) => new Promise<void>((resolve, reject) => {
    written.push(goals.map((goal) => goal.name));
    finish.push(() => (fail ? reject({ reason: "storage", message: "Vix Code couldn't save its goals." }) : resolve()));
  }) } });
  await store.load();
  for (const name of ["A", "B", "C"]) store.goals.create({ ...WORDS, name });
  assert.equal(written.length, 1);
  fail = true;
  finish.shift()!(); await settled(); finish.shift()!(); await settled();
  assert.deepEqual(written, [["A"], ["C", "B", "A"]]);
  assert.match(store.get().goals.problem!, /couldn't save/);
  fail = false;
  void store.goals.save(); finish.shift()!(); await settled();
  assert.equal(store.get().goals.problem, null);
});

test("a goal starts from a template with a limit, and what leaves it for good stays counted", async () => {
  const { store } = harness();
  await store.load();
  assert.equal(store.goals.create(WORDS, undefined, undefined, { tasks: ["Webhooks\nWith backoff", " "], limit: { dollars: 5, requests: 3 } }), null);
  const goal = () => store.get().goals.list[0]!;
  const { id } = goal();
  assert.deepEqual([goal().tasks.map((task) => task.text), goal().limit], [["Webhooks\nWith backoff"], { dollars: 5, requests: 3, spent: 0, started: 0 }]);
  const start = () => store.startRace(project, "Webhooks", "ask" as never, [{ agent: "claude" }, { agent: "claude" }] as never, undefined, undefined, { goal: { goal: id, tasks: [goal().tasks[0]!.id], context: null } });
  await start();
  const again = (await start())!, second = store.get().requests[again]!;
  assert.deepEqual([goal().limit!.started, goal().limit!.spent], [1, 0], "started again: the first one still counts");
  store.goals.forget(second, "done", { [second.lanes[0]!.threadId]: { costUSD: 1.25 } });
  assert.deepEqual([goal().limit!.started, goal().limit!.spent, goal().tasks[0]!.request], [2, 1.25, null]);
  store.goals.limit(id, { dollars: 9, requests: null });
  assert.equal(goal().limit!.started, 2);
  store.goals.limit(id, null);
  assert.equal("limit" in goal(), false);
});

test("a goal is saved as a template with its words only, and a template can be deleted", async () => {
  const kept: unknown[] = [];
  const { store } = harness({ goals: { load: async () => ({ goals: [], templates: [] }), save: async (_goals: readonly Goal[], templates: unknown) => { kept.push(templates); } } });
  await store.load();
  store.goals.create(WORDS, undefined, undefined, { tasks: ["Webhooks"], limit: { dollars: 5, requests: null } });
  const { id } = store.get().goals.list[0]!;
  store.goals.addNote(id, { title: "Finding", text: "private", kind: "finding", include: true });
  assert.match(store.goals.saveTemplate(id, " ")!, /name/);
  assert.equal(store.goals.saveTemplate(id, "Moves"), null);
  const [template] = store.get().goals.templates;
  assert.deepEqual(Object.keys(template!).sort(), ["id", "name", "outcome", "tasks"]);
  assert.deepEqual([template!.name, template!.tasks], ["Moves", ["Webhooks"]]);
  await settled();
  assert.deepEqual(kept.at(-1), [template]);
  store.goals.removeTemplate(template!.id);
  await settled();
  assert.deepEqual([store.get().goals.templates, kept.at(-1)], [[], []]);
});

test("a file this app can't read keeps goals read-only", async () => {
  const { store, saved } = harness({}, { goals: [], locked: true });
  await store.load();
  assert.match(store.goals.create(WORDS)!, /can’t be changed/);
  await settled();
  assert.equal(saved.length, 0);
});

test("the block survives a restart, stays under the agent's limit and is checked for secrets", () => {
  const request = { ...newRequest("00000000-0000-4000-8000-000000000001", "p1", "billing", "w".repeat(15_000), 1), goalContext: "c".repeat(4_000) };
  assert.equal(parseSaved(JSON.parse(JSON.stringify(request)), 2)!.goalContext, request.goalContext);
  assert.ok(!("goalContext" in parseSaved({ ...request, goalContext: 5 }, 2)!));
  const lane = { name: "A", brief: "b", writes: true, areas: [], id: "a" } as never;
  const planned = { ...request, proposal: { status: "planned", summary: "s", planner: "x" } as never, handoffs: [{ from: "B", to: "A", summary: "h".repeat(9_000) }] };
  const words = laneInstruction(planned, lane);
  assert.ok(words.length <= 20_000 && words.endsWith("cccc"));
  assert.match(contextProblem("password: hunter2222")!, /password or key/);
  assert.equal(contextProblem("Goal: x"), null);
});
