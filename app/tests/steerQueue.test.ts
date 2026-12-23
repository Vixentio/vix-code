import assert from "node:assert/strict";
import { test } from "node:test";

import type { Snapshot } from "../src/model/restore.ts";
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
// The same window as tests/restore.test.ts.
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


async function working(overrides: Partial<Ports> = {}) {
  const fake = ports({ ...overrides, restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  const id = await store.startThread(project, "Change the greeting", "auto");
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "applying" });
  fake.calls.length = 0;
  return { fake, store, id };
}
const queueOf = (store: ReturnType<typeof createStore>, id: string) => store.get().requests[id]!.lanes[0]!.queued;

test("⌥⏎ queues while the agent works; each turn that ends for a follow-up sends the next one, in order", async () => {
  const { fake, store, id } = await working();
  assert.equal(store.queue.add(id, "First"), null);
  assert.equal(store.queue.add(id, "Second"), null);
  assert.equal(store.queue.add(id, "  "), "empty");
  assert.deepEqual(fake.calls, [], "nothing is sent while the turn runs");
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "needsReview", files: 1 });
  await wait();
  assert.deepEqual(fake.calls, [`steer ${id} First`]);
  assert.deepEqual(queueOf(store, id)?.items.map((item) => item.text), ["Second"]);
  // The follow-up's turn runs, then ends: the next one goes.
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "applying" });
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "needsReview", files: 1 });
  await wait();
  assert.deepEqual(fake.calls, [`steer ${id} First`, `steer ${id} Second`]);
  assert.equal(queueOf(store, id), undefined);
  // The words show in the chat as the person's, as a typed follow-up does.
  assert.deepEqual(store.get().threads[id]!.items.filter((item) => item.kind === "you").map((item) => (item as { text: string }).text),
    ["Change the greeting", "First", "Second"]);
});

test("a turn stopped by the person, failed or waiting for them holds the queue until Send now", async () => {
  for (const [params, held] of [
    [{ state: "cancelled", status: "needsReview" }, "stopped"],
    [{ state: "executing", status: "failed" }, "failed"],
    [{ state: "executing", status: "applying", attention: "planApproval" }, "needsYou"],
  ] as const) {
    const { fake, store, id } = await working();
    store.queue.add(id, "Later");
    store.notification("thread.task", { thread: id, task: "k1", ...params });
    await wait();
    assert.deepEqual(fake.calls, [], held);
    assert.equal(queueOf(store, id)?.held, held);
    // Another turn that ends for a follow-up doesn't release it.
    store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "applying" });
    store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "needsReview" });
    await wait();
    assert.deepEqual(fake.calls, [], held);
    store.queue.sendNow(id, queueOf(store, id)!.items[0]!.id);
    await wait();
    assert.deepEqual(fake.calls, [`steer ${id} Later`], held);
    assert.equal(queueOf(store, id), undefined);
  }
});

test("a refused send goes back in front of the queue, held, and Remove drops it", async () => {
  const { fake, store, id } = await working();
  fake.steer = async () => { throw { reason: "busy", message: "The engine is busy." }; };
  store.queue.add(id, "Try this");
  store.notification("thread.task", { thread: id, task: "k1", state: "executing", status: "needsReview" });
  await wait();
  const queue = queueOf(store, id)!;
  assert.equal(queue.held, "notSent");
  assert.deepEqual(queue.items.map((item) => item.text), ["Try this"]);
  store.queue.edit(id, queue.items[0]!.id, "Try that");
  assert.equal(queueOf(store, id)!.items[0]!.text, "Try that");
  store.queue.remove(id, queue.items[0]!.id);
  assert.equal(queueOf(store, id), undefined);
});

test("queued messages are saved with the request and come back held after a restart, never sent on launch", async () => {
  const snapshot = await savedWindow();
  const saved = snapshot.requests[0]!;
  saved.lanes[0]!.queued = { items: [{ id: "m1", text: "After the restart", at: 1 }], held: null };
  const fake = ports({ restoreRequests: async () => ({ saved: snapshot, lanes: { [T1]: live("executing", "needsReview") }, orphans: [] }) });
  const store = createStore(fake);
  await store.load();
  assert.deepEqual(queueOf(store, T1), { items: [{ id: "m1", text: "After the restart", at: 1 }], held: "restarted" });
  await wait(300);
  assert.deepEqual(fake.calls, []);
  // What's queued next joins the held queue, and the whole queue is saved.
  store.queue.add(T1, "One more");
  await wait(300);
  assert.deepEqual(fake.saved.at(-1)?.requests[0]?.lanes[0]?.queued?.items.map((item) => item.text), ["After the restart", "One more"]);
  assert.equal(fake.saved.at(-1)?.requests[0]?.lanes[0]?.queued?.held, "restarted");
  // A snapshot written before queues existed still loads, with none.
  delete saved.lanes[0]!.queued;
  const old = createStore(ports({ restoreRequests: async () => ({ saved: snapshot, lanes: {}, orphans: [] }) }));
  await old.load();
  assert.equal(queueOf(old, T1), undefined);
  assert.equal("queued" in old.get().requests[T1]!.lanes[0]!, false);
});

test("diff comments are kept over a restart, resolved or not; a done Needs you item lasts for the session only", async () => {
  const kept = new Map<string, string>();
  const preferences = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  let next = 0;
  const { store, id } = await working({ preferences, newID: () => `id-${++next}` });
  const anchor = { path: "a.ts", side: "new" as const, line: 3, text: "const a = 1;" };
  store.commented(id, [{ anchor, words: "Use the token" }, { anchor, words: "And the other" }]);
  const [first, second] = store.get().diffComments[id]!;
  assert.deepEqual([first!.words, second!.words, first!.project], ["Use the token", "And the other", project.id]);
  store.resolveDiffComment(id, first!.id, true);
  const after = createStore(ports({ preferences })).get().diffComments[id]!;
  assert.deepEqual(after.map((note) => [note.words, note.line, note.resolved ?? false]), [["Use the token", 3, true], ["And the other", 3, false]]);
  store.markDone("x");
  store.markDone("x");
  assert.deepEqual(store.get().inboxDone, ["x"]);
});

test("queued messages reorder, and Send all now sends them as one message at once", async () => {
  const { fake, store, id } = await working();
  for (const text of ["One", "Two", "Three"]) store.queue.add(id, text);
  const [one, , three] = queueOf(store, id)!.items;
  store.queue.move(id, three!.id, 0);
  store.queue.move(id, one!.id, 99);
  assert.deepEqual(queueOf(store, id)!.items.map((item) => item.text), ["Three", "Two", "One"]);
  assert.equal(await store.queue.sendAll(id), null);
  assert.deepEqual(fake.calls, [`steer ${id} Three\n\nTwo\n\nOne`]);
  assert.equal(queueOf(store, id), undefined);
});

test("Send all now refuses a merge longer than one message, and a refused send puts the queue back held", async () => {
  const { fake, store, id } = await working();
  store.queue.add(id, "a".repeat(2500));
  store.queue.add(id, "b".repeat(2500));
  assert.match((await store.queue.sendAll(id))!, /longer than one message/);
  assert.equal(queueOf(store, id)!.items.length, 2);
  assert.deepEqual(fake.calls, []);
  const second = await working();
  second.fake.steer = async () => { throw { reason: "busy", message: "The engine is busy." }; };
  second.store.queue.add(second.id, "First");
  second.store.queue.add(second.id, "Second");
  await second.store.queue.sendAll(second.id);
  const back = queueOf(second.store, second.id)!;
  assert.equal(back.held, "notSent");
  assert.deepEqual(back.items.map((item) => item.text), ["First", "Second"]);
});
