import assert from "node:assert/strict";
import { test } from "node:test";

import { newThread, type Thread } from "../src/model/thread.ts";
import { cloudThread, watchCloud, type VisibilityTarget } from "../src/model/cloudWatch.ts";
import { acceptHint, EMPTY_HINTS, heldAfterRead, hintedDelay, HINTED_POLL, HINTS_LIVE_FOR, runHintOf } from "../src/model/runHints.ts";

const PROJECT = "22222222-2222-4222-8222-222222222222";
const WORK = "33333333-3333-4333-8333-333333333333";
const RUN = "55555555-5555-4555-8555-555555555555";
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a hint reads only when its seq is above what the lane holds; old, repeated and out-of-order ones do nothing", () => {
  let { state, read } = acceptHint(EMPTY_HINTS, { seq: 4, state: "running" }, 100);
  assert.equal(read, true);
  assert.deepEqual(state, { held: 4, lastHintAt: 100 });
  // The same hint twice, and an older one arriving late.
  ({ state, read } = acceptHint(state, { seq: 4, state: "running" }, 200));
  assert.equal(read, false);
  ({ state, read } = acceptHint(state, { seq: 2, state: "running" }, 300));
  assert.equal(read, false);
  assert.equal(state.held, 4);
  assert.equal(state.lastHintAt, 300, "an old hint still says hints arrive");
  // A run's end always reads, whatever its seq.
  const ended = acceptHint(state, { seq: 4, state: "finished" }, 400);
  assert.equal(ended.read, true);
  assert.equal(ended.ended, true);
  // Nonsense seqs change nothing.
  assert.deepEqual(acceptHint(state, { seq: -1, state: "running" }, 500), { state, read: false, ended: false });
  assert.deepEqual(acceptHint(state, { seq: 1.5, state: "running" }, 500).read, false);
});

test("a read raises what the lane holds, and polling slows while hints arrive", () => {
  assert.equal(heldAfterRead({ held: 3, lastHintAt: null }, 7).held, 7);
  assert.equal(heldAfterRead({ held: 9, lastHintAt: null }, 7).held, 9);
  assert.equal(hintedDelay(5_000, EMPTY_HINTS, 1_000), 5_000);
  assert.equal(hintedDelay(5_000, { held: 1, lastHintAt: 1_000 }, 2_000), HINTED_POLL);
  assert.equal(hintedDelay(30_000, { held: 1, lastHintAt: 1_000 }, 2_000), 30_000);
  assert.equal(hintedDelay(5_000, { held: 1, lastHintAt: 1_000 }, 1_000 + HINTS_LIVE_FOR + 1), 5_000, "quiet hints: normal pace again");
  assert.equal(hintedDelay(10_000, { held: 1, lastHintAt: 1_000 }, 2_000, true), 10_000, "failures keep their own back-off");
});

test("run hints from Rust are checked again", () => {
  assert.deepEqual(runHintOf({ run: RUN.toUpperCase(), state: "running", seq: 3 }), { run: RUN, state: "running", seq: 3 });
  assert.equal(runHintOf({ run: "x", state: "running", seq: 3 }), null);
  assert.equal(runHintOf({ run: RUN, state: "Running!", seq: 3 }), null);
  assert.equal(runHintOf({ run: RUN, state: "running", seq: "3" }), null);
  assert.equal(runHintOf(null), null);
});

function timersAndLane() {
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  let clock = 10_000;
  const vis: VisibilityTarget = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let thread: Thread = cloudThread(newThread(WORK, PROJECT, "acme-web", "Check", 1000), { id: RUN, work: WORK, hostKind: "cloud", state: "running", revision: 1 }, 1000);
  let revision = 1;
  const events: { seq: number; summary: string }[] = [];
  const reads: [string, Record<string, unknown>][] = [];
  const watcher = watchCloud({
    call: async (action, body) => {
      reads.push([action, body]);
      if (action === "runSnapshot") return { runs: [{ id: RUN, work: WORK, hostKind: "cloud", state: "running", revision }] };
      if (action === "runEvents") return { events: events.filter((e) => e.seq > Number(body.after ?? 0)).map((e) => ({ seq: e.seq, type: "step", payload: { summary: e.summary } })), trace: { entries: [], count: 0, paths: false } };
      if (action === "runQuestionsRead") return { questions: { questions: [], authority: { canDecide: false } } };
      return { steering: { work: WORK, workRevision: 1, authority: { canPropose: false, canDecide: false }, instructions: [] } };
    },
    get: () => thread,
    update: (change) => { thread = change(thread); },
    onError: () => undefined,
    now: () => clock,
    newID: () => RUN,
    visibilityTarget: vis,
    schedule: (fn, ms) => { const id = next++; scheduled.set(id, { fn, ms }); return id as unknown as ReturnType<typeof setTimeout>; },
    cancel: (handle) => { if (handle !== undefined) scheduled.delete(handle as unknown as number); },
  });
  return {
    watcher, reads, events,
    get thread() { return thread; },
    setRevision(value: number) { revision = value; },
    tick(ms: number) { clock += ms; },
    delays: () => [...scheduled.values()].map((item) => item.ms),
    fire() { const first = scheduled.entries().next(); if (first.done) return; scheduled.delete(first.value[0]); first.value[1].fn(); },
    eventReads: () => reads.filter(([action]) => action === "runEvents"),
  };
}

test("a lane reads its run's events at once for a newer hint, not for an older or repeated one", async () => {
  const lane = timersAndLane();
  await flush();
  const before = lane.eventReads().length;
  lane.events.push({ seq: 1, summary: "Reading the chart" }, { seq: 2, summary: "Editing the chart" });
  lane.setRevision(3);
  assert.equal(lane.watcher.hint(3, "running"), true);
  await flush();
  assert.equal(lane.eventReads().length, before + 1);
  assert.equal(lane.thread.cloud?.after, 2);
  // Seq 3 was a revision no snapshot had shown: the run's row was read too.
  assert.ok(lane.reads.filter(([a]) => a === "runSnapshot").length >= 2);
  assert.equal(lane.thread.cloud?.revision, 3);
  // Out of order and repeated hints read nothing.
  assert.equal(lane.watcher.hint(2, "running"), false);
  assert.equal(lane.watcher.hint(3, "running"), false);
  await flush();
  assert.equal(lane.eventReads().length, before + 1);
  // While hints arrive the lane polls slowly.
  assert.ok(lane.delays().every((ms) => ms >= HINTED_POLL), `delays ${lane.delays()}`);
  lane.watcher.dispose();
});

test("a missed hint is caught by the next poll", async () => {
  const lane = timersAndLane();
  await flush();
  // Hints arrived once (so polling is slow), then one was missed: the event exists but no hint said so.
  lane.watcher.hint(1, "running");
  await flush();
  lane.events.push({ seq: 1, summary: "Fixing the test" });
  lane.tick(HINTED_POLL);
  lane.fire();
  await flush();
  assert.equal(lane.thread.cloud?.after, 1);
  assert.ok(lane.thread.items.some((item) => item.kind === "agent" && item.text === "Fixing the test"));
  lane.watcher.dispose();
});
