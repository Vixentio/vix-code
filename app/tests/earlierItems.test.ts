import assert from "node:assert/strict";
import { test } from "node:test";

import { parseEarlier, parseSaved, type Snapshot } from "../src/model/restore.ts";
import { itemID, withEarlier, type ChatItem, type Thread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const project = { id: "p1", name: "acme", root: "/work/acme" };
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const agent = (n: number): ChatItem => ({ kind: "agent", id: `${T1}:agent:${n}`, text: `step ${n}` });

function thread(items: ChatItem[], earlier?: number): Thread {
  return { id: T1, projectId: "p1", projectName: "acme", instruction: "Refund", createdAt: 1, updatedAt: 1, task: null, items,
    written: [], stopping: false, ...(earlier ? { earlier } : {}) };
}

const request: ChatItem = { kind: "you", id: `${T1}:you:0`, text: "Refund" };

test("a page goes right after the request, each item once, and what's left on disk is counted down", () => {
  const start = thread([request, agent(10), agent(11)], 10);
  const page = [agent(6), agent(7), agent(8), agent(9), agent(10)];
  const next = withEarlier(start, page, 6);
  assert.deepEqual(next.items.map((item) => item.id.split(":").pop()), ["0", "6", "7", "8", "9", "10", "11"]);
  assert.equal(next.earlier, 6);
  const last = withEarlier(next, [agent(1), agent(2), agent(3), agent(4), agent(5), agent(0)], 0);
  assert.equal(last.items.length, 13);
  assert.equal(last.earlier, undefined, "nothing left: the field goes");
  // An empty page means there is nothing more to read.
  assert.equal(withEarlier(start, [], 10).earlier, undefined);
  // A page never claims more is left than before.
  assert.equal(withEarlier(start, [agent(9)], 50).earlier, 10);
});

test("a new item's id counts the items on disk, so it never repeats one read back later", () => {
  const items = [request, agent(10), agent(11)];
  assert.equal(itemID(T1, "agent", items), `${T1}:agent:3`);
  assert.equal(itemID(T1, "agent", items, 10), `${T1}:agent:13`);
});

test("a saved lane says how many earlier items are on disk, and a page from Rust is checked", () => {
  const raw = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", projectId: "p1", projectName: "acme", instruction: "Refund", phase: "active",
    lanes: [{ id: "main", threadId: T1, name: "Claude", started: true, thread: { ...thread([request, agent(10)]), earlier: 9 } }],
  };
  assert.equal(parseSaved(raw, 1)?.lanes[0]?.thread?.earlier, 9);
  for (const bad of [-1, 1.5, "9", null]) {
    assert.equal(parseSaved({ ...raw, lanes: [{ ...raw.lanes[0], thread: { ...raw.lanes[0]!.thread, earlier: bad } }] }, 1)?.lanes[0]?.thread?.earlier, undefined);
  }
  assert.deepEqual(parseEarlier({ items: [agent(1), { kind: "nope", id: "x" }, "x"], from: 1 }), { items: [agent(1)], from: 1 });
  assert.equal(parseEarlier({ items: [], from: -1 }), null);
  assert.equal(parseEarlier({ from: 1 }), null);
});

function ports(history: Ports["laneHistory"]): Ports {
  const saved: Snapshot = {
    version: 1, layouts: {}, selected: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    requests: [{
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", projectId: "p1", projectName: "acme", instruction: "Refund", title: "Refund",
      createdAt: 1, updatedAt: 1, phase: "active", mode: "auto", followed: T1, handoffs: [], interactionId: null, proposal: null,
      planError: null, lanes: [{ id: "main", threadId: T1, name: "Claude", responsibility: "implement", writes: true, brief: "",
        dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread: thread([request, agent(400), agent(401)], 400) }],
    } as never],
  };
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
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
    restoreRequests: async () => ({ saved, lanes: {}, orphans: [] }),
    saveRequests: async () => {},
    laneHistory: history,
    newID: () => crypto.randomUUID(),
    now: () => 5000,
  };
}

test("scrolling up reads the earlier items back a page at a time, one read at a time", async () => {
  const asked: number[] = [];
  let answer: (value: unknown) => void = () => {};
  const store = createStore(ports((_thread, before) => { asked.push(before); return new Promise((resolve) => { answer = resolve; }); }));
  await store.load();
  await wait();
  assert.equal(store.get().threads[T1]?.earlier, 400);
  void store.loadEarlier(T1);
  void store.loadEarlier(T1);
  assert.deepEqual(asked, [400], "a second ask while one reads waits for it");
  assert.equal(store.get().earlier[T1], "loading");
  answer({ items: Array.from({ length: 200 }, (_, n) => agent(200 + n)), from: 200 });
  await wait();
  const items = store.get().threads[T1]!.items;
  assert.equal(items.length, 203);
  assert.equal(items[1]!.id, `${T1}:agent:200`);
  assert.equal(store.get().threads[T1]!.earlier, 200);
  assert.equal(store.get().earlier[T1], undefined);
  void store.loadEarlier(T1);
  assert.deepEqual(asked, [400, 200]);
});

test("a failed read says so and is tried again only when asked", async () => {
  const store = createStore(ports(async () => { throw { reason: "historyUnavailable", message: "No." }; }));
  await store.load();
  await wait();
  await store.loadEarlier(T1);
  assert.equal(store.get().earlier[T1], "failed");
  assert.equal(store.get().threads[T1]!.earlier, 400, "nothing is lost: it can be asked again");
});
