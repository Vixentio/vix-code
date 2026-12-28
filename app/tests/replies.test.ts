import assert from "node:assert/strict";
import { test } from "node:test";

import { createReplies, replies } from "../src/model/replies.ts";
import { createStore, type Ports } from "../src/store.ts";

async function lane() {
  const store = createStore({ now: () => 1000, newID: () => "t1", start: async () => ({ branch: "main" }) } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: {} } as never);
  await store.startThread({ id: "p1", name: "Shop", root: "/shop" }, "Refund", "auto");
  store.notification("thread.task", { thread: "t1", status: "running", state: "running" });
  return store;
}
const said = (store: Awaited<ReturnType<typeof lane>>) => store.get().threads.t1!.items.filter((item) => item.kind === "agent").map((item) => item.kind === "agent" && item.text);

test("a message shows as it is written, without touching the store, and its whole message takes its place", async () => {
  const store = await lane();
  const before = store.get();
  store.notification("thread.writing", { thread: "t1", text: "I moved" });
  store.notification("thread.writing", { thread: "t1", text: "I moved the greeting" });
  assert.equal(replies.of("t1"), "I moved the greeting");
  assert.equal(store.get(), before, "only the row that shows it draws again");
  store.notification("thread.activity", { thread: "t1", kind: "narration", text: "I moved the greeting out." });
  assert.equal(replies.of("t1"), "");
  assert.deepEqual(said(store), ["I moved the greeting out."]);
  const item = store.get().threads.t1!.items.at(-1)!;
  assert.equal(replies.wasRead(item.id), true, "it doesn't move in again");
  store.notification("thread.activity", { thread: "t1", kind: "narration", text: "Done." });
  assert.equal(replies.wasRead(store.get().threads.t1!.items.at(-1)!.id), false);
});

test("a turn stopped in the middle of a message keeps what was read of it", async () => {
  const store = await lane();
  store.notification("thread.writing", { thread: "t1", text: "I'll begin with" });
  store.notification("thread.task", { thread: "t1", status: "stopped", state: "cancelled" });
  assert.deepEqual(said(store), ["I'll begin with"]);
  assert.equal(replies.of("t1"), "");
});

test("words for a lane this window doesn't have are nothing, and a stopped engine leaves none", async () => {
  const store = await lane();
  store.notification("thread.writing", { thread: "other", text: "Hello" });
  assert.equal(replies.of("other"), "");
  store.notification("thread.writing", { thread: "t1", text: "Half of" });
  store.engineStatus({ state: "stopped", message: null } as never);
  assert.equal(replies.of("t1"), "");
});

test("an item knows what wrote it", () => {
  const own = createReplies();
  own.read("item", "a");
  assert.equal(own.wasRead("item"), true);
  assert.equal(own.from("item"), "a");
  assert.equal(own.from("other"), undefined);
});

test("only a change tells the rows", () => {
  const own = createReplies();
  let told = 0;
  const stop = own.subscribe(() => { told += 1; });
  own.write("a", "x"); own.write("a", "x"); own.end("b"); own.clear(); own.clear();
  assert.equal(told, 2);
  stop();
  own.write("a", "y");
  assert.equal(told, 2);
});
