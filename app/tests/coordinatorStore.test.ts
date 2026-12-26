import { HERE } from "../src/model/computerNotes.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { requestSignal } from "../src/attention.ts";
import { DEFAULT_LIMITS, endWords } from "../src/model/coordinator.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const LANE = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function ports(calls: unknown[][], start: (...args: unknown[]) => Promise<unknown> = async (id) => ({ coordinator: id, model: "claude-opus-5-5" })): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { calls.push(["planner"]); throw new Error("no planner"); },
    start: async (...args) => { calls.push(["start", args[0]]); return {}; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async (thread, text) => { calls.push(["steer", thread, text]); return {}; },
    stop: async (thread) => { calls.push(["stop", thread]); return {}; },
    coordinator: {
      start: async (...args: unknown[]) => { calls.push(["coordinator.start", ...args]); return start(...args); },
      stop: async (coordinator: string, lanes: string) => { calls.push(["coordinator.stop", coordinator, lanes]); return { ok: true }; },
    },
    newID: () => `0000000${++id}-aaaa-4bbb-8ccc-0123456789ab`,
    now: () => 1000,
  };
}

const ready = (coordinate: string) => ({ state: "ready", message: null, features: { coordinate } });

test("an engine without coordinateV1 starts no coordinator", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls));
  store.engineStatus(ready("engine"));
  assert.equal(await store.startCoordinator(project, "Split checkout", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }), null);
  assert.deepEqual(calls, []);
  assert.equal(Object.keys(store.get().requests).length, 0);
});

test("a coordinator starts with the person's words, runs its lanes, and its messages reach them as from it", async () => {
  const calls: unknown[][] = [];
  const own = ports(calls);
  const store = createStore({ ...own, coordinator: { ...own.coordinator!, stop: async (coordinator, lanes) => {
    calls.push(["coordinator.stop", coordinator, lanes]);
    // The engine has ended them by the time it answers.
    store.notification("thread.task", { thread: LANE, task: "t1", status: "stopped", state: "cancelled" });
    return { ok: true };
  } } });
  store.engineStatus(ready("available"));
  const id = (await store.startCoordinator(project, "  Split checkout into steps  ", "bypassPermissions",
    { agents: ["claudeCode", "codex"], limits: { lanes: 3, messages: 10, minutes: 30 }, model: "claude-opus-5-5" }))!;
  assert.ok(id);
  const started = calls.find((call) => call[0] === "coordinator.start")!;
  const coordinatorId = started[1] as string;
  // No project file read here (no environments): nothing trusted goes with it.
  assert.deepEqual(started.slice(2), ["p1", "Split checkout into steps", "bypassPermissions", "claude-opus-5-5", ["claudeCode", "codex"], { lanes: 3, messages: 10, minutes: 30 }, undefined, undefined]);
  assert.ok(!calls.some((call) => call[0] === "planner" || call[0] === "start"), "no planner, and Rust never starts its lanes itself");
  let request = store.get().requests[id]!;
  assert.equal(request.coordinator?.state, "running");
  assert.equal(request.mode, "bypassPermissions");
  assert.equal(store.get().view.kind, "thread");
  assert.equal(requestSignal(request).localAgents, 1, "the coordinator is an agent on this computer");

  const activity = (params: Record<string, unknown>) => store.notification("coordinator.activity", { coordinator: coordinatorId, at: 1000, ...params });
  activity({ kind: "message", text: "Plan: one lane for the steps." });
  activity({ kind: "lane", lane: LANE, name: "Steps", agent: "codex", instruction: "Split the page into steps.", mode: "bypassPermissions",
    project: { id: "p1", name: "acme", root: "/work/acme" }, used: { lanes: 1, messages: 0 } });
  activity({ kind: "laneStarted", lane: LANE, task: "t1", copy: "/data/c", branch: "vixentio/steps", agent: "codex" });
  // From now on it's an ordinary lane: the engine's thread notifications reach it.
  store.notification("thread.task", { thread: LANE, task: "t1", status: "applying", state: "executing" });
  request = store.get().requests[id]!;
  assert.equal(request.lanes[0]!.thread?.task?.status, "applying");
  assert.equal(store.get().threads[LANE]?.branch, "vixentio/steps");

  activity({ kind: "sent", lane: LANE, text: "Keep the old URL working.", delivery: "steered", used: { lanes: 1, messages: 1 } });
  activity({ kind: "sent", lane: LANE, text: "Add a test.", delivery: "queued", deliver: "Add a test for each step.", used: { lanes: 1, messages: 2 } });
  assert.equal(store.get().requests[id]!.lanes[0]!.queued?.items[0]?.from, "coordinator");
  // The turn ends waiting for a follow-up: the queue sends the coordinator's words, shown as from it.
  store.notification("thread.task", { thread: LANE, task: "t1", status: "needsReview", state: "readyForReview", files: 2 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.filter((call) => call[0] === "steer"), [["steer", LANE, "Add a test for each step."]]);
  const said = store.get().threads[LANE]!.items.filter((item) => item.kind === "you");
  assert.deepEqual(said.map((item) => item.kind === "you" && [item.text, item.from ?? "you"]), [
    ["Split the page into steps.", "coordinator"], ["Keep the old URL working.", "coordinator"], ["Add a test for each step.", "coordinator"],
  ]);
  assert.equal(store.get().requests[id]!.lanes[0]!.queued, undefined);

  // Stop with lanes: the coordinator ends first (its end comes before the answer), then its lanes.
  store.notification("thread.task", { thread: LANE, task: "t1", status: "applying", state: "executing" });
  await store.stopAll(id);
  assert.deepEqual(calls.filter((call) => call[0] === "coordinator.stop"), [["coordinator.stop", coordinatorId, "stop"]]);
  // Each one at work gets its own Stop too, which ends the dev server its agent started.
  assert.deepEqual([...new Set(calls.filter((call) => call[0] === "stop").map((call) => call[1]))], [LANE]);
  assert.equal(store.get().requests[id]!.coordinator?.state, "ended");
  assert.equal(endWords(store.get().requests[id]!.coordinator!), "Stopped by you, with its agents. Their changes are kept.");
});

test("its lanes get the project's environment: the trusted file goes with it, and their Dev server rows show", async () => {
  const calls: unknown[][] = [];
  const base = ports(calls);
  const digest = "a".repeat(64);
  const file = { sha256: digest, include: [], setup: "npm ci", devCommand: "npm run dev", devPort: 5173 };
  let trusted = true;
  base.environments = {
    inspect: async (projectId: string) => { calls.push(["inspect", projectId]); return { file, trusted }; },
    trust: async () => undefined, start: async (thread: string) => { calls.push(["env.start", thread]); },
    stop: async () => undefined, archive: async () => undefined, open: async () => undefined,
  };
  const store = createStore(base);
  store.engineStatus(ready("available"));
  const id = (await store.startCoordinator(project, "Split checkout", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }))!;
  const started = calls.find((call) => call[0] === "coordinator.start")!;
  assert.equal(started[8], digest, "the file the person trusted, for Rust to check against its approval");
  const coordinatorId = started[1] as string;
  const activity = (params: Record<string, unknown>) => store.notification("coordinator.activity", { coordinator: coordinatorId, at: 1000, ...params });
  activity({ kind: "lane", lane: LANE, name: "Steps", agent: "claudeCode", instruction: "Split it.", mode: "auto",
    project: { id: "p1", name: "acme", root: "/work/acme" }, used: { lanes: 1, messages: 0 }, portBase: 41200 });
  // Rust routes the lane's block from the same activity; its environment is heard as a lane this window started.
  store.notification("environment.state", { thread: LANE, state: "stopped", copy: "/data/c", port: 41200, preview: "http://127.0.0.1:7777/x" });
  assert.deepEqual(store.get().environments.lanes[LANE], { state: "stopped", port: 41200, configured: true, error: undefined, hibernating: undefined,
    copy: "/data/c", preview: "http://127.0.0.1:7777/x", lines: undefined });
  // Nothing started by itself.
  assert.ok(!calls.some((call) => call[0] === "env.start"));
  // A lane that didn't start has no environment.
  const FAILED = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  activity({ kind: "lane", lane: FAILED, name: "Docs", agent: "claudeCode", instruction: "Docs.", mode: "auto",
    project: { id: "p1", name: "acme", root: "/work/acme" }, used: { lanes: 2, messages: 0 } });
  activity({ kind: "laneFailed", lane: FAILED, reason: "copyFailed", message: "No copy." });
  store.notification("environment.state", { thread: FAILED, state: "stopped", port: 41210 });
  assert.equal(store.get().environments.lanes[FAILED], undefined);
  assert.ok(store.get().requests[id]);

  // An untrusted file: its lanes still get rows, and nothing trusted goes with the start.
  trusted = false;
  await store.startCoordinator(project, "Again", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null });
  assert.equal(calls.filter((call) => call[0] === "coordinator.start").at(-1)!.at(-1), undefined);
});

test("a refused start ends it plainly, and removing waits for a running coordinator", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls, async () => { throw { reason: "agentNotInstalled", message: "Claude Code isn’t installed on this computer." }; }));
  store.engineStatus(ready("available"));
  const id = (await store.startCoordinator(project, "Go", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }))!;
  const coordinator = store.get().requests[id]!.coordinator!;
  assert.equal(coordinator.state, "ended");
  assert.equal(endWords(coordinator), "Didn’t start. Claude Code isn’t installed on this computer.");

  const running = createStore(ports([]));
  running.engineStatus(ready("available"));
  const other = (await running.startCoordinator(project, "Go", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }))!;
  running.askRemove(other);
  await running.confirmRemove();
  assert.equal(running.get().removing?.error, "Stop the coordinator first.");
  assert.ok(running.get().requests[other]);

  // The engine went away under it: it's over, said as a restart.
  running.engineStatus({ state: "restarting", message: null, features: { coordinate: "available" } });
  assert.equal(endWords(running.get().requests[other]!.coordinator!), "Stopped when the engine restarted. Its agents are kept.");
});

test("Stop keeps the lanes by default, and a failed stop leaves it running with Stop again", async () => {
  const calls: unknown[][] = [];
  const base = ports(calls);
  const store = createStore(base);
  store.engineStatus(ready("available"));
  const id = (await store.startCoordinator(project, "Go", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }))!;
  base.coordinator!.stop = async () => { throw { reason: "engineTimeout", message: "The engine didn't answer in time." }; };
  await store.stopCoordinator(id, "keep");
  assert.equal(store.get().requests[id]!.coordinator?.state, "running");
  assert.equal(store.get().requests[id]!.coordinator?.stopping, undefined);
  assert.equal(store.get().banner, "The engine didn't answer in time.");
  base.coordinator!.stop = async () => ({ ok: true });
  await store.stopCoordinator(id, "keep");
  assert.equal(endWords(store.get().requests[id]!.coordinator!), "Stopped by you. Its agents keep working.");
});

test("a team's request is coordinated for the team, once the engine takes it", async () => {
  const calls: unknown[][] = [];
  const share = "11111111-1111-4111-8111-111111111111", teamProject = "22222222-2222-4222-8222-222222222222";
  const make = () => createStore({
    ...ports(calls),
    accountState: async () => ({ signedIn: true, userId: "u1", email: null }),
    sharing: async (action) => action === "teamProjects"
      ? { projects: [{ share, project: teamProject, name: "acme-web", teamTitle: "Acme", role: "editor", localProjectIds: ["p1"] }] } : {},
  });
  const go = async (teamContext: string, shared = true) => {
    calls.length = 0;
    const store = make();
    await store.load();
    await store.loadTeams();
    store.setShareRequests("p1", shared);
    store.engineStatus({ state: "ready", message: null, features: { coordinate: "available", teamContext } });
    store.computerNotes.write(HERE, "has the iOS simulator");
    const id = (await store.startCoordinator(project, "Split checkout", "auto", { agents: ["claudeCode"], limits: DEFAULT_LIMITS, model: null }))!;
    // [name, id, project, instruction, …]
    const start = calls.find((call) => call[0] === "coordinator.start")!, team = start.at(-1), instruction = String(start[3]);
    store.dispose();
    return { store, id, team, instruction };
  };
  const { store, id, team, instruction } = await go("available");
  assert.equal(instruction, "Split checkout", "what the person wrote about their computers never goes with a team's request");
  assert.deepEqual(team, { share, project: teamProject, work: id, title: "Split checkout", lanes: DEFAULT_LIMITS.lanes });
  assert.equal(store.get().requests[id]?.localTeam?.status, "pending");
  // An older engine would leave the team out: the request says it's this computer's.
  const older = await go("engine");
  assert.equal(older.team, undefined);
  assert.match(older.instruction, /has the iOS simulator/);
  assert.equal(older.store.get().requests[older.id]?.localTeam, undefined);
  assert.equal((await go("available", false)).team, undefined);
});
