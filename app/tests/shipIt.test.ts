import assert from "node:assert/strict";
import { test } from "node:test";

import type { MergeMethod, PullPage } from "../src/model/pullPage.ts";
import { QUEUED_TEXT_LIMIT } from "../src/model/queue.ts";
import {
  decide, DEFAULT_ROUNDS, laneNow, newShip, problemsOf, roundSteer, shipDelay, watchShip, type LaneNow, type Ship,
} from "../src/model/shipIt.ts";
import { newThread } from "../src/model/thread.ts";
import type { Lane } from "../src/model/request.ts";
import { HEAD, page, thread } from "./pullFixtures.ts";

const URL = "https://github.com/acme/web/pull/128";
const idle: LaneNow = { busy: false, canSteer: true, why: null };
const fresh = (mergeWhenReady = false) => newShip(URL, "r1", { mergeWhenReady, method: "squash" });
const failing = (change: Partial<PullPage> = {}) =>
  page({ checks: [{ name: "unit", result: "failing", url: "https://github.com/acme/web/actions/runs/7/job/9", job: 9 }], ...change });
const sha = (n: number) => String(n).repeat(40).slice(0, 40);

test("problems become one round, then the next round waits for a new commit", () => {
  const first = decide(fresh(), failing({ threads: [thread()] }), idle);
  assert.equal(first.action.kind, "steer");
  assert.equal(first.ship.rounds, 1);
  assert.equal(first.ship.steeredAt, HEAD);
  assert.equal(first.ship.words, "Round 1 of 3 sent to the agent: 1 failing check, 1 open review comment.");
  // The agent works: nothing more is sent.
  assert.equal(decide(first.ship, failing(), { ...idle, busy: true }).ship.words, "The agent is working on round 1 of 3.");
  // Its turn ended but the pull request has the same head: wait for Publish.
  const waiting = decide(first.ship, failing(), idle);
  assert.equal(waiting.action.kind, "none");
  assert.equal(waiting.ship.phase, "waiting");
  // A new commit, still failing: round two.
  const second = decide(waiting.ship, failing({ headSha: sha(2) }), idle);
  assert.equal(second.action.kind, "steer");
  assert.equal(second.ship.rounds, 2);
});

test("three rounds at most, then it stops and says what is still open", () => {
  let ship: Ship = fresh();
  for (let round = 1; round <= DEFAULT_ROUNDS; round++) {
    const next = decide(ship, failing({ headSha: sha(round), mergeable: "conflicting" }), idle);
    assert.equal(next.action.kind, "steer", `round ${round}`);
    ship = next.ship;
  }
  const end = decide(ship, failing({ headSha: sha(9), mergeable: "conflicting" }), idle);
  assert.equal(end.action.kind, "none");
  assert.equal(end.ship.phase, "stopped");
  assert.equal(end.ship.words, "Stopped after 3 rounds. Still open: 1 failing check, conflicts with main.");
  assert.deepEqual(ship.history.length, 3);
});

test("nothing is sent while checks run, a check can't be read, or GitHub is still deciding", () => {
  assert.equal(decide(fresh(), failing({ checks: [{ name: "a", result: "running", url: null, job: null }, { name: "b", result: "failing", url: null, job: null }] }), idle).ship.words, "Checks are running.");
  assert.equal(decide(fresh(), failing({ checksUnknown: true }), idle).ship.phase, "watching");
  assert.equal(decide(fresh(), page({ mergeable: "unknown" }), idle).ship.words, "GitHub is still working out whether this can merge.");
});

test("a lane that can't take a round leaves Ship it watching, and says why", () => {
  const watching = decide(fresh(), failing(), { busy: false, canSteer: false, why: "Claude’s change is published and its turn finished, so it takes no new instructions on this computer." });
  assert.equal(watching.action.kind, "none");
  assert.equal(watching.ship.phase, "watching");
  assert.equal(watching.ship.words, "Still open: 1 failing check. Claude’s change is published and its turn finished, so it takes no new instructions on this computer. It keeps watching.");
  // Fixed another way: it still merges when asked.
  assert.equal(decide(watching.ship, page({ headSha: sha(3) }), { busy: false, canSteer: false, why: "x" }).action.kind, "none");
  assert.deepEqual(decide({ ...watching.ship, settings: { mergeWhenReady: true, method: "squash" } }, page({ headSha: sha(3) }), { busy: false, canSteer: false, why: "x" }).action,
    { kind: "merge", method: "squash", head: sha(3) });
});

test("green: Ready to merge, or a merge with the chosen method when asked", () => {
  assert.deepEqual(decide(fresh(), page(), idle).ship.words, "Ready to merge.");
  const merging = decide(fresh(true), page(), idle);
  assert.deepEqual(merging.action, { kind: "merge", method: "squash", head: HEAD });
  // The chosen method isn't allowed any more: the first one the repository allows.
  const rebase = decide(newShip(URL, "r1", { mergeWhenReady: true, method: "merge" }), page(), idle);
  assert.deepEqual(rebase.action, { kind: "merge", method: "squash", head: HEAD });
  // Nothing ran: it never merges by itself on no evidence.
  const nothing = decide(fresh(true), page({ checks: [] }), idle);
  assert.equal(nothing.action.kind, "none");
  assert.equal(nothing.ship.words, "Ready to merge. No check ran, so the merge is yours.");
  // Blocked by GitHub's rules: says why, never merges.
  const blocked = decide(fresh(true), page({ mergeState: "blocked", review: "required" }), idle);
  assert.equal(blocked.action.kind, "none");
  assert.equal(blocked.ship.words, "It needs an approving review.");
  assert.equal(decide(fresh(), page({ state: "merged" }), idle).ship.phase, "merged");
  assert.equal(decide(fresh(), page({ state: "closed" }), idle).ship.phase, "stopped");
});

test("one round's message holds every problem within one message to the agent", () => {
  const big = failing({
    mergeable: "conflicting", conflictFiles: ["src/refund.ts"],
    threads: Array.from({ length: 30 }, (_, n) => thread({ path: `src/f${n}.ts`, comments: [{ id: n, author: "a", body: "z".repeat(300), at: null }] })),
  });
  const log = { text: Array.from({ length: 500 }, (_, n) => `log line ${n}`).join("\n"), truncated: true };
  const text = roundSteer(big, problemsOf(big), 2, { unit: log });
  assert.ok(text.length <= QUEUED_TEXT_LIMIT, String(text.length));
  assert.ok(text.startsWith("Round 2 of 3 for pull request #128"));
  assert.ok(text.includes("conflicts with `main`") && text.includes("- `src/refund.ts`"));
  assert.ok(text.includes("Check `unit` is failing.") && text.includes("log line 499"));
  assert.ok(text.includes("Open review comments:") && /more on GitHub/.test(text));
  assert.ok(text.includes("Don’t commit, push, merge, rebase or switch branches"));
});

test("reads back off when GitHub can't be read", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(shipDelay), [60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
});

test("a published local lane that finished takes no round; one that stopped resumes", () => {
  const lane = (status: string, state: string): Lane => ({
    id: "main", threadId: "t1", name: "Claude", responsibility: "implement", writes: true, brief: "x", dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true,
    thread: { ...newThread("t1", "p", "web", "x", 0), task: { task: "k", title: "x", state, status, attention: null, isDraft: false, failure: null, files: 1, added: 1, removed: 0 } } as Lane["thread"],
  });
  const done = laneNow(lane("needsReview", "readyForReview"));
  assert.equal(done.canSteer, false);
  assert.ok(done.why?.includes("takes no new instructions on this computer"));
  assert.equal(laneNow(lane("stopped", "interrupted")).canSteer, true);
  assert.equal(laneNow(undefined).canSteer, false);
});

test("with follow-ups, a published lane takes the next round, and a finished one waits for Publish", () => {
  const lane = (status: string, state: string): Lane => ({
    id: "main", threadId: "t1", name: "Claude", responsibility: "implement", writes: true, brief: "x", dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true,
    thread: { ...newThread("t1", "p", "web", "x", 0), task: { task: "k", title: "x", state, status, attention: null, isDraft: false, failure: null, files: 1, added: 1, removed: 0 } } as Lane["thread"],
  });
  assert.equal(laneNow(lane("complete", "accepted")).canSteer, false);
  assert.deepEqual(laneNow(lane("complete", "accepted"), true), { busy: false, canSteer: true, why: null });
  const done = laneNow(lane("needsReview", "readyForReview"), true);
  assert.equal(done.canSteer, false);
  assert.equal(done.fixReady, true);
  assert.equal(done.why, "Claude’s last round isn’t published yet.");
  assert.equal(laneNow(lane("failed", "failed"), true).why, "Claude’s turn failed.");
  // Its last round changed nothing (a new picture): the pull request has everything, so nothing waits for Publish.
  assert.deepEqual(laneNow(lane("needsReview", "readyForReview"), true, true), { busy: false, canSteer: true, why: null });

  const sent = { ...fresh(), rounds: 1, steeredAt: HEAD };
  assert.equal(decide(sent, failing(), done).ship.words, "Round 1 is done. Publish it in Review to add the fix to the pull request.");
  assert.equal(decide(sent, failing(), { busy: false, canSteer: false, why: null }).ship.words,
    "Round 1 went to the agent. Waiting for a new commit on the pull request.");
});

test("the watcher reads, acts once a tick, backs off, and ends on merged", async () => {
  const pages: PullPage[] = [failing(), failing(), page({ headSha: sha(2) }), page({ headSha: sha(2), state: "merged" })];
  const steered: string[] = [];
  const merged: [MergeMethod, string][] = [];
  const ships: Ship[] = [];
  const timers: number[] = [];
  let reads = 0, fail = true;
  const watch = watchShip(fresh(true), {
    async read() {
      if (fail) {
        fail = false;
        throw { reason: "ghUnavailable", message: "x" };
      }
      return pages[Math.min(reads++, pages.length - 1)]!;
    },
    lane: () => idle,
    async steer(text) { steered.push(text); return true; },
    async merge(method, head) { merged.push([method, head]); return { base: "main" }; },
    async log() { return { text: "FAIL refund", truncated: false }; },
    change: (ship) => ships.push(ship),
    schedule(_callback, ms) { timers.push(ms); return () => {}; },
    now: () => 1,
  });
  await watch.tick();
  assert.equal(ships.at(-1)?.words, "Couldn’t read the pull request. Trying again in 2 minutes.");
  assert.equal(timers.at(-1), 120_000);
  await watch.tick();
  assert.equal(steered.length, 1);
  assert.ok(steered[0]!.includes("FAIL refund"), "the round carries the log's tail");
  assert.equal(timers.at(-1), 60_000);
  await watch.tick();
  assert.equal(ships.at(-1)?.phase, "waiting");
  await watch.tick();
  assert.deepEqual(merged, [["squash", sha(2)]]);
  assert.equal(ships.at(-1)?.words, "Merged into main.");
  const scheduled = timers.length;
  await watch.tick();
  assert.equal(timers.length, scheduled, "nothing is scheduled after the merge");
});

test("a refused merge or an unsent round stops with the reason", async () => {
  const ships: Ship[] = [];
  const ports = {
    read: async () => page(),
    lane: () => idle,
    steer: async () => false,
    merge: async (): Promise<{ base: string }> => { throw { reason: "checksFailing", message: "A check is failing. Vix Code merges only when checks pass." }; },
    change: (ship: Ship) => ships.push(ship),
    schedule: () => () => {},
    now: () => 1,
  };
  await watchShip(fresh(true), ports).tick();
  assert.equal(ships.at(-1)?.words, "Stopped: A check is failing. Vix Code merges only when checks pass.");
  ships.length = 0;
  await watchShip(fresh(), { ...ports, read: async () => failing() }).tick();
  assert.equal(ships.at(-1)?.phase, "stopped");
  assert.equal(ships.at(-1)?.rounds, 0, "a round that never went isn't counted");
});

test("Ship it publishes a finished round with consent, on the same head, whatever the round was sent to fix", () => {
  const done = { ...idle, canSteer: false, fixReady: true };
  const round = { ...fresh(), rounds: 1, steeredAt: HEAD, expectedHead: HEAD };
  assert.equal(decide(round, page(), done).action.kind, "none");
  const ship = { ...round, settings: { ...round.settings, publishRounds: true } };
  // The fix is for these: waiting for them to pass first would never publish it.
  for (const open of [page(), failing(), page({ review: "changesRequested" }), page({ review: "required" }),
    page({ mergeState: "blocked" }), page({ checks: [] }), page({ mergeState: "behind" }), page({ state: "draft" })]) {
    assert.equal(decide(ship, open, done).action.kind, "publish");
  }
  for (const blocked of [page({ checksUnknown: true }), page({ mergeable: "conflicting" }), page({ mergeState: "dirty" }),
    page({ checks: [{ name: "unit", result: "running", url: null, job: null }] })]) {
    const next = decide(ship, blocked, done);
    assert.equal(next.action.kind, "none");
    assert.equal(next.ship.phase, "waiting");
  }
  assert.equal(decide({ ...ship, rounds: 4 }, failing(), done).action.kind, "none", "never past three rounds");
  assert.equal(decide(ship, page({ headSha: sha(3) }), done).ship.phase, "stopped");
  assert.equal(decide({ ...ship, phase: "paused" }, page(), done).action.kind, "none");
  assert.equal(decide({ ...ship, rounds: 0, steeredAt: null }, page(), done).action.kind, "none");
});

test("a conflict alone never asks an agent to merge the base", () => {
  for (const conflict of [page({ mergeable: "conflicting" }), page({ mergeState: "dirty" })]) {
    const next = decide(fresh(), conflict, idle);
    assert.equal(next.action.kind, "none");
    assert.match(next.ship.words, /can’t resolve/);
  }
});

test("an unpublished change cannot be merged or published by starting Ship it", () => {
  const ship = { ...fresh(true), expectedHead: HEAD, settings: { ...fresh(true).settings, publishRounds: true } };
  const next = decide(ship, page(), { busy: false, canSteer: false, why: null, fixReady: true });
  assert.equal(next.action.kind, "none");
  assert.equal(next.ship.phase, "waiting");
});
