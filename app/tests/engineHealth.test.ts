import assert from "node:assert/strict";
import { test } from "node:test";

import type { EngineStatus } from "../src/ipc.ts";
import {
  engineFailure, engineHealth, NEEDS_RESTART, newAgentsBlocked, restartBlocked, restartQuestion,
} from "../src/model/engineHealth.ts";
import { runOnState } from "../src/model/cloud.ts";
import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, menuState } from "../src/ui/palette/items.ts";
import { runCommand, type CommandContext } from "../src/ui/palette/run.ts";

const ready = (reaper: string, restart: string | null = null): EngineStatus => ({ state: "ready", message: null, reaper, restart });
const project = { id: "p1", name: "acme", root: "/work/acme" };
const planned = {
  status: "planned", title: "Refunds", summary: "Two agents.",
  agents: [
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Review", responsibility: "review", brief: "Check the rules.", depends_on: [], areas: ["tax rules"] },
  ],
};

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[] } {
  const calls: string[] = [];
  let id = 0;
  return {
    calls,
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => ready("running"),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: planned }),
    start: async (thread) => { calls.push(`start ${thread}`); return {}; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    restartEngine: async () => { calls.push("restartEngine"); },
    newID: () => `t${++id}`,
    now: () => 1000,
    ...overrides,
  };
}

function context(store: ReturnType<typeof createStore>): CommandContext {
  return {
    state: store.get(), store, sidebarHidden: false,
    ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
  };
}

test("only an unavailable or lost reaper needs a restart; an engine without one is fine", () => {
  assert.equal(engineHealth(ready("running")), "ok");
  assert.equal(engineHealth(ready("none")), "ok");
  assert.equal(engineHealth({ state: "ready" }), "ok", "an older engine sends no reaper");
  assert.equal(engineHealth(ready("lost", "needed")), "needsRestart");
  assert.equal(engineHealth(ready("unavailable", "needed")), "needsRestart");
  assert.equal(engineHealth(ready("lost", "waiting")), "restartWaiting");
  assert.equal(engineHealth({ state: "restarting", reaper: "lost", restart: "waiting" }), "ok", "only a ready engine is judged");
  assert.equal(newAgentsBlocked(ready("running")), null);
  assert.equal(newAgentsBlocked(ready("lost", "waiting")), NEEDS_RESTART);
  assert.equal(newAgentsBlocked(ready("unavailable", "needed")), NEEDS_RESTART);
});

test("the engine's refusal reads as the fixed sentence, never its own words", () => {
  assert.deepEqual(engineFailure({ reason: "childReaperUnavailable", message: "raw" }), { reason: "childReaperUnavailable", message: NEEDS_RESTART });
  assert.deepEqual(engineFailure({ reason: "engineError", message: "ProcessSupervisorError.childReaperUnavailable" }),
    { reason: "childReaperUnavailable", message: NEEDS_RESTART });
  const other = { reason: "threadNotFound", message: "That thread isn't available." };
  assert.equal(engineFailure(other), other);
});

test("the confirmation names how many agents stop", () => {
  assert.match(restartQuestion(1), /stops 1 agent working on this Mac\. It comes back stopped, with Resume/);
  assert.match(restartQuestion(3), /stops 3 agents working on this Mac\. They come back stopped/);
  assert.match(restartQuestion(0), /stops nothing/);
  for (const words of [restartQuestion(0), restartQuestion(1), restartQuestion(2), NEEDS_RESTART]) {
    assert.ok(!/[—!]/.test(words), words);
  }
});

test("Restart engine is refused only while the engine starts, a publish runs or a move seals", () => {
  const engine = { state: "ready" };
  assert.equal(restartBlocked({ engine, publishing: false, moving: false }), null);
  assert.equal(restartBlocked({ engine, publishing: true, moving: false }), "A publish is running");
  assert.equal(restartBlocked({ engine, publishing: false, moving: true }), "A move to the cloud is running");
  assert.equal(restartBlocked({ engine: { state: "restarting" }, publishing: false, moving: false }), "The engine is starting");
  assert.equal(restartBlocked({ engine: { state: "starting" }, publishing: false, moving: false }), "The engine is starting");
  // An engine that stopped for good, or wasn't there, is what the button starts again (Rust does).
  assert.equal(restartBlocked({ engine: { state: "stopped" }, publishing: false, moving: false }), null);
  assert.equal(restartBlocked({ engine: { state: "missing" }, publishing: false, moving: false }), null);
});

test("a new request on this computer is off with the reason while the reaper needs a restart", () => {
  const blocked = newAgentsBlocked(ready("lost", "needed"));
  const runOn = runOnState({
    signedIn: true, localOnly: false, hasLocalProject: true, engineReady: !blocked, engineMessage: blocked,
    teamProjects: [], selectedTeamProject: null, teamError: null, checkingAccess: false, access: null,
  });
  assert.deepEqual(runOn.local, { enabled: false, reason: NEEDS_RESTART });
});

test("a refused start shows the fixed sentence on the lane", async () => {
  const fake = ports({ start: async () => { throw { reason: "engineError", message: "spawn failed: childReaperUnavailable" }; } });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change hello.txt", "auto");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const words = JSON.stringify(store.get().threads[id]);
  assert.ok(words.includes(NEEDS_RESTART), words);
  assert.ok(!words.includes("spawn failed"));
});

test("Restart engine asks first while agents work here, and runs at once when nothing would stop", async () => {
  const fake = ports({ engineStatus: async () => ready("lost", "waiting") });
  const store = createStore(fake);
  await store.load();
  assert.equal(commandSpecs(context(store))["restart-engine"].disabled, undefined);
  assert.ok(menuState(context(store)).enabled.includes("restart-engine"));
  assert.ok(runCommand("restart-engine", context(store)));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fake.calls, ["restartEngine"], "nothing works here: no question");
  assert.equal(store.get().restartingEngine, null);

  store.engineStatus(ready("running"));
  const id = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(id);
  store.notification("thread.task", { thread: "t2", status: "applying" });
  store.notification("thread.task", { thread: "t3", status: "applying" });
  store.engineStatus(ready("lost", "waiting"));
  fake.calls.length = 0;
  runCommand("restart-engine", context(store));
  assert.deepEqual(store.get().restartingEngine, { busy: false, error: null });
  assert.deepEqual(fake.calls, [], "the window asks before anything stops");
  store.cancelRestartEngine();
  assert.equal(store.get().restartingEngine, null);
  store.askRestartEngine();
  await store.restartEngine();
  assert.deepEqual(fake.calls, ["restartEngine"]);
  assert.equal(store.get().restartingEngine, null);
});

test("a press with nothing working holds the button without a question, and a double press restarts once", async () => {
  let finish: () => void = () => {};
  let presses = 0;
  const fake = ports({ restartEngine: () => new Promise<void>((resolve) => { presses += 1; finish = resolve; }) });
  const store = createStore(fake);
  await store.load();
  store.askRestartEngine();
  assert.deepEqual(store.get().restartingEngine, { busy: true, error: null, quiet: true }, "busy, with no question");
  store.askRestartEngine();
  void store.restartEngine();
  assert.equal(presses, 1, "the second press restarts nothing more");
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.get().restartingEngine, null);
});

test("a quiet restart that fails says so in the banner and lets the button work again", async () => {
  const fake = ports({ restartEngine: async () => { throw { reason: "engineNotReady", message: "The engine isn't running yet. Try again in a moment." }; } });
  const store = createStore(fake);
  await store.load();
  store.askRestartEngine();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.get().restartingEngine, null);
  assert.equal(store.get().banner, "The engine isn't running yet. Try again in a moment.");
});

test("a refused restart keeps the question open with Rust's sentence", async () => {
  const fake = ports({ restartEngine: async () => { throw { reason: "publishInProgress", message: "A publish is running. Restart the engine when it finishes." }; } });
  const store = createStore(fake);
  await store.load();
  const id = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(id);
  store.notification("thread.task", { thread: "t2", status: "applying" });
  store.askRestartEngine();
  await store.restartEngine();
  assert.deepEqual(store.get().restartingEngine, { busy: false, error: "A publish is running. Restart the engine when it finishes." });
});

test("the palette refuses Restart engine during a move and Approve plan of a lane here while the reaper needs a restart", async () => {
  const store = createStore(ports({ engineStatus: async () => ready("running") }));
  await store.load();
  const state = { ...store.get(), moves: { ...store.get().moves, pending: true } };
  assert.equal(commandSpecs({ ...context(store), state })["restart-engine"].disabled, "A move to the cloud is running");
  assert.ok(!menuState({ ...context(store), state }).enabled.includes("restart-engine"));
  store.engineStatus({ state: "restarting", message: null });
  assert.equal(commandSpecs(context(store))["restart-engine"].disabled, "The engine is starting");

  store.engineStatus(ready("running"));
  const id = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(id);
  store.show({ kind: "thread", id });
  store.notification("thread.task", {
    thread: "t2", status: "draft", attention: "planApproval", title: "API plan",
    plan: { goals: ["Partial refunds"], changes: [{ description: "Add an amount", files: ["api.ts"] }] },
  });
  assert.equal(commandSpecs(context(store))["approve-plan"].disabled, undefined);
  store.engineStatus(ready("lost", "needed"));
  assert.equal(commandSpecs(context(store))["approve-plan"].disabled, NEEDS_RESTART);
  assert.equal(runCommand("approve-plan", context(store)), false);
});
