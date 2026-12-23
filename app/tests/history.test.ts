import assert from "node:assert/strict";
import { test } from "node:test";

import { EMPTY_HISTORY, HISTORY_LIMIT, placeExists, placeKey, recordVisit, stepBack, stepForward, type Place, type Places, type ViewHistory } from "../src/model/history.ts";
import { createStore, requestLayout, type Ports, type View } from "../src/store.ts";

const places: Places = {
  requests: { a: {}, b: {}, c: {} },
  localBots: { list: [{ id: "bot1" }] },
  host: { live: { tasks: [{ id: "run1" }] } },
};
const thread = (id: string, review?: boolean): Place => ({ kind: "thread", id, ...(review ? { review } : {}) });
const visit = (history: ViewHistory, from: Place, to: Place, where: Places = places) => recordVisit(history, from, to, where);

test("a page's own tabs are one place; a request, its Review, a bot and a hosted run are each their own", () => {
  assert.equal(placeKey({ kind: "settings", section: "general" } as Place), placeKey({ kind: "settings", section: "agents" } as Place));
  assert.equal(placeKey({ kind: "tasks", tab: "pulls" } as Place), placeKey({ kind: "tasks" }));
  assert.equal(placeKey({ kind: "bot", id: "bot1", tab: "sources" } as Place), placeKey({ kind: "bot", id: "bot1" }));
  assert.equal(placeKey({ kind: "bots", select: "x" } as Place), placeKey({ kind: "bots" }));
  assert.notEqual(placeKey(thread("a")), placeKey(thread("b")));
  assert.notEqual(placeKey(thread("a")), placeKey(thread("a", true)));
  assert.notEqual(placeKey({ kind: "bot", id: "bot1" }), placeKey({ kind: "bot", id: "bot2" }));
  assert.notEqual(placeKey({ kind: "shared", item: { id: "w1", share: "s1" } }), placeKey({ kind: "shared", item: { id: "w2", share: "s1" } }));
});

test("a place exists while its request, bot or hosted run does", () => {
  assert.equal(placeExists(thread("a"), places), true);
  assert.equal(placeExists(thread("gone"), places), false);
  assert.equal(placeExists({ kind: "bot", id: "bot1" }, places), true);
  assert.equal(placeExists({ kind: "bot", id: "deleted" }, places), false);
  assert.equal(placeExists({ kind: "hosted", id: "run1" }, places), true);
  assert.equal(placeExists({ kind: "hosted", id: "ended" }, places), false);
  assert.equal(placeExists({ kind: "new" }, places), true);
  assert.equal(placeExists({ kind: "settings" }, { requests: {} }), true);
});

test("going somewhere records the place left and forgets the places ahead", () => {
  let history: ViewHistory = EMPTY_HISTORY;
  history = visit(history, { kind: "new" }, thread("a"));
  history = visit(history, thread("a"), { kind: "tasks" });
  assert.deepEqual(history.back, [{ kind: "new" }, thread("a")]);
  const back = stepBack(history, { kind: "tasks" }, places)!;
  assert.deepEqual(back.view, thread("a"));
  assert.deepEqual(back.history.forward, [{ kind: "tasks" }]);
  const elsewhere = visit(back.history, thread("a"), thread("b"));
  assert.deepEqual(elsewhere.back, [{ kind: "new" }, thread("a")]);
  assert.deepEqual(elsewhere.forward, []);
});

test("changing tabs within a place records nothing; leaving keeps the tab it was on", () => {
  const history = visit(EMPTY_HISTORY, { kind: "bot", id: "bot1" }, { kind: "bot", id: "bot1", tab: "sources" } as Place);
  assert.equal(history, EMPTY_HISTORY);
  const left = visit(history, { kind: "bot", id: "bot1", tab: "sources" } as Place, thread("a"));
  assert.deepEqual(stepBack(left, thread("a"), places)?.view, { kind: "bot", id: "bot1", tab: "sources" });
});

test("back and forward walk the record both ways and stop at its ends", () => {
  let history: ViewHistory = EMPTY_HISTORY;
  let here: Place = { kind: "new" };
  for (const next of [thread("a"), thread("b"), { kind: "settings" } as Place]) {
    history = visit(history, here, next);
    here = next;
  }
  const seen: string[] = [];
  for (let step = stepBack(history, here, places); step; step = stepBack(history, here, places)) {
    ({ history, view: here } = step);
    seen.push(placeKey(here));
  }
  assert.deepEqual(seen, ["thread:b", "thread:a", "new"]);
  assert.equal(stepBack(history, here, places), null);
  for (let step = stepForward(history, here, places); step; step = stepForward(history, here, places)) {
    ({ history, view: here } = step);
    seen.push(placeKey(here));
  }
  assert.deepEqual(seen.slice(3), ["thread:a", "thread:b", "settings"]);
  assert.equal(stepForward(history, here, places), null);
});

test("a removed request, a deleted bot or an ended run is stepped over, both ways", () => {
  let history: ViewHistory = EMPTY_HISTORY;
  history = visit(history, thread("a"), { kind: "bot", id: "bot1" });
  history = visit(history, { kind: "bot", id: "bot1" }, { kind: "hosted", id: "run1" });
  history = visit(history, { kind: "hosted", id: "run1" }, thread("b"));
  const after: Places = { requests: { b: {} }, localBots: { list: [] }, host: { live: { tasks: [] } } };
  assert.equal(stepBack(history, thread("b"), after), null, "nothing left to go back to");
  const later: Places = { ...after, requests: { a: {}, b: {} } };
  const back = stepBack(history, thread("b"), later)!;
  assert.deepEqual(back.view, thread("a"));
  assert.deepEqual(back.history.back, []);
  // Forward from there passes the bot and the run that are gone too.
  const forward = stepForward({ back: [], forward: [thread("b"), { kind: "bot", id: "gone" }] }, thread("a"), later)!;
  assert.deepEqual(forward.view, thread("b"));
});

test("a place that's gone when it's left isn't recorded, and the place on screen is never a step", () => {
  const removed = visit(EMPTY_HISTORY, thread("gone"), { kind: "new" });
  assert.deepEqual(removed.back, []);
  assert.equal(stepBack({ back: [thread("a")], forward: [] }, thread("a"), places), null);
});

test("the record keeps the last fifty places each way", () => {
  let history: ViewHistory = EMPTY_HISTORY;
  const many: Places = { requests: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`r${i}`, {}])) };
  for (let i = 1; i < 80; i++) history = visit(history, thread(`r${i - 1}`), thread(`r${i}`), many);
  assert.equal(HISTORY_LIMIT, 50);
  assert.equal(history.back.length, 50);
  assert.deepEqual(history.back[0], thread("r29"));
  let here = thread("r79");
  for (let i = 0; i < 50; i++) ({ history, view: here } = stepBack(history, here, many)!);
  assert.equal(history.forward.length, 50);
});

// The store: every path that changes what the work area shows is a step; Back and Forward are not new steps.

const project = { id: "p1", name: "acme", root: "/work/acme" };

function ports(overrides: Partial<Ports> = {}): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "x", message: "x" }; },
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    archive: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
    ...overrides,
  };
}

test("the store records where the work area was, and Back and Forward walk it", async () => {
  const store = createStore(ports());
  await store.load();
  assert.deepEqual(store.get().history, { back: [], forward: [] });
  assert.equal(store.canGoBack(), false);
  const first = await store.startThread(project, "First", "auto");
  const second = await store.startThread(project, "Second", "auto");
  store.show({ kind: "settings", section: "general" });
  store.show({ kind: "settings", section: "agents" });
  assert.deepEqual(store.get().history.back.map((view) => placeKey(view)), ["new", `thread:${first}`, `thread:${second}`]);
  assert.equal(store.canGoBack(), true);
  assert.equal(store.canGoForward(), false);

  store.goBack();
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "thread", id: first });
  assert.equal(store.canGoForward(), true);
  store.goForward();
  store.goForward();
  assert.deepEqual(store.get().view, { kind: "settings", section: "agents" }, "Settings is a place, at the section it was left on");
  store.goForward();
  assert.deepEqual(store.get().view, { kind: "settings", section: "agents" });

  // Going somewhere new from the middle forgets what was ahead.
  store.goBack();
  store.show({ kind: "tasks" });
  assert.equal(store.canGoForward(), false);
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
});

test("Back steps over a removed request, and a removed request on screen isn't recorded", async () => {
  const store = createStore(ports());
  await store.load();
  const first = await store.startThread(project, "First", "auto");
  const second = await store.startThread(project, "Second", "auto");
  store.show({ kind: "thread", id: first });
  store.show({ kind: "usage" });
  store.askRemove(first);
  await store.confirmRemove();
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "thread", id: second });

  // Removing the request on screen goes to New request without recording the request.
  store.show({ kind: "usage" });
  store.show({ kind: "thread", id: second });
  store.askRemove(second);
  await store.confirmRemove();
  assert.deepEqual(store.get().view, { kind: "new" });
  assert.deepEqual(store.get().history.back.at(-1), { kind: "usage" });
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "usage" });
  // Both requests are gone: Back passes them on its way to New request.
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "new" });
  assert.equal(store.canGoBack(), false);
});

const planned = {
  status: "planned", title: "Refunds", summary: "Two agents.",
  agents: [
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Dialog", responsibility: "implement", brief: "Add a refund dialog.", depends_on: [], areas: ["checkout"] },
  ],
};

test("going back into Review shows it in Split, as opening it does", async () => {
  const store = createStore(ports({
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: planned }),
  }));
  await store.load();
  const id = await store.startRequest(project, "Refunds", "auto");
  await store.approveRequest(id);
  store.show({ kind: "thread", id, review: true });
  store.show({ kind: "usage" });
  store.setLayout(id, "grid");
  assert.equal(requestLayout(store.get(), id), "grid");
  store.goBack();
  assert.deepEqual(store.get().view, { kind: "thread", id, review: true });
  assert.equal(requestLayout(store.get(), id), "split");
});

test("opening the window where it was is not a step, and signing out forgets the record", async () => {
  const saved = { version: 1, requests: [] as unknown[], layouts: {}, selected: null as string | null };
  const first = createStore(ports({ restoreRequests: async () => ({ saved, lanes: {} }), saveRequests: async (snapshot) => { Object.assign(saved, snapshot); } }));
  await first.load();
  const id = await first.startThread(project, "Kept", "auto");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(saved.selected, id);

  const store = createStore(ports({ restoreRequests: async () => ({ saved, lanes: {} }) }));
  await store.load();
  assert.deepEqual(store.get().view, { kind: "thread", id });
  assert.equal(store.canGoBack(), false);

  store.show({ kind: "usage" });
  assert.equal(store.canGoBack(), true);
  await store.signOut();
  assert.deepEqual(store.get().history, { back: [], forward: [] });
});

test("Back with nowhere to go changes nothing", async () => {
  const store = createStore(ports());
  await store.load();
  const before = store.get();
  store.goBack();
  store.goForward();
  assert.equal(store.get(), before);
  const view: View = store.get().view;
  assert.deepEqual(view, { kind: "new" });
});
