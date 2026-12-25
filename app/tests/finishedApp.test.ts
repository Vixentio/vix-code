import assert from "node:assert/strict";
import test from "node:test";

import { createFinishedApps } from "../src/finishedAppStore.ts";
import { opening, wrapUp } from "../src/model/wrapUp.ts";

/** Three agents that each changed something, two of them side by side after the first; `states` are their dev servers'. */
function three(options: { run?: () => Promise<void>; feature?: string } = {}) {
  const calls: string[] = [];
  const lane = (id: string, port: number) => ({
    id, threadId: id, name: id, responsibility: "implement", writes: true, started: true, dependsOnLaneIds: [], port,
    thread: { id, items: [{ kind: "you", id: `${id}:1`, text: "Go" }, { kind: "agent", id: `${id}:2`, text: `I built ${id}.\n\nMore.` }],
      task: { status: "needsReview", files: 1, added: 3, removed: 0 } },
  });
  const lanes = [lane("core", 41_000), lane("stats", 41_010), lane("look", 41_020)];
  const request = { id: "r1", projectId: "p1", phase: "active", lanes };
  const env = (port: number, state = "running") => ({ state, port, configured: true });
  const page = (id: number, url: string) => ({ id, url, title: "", loading: false, canBack: false, canForward: false, width: null });
  const state = {
    requests: { r1: request }, engine: { state: "ready", message: null, features: { finishedApp: options.feature ?? "available" } }, apps: {} as Record<string, { id: string; busy?: boolean; error?: string }>,
    environments: { lanes: { core: env(41_000), look: env(41_020) } as Record<string, ReturnType<typeof env>>, prompts: [] },
    browser: { lanes: { look: { thread: "look", tabs: [page(7, "http://127.0.0.1:41020/"), page(8, "https://example.test/")], active: 8 } } },
  };
  const apps = createFinishedApps(
    { newID: () => "app", finishedApp: { run: async (app: string, project: string, threads: string[], all: string[]) => { calls.push(`run ${app} ${project} ${threads.join(",")}`); assert.equal(all.length, lanes.length); await options.run?.(); } } } as never,
    () => state as never, (next) => { state.apps = next as never; },
    { adopt: (app) => { calls.push("adopt " + app); }, archive: async (app) => { calls.push("archive " + app); },
      openPage: async (app, port, fresh) => { calls.push(`open ${app} ${port}${fresh ? " fresh" : ""}`); }, closePage: async (thread, tab) => { calls.push(`close ${thread} ${tab}`); } },
    (error) => error as never,
  );
  const server = async (word: string) => { state.environments.lanes.app = env(41_030, word); await apps.moved("app"); };
  return { state, lanes, calls, apps, server, request };
}

test("when the last agent is done, one app with everyone's work takes over from the agents' own", async () => {
  const { lanes, calls, apps, server } = three();
  lanes[2]!.thread.task.status = "running";
  await apps.settled("r1");
  assert.deepEqual(calls, [], "one still works");
  lanes[2]!.thread.task.status = "needsReview";
  await apps.settled("r1");
  assert.deepEqual(calls, ["adopt app", "run app p1 core,stats,look", "close look 7"], "the page at the agent's server closes, the other one stays");
  await server("starting");
  await server("running");
  assert.equal(calls.at(-1), "open app 41030 fresh", "the agents had it open, so the finished one opens");
  calls.length = 0;
  await apps.settled("r1");
  assert.deepEqual(calls, [], "once for the same work");
  await apps.tryIt("r1");
  assert.deepEqual(calls, ["open app 41030"], "Try it opens what runs");
  // One agent goes on: its next end makes the app again, and Try it never opens the older one.
  lanes[1]!.thread.items.push({ kind: "you", id: "stats:3", text: "Bigger" });
  calls.length = 0;
  await apps.tryIt("r1");
  assert.equal((calls as string[]).filter((call) => call.startsWith("run")).length, 1);
});

test("nothing starts by itself when no agent ran the app, and Try it starts it", async () => {
  const { state, calls, apps, server } = three();
  state.environments.lanes = {};
  await apps.settled("r1");
  assert.deepEqual(calls, []);
  await apps.tryIt("r1");
  await server("running");
  assert.deepEqual(calls, ["adopt app", "run app p1 core,stats,look", "open app 41030 fresh"]);
  await server("stopped");
  calls.length = 0;
  await apps.tryIt("r1");
  assert.equal((calls as string[]).filter((call) => call.startsWith("run")).length, 1, "a stopped one starts again");
  await apps.forget("r1");
  assert.equal(calls.at(-1), "archive app");
  assert.deepEqual(state.apps, {});
});

test("two agents that changed the same lines: it says so, and the agents' servers and pages stay", async () => {
  const { state, calls, apps } = three({ run: async () => { throw { reason: "baseConflict", message: "The earlier changes conflict.", files: ["src/App.tsx"] }; } });
  await apps.settled("r1");
  assert.match(state.apps.r1!.error!, /changed the same lines in src\/App\.tsx.*Review/);
  assert.equal(state.apps.r1!.busy, undefined);
  assert.ok(!calls.some((call) => call.startsWith("close")));
});

test("an older engine, or one agent, has no app of its own", async () => {
  const old = three({ feature: "engine" });
  await old.apps.tryIt("r1");
  assert.deepEqual(old.calls, []);
  const { lanes, calls, apps } = three();
  lanes.splice(1);
  await apps.tryIt("r1");
  assert.deepEqual(calls, []);
});

test("the wrap-up says what each agent did, once all of them are done", () => {
  const { request, lanes } = three();
  assert.deepEqual(wrapUp(request as never)?.map(({ name, text }) => [name, text]), [["core", "I built core."], ["stats", "I built stats."], ["look", "I built look."]]);
  lanes[0]!.thread.task.status = "running";
  assert.equal(wrapUp(request as never), null);
  lanes[0]!.thread.task.status = "needsReview";
  lanes.splice(1);
  assert.equal(wrapUp(request as never), null, "one agent's own last message says it");
});

test("an agent's opening words: the first paragraph with the list it leads to, never a heading", () => {
  assert.equal(opening("# Done\n\nI built the tracker.\n\nMore detail."), "I built the tracker.");
  assert.equal(opening("I added:\n\n- streaks\n- charts\n\nTests pass."), "I added:\n\n- streaks\n- charts");
  assert.ok(opening("word ".repeat(300)).length <= 601);
  assert.equal(opening("  "), "");
});
