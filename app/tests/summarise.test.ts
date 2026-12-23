import assert from "node:assert/strict";
import { test } from "node:test";

import type { Project } from "../src/ipc.ts";
import { savedItems, stoppedWithEngine } from "../src/model/restore.ts";
import { offersSummary, summaryLine, WAITS_FOR_SUMMARY } from "../src/model/summarise.ts";
import { contextMeter } from "../src/model/usage.ts";
import { createStore, type Ports } from "../src/store.ts";

const project: Project = { id: "p1", name: "Shop", root: "/shop" };

async function world(summarise: () => Promise<void> = async () => {}) {
  const sent: string[] = [], stops: string[] = [];
  let ids = 0;
  const store = createStore({
    now: () => 1000, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    steer: async (_: string, text: string) => { sent.push(text); return {}; }, stop: async (id: string) => { stops.push(id); }, summarise,
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { summarise: "available" } } as never);
  const id = await store.startThread(project, "Refund", "auto");
  const task = (status: string, state: string) => store.notification("thread.task", { thread: "t1", status, files: 1, state });
  task("needsReview", "readyForReview");
  const lane = () => store.get().requests[id]!.lanes[0]!;
  const last = () => { const item = store.get().threads.t1!.items.at(-1)!; return item.kind === "notice" ? item.text : item.kind; };
  return { store, sent, stops, task, lane, last };
}

test("only an agent with a documented way is offered it, and only between turns", async () => {
  const { task, lane, store } = await world();
  assert.equal(offersSummary(lane(), "claudeCode", false), true);
  assert.equal(offersSummary(lane(), "codex", false), true);
  for (const agent of ["gemini", "opencode", "acme"]) assert.equal(offersSummary(lane(), agent, false), false);
  task("working", "executing");
  assert.equal(offersSummary(lane(), "claudeCode", false), false);
  task("needsReview", "readyForReview");
  await store.summaries.start("t1");
  assert.equal(offersSummary(lane(), "claudeCode", false), false);
  assert.equal(offersSummary({ ...lane(), gone: "copy" }, "claudeCode", false), false);
});

test("what's sent meanwhile waits and goes once the summary ends, whichever way", async () => {
  const { store, sent, lane, last } = await world();
  await store.summaries.start("t1");
  assert.equal(store.get().threads.t1!.summarising, true);
  assert.equal(await store.steer("t1", "Next, the tests"), true);
  assert.deepEqual(sent, []);
  assert.equal(lane().queued?.items[0]?.text, "Next, the tests");
  // One of Vix Code's own messages isn't put in the person's queue.
  assert.equal(await store.steer("t1", "Fix the checks", undefined, "app"), false);
  assert.equal(last(), WAITS_FOR_SUMMARY);
  // Not this notification's words, and not another lane's.
  store.notification("thread.summary", { thread: "t1", state: "done" });
  store.notification("thread.summary", { thread: "t9", state: "summarised" });
  assert.equal(store.get().threads.t1!.summarising, true);
  store.notification("thread.summary", { thread: "t1", at: 5, state: "failed", reason: "usageLimited" });
  assert.equal(store.get().threads.t1!.summarising, undefined);
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(sent, ["Next, the tests"]);
  assert.equal(lane().queued, undefined);
  // One that comes late says nothing.
  const items = store.get().threads.t1!.items.length;
  store.notification("thread.summary", { thread: "t1", state: "summarised" });
  assert.equal(store.get().threads.t1!.items.length, items);
});

test("a refusal ends it with the engine's words, and Stop leaves the end to the engine", async () => {
  const refused = await world(async () => { throw { reason: "summariseUnavailable", message: "Gemini has no way to." }; });
  await refused.store.summaries.start("t1");
  assert.equal(refused.store.get().threads.t1!.summarising, undefined);
  assert.equal(refused.last(), "Gemini has no way to.");
  const { store, stops } = await world();
  await store.summaries.start("t1");
  await store.summaries.stop("t1");
  assert.deepEqual(stops, ["t1"]);
  assert.equal(store.get().threads.t1!.summarising, true);
  assert.equal(store.get().threads.t1!.stopping, false);
  // It never outlives the engine.
  assert.equal("summarising" in stoppedWithEngine(store.get().threads.t1!), false);
});

test("its line is kept, and says what happened to the conversation", () => {
  assert.match(summaryLine({ state: "summarised" }, "codex")!.text, /^Codex summarised the conversation/);
  assert.match(summaryLine({ state: "unchanged" }, "claudeCode")!.text, /too little to summarise/);
  assert.equal(summaryLine({ state: "failed", reason: "stopped" }, "codex")!.tone, "info");
  for (const reason of ["guardViolation", "constructor", undefined]) assert.match(summaryLine({ state: "failed", reason }, "codex")!.text, /couldn’t be summarised\. The conversation is as it was\./);
  assert.equal(summaryLine({ state: "ok" }, "codex"), null);
  const line = { kind: "notice", id: "t1:notice:1", tone: "info", text: summaryLine({ state: "summarised" }, "codex")!.text };
  assert.equal(savedItems([line]).length, 1);
});

test("the meter's advice points to the button when there is one", () => {
  const usage = { context: { used: 170, window: 200 } } as never;
  assert.match(contextMeter(usage)!.advice!, /start a new request with it\.$/);
  assert.equal(contextMeter(usage, true)!.advice, "This conversation is getting long.");
});
