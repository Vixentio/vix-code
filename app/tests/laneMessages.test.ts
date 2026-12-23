import assert from "node:assert/strict";
import { test } from "node:test";

import type { Project } from "../src/ipc.ts";
import { agentLabel, agentText, foldLaneMessage, laneMessage, offersLaneMessages } from "../src/model/laneMessages.ts";
import { sendAll, restoredQueue } from "../src/model/queue.ts";
import type { Request } from "../src/model/request.ts";
import { savedItems } from "../src/model/restore.ts";
import { savedSender } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const project: Project = { id: "p1", name: "Shop", root: "/shop" };

async function world(options: { feature?: string; answer?: () => Promise<number> } = {}) {
  const calls: { lanes: string[]; on: boolean }[] = [];
  let ids = 0;
  const store = createStore({
    now: () => 1000, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }), steer: async () => ({}),
    messaging: async (lanes: { thread: string; name: string }[], on: boolean) => {
      calls.push({ lanes: lanes.map((lane) => `${lane.thread} ${lane.name}`), on });
      return options.answer ? options.answer() : 20;
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { laneMessages: options.feature ?? "available" } } as never);
  const id = await store.startThread(project, "Refund", "auto");
  const lane = store.get().requests[id]!.lanes[0]!;
  (store.get().requests[id]!.lanes as unknown[]).push({ ...lane, id: "second", threadId: "t2", name: "Tests", thread: { ...lane.thread!, id: "t2", items: [] } });
  for (const thread of ["t1", "t2"]) store.notification("thread.task", { thread, status: "needsReview", files: 1, state: "readyForReview" });
  return { store, id, calls, request: () => store.get().requests[id]! };
}
const two = async (): Promise<Request> => {
  const { request } = await world();
  const [first, second] = request().lanes;
  return { ...request(), lanes: [{ ...first!, name: "Builder" }, second!] };
};

test("a message is read only as the engine sends it", () => {
  const good = { from: "a", name: "Builder", to: "b", at: 5, text: "The route moved", delivery: "steered", left: 3 };
  assert.deepEqual(laneMessage(good, 9), { from: "a", name: "Builder", to: "b", at: 5, text: "The route moved", deliver: null, left: 3 });
  for (const bad of [{ to: "a" }, { text: " " }, { from: 3 }, { delivery: "queued" }, { delivery: "approved" }]) assert.equal(laneMessage({ ...good, ...bad }, 9), null);
  assert.equal(laneMessage({ ...good, delivery: "queued", deliver: "From \"Builder\"\n\nThe route moved" }, 9)?.deliver, "From \"Builder\"\n\nThe route moved");
});

test("another agent's words are never shown, kept or queued as the person's", async () => {
  const request = await two();
  const [builder, tests] = request.lanes as [Request["lanes"][0], Request["lanes"][0]];
  const base = { from: builder.threadId, name: "Builder", to: tests.threadId, at: 5, text: "The route moved", deliver: null, left: 3 };
  const told = foldLaneMessage(request, base, 1000);
  const item = told.lanes[1]!.thread!.items.at(-1)!;
  assert.deepEqual(item.kind === "you" && item.from, { agent: "Builder" });
  assert.equal(agentLabel({ agent: "Builder" }), "From Builder, another agent");
  assert.equal(agentLabel(undefined), null);
  assert.equal(agentLabel("app"), null);
  assert.equal(told.lanes[0], request.lanes[0]);
  // Kept through a restart, checked.
  const [saved] = savedItems([item]);
  assert.deepEqual(saved?.kind === "you" && saved.from, { agent: "Builder" });
  assert.equal(savedSender({ agent: 3 }), undefined);
  assert.equal(savedSender("person"), undefined);

  const queued = foldLaneMessage(request, { ...base, deliver: "From \"Builder\"\n\nThe route moved" }, 1000);
  assert.deepEqual(queued.lanes[1]!.queued?.items[0]?.from, { agent: "Builder" });
  assert.deepEqual(restoredQueue(queued.lanes[1]!.queued)?.items[0]?.from, { agent: "Builder" });
  assert.equal(agentText(queued.lanes[1]!.queued!.items[0]!.text, { agent: "Builder" }), "The route moved");
  assert.equal(agentText("From here on\n\nuse tabs", undefined), "From here on\n\nuse tabs");
  // Sent together with the person's own words, or another agent's, it's no longer that agent's message alone.
  const mixed = { held: null, items: [...queued.lanes[1]!.queued!.items, { id: "x", text: "Mine", at: 1, from: { agent: "Other" } }] };
  const sent = sendAll(mixed);
  assert.equal("send" in sent && sent.send.from, undefined);

  // The last one is said to the sender; a message between other requests changes nothing.
  const last = foldLaneMessage(request, { ...base, left: 0 }, 1000).lanes[0]!.thread!.items.at(-1)!;
  assert.match(last.kind === "notice" ? last.text : "", /used all their messages/);
  assert.equal(foldLaneMessage(request, { ...base, from: "elsewhere" }, 1000), request);
});

test("offered only between two or more agents here that don't race", async () => {
  const request = await two();
  assert.equal(offersLaneMessages(request), true);
  assert.equal(offersLaneMessages({ ...request, lanes: request.lanes.slice(0, 1) }), false);
  assert.equal(offersLaneMessages({ ...request, race: { lanes: 2 } }), false);
  assert.equal(offersLaneMessages({ ...request, lanes: request.lanes.map((lane) => ({ ...lane, gone: "copy" as const })) }), false);
});

test("the person turns it on for one request, both agents' chats say so, and off again", async () => {
  const { store, id, calls, request } = await world();
  assert.equal(request().talks, undefined);
  await store.laneMessages.toggle(id);
  assert.deepEqual(calls.map((call) => [call.lanes.length, call.on]), [[2, true]]);
  assert.equal(request().talks, true);
  for (const thread of ["t1", "t2"]) {
    const last = store.get().threads[thread]!.items.at(-1)!;
    assert.match(last.kind === "notice" ? last.text : "", /20 messages in all.*gives no permission/);
  }
  store.notification("thread.laneMessage", { from: "t1", name: "Refund", to: "t2", at: 2, text: "Done", delivery: "steered", left: 19 });
  const said = store.get().threads.t2!.items.at(-1)!;
  assert.deepEqual(said.kind === "you" && [said.text, said.from], ["Done", { agent: "Refund" }]);
  await store.laneMessages.toggle(id);
  assert.equal(calls[1]!.on, false);
  assert.equal(request().talks, undefined);
});

test("a refusal leaves it as it was and says why; an engine without it isn't asked", async () => {
  const refused = await world({ answer: async () => { throw { reason: "threadNotFound", message: "That thread isn't running here." }; } });
  await refused.store.laneMessages.toggle(refused.id);
  assert.equal(refused.request().talks, undefined);
  assert.equal(refused.store.get().banner, "That thread isn't running here.");
  const old = await world({ feature: "engine" });
  await old.store.laneMessages.toggle(old.id);
  assert.equal(old.calls.length, 0);
});
