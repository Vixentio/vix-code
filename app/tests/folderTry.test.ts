import assert from "node:assert/strict";
import test from "node:test";

import { stayedWords, tryWords, type FolderTry } from "../src/model/folderTry.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "web", root: "/work/web" };
const flush = async () => { for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setImmediate(resolve)); };

async function finished(options: { feature?: string; put?: () => Promise<FolderTry>; left?: string[]; listed?: (threads: string[]) => FolderTry[] } = {}) {
  let ids = 0;
  const calls: string[] = [];
  const on = (threads: string[]): FolderTry => ({ project: "p1", threads, files: 2, left: [] });
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    folderTry: {
      put: async (threads: string[]) => { calls.push("put"); return options.put ? options.put() : on(threads); },
      takeOut: async () => { calls.push("out"); return { ...on(["t1"]), files: 0, left: options.left ?? [] }; },
      list: async () => { calls.push("list"); return options.listed?.(["t1"]) ?? []; },
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { publish: "available", folderTry: options.feature ?? "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  const task = (status: string) => store.notification("thread.task", { thread: "t1", status, files: 1, state: status === "needsReview" ? "readyForReview" : "applying" });
  return { store, id, calls, task, state: () => store.get().tries["p1"] };
}

test("a request goes into the folder on a press, follows its agent, and comes out on a press", async () => {
  const { store, id, calls, task, state } = await finished();
  await flush();
  calls.length = 0;
  await store.tries.bring(id);
  assert.deepEqual(calls, [], "not while the agent works");
  task("needsReview");
  await flush();
  assert.deepEqual(calls, [], "nothing goes in by itself");
  await store.tries.bring(id);
  assert.deepEqual([calls, state()?.on?.files, state()?.busy], [["put"], 2, undefined]);
  task("running");
  await flush();
  assert.deepEqual(calls, ["put"]);
  task("needsReview");
  await flush();
  assert.deepEqual(calls, ["put", "put"], "the next turn's change goes in once it ended");
  await store.tries.takeOut("p1");
  assert.deepEqual([calls.at(-1), state()?.on, state()?.stayed], ["out", undefined, undefined]);
  task("running");
  task("needsReview");
  await flush();
  assert.equal(calls.length, 3, "out stays out");
});

test("a change that comes while the files go in goes in after them", async () => {
  let release: (() => void) | undefined;
  let count = 0;
  const { store, id, calls, task } = await finished({ put: () => new Promise((resolve) => {
    release = () => resolve({ project: "p1", threads: ["t1"], files: ++count, left: [] });
  }) });
  task("needsReview");
  await flush();
  calls.length = 0;
  const first = store.tries.bring(id);
  void store.tries.bring(id);
  release!();
  await flush();
  assert.deepEqual(calls, ["put", "put"]);
  release!();
  await first;
  assert.equal(store.get().tries["p1"]?.on?.files, 2);
});

test("a refusal says why and names the files; what stayed in after taking out is named too", async () => {
  const { store, id, task, state } = await finished({ put: async () => { throw { reason: "folderChanged", message: "You changed files here.", files: ["a.ts"] }; } });
  task("needsReview");
  await flush();
  await store.tries.bring(id);
  assert.deepEqual([state()?.on, state()?.error, state()?.files], [undefined, "You changed files here.", ["a.ts"]]);
  const other = await finished({ left: ["b.ts"] });
  other.task("needsReview");
  await flush();
  await other.store.tries.bring(other.id);
  await other.store.tries.takeOut("p1");
  assert.deepEqual(other.state()?.stayed, ["b.ts"]);
});

test("after a restart the folder's record is there, and an older engine is never asked", async () => {
  const back = await finished({ listed: (threads) => [{ project: "p1", threads, files: 3, left: [] }] });
  await flush();
  assert.equal(back.state()?.on?.files, 3);
  await back.store.tries.takeOut("p1");
  assert.equal(back.calls.at(-1), "out");
  const old = await finished({ feature: "engine" });
  old.task("needsReview");
  await flush();
  await old.store.tries.bring(old.id);
  assert.deepEqual(old.calls, []);
});

test("the words say what is there and what stayed", () => {
  const on = (files: number, left: string[] = []): FolderTry => ({ project: "p1", threads: ["t1"], files, left });
  assert.equal(tryWords(on(1)), "1 file from this request is in your folder.");
  assert.equal(tryWords(on(3, ["a"])), "3 files from this request are in your folder. One you changed stays as you have it.");
  assert.equal(stayedWords(["a", "b"]), "Taken out. You changed the same lines in 2 files, so they stay as they are.");
});
