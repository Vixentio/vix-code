import assert from "node:assert/strict";
import { test } from "node:test";

import type { Project } from "../src/ipc.ts";
import { teardownLogsOf, teardownProblem } from "../src/model/teardown.ts";
import { createStore, type Ports } from "../src/store.ts";

const LANE = "11111111-1111-4111-8111-111111111111";

test("logs are read only as Rust sends them", () => {
  const log = { thread: LANE, project: "Shop", at: 5, state: "failed", lines: ["no database"] };
  assert.deepEqual(teardownLogsOf([log]), [log]);
  assert.deepEqual(teardownLogsOf([{ ...log, state: "toString" }, { ...log, at: "5" }, { ...log, lines: null }, null, 3]), []);
  assert.deepEqual(teardownLogsOf([{ ...log, lines: ["a", 3] }])[0]?.lines, ["a"]);
  assert.deepEqual(teardownLogsOf({}), []);
});

test("only a teardown that didn't finish is said, and that the copy went anyway", () => {
  for (const quiet of [null, {}, { teardown: null }, { teardown: { state: "done", lines: [] } }, { teardown: { state: "odd" } }]) assert.equal(teardownProblem(quiet), null);
  assert.match(teardownProblem({ teardown: { state: "tooLong" } })!, /The copy is removed.*Stopped after 2 minutes.*Settings, Workspaces/);
});

test("a failed teardown never keeps a request that is archived or removed", async () => {
  const project: Project = { id: "p1", name: "Shop", root: "/shop" };
  const failed = { teardown: { state: "failed", lines: ["no database"] } };
  let id = 0;
  const store = createStore({
    accountState: async () => ({ signedIn: false, userId: null, email: null }) as never,
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); },
    start: async (thread: string) => ({ thread, copy: "/copy" }),
    answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => `${++id}1111111-1111-4111-8111-111111111111`.slice(-36),
    now: () => 1000,
    environments: { inspect: async () => ({ trusted: true, file: { sha256: "a".repeat(64), include: [], teardown: "docker compose down" } }) } as never,
    workspaces: {
      dependencies: async () => ({ state: "none" }), settings: async () => ({ archiveDays: 7 }),
      free: async () => ({ patch: true, bytes: 12, ...failed }),
      teardowns: async () => [{ thread: LANE, project: "Shop", at: 5, state: "failed", lines: ["no database"] }],
    } as never,
    archive: async () => failed,
  } as Ports);
  await store.workspaces.loadRuns("p1");
  assert.equal(store.get().workspaces.runs.p1?.teardown, "docker compose down");
  const first = await store.startThread(project, "Fix the header", "auto");
  const lane = store.get().requests[first]!.lanes[0]!.threadId;
  store.notification("thread.task", { thread: lane, task: "k", title: "x", state: "readyForReview", status: "needsReview", files: 1, added: 1, removed: 0 });
  await store.workspaces.archive(first, "free");
  assert.equal(store.get().requests[first]!.archived?.lanes[lane], "patch");
  assert.match(store.get().banner ?? "", /teardown command didn’t finish/);
  store.askRemove(first);
  await store.confirmRemove();
  assert.equal(store.get().requests[first], undefined);
  await store.workspaces.loadTeardowns();
  assert.equal(store.get().workspaces.teardowns[0]?.lines[0], "no database");
});
