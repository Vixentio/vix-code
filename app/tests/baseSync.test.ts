import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeWords, newsWords, type BaseNews, type BaseSync } from "../src/model/baseSync.ts";
import { mergeOpen, pendingMerge, type Publication } from "../src/model/publication.ts";
import { createStore, type Ports } from "../src/store.ts";

const commit = "7d41c0e9".repeat(5);
const said = (news: Partial<BaseNews>) => newsWords({ state: "behind", branch: "main", commit, files: [], ...news })?.join("");

test("Review says how far the base is, and nothing without news", () => {
  assert.equal(said({ commits: 12, touching: 2 }), "main has 12 newer commits, 2 touch files this request changed.");
  assert.equal(said({ commits: 12, touching: 1 }), "main has 12 newer commits, 1 touches files this request changed.");
  assert.equal(said({ commits: 3, touching: 0 }), "main has 3 newer commits, none touch files this request changed.");
  assert.equal(said({ commits: 1, touching: 1 }), "main has 1 newer commit. It touches files this request changed.");
  assert.equal(said({ commits: 1, touching: 0 }), "main has 1 newer commit. It doesn’t touch files this request changed.");
  assert.equal(said({ commits: 4 }), "main has 4 newer commits.");
  assert.equal(said({}), "main has newer commits.");
  assert.equal(said({ state: "current" }), undefined);
  assert.match(said({ state: "rewritten" })!, /^main was rewritten on origin\./);
  assert.match(said({ state: "unpushedCommits" })!, /Push them to get the latest main\.$/);
  assert.equal(said({ state: "noCounterpart", branch: "feature" }), "feature isn’t on origin, so there’s nothing newer to get.");
  assert.equal(said({ state: "rewritten", mergedPullRequest: 7 }), "Pull request #7 was merged into main. Get the latest to go on from there.");
  assert.equal(said({ commits: 3, touching: 1, mergedPullRequest: 7 }), "Pull request #7 was merged into main. Get the latest to go on from there.");
  assert.match(said({ state: "noCounterpart", branch: "topic", mergedPullRequest: 7 })!, /^Pull request #7 was merged into topic, which isn’t on origin any more/);
  assert.equal(said({ state: "current", mergedPullRequest: 7 }), undefined);
  assert.match(said({ state: "noCounterpart", branch: undefined })!, /^This request didn’t start from a branch on origin/);
});

test("the preflight's merge says what is left, whether it can be undone and what was cut short", () => {
  const raw = { branch: "main", commit, conflicts: [] };
  assert.deepEqual(pendingMerge({ ...raw, undo: true, unfinished: "other" }), { ...raw, undo: true });
  assert.deepEqual(pendingMerge({ ...raw, undo: "yes", unfinished: "undo" }), { ...raw, unfinished: "undo" });
  const words = (merge: object, lanes = 1) => mergeWords(pendingMerge({ ...raw, ...merge })!, lanes).join("");
  assert.equal(words({}), "This request is now on main at 7d41c0e.");
  assert.equal(words({ conflicts: ["a"] }), "The latest main is in the agent’s copy. 1 file has conflict markers. Publish waits until it’s resolved.");
  assert.equal(words({ conflicts: ["a", "b"] }, 2), "The latest main is in the agents’ copies. 2 files have conflict markers. Publish waits until they’re resolved.");
  assert.match(words({ unfinished: "sync" }), /^Getting the latest main was interrupted\./);
  assert.match(words({ unfinished: "undo" }), /^Taking the newer main out was interrupted\./);
  const publication = (merge?: object) => ({ merge: merge && pendingMerge({ ...raw, ...merge }) }) as Publication;
  assert.deepEqual([publication(), publication({}), publication({ conflicts: ["a"] }), publication({ unfinished: "sync" })].map(mergeOpen), [false, false, true, true]);
});

const behind: BaseNews = { state: "behind", branch: "main", commit, commits: 2, touching: 1, files: ["x.ts"] };
const project = { id: "p1", name: "web", root: "/work/web" };
const flush = async () => { for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setImmediate(resolve)); };

/** A request of one lane whose agent finished, and an engine that brings main in. */
async function finished(options: { conflicts?: string[]; feature?: string; news?: () => Promise<BaseNews>; syncBase?: () => Promise<BaseSync> } = {}) {
  let conflicts = options.conflicts ?? [], merge: object | undefined, ids = 0;
  const calls: string[] = [], steered: string[] = [];
  const engine = async (state: BaseSync["state"]): Promise<BaseSync> =>
    ({ state, branch: "main", commit, conflicts: state === "synced" && conflicts.length ? [{ thread: "t1", files: conflicts }] : [] });
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    steer: async (_thread: string, text: string) => { steered.push(text); return {}; },
    publishing: {
      preflight: async () => { calls.push("preflight"); return { gitHubStatus: "ready", branch: "vixentio/x", requiredChecks: [], files: [{ path: "x.ts", change: "modified", added: 1, removed: 0 }], merge }; },
      publish: async () => { calls.push("publish"); return { number: 1, url: "https://github.com/acme/web/pull/1", branch: "vixentio/x" }; },
      baseNews: async () => { calls.push("news"); return options.news ? options.news() : behind; },
      syncBase: async () => {
        calls.push("sync");
        if (options.syncBase) return options.syncBase();
        merge = { branch: "main", commit, conflicts, undo: true };
        return engine("synced");
      },
      undoSync: async () => { calls.push("undo"); merge = undefined; return engine("undone"); },
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { publish: "available", syncBase: options.feature ?? "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  const task = (status: string) => store.notification("thread.task", { thread: "t1", status, files: 1, state: status === "needsReview" ? "readyForReview" : "applying" });
  return { store, id, calls, steered, task, base: () => store.get().bases[id], publication: () => store.get().requests[id]?.publication,
    resolved: () => { conflicts = []; merge = { branch: "main", commit, conflicts: [], undo: false }; } };
}

test("Review looks once when it's opened, gets main on a press, and undoes it", async () => {
  const { store, id, calls, task, base, publication } = await finished();
  try {
    task("needsReview");
    await flush();
    assert.deepEqual(calls, [], "nothing is fetched until Review opens");
    await store.review(id);
    await flush();
    assert.deepEqual(calls, ["preflight", "news"]);
    assert.deepEqual(base()?.news, behind);
    await store.bases.get(id);
    assert.deepEqual(calls.slice(2), ["sync", "preflight"]);
    assert.deepEqual([base()?.news, base()?.busy, base()?.moved], [undefined, undefined, 1]);
    assert.deepEqual(publication()?.merge, { branch: "main", commit, conflicts: [], undo: true });
    await store.bases.undo(id);
    assert.deepEqual(calls.slice(4), ["undo", "preflight", "news"]);
    assert.equal(publication()?.merge, undefined);
    assert.equal(base()?.moved, 2);
    // Opened again, it looks again.
    store.closeReview();
    await store.review(id);
    await flush();
    assert.equal(calls.filter((call) => call === "news").length, 3);
    await store.publish(id);
    assert.equal(calls.at(-1), "publish");
    await store.bases.get(id);
    await store.bases.look(id);
    assert.equal(calls.at(-1), "publish", "a published request has Update branch");
  } finally { store.dispose(); }
});

test("conflicts keep Publish closed until the lane's agent resolved them", async () => {
  const { store, id, calls, steered, task, publication, resolved } = await finished({ conflicts: ["src/refund.ts"] });
  try {
    task("needsReview");
    await store.review(id);
    await store.bases.get(id);
    assert.deepEqual(publication()?.merge?.conflicts, ["src/refund.ts"]);
    assert.equal(steered.length, 0, "the person decides: the agent, or Undo");
    await store.publish(id);
    assert.ok(!calls.includes("publish"));
    await store.bases.resolve(id);
    assert.match(steered[0]!, /merged the newest `main` into your copy[\s\S]*- `src\/refund\.ts`[\s\S]*Don’t commit/);
    assert.equal(store.get().bases[id]?.busy, undefined);
    task("applying");
    resolved();
    task("needsReview");
    await store.review(id);
    await store.publish(id);
    assert.equal(calls.at(-1), "publish");
  } finally { store.dispose(); }
});

test("while the copies move, Publish waits and a second press does nothing", async () => {
  let finish = (_: BaseSync) => {};
  const { store, id, calls, task } = await finished({ syncBase: () => new Promise((resolve) => { finish = resolve; }) });
  try {
    task("needsReview");
    await store.review(id);
    const getting = store.bases.get(id);
    assert.equal(store.bases.changing(id), true);
    await store.publish(id);
    await store.bases.get(id);
    await store.bases.undo(id);
    assert.deepEqual(calls.filter((call) => ["sync", "undo", "publish"].includes(call)), ["sync"]);
    finish({ state: "upToDate", branch: "main", commit, conflicts: [] });
    await getting;
    assert.equal(store.bases.changing(id), false);
  } finally { store.dispose(); }
});

test("asked for outside Review, the answer is told and what Publish would send is read", async () => {
  const { store, id, calls, task, base, publication } = await finished({ conflicts: ["src/refund.ts"] });
  try {
    task("needsReview");
    await store.bases.get(id);
    assert.deepEqual(calls, ["sync", "preflight"]);
    assert.deepEqual(publication()?.merge?.conflicts, ["src/refund.ts"], "the Git panel shows them, with Undo");
    await store.bases.undo(id);
    assert.equal(publication()?.merge, undefined);
  } finally { store.dispose(); }
  const already = await finished({ syncBase: async () => ({ state: "upToDate", branch: "main", commit, conflicts: [] }) });
  try {
    already.task("needsReview");
    await already.store.bases.get(already.id);
    assert.equal(already.base()?.current, "main");
    await already.store.bases.look(already.id);
    assert.equal(already.base()?.current, undefined);
  } finally { already.store.dispose(); }
});

test("a refusal names the edited files and reads the request again", async () => {
  const { store, id, calls, task, base } = await finished({ syncBase: async () => { throw { reason: "editedInLane", message: "Someone edited it.", files: ["x.ts"] }; } });
  try {
    task("needsReview");
    await store.review(id);
    await store.bases.get(id);
    assert.deepEqual([base()?.error, base()?.files, base()?.moved], ["Someone edited it.", ["x.ts"], 0]);
    assert.equal(calls.at(-1), "preflight");
  } finally { store.dispose(); }
});

test("asked for while the agent works, main comes in once when its turn ends, after what was queued", async () => {
  const { store, id, calls, steered, task, base } = await finished({ conflicts: ["x.ts"] });
  try {
    task("applying");
    await store.bases.get(id);
    assert.equal(base()?.waiting, true);
    assert.ok(!calls.includes("sync"));
    store.queue.add("t1", "Then add a test");
    task("needsReview");
    await flush();
    assert.deepEqual(steered, ["Then add a test"]);
    assert.ok(!calls.includes("sync"), "the queued words go first");
    task("applying");
    task("needsReview");
    await flush();
    assert.equal(calls.filter((call) => call === "sync").length, 1);
    assert.equal(base()?.waiting, undefined);
    assert.equal(steered.length, 1);
    const items = store.get().threads.t1!.items;
    assert.ok(items.some((item) => item.kind === "notice" && /The latest main is in this copy\. 1 file conflicts/.test(item.text)));
    // Not again at the next turn's end, and not after Cancel.
    task("applying");
    await store.bases.get(id);
    store.bases.dontWait(id);
    task("needsReview");
    await flush();
    assert.equal(calls.filter((call) => call === "sync").length, 1);
  } finally { store.dispose(); }
});

test("a turn that failed or was stopped doesn't bring main in", async () => {
  const { store, id, calls, task, base } = await finished();
  try {
    task("applying");
    await store.bases.get(id);
    store.notification("thread.task", { thread: "t1", status: "failed", files: 1, state: "failed" });
    await flush();
    assert.ok(!calls.includes("sync"));
    assert.equal(base()?.waiting, true, "it still waits for the next turn");
  } finally { store.dispose(); }
});

test("an older engine is never asked, and Review says nothing", async () => {
  for (const feature of ["engine", "platform"]) {
    const { store, id, calls, task, base } = await finished({ feature });
    try {
      task("needsReview");
      await store.review(id);
      await store.bases.get(id);
      await flush();
      assert.deepEqual(calls, ["preflight"]);
      assert.equal(base(), undefined);
    } finally { store.dispose(); }
  }
});

test("a sync that was cut short leaves no error beside the row that finishes it", async () => {
  const { store, id, task, base } = await finished({ news: async () => { throw { reason: "syncUnfinished", message: "Finish it first." }; } });
  try {
    task("needsReview");
    await store.review(id);
    await flush();
    assert.deepEqual([base()?.error, base()?.busy, base()?.news], [undefined, undefined, undefined]);
  } finally { store.dispose(); }
});
