// What a person hits when Vix Code quits in the middle of a run and opens again, and when the engine dies while the
// window stays: each case at the store's level, with the fakes Rust's store and the engine would answer.

import assert from "node:assert/strict";
import { test } from "node:test";

import { attentionOf } from "../src/attentionLink.ts";
import { botStateWord, parseLocalBot, recentRuns, markerText } from "../src/model/localBots.ts";
import { laneStateWord } from "../src/model/request.ts";
import { SIDE_ENGINE_STOPPED } from "../src/model/laneControls.ts";
import { ENGINE_STOPPED, parseSaved, QUIT, RESTARTED, resumable, stoppedWithEngine, type Snapshot } from "../src/model/restore.ts";
import { itemID, newThread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";
import { laneFacts } from "../src/ui/selectors.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[]; saved: Snapshot[] } {
  const calls: string[] = [];
  const saved: Snapshot[] = [];
  const ids = [T1, T2, "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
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
    restartEngine: async () => { calls.push("restart engine"); },
    // A watch the store schedules (a pause read again every 2 s) never fires by itself here.
    watchTimers: { schedule: () => 0 as never, cancel: () => undefined },
    newID: () => ids.shift() ?? crypto.randomUUID(),
    now: () => 5000,
    ...overrides,
  };
}

const working = { task: "k1", state: "executing", status: "applying", title: "Greeting", files: 2, added: 14, removed: 3 };

/** A window with one lane at work (words, tools, a diff's counts), as `setup` leaves it, saved as Rust's store gives it back. */
async function window(setup: (store: ReturnType<typeof createStore>, id: string) => void | Promise<void> = () => undefined) {
  const fake = ports({ restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change the greeting in hello.txt", "alwaysAsk");
  store.notification("thread.task", { thread: id, ...working });
  store.notification("thread.activity", { thread: id, kind: "narration", text: "Changing the greeting." });
  store.notification("thread.activity", { thread: id, kind: "tool", id: "t1", text: "Edit hello.txt" });
  store.notification("thread.activity", { thread: id, kind: "toolFinished", id: "t1", succeeded: true });
  await setup(store, id);
  await wait(300);
  const snapshot = fake.saved.at(-1);
  assert.ok(snapshot, "the window's requests were sent to the store");
  return { store, snapshot, id };
}

const live = (state: string, status: string, extra: Record<string, unknown> = {}) => ({
  status: "live",
  lane: { thread: T1, project: { id: "p1", name: "acme" }, createdAt: "2026-12-18T10:00:00Z",
    state: { task: "k1", state, status, title: "Greeting", isDraft: false, files: 2, added: 14, removed: 3 }, stoppedByRestart: false, ...extra },
});

async function reopen(snapshot: Snapshot, lanes: Record<string, unknown>, extra: Partial<Ports> = {}, quit = true) {
  const fake = ports({ restoreRequests: async () => ({ saved: snapshot, lanes, orphans: [], quit }), ...extra });
  const store = createStore(fake);
  await store.load();
  return { store, fake };
}

test("quit while a lane worked: it comes back stopped, with Resume, its words and diff's counts, and a queued follow-up held", async () => {
  const { snapshot } = await window((store, id) => { assert.equal(store.queue.add(id, "Then update the README"), null); });
  const { store, fake } = await reopen(snapshot, { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) });
  const request = store.get().requests[T1]!;
  const lane = request.lanes[0]!;
  const thread = store.get().threads[T1]!;
  assert.deepEqual(thread.items.map((item) => item.kind), ["you", "agent", "tool", "notice"]);
  assert.equal((thread.items.at(-1) as { text: string }).text, QUIT);
  assert.deepEqual([thread.task?.files, thread.task?.added, thread.task?.removed], [2, 14, 3]);
  assert.equal(resumable(lane), true);
  assert.equal(laneStateWord(lane, request.lanes).word, "Stopped");
  assert.equal(laneFacts(thread).active, false);
  assert.equal(attentionOf(store.get()).localAgents, 0);
  // The follow-up waits, held: nothing is sent on launch.
  assert.deepEqual(lane.queued?.items.map((item) => item.text), ["Then update the README"]);
  assert.equal(lane.queued?.held, "restarted");
  assert.deepEqual(fake.calls, []);
  await store.resume(T1);
  assert.deepEqual(fake.calls, [`resume ${T1} -`]);
});

test("quit with a question open: the question can't be answered any more and reads answered, the stop is said once", async () => {
  const { snapshot } = await window((store, id) => {
    store.notification("thread.question", { thread: id, question: "q1", summary: "Edit hello.txt", reason: "Always Ask asks." });
  });
  const { store } = await reopen(snapshot, { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) });
  const thread = store.get().threads[T1]!;
  assert.deepEqual(thread.items.filter((item) => item.kind === "question").map((item) => item.kind === "question" && item.resolved), [true]);
  assert.equal(thread.items.filter((item) => item.kind === "notice").length, 1);
  assert.ok(!store.get().requests[T1]!.lanes.some((lane) => lane.thread?.items.some((item) => item.kind === "question" && !item.resolved)));
});

test("quit while a fork waited for its first message: it still waits, and nothing reads as running or stopped", async () => {
  const { snapshot } = await window();
  // The saved fork has no task yet; the engine lists it forked, without a task.
  const saved = JSON.parse(JSON.stringify(snapshot)) as Snapshot;
  const thread = saved.requests[0]!.lanes[0]!.thread!;
  Object.assign(thread, { task: null, forkWaiting: true, items: thread.items.slice(0, 1) });
  const { store, fake } = await reopen(saved, { [T1]: { status: "live", lane: { thread: T1, project: { id: "p1", name: "acme" }, createdAt: "2026-12-18T10:00:00Z", forkedFrom: { thread: T2, turn: 2 }, stoppedByRestart: false } } });
  const restored = store.get().threads[T1]!;
  assert.equal(restored.forkWaiting, true);
  assert.equal(laneFacts(restored).active, false);
  assert.ok(!restored.items.some((item) => item.kind === "notice"));
  assert.deepEqual(fake.calls, []);
});

test("quit while a lane was paused: the engine's pause comes back with it", async () => {
  const { snapshot } = await window();
  const { store } = await reopen(snapshot, { [T1]: live("executing", "applying", { pause: "held" }) });
  assert.equal(store.get().laneControls[T1]?.pause, "held");
  // A pause asked for but not yet holding reads as asked; one that's gone is gone.
  const asked = await reopen(snapshot, { [T1]: live("executing", "applying", { pause: "requested" }) });
  assert.equal(asked.store.get().laneControls[T1]?.pause, "requested");
});

test("quit with a side chat open: it isn't saved, so the lane comes back without it", async () => {
  const { snapshot } = await window((store, id) => { store.lanes.openSide(id); });
  assert.ok(!JSON.stringify(snapshot).includes("\"side\""), "side chats are never written to the request store");
  const { store } = await reopen(snapshot, { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) });
  assert.equal(store.get().laneControls[T1]?.side, undefined);
});

test("quit with the Usage page or a lane's preview window open: neither opens again by itself", async () => {
  const { store: before, snapshot } = await window();
  before.show({ kind: "usage" });
  await wait(300);
  // The Usage page isn't a request: the snapshot names no request on screen, so the window opens as it does fresh.
  const { store } = await reopen({ ...snapshot, selected: null }, { [T1]: live("interrupted", "needsReview", { stoppedByRestart: true }) });
  assert.notEqual(store.get().view.kind, "usage");
  assert.deepEqual(store.get().previewWindows.lanes, {});
});

test("a bot that was mid-run when Vix Code quit: the engine records the run as stopped and its next run stands", () => {
  const now = Date.parse("2026-12-19T09:00:00Z");
  const bot = parseLocalBot({
    id: "55555555-5555-4555-8555-555555555555", name: "Morning check", enabled: true, state: "idle", lastOutcome: "stopped",
    lastRunAt: now - 60_000, nextRunAt: now + 3_600_000, schedule: { cadence: "daily", hour: 9, minute: 0 },
  });
  assert.ok(bot, "the engine's bot reads");
  assert.equal(bot.state, "idle");
  const words = botStateWord(bot, now);
  assert.notEqual(words.word, "Working");
  assert.ok(words.next?.startsWith("Next run"), String(words.next));
  const [run] = recentRuns(bot, [], []);
  assert.equal(run?.outcome, "stopped");
  assert.match(markerText(run!), /was stopped\.$/);
});

test("the engine dies while the window stays: every local lane reads stopped with the reason, nothing runs, and Restart engine brings Resume", async () => {
  const fake = ports({ restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const one = await store.startThread(project, "Change the greeting", "alwaysAsk");
  store.notification("thread.task", { thread: one, ...working });
  store.notification("thread.activity", { thread: one, kind: "narration", text: "Changing the greeting." });
  store.notification("thread.question", { thread: one, question: "q1", summary: "Edit hello.txt", reason: "Always Ask asks." });
  store.notification("thread.task", { thread: one, ...working, state: "awaitingPermission", attention: "permission" });
  // A second lane asked to start; the engine dies before its first task update.
  const two = await store.startThread(project, "Add a test", "auto");
  // A third already finished: it stays as it was.
  const three = await store.startThread(project, "Check the docs", "auto");
  store.notification("thread.task", { thread: three, task: "k3", state: "readyForReview", status: "needsReview", title: "Docs", files: 1, added: 2, removed: 0 });
  const finished = store.get().threads[three];
  assert.equal(attentionOf(store.get()).localAgents, 2);

  store.engineStatus({ state: "restarting", message: null });
  store.engineStatus({ state: "stopped", message: "The engine keeps stopping. Quit and reopen Vix Code." });
  const state = store.get();
  const lane = state.threads[one]!;
  assert.equal(laneFacts(lane).active, false);
  assert.equal(laneFacts(lane).status.word, "Stopped");
  assert.equal((lane.items.at(-1) as { text: string }).text, ENGINE_STOPPED);
  assert.ok(lane.items.every((item) => item.kind !== "question" || item.resolved), "its question can't be answered any more");
  assert.equal(lane.items.filter((item) => item.kind === "notice").length, 1, "said once, though the engine went restarting then stopped");
  assert.equal(laneFacts(state.threads[two]!).active, false);
  assert.equal(laneFacts(state.threads[two]!).status.tone, "failed");
  assert.equal(state.threads[three], finished);
  assert.equal(attentionOf(state).localAgents, 0);
  assert.equal(resumable(state.requests[one]!.lanes[0]!), true);
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("stop")), [], "nothing is sent to an engine that isn't there");

  // Restart engine: it's back and lists the lane stopped by the restart; the stop isn't told twice, and Resume continues.
  await store.restartEngine();
  const listed = { [one]: { ...live("interrupted", "needsReview", { stoppedByRestart: true }), lane: { ...live("interrupted", "needsReview", { stoppedByRestart: true }).lane, thread: one } } };
  (fake as Ports).restoreRequests = async () => ({ saved: { version: 1, requests: [] }, lanes: listed, orphans: [] });
  store.engineStatus({ state: "ready", message: null });
  await wait();
  const back = store.get().threads[one]!;
  assert.equal(back.items.filter((item) => item.kind === "notice").length, 1);
  assert.equal(back.task?.state, "interrupted");
  await store.resume(one);
  assert.deepEqual(fake.calls.slice(-2), ["restart engine", `resume ${one} -`]);
});

test("stoppedWithEngine leaves cloud lanes, finished lanes and waiting forks alone", () => {
  const base = newThread("t", "p1", "acme", "Do it", 1000);
  const fork = { ...base, forkWaiting: true };
  assert.equal(stoppedWithEngine(fork), fork);
  const done = { ...base, task: { task: "k", state: "readyForReview", status: "needsReview", title: "x", isDraft: false, files: 0, added: 0, removed: 0 } } as typeof base;
  assert.equal(stoppedWithEngine(done), done);
  const cloud = { ...base, cloud: {} } as typeof base;
  assert.equal(stoppedWithEngine(cloud), cloud);
  // A lane that hadn't started gets the line once; a second engine stop adds nothing (it is a failed start now).
  const once = stoppedWithEngine(base);
  assert.equal(once.items.length, base.items.length + 1);
  assert.equal(stoppedWithEngine(once), once);
  // A start the engine refused earlier (the agent wasn't signed in) is left alone.
  const refused = { ...base, items: [...base.items, { kind: "notice" as const, id: "n", tone: "failed" as const, text: "Claude Code isn’t signed in." }] };
  assert.equal(stoppedWithEngine(refused), refused);
  assert.notEqual(RESTARTED, ENGINE_STOPPED);
});

test("the engine dies with a side chat answering and a pause held: the side chat ends in plain words and the pause ends", async () => {
  const SIDE = "66666666-6666-4666-8666-666666666666";
  const fake = ports({
    restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
    lanes: { side: async () => ({ side: SIDE }), sideStop: async () => ({}), pause: async () => ({ state: "held" }), resume: async () => ({}) } as unknown as Ports["lanes"],
  });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Tidy the parser", "auto");
  store.notification("thread.task", { thread: id, ...working });
  store.lanes.openSide(id);
  assert.equal(await store.lanes.ask(id, "Why two tables?"), true);
  store.notification("thread.sideActivity", { thread: id, side: SIDE, kind: "message", text: "Refunds are kept" });
  store.lanes.listed({ [id]: { status: "live", lane: { pause: "held" } } } as never);
  assert.equal(store.get().laneControls[id]?.pause, "held");
  store.engineStatus({ state: "stopped", message: null });
  const exchange = store.get().laneControls[id]!.side!.exchanges[0]!;
  assert.equal(exchange.status, "refused");
  assert.equal(exchange.problem, SIDE_ENGINE_STOPPED);
  assert.equal(exchange.answer, "Refunds are kept", "what had arrived stays readable");
  assert.equal(store.get().laneControls[id]?.pause, null);
});

test("after an engine restart with the window open, a side chat that was asking ends and a new question can be asked", async () => {
  const SIDE = "77777777-7777-4777-8777-777777777777";
  const asked: string[] = [];
  const fake = ports({
    restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
    lanes: { side: async (_thread: string, words: string) => { asked.push(words); return asked.length === 1 ? new Promise(() => undefined) : { side: SIDE }; } } as unknown as Ports["lanes"],
  });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Tidy the parser", "auto");
  store.notification("thread.task", { thread: id, ...working });
  store.lanes.openSide(id);
  void store.lanes.ask(id, "Why two tables?"); // the engine never answers: it's about to restart
  await wait();
  assert.equal(await store.lanes.ask(id, "Another?"), false, "one at a time");
  store.engineStatus({ state: "restarting", message: null });
  store.engineStatus({ state: "ready", message: null });
  await wait();
  assert.equal(store.get().laneControls[id]!.side!.exchanges[0]!.status, "refused");
  assert.equal(await store.lanes.ask(id, "Why two tables, again?"), true);
  assert.deepEqual(asked, ["Why two tables?", "Why two tables, again?"]);
});

test("a queued follow-up on a lane the engine restart stopped comes back held, with its words", async () => {
  const fake = ports({ restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change the greeting", "auto");
  store.notification("thread.task", { thread: id, ...working });
  assert.equal(store.queue.add(id, "Then update the README"), null);
  assert.equal(store.get().requests[id]!.lanes[0]!.queued?.held, null);
  // The engine restarts by itself and lists the lane as stopped by the restart.
  const lane = live("interrupted", "needsReview", { stoppedByRestart: true });
  fake.restoreRequests = async () => ({ saved: { version: 1, requests: [] }, lanes: { [id]: { ...lane, lane: { ...lane.lane, thread: id } } }, orphans: [] });
  store.engineStatus({ state: "restarting", message: null });
  store.engineStatus({ state: "ready", message: null });
  await wait();
  const queued = store.get().requests[id]!.lanes[0]!.queued;
  assert.equal(queued?.held, "stopped");
  assert.deepEqual(queued?.items.map((item) => item.text), ["Then update the README"]);
  assert.ok(!fake.calls.some((call) => call.startsWith("steer") || call.startsWith("resume")), "nothing is sent by itself");
});

test("a lane listed held then no longer live loses its pause, so the 2 s read of the list stops", async () => {
  const scheduled: (() => void)[] = [];
  const fake = ports({
    restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
    watchTimers: { schedule: (fn: () => void) => { scheduled.push(fn); return scheduled.length as never; }, cancel: () => undefined },
  });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change the greeting", "auto");
  store.lanes.listed({ [id]: { status: "live", lane: { pause: "held" } } } as never);
  assert.equal(store.get().laneControls[id]?.pause, "held");
  assert.equal(scheduled.length, 1, "read again while it holds");
  for (const status of [{ status: "gone", missing: "copy" }, { status: "unknown" }]) {
    store.lanes.listed({ [id]: { status: "live", lane: { pause: "held" } } } as never);
    store.lanes.listed({ [id]: status } as never);
    assert.equal(store.get().laneControls[id]?.pause, null);
  }
  const before = scheduled.length;
  scheduled.at(-1)!();
  await wait();
  assert.equal(scheduled.length, before, "no further read is scheduled");
});

test("a long lane's new items never share an id after a restart", () => {
  // A long lane comes back with its newest 400 items, so counting them gives the same number after every restart.
  const items = Array.from({ length: 400 }, (_, n) => ({ id: `t:tool:${n}` }));
  const first = itemID("t", "notice", items);
  assert.equal(first, "t:notice:400");
  const afterRestart = [...items.slice(1), { id: first }];
  assert.equal(afterRestart.length, 400);
  assert.equal(itemID("t", "notice", afterRestart), "t:notice:401");
  assert.equal(itemID("t", "you", afterRestart), "t:you:400");
});

test("a saved lane with a repeated id opens with every id its own", () => {
  const item = (kind: string, id: string, extra: object = {}) => ({ kind, id, ...extra });
  const saved = parseSaved({
    id: "11111111-1111-4111-8111-111111111111", title: "Long", instruction: "Long", projectId: "p", projectName: "P", createdAt: 1, updatedAt: 1, phase: "active", mode: "auto",
    lanes: [{ id: "main", threadId: "22222222-2222-4222-8222-222222222222", name: "Claude", responsibility: "implement", writes: true, started: true,
      thread: { id: "22222222-2222-4222-8222-222222222222", projectId: "p", projectName: "P", instruction: "Long", agentName: null, written: [], createdAt: 1, updatedAt: 1, task: null,
        items: [item("notice", "t:notice:400", { tone: "info", text: "one" }), item("you", "t:you:400", { text: "go" }), item("notice", "t:notice:400", { tone: "info", text: "two" }), item("notice", "t:notice:400", { tone: "info", text: "three" })] } }],
  }, 2);
  const ids = saved?.lanes[0]?.thread?.items.map((entry) => entry.id);
  assert.deepEqual(ids, ["t:notice:400", "t:you:400", "t:notice:400~2", "t:notice:400~3"]);
});
