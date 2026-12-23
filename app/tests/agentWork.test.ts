import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canStop, parseDetail, restoredWork, todoProgress, subagentSteps, todoText, TODO_LIMIT, turnOver, WORK_LIMIT, currentTodo,
} from "../src/model/agentWork.ts";
import { savedItems } from "../src/model/restore.ts";
import { apply, newThread, type Thread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const fresh = (): Thread => apply(newThread("t1", "p1", "acme", "do it", 0), "thread.task", { status: "running", state: "running" }, 1);
const activity = (thread: Thread, params: Record<string, unknown>, now = 2) => apply(thread, "thread.activity", params, now);

test("a to-do list arrives as a checklist and each new list replaces it in place", () => {
  let thread = fresh();
  thread = activity(thread, { kind: "tool", id: "a", text: "Update its plan" });
  thread = activity(thread, { kind: "detail", id: "a", at: 5, todos: [
    { text: "Read the card", status: "completed" }, { text: "Fix the  price\nline", status: "inProgress" }, { text: "Add a test", status: "pending" },
  ] });
  assert.deepEqual(thread.todos, { id: "a", at: 5, items: [
    { text: "Read the card", status: "completed" }, { text: "Fix the price line", status: "inProgress" }, { text: "Add a test", status: "pending" },
  ] });
  assert.equal(todoProgress(thread.todos!.items), "1 of 3 done");
  assert.equal(currentTodo(thread.todos!.items)?.text, "Fix the price line");
  thread = activity(thread, { kind: "detail", id: "b", todos: [{ text: "Read the card", status: "completed" }, { text: "Add a test", status: "completed" }] });
  assert.equal(thread.todos!.id, "b");
  assert.equal(todoProgress(thread.todos!.items), "2 of 2 done");
  assert.equal(todoText(thread.todos!.items), "- [x] Read the card\n- [x] Add a test");
});

test("unknown statuses read as pending, empty texts go, and the list is bounded", () => {
  const detail = parseDetail({ todos: [{ text: "x", status: "weird" }, { text: "  ", status: "pending" }, { status: "completed" }] });
  assert.deepEqual(detail, { todos: [{ text: "x", status: "pending" }] });
  assert.equal(parseDetail({ todos: [] }), null);
  const many = Array.from({ length: TODO_LIMIT + 10 }, (_, n) => ({ text: `step ${n}`, status: "pending" }));
  const long = parseDetail({ todos: [...many] });
  assert.ok(long && "todos" in long && long.todos.length === TODO_LIMIT);
  assert.equal(parseDetail({}), null);
  assert.equal(parseDetail({ background: { command: "   " } }), null);
});

test("a subagent runs under the turn until its call returns", () => {
  let thread = fresh();
  thread = activity(thread, { kind: "tool", id: "s1", text: "Use Task" });
  thread = activity(thread, { kind: "detail", id: "s1", at: 10, subagent: { name: "Explore", description: "Find the pricing code" } });
  assert.deepEqual(thread.background, [{ id: "s1", at: 10, kind: "subagent", name: "Explore", detail: "Find the pricing code", state: "running" }]);
  thread = activity(thread, { kind: "toolFinished", id: "s1", succeeded: true, durationMs: 4200 });
  assert.equal(thread.background![0]!.state, "done");
  assert.equal(thread.background![0]!.durationMs, 4200);
  // The tool row still finishes as before.
  const tool = thread.items.find((item) => item.kind === "tool");
  assert.equal(tool?.kind === "tool" && tool.succeeded, true);
});

test("a subagent's own steps and its report are its own, and the agent's calls aren't", () => {
  let thread = activity(fresh(), { kind: "detail", id: "s1", subagent: { name: "Explore", description: "Look" } });
  thread = activity(thread, { kind: "detail", id: "s2", subagent: { name: "Explore", description: "Look elsewhere" } });
  for (const [id, subagentCall] of [["a", "s1"], ["b", "s2"], ["c", "s1"], ["d", undefined]] as const) {
    thread = activity(thread, { kind: "tool", id, text: `Read ${id}.ts` });
    thread = activity(thread, { kind: "subagentStep", id, subagentCall });
  }
  thread = activity(thread, { kind: "toolFinished", id: "a", succeeded: true, durationMs: 5 });
  const steps = subagentSteps(thread.items);
  assert.deepEqual([...steps].map(([id, own]) => [id, own.map((step) => step.id)]), [["s1", ["a", "c"]], ["s2", ["b"]]]);
  assert.deepEqual(steps.get("s1")!.map((step) => step.succeeded), [true, undefined]);
  thread = activity(thread, { kind: "subagentReport", id: "s1", text: " Two places:\n- a.ts\n- c.ts " });
  assert.equal(thread.background![0]!.report, "Two places:\n- a.ts\n- c.ts");
  assert.equal(thread.background![1]!.report, undefined);
  // Only a subagent reports, and an empty report is none.
  assert.equal(activity(thread, { kind: "subagentReport", id: "zz", text: "x" }), thread);
  assert.equal(activity(thread, { kind: "subagentReport", id: "s2", text: "  " }), thread);
  // It comes back after a restart, bounded, with the steps on their items.
  const back = restoredWork(null, [{ ...thread.background![0]!, report: "y".repeat(9_000) }, { id: "b", kind: "shell", name: "npm test", state: "done", report: "x" }]);
  assert.equal(back.background![0]!.report!.length, 4_000);
  assert.equal(back.background![1]!.report, undefined);
  assert.deepEqual([...subagentSteps(savedItems(JSON.parse(JSON.stringify(thread.items)))).keys()], ["s1", "s2"]);
});

test("a background command reads as started once its call returns, and a refused one as denied", () => {
  let thread = fresh();
  thread = activity(thread, { kind: "detail", id: "b1", background: { command: "npm run dev" } });
  thread = activity(thread, { kind: "toolDecided", id: "b1", allowed: true, text: "" });
  assert.equal(thread.background![0]!.state, "running");
  thread = activity(thread, { kind: "toolFinished", id: "b1", succeeded: true, durationMs: 30 });
  assert.equal(thread.background![0]!.state, "started");
  assert.equal(thread.background![0]!.durationMs, undefined);
  thread = activity(thread, { kind: "detail", id: "b2", subagent: { name: "", description: "" } });
  assert.equal(thread.background![1]!.name, "general-purpose");
  thread = activity(thread, { kind: "toolDecided", id: "b2", allowed: false, text: "Not in this mode" });
  thread = activity(thread, { kind: "toolFinished", id: "b2", succeeded: false });
  assert.equal(thread.background![1]!.state, "denied");
});

test("the list keeps the newest work, and a subagent still running when the turn ends is no longer known", () => {
  let thread = fresh();
  for (let n = 0; n < WORK_LIMIT + 3; n += 1) thread = activity(thread, { kind: "detail", id: `w${n}`, background: { command: `cmd ${n}` } });
  assert.equal(thread.background!.length, WORK_LIMIT);
  assert.equal(thread.background![0]!.id, "w3");
  thread = activity(thread, { kind: "detail", id: "sub", subagent: { name: "Explore", description: "Look" } });
  thread = apply(thread, "thread.task", { status: "needsReview", state: "readyForReview" }, 3);
  assert.equal(thread.background!.at(-1)!.state, "unknown");
  assert.equal(turnOver(thread), thread);
});

test("a detail without an id, or for nothing, changes nothing", () => {
  const thread = fresh();
  assert.equal(activity(thread, { kind: "detail", todos: [{ text: "x", status: "pending" }] }), thread);
  assert.equal(activity(thread, { kind: "detail", id: "x" }), thread);
});

test("saved work comes back checked, and what was running is no longer known", () => {
  const back = restoredWork(
    { id: "a", at: 3, items: [{ text: "One", status: "completed" }, { text: 5 }] },
    [
      { id: "s", kind: "subagent", name: "Explore", detail: "Look", state: "running", at: 1 },
      { id: "b", kind: "shell", name: "npm run dev", state: "started" },
      { id: "x", kind: "robot", name: "?" },
      { kind: "shell", name: "no id" },
    ],
  );
  assert.deepEqual(back.todos, { id: "a", at: 3, items: [{ text: "One", status: "completed" }] });
  assert.deepEqual(back.background!.map((work) => [work.id, work.state]), [["s", "unknown"], ["b", "started"]]);
  assert.deepEqual(restoredWork(null, "nope"), {});
});

test("a command the agent reports on runs until the agent says it ended, whichever comes first", () => {
  const states = (thread: Thread) => thread.background!.map((work) => work.state);
  for (const early of [true, false]) {
    let thread = activity(fresh(), { kind: "detail", id: "b1", background: { command: "npm test" } });
    assert.equal(canStop(thread.background![0]!), false, "nothing said yet");
    if (early) thread = activity(thread, { kind: "background", id: "b1", state: "running" });
    thread = activity(thread, { kind: "toolFinished", id: "b1", succeeded: true, durationMs: 30 });
    if (!early) thread = activity(thread, { kind: "background", id: "b1", state: "running" });
    assert.deepEqual(states(thread), ["running"]);
    assert.equal(canStop(thread.background![0]!), true);
    thread = activity(thread, { kind: "background", id: "b1", state: "stopped" });
    assert.deepEqual(states(thread), ["stopped"]);
    assert.equal(canStop(thread.background![0]!), false);
    // It stays ended, and an unknown word or command changes nothing.
    assert.equal(activity(thread, { kind: "background", id: "b1", state: "running" }), thread);
    assert.equal(activity(thread, { kind: "background", id: "b1", state: "constructor" }), thread);
    assert.equal(activity(thread, { kind: "background", id: "b9", state: "running" }), thread);
  }
});

test("only a command has a stop, and one still running when the turn ends is no longer known", () => {
  let thread = activity(fresh(), { kind: "detail", id: "s1", subagent: { name: "Explore", description: "Look" } });
  assert.equal(activity(thread, { kind: "background", id: "s1", state: "running" }), thread);
  assert.equal(canStop(thread.background![0]!), false);
  thread = activity(thread, { kind: "detail", id: "b1", background: { command: "npm run dev" } });
  thread = activity(thread, { kind: "background", id: "b1", state: "running" });
  thread = apply(thread, "thread.task", { status: "needsReview", state: "readyForReview" }, 3);
  assert.deepEqual(thread.background!.map((work) => work.state), ["unknown", "unknown"]);
  assert.equal(canStop(thread.background![1]!), false);
  assert.equal(restoredWork(null, [{ id: "b", kind: "shell", name: "npm test", state: "stopped" }]).background![0]!.state, "stopped");
});

test("stopping one names the lane and its call, and a refusal is said in the conversation", async () => {
  const asked: string[][] = [];
  let refused = false;
  const store = createStore({
    now: () => 1000, newID: () => "t1", start: async () => ({ branch: "main" }),
    stopBackground: async (thread: string, id: string) => { asked.push([thread, id]); if (refused) throw { reason: "notStopped", message: "Claude Code didn’t stop that command." }; },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { backgroundStop: "available" } } as never);
  await store.startThread({ id: "p1", name: "Shop", root: "/shop" }, "Refund", "auto");
  store.notification("thread.activity", { thread: "t1", kind: "detail", id: "b1", background: { command: "npm test" } });
  store.notification("thread.activity", { thread: "t1", kind: "background", id: "b1", state: "running" });
  const items = store.get().threads.t1!.items.length;
  await store.stopBackground("t1", "b1");
  assert.deepEqual(asked, [["t1", "b1"]]);
  // Only the agent's own word changes the row.
  assert.equal(store.get().threads.t1!.background![0]!.state, "running");
  assert.equal(store.get().threads.t1!.items.length, items);
  refused = true;
  await store.stopBackground("t1", "b1");
  const last = store.get().threads.t1!.items.at(-1)!;
  assert.equal(last.kind === "notice" && last.text, "Claude Code didn’t stop that command.");
});
