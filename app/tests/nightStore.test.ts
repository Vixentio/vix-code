// The night shift in the store: a request it starts carries the same words, goal block and lessons as any other, in the
// person's mode with the native question first; what it saves; and a restart that starts nothing.

import assert from "node:assert/strict";
import test from "node:test";

import { parseAgents, rememberAgents } from "../src/model/agents.ts";
import type { Night } from "../src/model/night.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "billing", root: "/work/billing" };
const settled = async () => { for (let n = 0; n < 6; n += 1) await new Promise((resolve) => setTimeout(resolve, 1)); };

function harness(overrides: Partial<Ports> = {}, saved: unknown = null) {
  let id = 0, now = new Date(2026, 11, 21, 23).getTime();
  const started: { thread: string; words: string; mode: string; agent: unknown }[] = [], files: (Night | null)[] = [], watch: boolean[] = [], asked: string[] = [], resumed: string[] = [], stopped: string[] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: false }), engineStatus: async () => ({ state: "ready", message: null, features: { usage: "available" } }), listProjects: async () => [project],
    signOut: async () => {}, workList: async () => ({ work: [] }), planRequest: async () => assert.fail("the queue asks no planner"),
    start: async (thread: string, _project: string, words: string, mode: string, _after: unknown, _name: unknown, _sha: unknown, _team: unknown, choice: { agent?: string } | undefined) => { started.push({ thread, words, mode, agent: choice?.agent ?? null }); return {}; },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async (thread: string) => { stopped.push(thread); return {}; }, archive: async () => {},
    resume: async (thread: string) => { resumed.push(thread); },
    confirmMode: async (_project: string, _mode: string, agent: string) => { asked.push(agent); return true; },
    newID: () => `t${++id}`, now: () => now,
    goals: { load: async () => ({ goals: [] }), save: async () => {} },
    lanes: { usage: async () => ({ costUSD: 0.5, activeMs: 1000 }) },
    night: { load: async () => ({ night: saved }), save: async (night: Night | null) => { files.push(structuredClone(night)); }, watch: async (on: boolean) => { watch.push(on); } },
    ...overrides,
  } as unknown as Ports);
  const finish = (thread: string, status = "needsReview", more: object = {}) =>
    store.notification("thread.task", { thread, task: "k", title: "Done", status, state: status, attention: null, files: 1, added: 1, removed: 0, ...more });
  return { store, started, files, watch, asked, resumed, stopped, finish, pass: (ms: number) => { now += ms; } };
}

test("a draft and a goal's task start in order, with the goal's block, and the person stays on their page", async () => {
  const { store, started, files, watch, finish } = harness();
  await store.load();
  store.todo.add("p1", "Fix the flaky test");
  store.goals.create({ name: "Move billing", outcome: "Every invoice uses it.", due: null, project: "p1" });
  const goal = store.get().goals.list[0]!;
  store.goals.addTask(goal.id, "Webhooks");
  store.goals.addTask(goal.id, "Refunds");
  const task = store.get().goals.list[0]!.tasks[0]!.id, todo = store.get().todos[0]!.id;
  store.night.add({ goal: goal.id, task }, "p1", "Webhooks");
  store.night.add({ todo }, "p1", "Fix the flaky test");
  store.night.add({ todo }, "p1", "Fix the flaky test");
  assert.equal(store.get().night.night!.items.length, 2, "once each");
  const view = store.get().view;
  assert.equal(await store.night.start(), null);
  await settled();
  assert.equal(started.length, 1);
  assert.match(started[0]!.words, /^Webhooks\n\nContext from this request's goal\.[^]*Every invoice uses it\.[^]*Refunds/);
  assert.equal(started[0]!.mode, "auto");
  assert.deepEqual(store.get().view, view);
  assert.equal(store.get().goals.list[0]!.tasks[0]!.request, store.get().night.night!.items[0]!.request);
  assert.equal(store.get().todos.length, 1, "a draft stays until it starts");

  finish(started[0]!.thread);
  await settled();
  assert.deepEqual([started.length, started[1]!.words, store.get().todos.length], [2, "Fix the flaky test", 0]);
  assert.equal(store.get().night.night!.items[0]!.cost, 0.5);
  finish(started[1]!.thread);
  await settled();
  const night = store.get().night.night!;
  assert.deepEqual([night.phase, night.why, watch], ["done", "all", [true, false]]);
  assert.equal(files.at(-1)!.phase, "done");
  assert.doesNotMatch(JSON.stringify(files), /Every invoice/, "the file holds no instruction or context");
});

test("a mode that asks nothing goes through the native question for each agent; a no starts nothing", async () => {
  let yes = false;
  const { store, asked, started, watch } = harness({ confirmMode: async (_p: string, _m: string, agent: string) => { asked.push(agent); return yes; } } as never);
  await store.load();
  store.todo.add("p1", "One");
  store.night.add({ todo: store.get().todos[0]!.id }, "p1", "One");
  store.night.choose(store.get().night.night!.items[0]!.id, { mode: "bypassPermissions" });
  store.night.settings({ other: "codex" });
  assert.equal(await store.night.start(), null);
  assert.deepEqual([asked, started, watch, store.get().night.night!.phase], [["claudeCode"], [], [], "draft"]);
  yes = true;
  await store.night.start();
  await settled();
  assert.deepEqual([asked, started.length, started[0]!.mode], [["claudeCode", "claudeCode", "codex"], 1, "bypassPermissions"]);
});

test("an agent that works without asking is never paired with Always Ask, in the queue or at Start", async () => {
  const { store, started } = harness();
  await store.load();
  rememberAgents(parseAgents({ agents: [{ kind: "claudeCode", installed: true, supported: true, level: "asksFirst" }, { kind: "devin", name: "Devin", installed: true, supported: true, status: "runs", level: "sandboxed" }] }) ?? []);
  store.todo.add("p1", "One");
  store.night.add({ todo: store.get().todos[0]!.id }, "p1", "One");
  const item = () => store.get().night.night!.items[0]!;
  assert.equal(store.night.choose(item().id, { mode: "alwaysAsk" }), null);
  assert.match(store.night.choose(item().id, { agent: "devin" })!, /^Devin works without asking/);
  assert.match(store.night.settings({ other: "devin" })!, /^Devin works without asking/);
  assert.deepEqual([item().agent, store.get().night.night!.other], ["claudeCode", null]);
  // Told apart only after the pair was made: Start says it too.
  rememberAgents([]);
  assert.equal(store.night.choose(item().id, { agent: "devin" }), null);
  rememberAgents(parseAgents({ agents: [{ kind: "devin", name: "Devin", installed: true, supported: true, status: "runs", level: "sandboxed" }] }) ?? []);
  assert.match((await store.night.start())!, /^Devin works without asking/);
  assert.deepEqual([store.get().night.night!.phase, started.length], ["draft", 0]);
  store.night.choose(item().id, { mode: "auto" });
  assert.equal(await store.night.start(), null);
  await settled();
  assert.equal(started[0]!.agent, "devin");
  rememberAgents([]);
});

test("a queue that was on when Vix Code closed waits for Continue", async () => {
  const first = harness();
  await first.store.load();
  first.store.todo.add("p1", "One");
  first.store.night.add({ todo: first.store.get().todos[0]!.id }, "p1", "One");
  await first.store.night.start();
  await settled();
  const { store, started, watch, files, resumed } = harness({}, first.files.at(-1));
  await store.load();
  await store.night.tick();
  await settled();
  assert.deepEqual([store.get().night.night!.phase, store.get().night.night!.why], ["paused", "restarted"]);
  assert.deepEqual([started, watch, resumed, files.at(-1)!.phase], [[], [], [], "paused"]);
  assert.equal(await store.night.goOn(), null);
  assert.equal(store.get().night.night!.phase, "on");
});

test("an engine that stops pauses the queue before it can start the next request", async () => {
  const { store, started, resumed } = harness();
  await store.load();
  for (const words of ["One", "Two"]) {
    store.todo.add("p1", words);
    store.night.add({ todo: store.get().todos[0]!.id }, "p1", words);
  }
  await store.night.start();
  await settled();
  store.notification("thread.task", { thread: started[0]!.thread, task: "k", title: "One", status: "applying", state: "executing", attention: null, files: 0, added: 0, removed: 0 });
  store.engineStatus({ state: "restarting", message: null });
  await settled();
  assert.deepEqual([started.length, store.get().night.night!.why], [1, "engine"]);
  assert.match((await store.night.goOn())!, /isn’t ready/);
  store.engineStatus({ state: "ready", message: null });
  await store.night.goOn();
  await settled();
  assert.deepEqual([resumed, started.length], [[started[0]!.thread], 1], "what was cut off goes on, and the queue waits its turn");
});

test("a draft deleted meanwhile, or a goal whose notes hold a key, is left out and said so", async () => {
  const { store, started } = harness();
  await store.load();
  store.todo.add("p1", "One");
  const todo = store.get().todos[0]!.id;
  store.goals.create({ name: "Keys", outcome: "", due: null, project: "p1" });
  const goal = store.get().goals.list[0]!.id;
  store.goals.addTask(goal, "Rotate");
  store.goals.addNote(goal, { title: "Key", text: `ghp_${"a1B2".repeat(9)}`, kind: "note", include: true });
  store.night.add({ todo }, "p1", "One");
  store.night.add({ goal, task: store.get().goals.list[0]!.tasks[0]!.id }, "p1", "Rotate");
  store.todo.remove(todo);
  await store.night.start();
  await store.night.tick();
  await settled();
  assert.deepEqual([started.length, store.get().night.night!.items.map((item) => item.stop)], [0, ["gone", "secret"]]);
  assert.equal(store.get().night.night!.phase, "done");
});

test("a goal at its own limit starts nothing more from the queue, by requests or by reported cost", async () => {
  for (const [limit, begun] of [[{ requests: 1, dollars: null }, 1], [{ requests: null, dollars: 0.5 }, 1], [{ requests: null, dollars: 5 }, 2]] as const) {
    const { store, started, finish } = harness();
    await store.load();
    store.goals.create({ name: "Move billing", outcome: "", due: null, project: "p1" }, undefined, undefined, { tasks: ["Webhooks", "Refunds"], limit });
    const goal = store.get().goals.list[0]!;
    for (const task of goal.tasks) store.night.add({ goal: goal.id, task: task.id }, "p1", task.text);
    assert.equal(await store.night.start(), null);
    await settled();
    finish(started[0]!.thread);
    await settled();
    assert.equal(started.length, begun, JSON.stringify(limit));
    assert.equal(store.get().night.night!.items[1]!.stop, begun === 1 ? "goal" : null);
  }
});

test("a file from a newer Vix Code is left alone", async () => {
  const { store, files } = harness({ night: { load: async () => ({ night: null, locked: true }), save: async () => assert.fail("nothing is written"), watch: async () => {} } } as never);
  await store.load();
  store.night.add({ todo: "d" }, "p1", "One");
  assert.deepEqual([store.get().night.night, store.get().night.locked, files], [null, true, []]);
});
