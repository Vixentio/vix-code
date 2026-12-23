import assert from "node:assert/strict";
import { test } from "node:test";

import { laneStateWord } from "../src/model/request.ts";
import { orphanRequest, parseListed, parseSaved, QUIT, reconcileLane, RESTARTED, resumable, snapshotOf, type Snapshot } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[]; saved: Snapshot[] } {
  const calls: string[] = [];
  const saved: Snapshot[] = [];
  const ids = [T1, T2, "33333333-3333-4333-8333-333333333333"];
  return {
    calls,
    saved,
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "x", message: "x" }; },
    start: async (thread) => { calls.push(`start ${thread}`); return {}; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async (thread, text) => { calls.push(`steer ${thread} ${text}`); return {}; },
    stop: async (thread) => { calls.push(`stop ${thread}`); return {}; },
    saveRequests: async (snapshot) => { saved.push(JSON.parse(JSON.stringify(snapshot)) as Snapshot); },
    resume: async (thread, text) => { calls.push(`resume ${thread} ${text ?? "-"}`); return {}; },
    archive: async (thread) => { calls.push(`archive ${thread}`); return {}; },
    newID: () => ids.shift() ?? crypto.randomUUID(),
    now: () => 5000,
    ...overrides,
  };
}

/** A window that ran one request whose agent was working, saved as Rust's store would give it back. */
async function savedWindow(): Promise<Snapshot> {
  const fake = ports({ restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change the greeting in hello.txt", "alwaysAsk");
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "applying", title: "Greeting" });
  store.notification("thread.activity", { thread: id, kind: "narration", text: "Changing the greeting." });
  store.notification("thread.question", { thread: id, question: "q1", summary: "Edit hello.txt", reason: "Always Ask asks." });
  await wait(300);
  const snapshot = fake.saved.at(-1);
  assert.ok(snapshot, "the window's requests were sent to the store");
  return snapshot;
}

const live = (state: string, status: string, extra: Record<string, unknown> = {}) => ({
  status: "live",
  lane: { thread: T1, project: { id: "p1", name: "acme" }, createdAt: "2026-12-18T10:00:00Z",
    state: { task: "k1", state, status, title: "Greeting", isDraft: false, files: 1, added: 1, removed: 1 }, stoppedByRestart: false, ...extra },
});

test("the window's requests are saved in the tree's order with their layout and the one on screen", () => {
  const snapshot = snapshotOf({
    requests: { a: { id: "a" } as never, b: { id: "b" } as never }, order: ["b", "a", "gone"],
    layouts: { a: "grid", other: "grid" }, view: { kind: "thread", id: "a" },
  });
  assert.deepEqual(snapshot.requests.map((r) => r.id), ["b", "a"]);
  assert.deepEqual(snapshot.layouts, { a: "grid" });
  assert.equal(snapshot.selected, "a");
  assert.equal(snapshotOf({ requests: {}, order: [], layouts: {}, view: { kind: "new" } }).selected, null);
});

test("nothing is saved before the saved requests were read back", async () => {
  let release!: () => void;
  const fake = ports({ restoreRequests: () => new Promise((resolve) => { release = () => resolve({ saved: { requests: [] }, lanes: {} }); }) });
  const store = createStore(fake);
  const loading = store.load();
  await wait();
  await store.startThread(project, "Early", "auto");
  await wait(300);
  assert.equal(fake.saved.length, 0);
  release();
  await loading;
  store.show({ kind: "new" });
  await wait(300);
  assert.equal(fake.saved.at(-1)?.requests.length, 1);
});

test("a request comes back after a restart: the engine's state wins, the stopped agent says so, and Resume continues it", async () => {
  const snapshot = await savedWindow();
  const fake = ports({ restoreRequests: async () => ({ saved: snapshot, lanes: { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) }, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const state = store.get();
  const request = state.requests[T1];
  assert.ok(request);
  assert.deepEqual(state.order, [T1]);
  // The last request on screen is on screen again, following the same lane.
  assert.deepEqual(state.view, { kind: "thread", id: T1 });
  assert.equal(request.followed, T1);
  const thread = state.threads[T1]!;
  assert.equal(thread.task?.state, "interrupted");
  assert.deepEqual(thread.items.map((item) => item.kind), ["you", "agent", "question", "notice"]);
  assert.equal(thread.items.find((item) => item.kind === "question")?.kind === "question" &&
    (thread.items[2] as { resolved: boolean }).resolved, true, "a question can't outlive the agent that asked it");
  assert.deepEqual(thread.items.at(-1), { kind: "notice", id: `${T1}:notice:3`, tone: "info", text: RESTARTED });
  assert.equal(resumable(request.lanes[0]!), true);
  assert.equal(laneStateWord(request.lanes[0]!, request.lanes).word, "Stopped");
  // Nothing ran by itself.
  assert.deepEqual(fake.calls, []);
  // A follow-up to a stopped lane resumes it; Resume alone sends no words.
  await store.steer(T1, "Carry on");
  await store.resume(T1);
  assert.deepEqual(fake.calls, [`resume ${T1} Carry on`, `resume ${T1} -`]);
  // Reading it back again doesn't add the line twice.
  const again = reconcileLane(store.get().requests[T1]!.lanes[0]!, live("interrupted", "needsReview", { stoppedByRestart: true }) as never);
  assert.equal(again.thread!.items.filter((item) => item.kind === "notice").length, 1);
});

test("a restored lane's Dev server row comes back stopped on its block, and nothing starts", async () => {
  const snapshot = await savedWindow();
  const inspected: string[] = [];
  const fake = ports({
    restoreRequests: async () => ({ saved: snapshot, orphans: [],
      lanes: { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true, environment: true, environmentPort: 41300, copy: "/data/thread-1" }) } }),
    environments: {
      inspect: async (projectId: string) => { inspected.push(projectId); return { file: { sha256: "a".repeat(64), include: [], devCommand: "npm run dev", devPort: 5173 }, trusted: false }; },
      trust: async () => undefined, start: async () => { fake.calls.push("env.start"); }, stop: async () => undefined, archive: async () => undefined, open: async () => undefined,
    },
  });
  const store = createStore(fake);
  await store.load();
  await wait();
  assert.deepEqual(inspected, ["p1"]);
  assert.deepEqual(store.get().environments.lanes[T1], { state: "stopped", port: 41300, configured: true, copy: "/data/thread-1" });
  assert.deepEqual(fake.calls, [], "never started without the person and the trust check");
  // Its later events are heard as any lane's.
  store.notification("environment.state", { thread: T1, state: "starting", port: 41300 });
  assert.equal(store.get().environments.lanes[T1]?.state, "starting");
  // A listed lane without a routed block gets no row.
  assert.equal(parseListed({ thread: T2, project: { id: "p1" }, environmentPort: 80 })?.environmentPort, undefined);
});

test("a lane stopped by quitting Vix Code says so, not that the engine restarted", async () => {
  assert.equal(QUIT, "Vix Code quit; the agent stopped. Its changes so far are kept.");
  const snapshot = await savedWindow();
  const lanes = { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) };
  const quit = createStore(ports({ restoreRequests: async () => ({ saved: snapshot, lanes, orphans: [], quit: true }) }));
  await quit.load();
  assert.deepEqual(quit.get().threads[T1]!.items.at(-1), { kind: "notice", id: `${T1}:notice:3`, tone: "info", text: QUIT });
  // Read back again (the engine restarted later), the stop isn't told twice, in either words.
  const again = reconcileLane(quit.get().requests[T1]!.lanes[0]!, lanes[T1] as never);
  assert.equal(again.thread!.items.filter((item) => item.kind === "notice").length, 1);

  // Without the fact (an engine restart, or the whole app crashed), today's line.
  const crashed = createStore(ports({ restoreRequests: async () => ({ saved: snapshot, lanes, orphans: [] }) }));
  await crashed.load();
  assert.equal((crashed.get().threads[T1]!.items.at(-1) as { text: string }).text, RESTARTED);
  const lane = (await savedWindow()).requests[0]!.lanes[0]!;
  assert.equal((reconcileLane(lane, lanes[T1] as never, true).thread!.items.at(-1) as { text: string }).text, QUIT);
  assert.equal((reconcileLane(lane, lanes[T1] as never).thread!.items.at(-1) as { text: string }).text, RESTARTED);
});

test("an open question is kept when the engine still waits on it", async () => {
  const snapshot = await savedWindow();
  const question = { question: "q1", summary: "Edit hello.txt", reason: "Always Ask asks.", offersAlwaysAllow: false };
  const store = createStore(ports({ restoreRequests: async () => ({ saved: snapshot, lanes: { [T1]: live("awaitingPermission", "applying", { question }) } }) }));
  await store.load();
  const items = store.get().threads[T1]!.items;
  assert.deepEqual(items.filter((item) => item.kind === "question").map((item) => item.kind === "question" && item.resolved), [false]);
  assert.ok(!items.some((item) => item.kind === "notice"));
});

test("a lane the engine no longer has stays readable as gone, and Remove asks first, then deletes what's on this Mac", async () => {
  const snapshot = await savedWindow();
  const fake = ports({
    restoreRequests: async () => ({ saved: snapshot, lanes: { [T1]: { status: "gone", missing: "copy" } } }),
    archive: async (thread) => { fake.calls.push(`archive ${thread}`); throw { reason: "threadNotFound", message: "Not here." }; },
  });
  const store = createStore(fake);
  await store.load();
  const lane = store.get().requests[T1]!.lanes[0]!;
  assert.equal(lane.gone, "copy");
  assert.equal(laneStateWord(lane, [lane]).word, "No longer on this Mac");
  assert.equal(resumable(lane), false);
  await store.steer(T1, "Hello?");
  assert.ok(!fake.calls.some((call) => call.startsWith("resume")));
  store.askRemove(T1);
  assert.deepEqual(store.get().removing, { id: T1, busy: false, error: null });
  store.cancelRemove();
  assert.equal(store.get().removing, null);
  assert.ok(store.get().requests[T1]);
  store.askRemove(T1);
  await store.confirmRemove();
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("archive")), [`archive ${T1}`]);
  assert.equal(store.get().requests[T1], undefined);
  assert.equal(store.get().threads[T1], undefined);
  assert.deepEqual(store.get().order, []);
  assert.deepEqual(store.get().view, { kind: "new" });
  await wait(300);
  assert.deepEqual(fake.saved.at(-1)?.requests, []);
});

test("Remove waits for working agents and keeps the request when the engine refuses", async () => {
  const fake = ports({
    restoreRequests: async () => ({ saved: { requests: [] }, lanes: {} }),
    archive: async () => { throw { reason: "laneRunning", message: "Stop the agent before removing its lane." }; },
  });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "executing", status: "applying" });
  store.askRemove(id);
  await store.confirmRemove();
  assert.equal(store.get().removing?.error, "Stop Claude first.");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  await store.confirmRemove();
  assert.equal(store.get().removing?.error, "Stop the agent before removing its lane.");
  assert.ok(store.get().requests[id]);
});

test("when the engine couldn't be asked, lanes wait as they were and are reconciled once it's back", async () => {
  const snapshot = await savedWindow();
  let answers = 0;
  const store = createStore(ports({
    engineStatus: async () => ({ state: "starting", message: null }),
    restoreRequests: async () => (answers++ === 0
      ? { saved: snapshot, lanes: { [T1]: { status: "unknown" } }, engine: false }
      : { saved: snapshot, lanes: { [T1]: live("readyForReview", "needsReview") }, engine: true }),
  }));
  await store.load();
  assert.equal(store.get().threads[T1]?.task?.status, "applying");
  assert.equal(store.get().requests[T1]?.lanes[0]?.gone, undefined);
  store.engineStatus({ state: "ready", message: null });
  await wait();
  assert.equal(store.get().threads[T1]?.task?.status, "needsReview");
  assert.equal(Object.keys(store.get().requests).length, 1);
});

test("a lane whose request wasn't saved comes back as a bare request of its own", () => {
  const listed = parseListed({ thread: T2.toUpperCase(), project: { id: "p1", name: "acme" }, agentName: "Claude", createdAt: "2026-12-18T09:00:00Z",
    state: { task: "k", state: "readyForReview", status: "needsReview", title: "Filter tests", files: 2 } });
  assert.ok(listed);
  const request = orphanRequest(listed, 9000);
  assert.equal(request.id, T2);
  assert.equal(request.title, "Filter tests");
  assert.equal(request.instruction, "");
  assert.deepEqual(request.lanes[0]!.thread!.items.map((item) => item.kind), ["notice"]);
  assert.equal(request.lanes[0]!.thread!.task?.files, 2);
});

test("only requests this window could have written are read back", () => {
  assert.equal(parseSaved(null, 0), null);
  assert.equal(parseSaved({ id: T1, projectId: "p1", instruction: "x" }, 0), null);
  assert.equal(parseSaved({ id: T1, projectId: "p1", instruction: "x", lanes: [{ threadId: T2 }] }, 0), null);
  const request = parseSaved({
    id: T1, projectId: "p1", projectName: "acme", instruction: "x", phase: "nonsense", mode: "sudo", followed: "elsewhere",
    lanes: [{ id: "main", name: "Claude", threadId: T2, started: true,
      thread: { id: T2, stopping: true, items: [{ kind: "you", id: "a", text: "x" }, { kind: "<script>", id: "b" }, "junk"] } }],
  }, 0);
  assert.ok(request);
  assert.equal(request.phase, "active");
  assert.equal(request.mode, "auto");
  assert.equal(request.followed, null);
  assert.equal(request.lanes[0]!.thread!.stopping, false);
  assert.deepEqual(request.lanes[0]!.thread!.items.map((item) => item.id), ["a"]);
});

test("the restored preview shows a lane stopped by the restart, one to review and one gone", async () => {
  const { previewRestored } = await import("../src/preview/restored.ts");
  const store = createStore(ports({ restoreRequests: async () => previewRestored("requests_restore", {}) }));
  await store.load();
  const state = store.get();
  const lanes = state.order.map((id) => state.requests[id]!.lanes[0]!);
  assert.equal(lanes.length, 3);
  assert.deepEqual(lanes.map((lane) => laneStateWord(lane, [lane]).word), ["Stopped", "Needs review", "No longer on this Mac"]);
  assert.equal(resumable(lanes[0]!), true);
  assert.equal(lanes[0]!.thread!.items.at(-1)?.kind === "notice" && lanes[0]!.thread!.items.at(-1)?.kind, "notice");
  assert.equal(lanes[2]!.gone, "copy");
  assert.equal(state.view.kind === "thread" && state.view.id, state.order[0]);
});

test("the request store keeps engine timings and the copy branch, with old and malformed files still readable", async () => {
  const fake = ports({
    start: async () => ({ branch: "feature/refunds" }),
    restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
  });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Read", "auto");
  store.notification("thread.activity", { thread: id, kind: "tool", id: "a", text: "Read", at: 10 });
  store.notification("thread.activity", { thread: id, kind: "toolFinished", id: "a", succeeded: true, durationMs: 0 });
  await wait(300);
  const saved = fake.saved.at(-1)!.requests[0]!;
  const read = () => parseSaved(saved, 123)!.lanes[0]!.thread!;
  assert.equal(read().branch, "feature/refunds");
  const tool = { id: "a", kind: "tool", summary: "Read", succeeded: true } as const;
  assert.deepEqual(read().items.at(-1), { ...tool, at: 10, durationMs: 0 });
  const thread = saved.lanes[0]!.thread!;
  delete thread.branch;
  thread.items = [{ ...tool }];
  assert.deepEqual(read().items, [tool]);
  assert.equal("branch" in read(), false);
  Object.assign(thread, { branch: "bad\nname" });
  Object.assign(thread.items[0]!, { at: 9e15, durationMs: -1 });
  assert.deepEqual(read().items, [tool]);
  assert.equal(read().branch, undefined);
  const listed = parseListed({ thread: id, branch: "next", question: { question: "q", at: 88 } })!;
  const lane = reconcileLane(saved.lanes[0]!, { status: "live", lane: listed });
  assert.equal(lane.thread?.branch, "next");
  assert.equal(lane.thread?.items.at(-1)?.at, 88);
  assert.equal(parseListed({ thread: id, branch: 5 })?.branch, undefined);
});
