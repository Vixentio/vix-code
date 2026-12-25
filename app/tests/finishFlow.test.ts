import assert from "node:assert/strict";
import { test } from "node:test";

import { report } from "../src/model/finish.ts";
import type { Request } from "../src/model/request.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const FILE = { sha256: "a".repeat(64), devCommand: "npm run dev" };

/** The whole store with agents that ran for real as far as the window can tell: `names` are done, `after` waits for all of
 *  them. `run`: what each try to put their work together answers, the last one again and again. */
async function team({ names = ["Core", "Page"], after = [] as string[], run = [() => ({ server: true, kept: [] as string[] })], ports = {} as Partial<Ports>, features = {} } = {}) {
  const calls: string[] = [];
  let ids = 0, runs = 0;
  /** What the project's file asks before an agent starts, and how a start and its cancel answer. */
  const engine = { asks: false, start: async (_name: string): Promise<unknown> => ({}), cancel: { cancelled: true } as { cancelled: boolean; stopping?: boolean } };
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project], workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: {
      status: "planned", title: "Tracker", summary: "A tracker.",
      agents: [...names, ...after].map((name) => ({ name, responsibility: "implement", brief: `Build ${name}.`, depends_on: after.includes(name) ? names : [], areas: [] })),
    } }),
    start: async (...args: Parameters<Ports["start"]>) => { calls.push(`start ${args[5]}`); return engine.start(args[5]!); },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async (thread: string) => { calls.push(`steer ${thread}`); return {}; },
    stop: async (thread: string) => { calls.push(`stop ${thread}`); return {}; },
    newID: () => `t${++ids}`, now: () => 1000,
    environments: {
      inspect: async () => (engine.asks ? { file: FILE, trusted: false } : { trusted: true }), trust: async () => undefined, start: async () => undefined, open: async () => undefined,
      stop: async (app: string) => { calls.push(`stop app ${app}`); }, archive: async (app: string) => { calls.push(`archive app ${app}`); },
    },
    workspaces: { cancelStart: async (thread: string) => { calls.push(`cancel ${thread}`); return engine.cancel; } },
    finishedApp: { run: async (app: string) => { calls.push(`run ${app}`); return run[Math.min(runs++, run.length - 1)]!(); } },
    ...ports,
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, laneBase: "available", finishedApp: "available", finishedChecks: "available", settles: "available", ...features } } as never);
  const id = await store.startRequest(project, "A tracker", "auto");
  await store.approveRequest(id);
  const now = (): Request => store.get().requests[id]!;
  const thread = (name: string) => now().lanes.find((lane) => lane.name === name)!.threadId;
  /** An agent's turn ends. */
  const done = async (name: string, task: object = {}) => {
    store.notification("thread.task", { thread: thread(name), status: "needsReview", files: 1, added: 3, ...task });
    await tick();
  };
  const checks = async (...list: [string, string][]) => {
    store.notification("request.checks", { app: now().finish!.app, done: true, checks: list.map(([role, state]) => ({ name: `npm run ${role}`, role, state })) });
    await tick();
  };
  const server = async (state: string, more = {}) => { store.notification("environment.state", { thread: now().finish!.app, state, port: 41_030, ...more }); await tick(); };
  const stages = () => requestProgress(now(), undefined, true)!.stages.map(({ id: stage, label, mark }) => `${stage} ${label} ${mark}`);
  return { store, engine, calls, id, now, thread, done, checks, server, stages, words: () => { const { lead, words } = report(now()); return `${lead} ${words}`; } };
}
const CHECKED = { gitHubStatus: "ready", branch: "vixentio/tracker", requiredChecks: [], files: [{ path: "src/app.ts", change: "modified", added: 3, removed: 1 }] };
const overlap = () => { throw { reason: "baseConflict", message: "They conflict.", files: ["src/app.ts"] }; };

test("Stop ends a final pass that hasn't started: behind the project file's question, which goes with it", async () => {
  const { store, engine, calls, id, now, thread, done, words } = await team({ run: [overlap] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(now().finish?.phase, "settling");
  assert.equal(store.get().environments.prompts.length, 1, "the project's file waits for the person");
  calls.length = 0;
  await store.apps.stop(id);
  await tick();
  assert.equal(calls.join(), "", "the engine has no such agent");
  assert.equal(now().lanes.find((lane) => lane.name === "Final pass")!.cancelled, true);
  assert.deepEqual(store.get().environments.prompts, [], "nothing asks for an agent that doesn't start");
  assert.equal(now().finish?.phase, "needsYou");
  assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  // Try again: another one is asked.
  engine.asks = false;
  await store.apps.again(id);
  await tick();
  assert.equal(now().finish?.phase, "settling");
  assert.ok(calls.includes("start Final pass 2"));
  assert.notEqual(thread("Final pass 2"), thread("Final pass"));
});

test("Stop ends a final pass while its copy is made, and one whose agent began in that moment", async () => {
  for (const cancelled of [true, false]) {
    let answer!: (error: unknown) => void;
    const { store, engine, calls, id, now, thread, done, words } = await team({ run: [overlap] });
    await done("Core");
    engine.cancel = { cancelled };
    engine.start = () => new Promise((_, reject) => { answer = reject; });
    await done("Page");
    const pass = thread("Final pass");
    assert.ok(store.get().threads[pass]?.creating);
    calls.length = 0;
    await store.apps.stop(id);
    await tick();
    assert.deepEqual(calls, cancelled ? [`cancel ${pass}`] : [`cancel ${pass}`, `stop ${pass}`], "too late to cancel: it stops like any other");
    if (!cancelled) continue;
    assert.equal(now().finish?.phase, "settling", "until the engine says so");
    await store.apps.stop(id);
    assert.deepEqual(calls, [`cancel ${pass}`], "asked once");
    answer({ reason: "startCancelled", message: "Cancelled." });
    await tick();
    assert.equal(now().finish?.phase, "needsYou");
    assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  }
});

test("Stop on a reply that hasn't started says that it stopped, and leaves the finished work as it was", async () => {
  const { store, engine, id, now, thread, done, checks, server, stages, words } = await team();
  await done("Core");
  await done("Page");
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  engine.asks = true;
  assert.equal(store.apps.goOn(id, "Make it blue"), true);
  await tick();
  assert.ok(stages().includes("join Working on your reply running"));
  await store.stop(thread("Final pass"));
  await tick();
  assert.deepEqual(store.get().environments.prompts, []);
  assert.ok(!stages().some((stage) => stage.includes("Working on your reply")), stages().join(", "));
  assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  // Another look at the older work, which is all there is: it is ready again, and stays so.
  engine.asks = false;
  await store.apps.again(id);
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  await store.apps.settled(id);
  assert.equal(now().finish?.phase, "ready");
});

test("Stop leaves the other agents that wait for the same question", async () => {
  const { store, engine, now, thread, done } = await team({ after: ["Look", "Docs"] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(store.get().environments.prompts.length, 1);
  await store.stop(thread("Look"));
  assert.equal(store.get().environments.prompts.length, 1, "Docs waits for it too");
  await store.stop(thread("Docs"));
  assert.deepEqual(store.get().environments.prompts, []);
  await tick();
  assert.deepEqual(now().lanes.map(({ name, cancelled }) => [name, !!cancelled]), [["Core", false], ["Page", false], ["Look", true], ["Docs", true]]);
  assert.equal(now().finish?.phase, "checking", "what the others made is put together");
});

test("Stop all ends a final pass that hasn't started, and begins nothing new", async () => {
  const first = await team({ run: [overlap] });
  await first.done("Core");
  first.engine.asks = true;
  await first.done("Page");
  await first.store.stopAll(first.id);
  assert.equal(first.now().finish?.phase, "needsYou");
  assert.equal(first.words(), "It needs you. The final pass stopped before it was done.");

  const second = await team({ after: ["Look"] });
  await second.done("Core");
  second.engine.asks = true;
  await second.done("Page");
  await second.store.stopAll(second.id);
  await tick();
  assert.equal(second.now().finish?.phase, "stopped", "what the others made isn't checked after Stop all");
  assert.equal(second.store.get().environments.lanes[second.now().finish!.app]?.state === "running", false);
});

/** Both agents are done and what they made runs; its checks don't say anything yet. */
async function checking(options: Parameters<typeof team>[0] = {}) {
  const flow = await team(options);
  await flow.done("Core");
  await flow.done("Page");
  await flow.server("running");
  assert.equal(flow.now().finish?.phase, "checking");
  return flow;
}

test("archiving ends the checks and closes the finished app; what was found stays, and Try it makes it again", async () => {
  const { store, calls, id, now, server, checks, words } = await checking();
  const app = now().finish!.app;
  calls.length = 0;
  assert.equal(await store.workspaces.archive(id, "keep"), null);
  assert.ok(now().archived);
  assert.ok(calls.includes(`stop app ${app}`) && calls.includes(`archive app ${app}`), calls.join());
  assert.equal(now().finish?.phase, "stopped");
  const next = now().finish!.app;
  assert.notEqual(next, app, "the old copy is gone");
  // What the old one still says is of no use, and nobody is sent to repair a request that was put away.
  store.notification("request.checks", { app, done: true, checks: [{ name: "npm test", role: "test", state: "failed" }] });
  await server("running");
  await checks(["test", "failed"]);
  await store.apps.settled(id);
  await store.apps.tryIt(id);
  assert.deepEqual(now().lanes.map(({ name }) => name), ["Core", "Page"]);
  assert.ok(!calls.some((call) => call.startsWith("run") || call.startsWith("start")), calls.join());
  store.workspaces.restore(id);
  assert.equal(words(), "Stopped. Both tasks are done, but not checked together.");
  await store.apps.tryIt(id);
  assert.ok(calls.includes(`run ${next}`));
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  // Put away when it was ready, it still says so.
  await store.workspaces.archive(id, "keep");
  assert.equal(now().finish?.phase, "ready");
  assert.match(words(), /^It’s ready to try\./);
});

test("archiving takes the question of a final pass that hasn't started with it", async () => {
  const { store, engine, id, now, done } = await team({ run: [overlap] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(await store.workspaces.archive(id, "keep"), null);
  assert.deepEqual(store.get().environments.prompts, []);
  assert.equal(now().lanes.at(-1)!.cancelled, true);
  assert.equal(now().finish?.phase, "needsYou");
});

test("Publish ends the checks under way: no agent is added while the pull request opens, and one that fails can go on", async () => {
  let publish!: { resolve(value: unknown): void; reject(error: unknown): void };
  const publishing = {
    preflight: async () => CHECKED,
    publish: () => new Promise((resolve, reject) => { publish = { resolve, reject }; }),
  } as unknown as Ports["publishing"];
  const { store, calls, id, now, server, checks, words } = await checking({ ports: { publishing } });
  await store.review(id);
  assert.equal(now().publication?.status, "ready");
  store.editPublication(id, { title: "Tracker" });
  calls.length = 0;
  const sent = store.publish(id);
  await tick();
  assert.equal(now().publication?.status, "publishing");
  assert.equal(now().finish?.phase, "stopped");
  assert.ok(calls.includes(`stop app ${now().finish!.app}`));
  await server("stopped");
  await checks(["test", "failed"]);
  await store.apps.settled(id);
  assert.equal(now().lanes.length, 2, "nobody is sent to repair it");
  publish.reject({ reason: "network", message: "GitHub didn’t answer." });
  await sent;
  assert.notEqual(now().publication?.status, "publishing");
  assert.equal(words(), "Stopped. Both tasks are done, but not checked together.");
  await store.apps.tryIt(id);
  assert.equal(now().finish?.phase, "checking");
});

test("Review is read again after a final pass that was added while it was open", async () => {
  const asked: string[][] = [];
  const publishing = { preflight: async (threads: string[]) => { asked.push(threads); return CHECKED; } } as unknown as Ports["publishing"];
  const { store, id, now, thread, done, checks } = await checking({ ports: { publishing } });
  await store.review(id);
  store.editPublication(id, { title: "My own title" });
  assert.equal(now().publication?.status, "ready");
  await checks(["test", "failed"]);
  assert.equal(now().finish?.phase, "fixing");
  assert.equal(now().publication, undefined, "its list is of the older work");
  assert.equal(now().described?.title, "My own title");
  await done("Final pass");
  await store.review(id);
  assert.deepEqual(asked.at(-1), [thread("Core"), thread("Page"), thread("Final pass")]);
  assert.equal(now().publication?.title, "My own title");
});

test("a message to an agent while the checks run ends them, so nothing they find is sent after it", async () => {
  const { store, calls, id, now, thread, done, checks, server } = await team();
  await done("Core");
  await done("Page");
  await server("running");
  assert.equal(now().finish!.phase, "checking");
  await store.steer(thread("Page"), "Make the header blue");
  assert.equal(now().finish!.phase, "stopped");
  assert.ok(calls.includes(`stop app ${now().finish!.app}`));
  await checks(["test", "failed"]);
  assert.deepEqual([now().lanes.length, now().finish!.phase], [2, "stopped"], "no final pass for work that goes on");
  store.notification("thread.task", { thread: thread("Page"), status: "applying", files: 1, added: 3 });
  await done("Page", { added: 9 });
  assert.equal(now().finish!.phase, "checking");
  assert.equal(calls.filter((call) => call.startsWith("run")).length, 2);
  assert.equal(store.get().requests[id]!.publication, undefined);
});
