import assert from "node:assert/strict";
import { test } from "node:test";

import { copies, copyDiskOf, diskRows, diskSize, removable, whyKept, withoutCopies, type CopyDisk } from "../src/model/disk.ts";
import type { Lane, Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const T = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const task = (status: string) => ({ task: "k", title: null, state: status, status, attention: null, isDraft: false, failure: null, files: 1, added: 1, removed: 0, model: null, plan: null });
const lane = (n: number, status = "needsReview", more: object = {}) => ({
  id: `l${n}`, threadId: T(n), name: `Agent ${n}`, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
  thread: { ...newThread(T(n), "p1", "Shop", "Fix it", 1), task: task(status) }, ...more,
}) as unknown as Lane;
const request = (id: string, lanes: Lane[], change: object = {}) => ({
  id, projectId: "p1", projectName: "Shop", instruction: id, title: id, createdAt: 1, updatedAt: 1, phase: "active", mode: "auto", followed: null,
  handoffs: [], interactionId: null, proposal: null, planError: null, lanes, ...change,
}) as unknown as Request;
const pull = (more: object = {}) => ({ publication: { status: "published", title: "", body: "", draft: false, pullRequest: { number: 4, url: "u", branch: "b", head: "a".repeat(40) }, ...more } });
const archived = (n: number) => ({ archived: { at: 1, lanes: { [T(n)]: "kept" } } });
const disk = (holds: CopyDisk["holds"], more: Partial<CopyDisk> = {}): CopyDisk => ({ bytes: 1_500_000_000, more: false, holds, open: false, free: null, ...more });
const quiet = () => false;

test("only a published or archived copy with nothing of its own can go", () => {
  const why = (r: Request, d: CopyDisk | undefined, server = false) => whyKept({ request: r, lane: r.lanes[0]! }, d, server);
  assert.equal(why(request("a", [lane(1)], pull()), disk("published")), null);
  assert.equal(why(request("a", [lane(1)], archived(1)), disk("nothing")), null);
  // Unpublished work is never offered, archived or not, whatever else is true of it.
  for (const change of [{}, archived(1), pull()]) assert.match(why(request("a", [lane(1)], change), disk("unsaved"))!, /changes/);
  assert.equal(why(request("a", [lane(1)]), disk("nothing")), "Not published or archived");
  assert.equal(why(request("a", [lane(1)], pull()), undefined), "Not measured yet");
  assert.equal(why(request("a", [lane(1)], pull()), disk(null)), "Vix Code couldn’t read its changes");
  assert.equal(why(request("a", [lane(1, "applying")], pull()), disk("published")), "Working");
  assert.equal(why(request("a", [lane(1)], pull({ status: "publishing" })), disk("published")), "Being published");
  assert.equal(why(request("a", [lane(1)], pull()), disk("published", { open: true })), "A terminal is open in it");
  assert.equal(why(request("a", [lane(1)], pull()), disk("published"), true), "Its dev server runs");
});

test("copies are this computer's, and rows add up a request's", () => {
  const all = { a: request("a", [lane(1), lane(2)], pull()), b: request("b", [lane(3, "complete", { gone: "copy" })]), c: request("c", [lane(4)]) };
  assert.deepEqual(copies(all).map((c) => c.lane.threadId), [T(1), T(2), T(4)]);
  const measured = { [T(1)]: disk("published"), [T(2)]: disk("unsaved", { bytes: 5e8 }), [T(4)]: disk("nothing", { bytes: 9e9 }) };
  const rows = diskRows(copies(all), measured, quiet);
  assert.deepEqual(rows.map((r) => [r.request.id, r.bytes, r.removable, r.kept, r.partial]), [
    ["c", 9e9, 0, "Not published or archived", false], ["a", 2e9, 1, "Has changes since it was published", false],
  ]);
  const found = removable(copies(all), measured, quiet);
  assert.deepEqual([found.copies.map((c) => c.lane.threadId), found.bytes], [[T(1)], 1.5e9]);
});

test("sizes read as the Finder's", () => {
  assert.deepEqual([0, 12_000, 840e6, 3_240e6, 48e9].map(diskSize), ["0 KB", "12 KB", "840 MB", "3.2 GB", "48 GB"]);
});

test("the core's answer is checked", () => {
  assert.deepEqual(copyDiskOf({ bytes: 3, more: false, holds: "published", open: false, free: 9 }), { bytes: 3, more: false, holds: "published", open: false, free: 9 });
  assert.equal(copyDiskOf({ bytes: 3, holds: "maybe" })!.holds, null);
  for (const bad of [null, 3, {}, { bytes: -1 }, { bytes: "3" }]) assert.equal(copyDiskOf(bad), null);
});

test("a request without its copies keeps its chat and says so", () => {
  const next = withoutCopies(request("a", [lane(1), lane(2)], archived(1)), new Set([T(1)]), { [T(1)]: { activeMs: 5, costUSD: null, turns: 1 } });
  assert.equal(next.lanes[0]!.gone, "copy");
  assert.ok(next.lanes[0]!.thread);
  assert.deepEqual(next.lanes[0]!.usage, { activeMs: 5, costUSD: null, turns: 1 });
  assert.equal(next.archived!.lanes[T(1)], "clean");
  assert.equal(next.lanes[1]!.gone, undefined);
});

async function seeded(answers: Record<string, unknown>, clean: (thread: string) => Promise<void>) {
  const cleaned: [string, string | null][] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => {}, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "Shop", root: "/shop" }], workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "x", message: "" }; }, answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    start: async () => ({}), newID: () => T(++n), now: () => ++n,
    workspaces: { disk: async (thread: string) => answers[thread], clean: async (thread: string, commit: string | null) => { cleaned.push([thread, commit]); await clean(thread); } },
  } as unknown as Ports);
  let n = 0;
  await store.load();
  return { store, cleaned };
}

test("a clean-up removes what was agreed to, and keeps what the core refuses", async () => {
  const answers: Record<string, unknown> = {};
  const { store, cleaned } = await seeded(answers, async (thread) => {
    if (thread === second) throw { reason: "unpublishedChanges", message: "This copy has changes that aren't published, so it was kept." };
  });
  const project = store.get().projects[0]!;
  const ids = [await store.startThread(project, "One", "auto"), await store.startThread(project, "Two", "auto"), await store.startThread(project, "Three", "auto")];
  const threads = ids.map((id) => store.get().requests[id]!.lanes[0]!.threadId);
  const second = threads[1]!;
  for (const thread of threads) store.notification("thread.task", { thread, task: "k", state: "readyForReview", status: "needsReview", files: 1 });
  for (const id of ids.slice(0, 2)) await store.workspaces.archive(id, "keep");
  for (const thread of threads) answers[thread] = { bytes: 2e9, more: false, holds: "nothing", open: false, free: 5e9 };
  await store.disk.measure();
  assert.equal(Object.keys(store.get().disk.copies).length, 3);
  assert.equal(store.get().disk.measuring, false);
  store.disk.ask();
  assert.deepEqual(store.get().disk.asking!.threads, threads.slice(0, 2), "the third is neither published nor archived");
  await store.disk.clean();
  assert.deepEqual(cleaned.map(([thread]) => thread), threads.slice(0, 2));
  assert.equal(store.get().requests[ids[0]!]!.lanes[0]!.gone, "copy");
  assert.equal(store.get().requests[ids[1]!]!.lanes[0]!.gone, undefined);
  assert.match(store.get().disk.said!.text, /Removed 1\. Kept 1: This copy has changes/);
  assert.equal(store.get().disk.asking, null);
});
