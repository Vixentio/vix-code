import assert from "node:assert/strict";
import { test } from "node:test";

import { conflictTable, conflictWords, joinWords, type JoinAnswer, type LaneConflicts } from "../src/model/laneConflicts.ts";
import { checkedPublication, followUpReady, joinOpen, laneJoins, type LaneJoin, type Publication } from "../src/model/publication.ts";
import { joinSteer } from "../src/model/pullPage.ts";
import type { Request } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";

const flush = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve)); };
const lanes = (...names: string[]) => ({ lanes: names.map((name, index) => ({ name, threadId: `t${index + 1}` })) }) as Request;

test("Review names the two agents, their files and what is left", () => {
  const request = lanes("Refund API", "Refund dialog");
  assert.equal(conflictWords(request, { threads: ["t1", "t2"], files: ["a.ts"], resolvers: [] }), "Refund API and Refund dialog changed the same lines in 1 file.");
  assert.equal(conflictWords(lanes("Claude", "Claude"), { threads: ["t1", "t2"], files: ["a", "b"], resolvers: [] }), "Claude (1) and Claude (2) changed the same lines in 2 files.");
  const words = (join: Partial<LaneJoin>) => joinWords(request, { into: "t2", from: "t1", conflicts: [], ...join });
  assert.equal(words({}), "Refund API’s change is in Refund dialog’s copy.");
  assert.equal(words({ conflicts: ["a"] }), "Refund API’s change is in Refund dialog’s copy. 1 file has conflict markers. Publish waits until it’s resolved.");
  assert.match(words({ conflicts: ["a", "b"] }), /2 files have conflict markers\. Publish waits until they’re resolved\.$/);
  assert.match(words({ unfinished: "join" }), /was interrupted\. Finish it before you publish\.$/);
  assert.match(words({ unfinished: "undo" }), /^Taking Refund API’s change out/);
});

test("the conflict table says, file by file, which agents meet in the same lines and which only changed it", () => {
  const request = { lanes: [["Refund API", "t1", ["b.ts", "c.ts"]], ["Refund dialog", "t2", ["a.ts"]], ["Docs", "t3", []], ["Tests", "t4", ["b.ts"]]]
    .map(([name, threadId, written]) => ({ name, threadId, thread: { written } })) } as unknown as Request;
  assert.deepEqual(conflictTable(request, [{ threads: ["t1", "t2"], files: ["a.ts"], resolvers: ["t2"] }, { threads: ["t2", "t4"], files: ["b.ts"], resolvers: [] }]), {
    agents: ["t1", "t2", "t4"],
    rows: [
      { file: "a.ts", cells: ["same lines", "same lines", null] },
      { file: "b.ts", cells: ["changed", "same lines", "same lines"] },
    ],
  });
});

test("a marker left, or a change cut short, holds Publish, also of a follow-up", () => {
  const raw = { into: "t2", from: "t1", conflicts: [] };
  assert.deepEqual(laneJoins([{ ...raw, undo: true, unfinished: "sync", path: "/x" }, { into: "t2" }, null]), [{ ...raw, undo: true }]);
  assert.equal(laneJoins([]), undefined);
  assert.equal(laneJoins("t1"), undefined);
  assert.deepEqual([undefined, [raw], [{ ...raw, conflicts: ["a"] }], [{ ...raw, unfinished: "undo" as const }]].map(joinOpen), [false, false, true, true]);
  const ready = { gitHubStatus: "ready", branch: "vixentio/x", files: [{ path: "a", change: "modified", added: 1, removed: 0 }] };
  assert.equal(checkedPublication({ ...ready, joins: [raw] }).joins?.length, 1);
  assert.ok("joins" in checkedPublication(ready), "the last check's are cleared");
  const followUp = (joins?: LaneJoin[]) => followUpReady({ status: "ready", followUp: true, pullRequest: { number: 1, url: "", branch: "" }, files: [{}], joins } as unknown as Publication);
  assert.deepEqual([followUp(), followUp([raw]), followUp([{ ...raw, conflicts: ["a"] }])], [true, true, false]);
});

test("the agent is told the files as data, and to stay in its copy", () => {
  const text = joinSteer("Refund API", ["src/a.ts"]);
  assert.match(text, /Another agent of this request, `Refund API`, changed the same lines as you\. Vix Code merged its change into your copy\./);
  assert.match(text, /- `src\/a\.ts`[\s\S]*remove every marker line[\s\S]*Don’t commit/);
});

const project = { id: "p1", name: "web", root: "/work/web" };
const pair: LaneConflicts = { conflicts: [{ threads: ["t1", "t2"], files: ["x.ts"], resolvers: ["t2", "t1"] }] };

/** A plan's two agents that finished with changes to the same lines. */
async function conflicting(options: { feature?: string; join?: () => Promise<JoinAnswer> } = {}) {
  let joins: LaneJoin[] | undefined, ids = 0;
  const calls: string[] = [], steered: [string, string][] = [];
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`, start: async () => ({ branch: "main" }),
    steer: async (thread: string, text: string) => { steered.push([thread, text]); return {}; },
    publishing: {
      preflight: async () => {
        calls.push("preflight");
        if (!joins) throw { reason: "integrationConflict", message: "Two agents changed the same lines.", files: ["x.ts"] };
        return { gitHubStatus: "ready", branch: "vixentio/x", requiredChecks: [], files: [{ path: "x.ts", change: "modified", added: 1, removed: 0 }], joins };
      },
      publish: async () => { calls.push("publish"); return { number: 1, url: "https://github.com/acme/web/pull/1", branch: "vixentio/x" }; },
      laneConflicts: async () => { calls.push("conflicts"); return joins ? { conflicts: [], joins } : pair; },
      joinLanes: async (_: string[], into: string, from: string) => {
        calls.push(`join ${into} ${from}`);
        if (options.join) return options.join();
        joins ??= [{ into, from, conflicts: ["x.ts"], undo: true }];
        return { state: "joined", into, from, conflicts: joins[0]!.conflicts };
      },
      undoJoin: async (_: string[], into: string) => { calls.push(`undo ${into}`); joins = undefined; return { state: "undone", into, from: "t1", conflicts: [] }; },
    },
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { publish: "available", laneConflicts: options.feature ?? "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  const request = store.get().requests[id]!;
  const second = { ...request.lanes[0]!, threadId: "t2", name: "Dialog", thread: { ...request.lanes[0]!.thread!, id: "t2" } };
  (request.lanes as unknown[]).push(second);
  for (const thread of ["t1", "t2"]) store.notification("thread.task", { thread, status: "needsReview", files: 1, state: "readyForReview" });
  return { store, id, calls, steered, state: () => store.get().laneConflicts[id], publication: () => store.get().requests[id]?.publication,
    settle: () => { joins = [{ into: "t2", from: "t1", conflicts: [] }]; } };
}

test("a check that finds a conflict asks which agents, and the chosen one takes the other's change", async () => {
  const { store, id, calls, steered, state, publication, settle } = await conflicting();
  try {
    await store.review(id);
    await flush();
    assert.deepEqual(calls, ["preflight", "conflicts"]);
    assert.deepEqual(state()?.found, pair);
    await store.laneConflicts.join(id, "t2", "t1");
    assert.deepEqual(calls.slice(2), ["join t2 t1", "preflight"]);
    assert.deepEqual([state()?.busy, state()?.found, state()?.moved], [undefined, undefined, 1]);
    assert.deepEqual(publication()?.joins, [{ into: "t2", from: "t1", conflicts: ["x.ts"], undo: true }]);
    assert.equal(steered.length, 0, "the person decides: the agent, or Undo");
    await store.publish(id);
    assert.ok(!calls.includes("publish"), "a marker is left");
    await store.laneConflicts.resolve(id, "t2", "t1");
    assert.equal(steered[0]![0], "t2");
    assert.match(steered[0]![1], /- `x\.ts`/);
    settle();
    store.notification("thread.task", { thread: "t2", status: "needsReview", files: 1, state: "readyForReview" });
    await store.checkPublish(id);
    await store.publish(id);
    assert.equal(calls.at(-1), "publish");
  } finally { store.dispose(); }
});

test("undone, the conflict is there to settle again", async () => {
  const { store, id, calls, state, publication } = await conflicting();
  try {
    await store.review(id);
    await flush();
    await store.laneConflicts.join(id, "t2", "t1");
    await store.laneConflicts.undo(id, "t2");
    await flush();
    assert.deepEqual(calls.slice(4), ["undo t2", "preflight", "conflicts"]);
    assert.deepEqual([publication()?.status, state()?.found], ["failed", pair]);
  } finally { store.dispose(); }
});

test("a refusal says why and leaves the choice; an older engine is asked nothing", async () => {
  const refused = await conflicting({ join: async () => { throw { reason: "editedInLane", message: "Someone edited it.", files: ["x.ts"] }; } });
  try {
    await refused.store.review(refused.id);
    await flush();
    await refused.store.laneConflicts.join(refused.id, "t2", "t1");
    await flush();
    assert.deepEqual([refused.state()?.error, refused.state()?.files, refused.state()?.found], ["Someone edited it.", ["x.ts"], pair]);
  } finally { refused.store.dispose(); }
  const old = await conflicting({ feature: "engine" });
  try {
    await old.store.review(old.id);
    await flush();
    await old.store.laneConflicts.join(old.id, "t2", "t1");
    assert.deepEqual(old.calls, ["preflight"]);
    assert.deepEqual(old.publication()?.conflicts, ["x.ts"]);
  } finally { old.store.dispose(); }
});

test("while a copy changes, Publish waits and a second press does nothing", async () => {
  let finish = (_: JoinAnswer) => {};
  const { store, id, calls } = await conflicting({ join: () => new Promise((resolve) => { finish = resolve; }) });
  try {
    await store.review(id);
    await flush();
    const joining = store.laneConflicts.join(id, "t2", "t1");
    assert.equal(store.laneConflicts.changing(id), true);
    await store.laneConflicts.join(id, "t1", "t2");
    await store.publish(id);
    assert.equal(calls.filter((call) => call.startsWith("join")).length, 1);
    finish({ state: "joined", into: "t2", from: "t1", conflicts: [] });
    await joining;
    assert.equal(store.laneConflicts.changing(id), false);
  } finally { store.dispose(); }
});
