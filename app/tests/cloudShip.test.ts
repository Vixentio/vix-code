// Keep it moving on a cloud run's pull request (model/shipIt.ts `watchedOnly`): it watches and, when asked, merges. It
// sends no round, because another cloud run would open its own pull request.
import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudThread } from "../src/model/cloudWatch.ts";
import type { PullPage } from "../src/model/pullPage.ts";
import { approvePlan, newRequest, updateLaneThread, withPlanProposal, type Request } from "../src/model/request.ts";
import type { Snapshot } from "../src/model/restore.ts";
import { CLOUD_WATCH, decide, laneNow, newShip, pullLane, watchedOnly } from "../src/model/shipIt.ts";
import { newThread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";
import { HEAD, page, thread } from "./pullFixtures.ts";

const WORK = "33333333-3333-4333-8333-333333333333";
const RUN = "55555555-5555-4555-8555-555555555555";
const URL = page().url;
const settings = { mergeWhenReady: false, method: "squash" as const };
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const failing = (change: Partial<PullPage> = {}) =>
  page({ checks: [{ name: "unit", result: "failing", url: null, job: 9 }], threads: [thread()], ...change });

/** A cloud request whose published branch has a pull request. */
function cloudRequest(run: Record<string, unknown> = { state: "finished", result: "accepted" }): Request {
  const started = cloudThread(newThread(WORK, "p1", "web", "Refund", 0),
    { id: RUN, work: WORK, hostKind: "cloud", runner: null, backend: "claude-code", revision: 3, ...run });
  const lane = { ...started, cloud: { ...started.cloud!, pullRequest: { number: 128, url: URL },
    steering: { canPropose: true, canDecide: true } as never } };
  const request = newRequest(WORK, "p1", "web", "Refund", 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return { ...updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [WORK], 2), lane),
    cloud: { share: "s1", teamTitle: "Acme", plan: false, work: WORK } as Request["cloud"] };
}

function fixture(request: Request, answer: () => PullPage) {
  const calls: string[] = [];
  let saved = { version: 1, requests: [request], layouts: {}, selected: null } as unknown as Snapshot;
  const sent = (name: string) => async () => { calls.push(name); return {}; };
  const ports = {
    now: () => 100, newID: () => "t1", start: sent("start"), steer: sent("steer"), resume: sent("resume"),
    sharing: async (action: string) => { calls.push(action); return {}; },
    saveRequests: async (snapshot: Snapshot) => { saved = snapshot; },
    restoreRequests: async () => ({ saved: structuredClone(saved), lanes: {} }),
    publishing: { preflight: sent("preflight"), publish: sent("publish"), updateBranch: sent("updateBranch") },
    github: {
      writers: async (_url: string, logins: string[]) => logins,
      page: async () => { calls.push("read"); return answer(); },
      checkLog: async () => { calls.push("log"); return { text: "FAIL", truncated: false }; },
      merge: async (_url: string, method: string, head: string) => { calls.push(`merge ${method} ${head}`); return { base: "main" }; },
    },
  } as unknown as Ports;
  return { ports, calls, acted: () => calls.filter((call) => call !== "read") };
}

test("what the switch says: only watched, no round, no Vix, and why", () => {
  assert.match(CLOUD_WATCH, /only watches it/);
  assert.match(CLOUD_WATCH, /No round is sent and your team pays no Vix/);
  assert.match(CLOUD_WATCH, /another cloud run would open its own pull request/);
  assert.equal(watchedOnly(cloudRequest(), URL), true);
  assert.equal(watchedOnly(cloudRequest(), `${URL}9`), false);
});

test("a cloud lane never takes a round, whatever its run may be told", () => {
  const ended = laneNow(pullLane(cloudRequest(), URL));
  assert.deepEqual([ended.busy, ended.canSteer], [false, false]);
  const open = decide(newShip(URL, WORK, settings), failing(), ended);
  assert.equal(open.action.kind, "none");
  assert.equal(open.ship.rounds, 0);
  assert.equal(open.ship.words, "Still open: 1 failing check, 1 open review comment. A cloud run can’t add to this pull request. It keeps watching.");
  // Publishing, merging or held for a person: guidance would be possible, and is still not sent. Nothing merges either.
  for (const run of [{ state: "running", step: "editing" }, { state: "running", step: "awaiting_approval", publish: { canRequest: true, review: { required: true, reason: null } } }]) {
    const now = laneNow(pullLane(cloudRequest(run), URL));
    assert.deepEqual([now.busy, now.canSteer], [true, false]);
    assert.equal(decide(newShip(URL, WORK, settings), failing(), now).action.kind, "none");
    assert.equal(decide(newShip(URL, WORK, { ...settings, mergeWhenReady: true }), page(), now).action.kind, "none");
  }
});

test("watching a failing cloud pull request reads GitHub and calls nothing else, also after a restart", async () => {
  const { ports, calls, acted } = fixture(cloudRequest(), () => failing());
  const store = createStore(ports);
  await store.restore();
  const before = calls.length;
  // Settings from a local request's page change nothing: there is no round to push.
  store.ships.start(URL, WORK, { ...settings, publishRounds: true, rounds: 5 }, HEAD);
  await flush();
  for (let read = 0; read < 3; read++) {
    store.ships.check(URL);
    await flush();
  }
  assert.ok(calls.length >= before + 4);
  assert.equal(store.get().ships[URL]?.phase, "watching");
  assert.equal(store.get().ships[URL]?.rounds, 0);
  assert.deepEqual(acted().filter((call) => call !== "runSnapshot"), []);
  await new Promise((resolve) => setTimeout(resolve, 350));
  store.dispose();

  const reopened = createStore(ports);
  try {
    await reopened.restore();
    assert.equal(reopened.get().ships[URL]?.words, "Paused, continue?");
    const reads = calls.length;
    reopened.ships.check(URL);
    await flush();
    assert.equal(calls.length, reads, "paused until Continue");
    reopened.ships.resume(URL);
    await flush();
    assert.equal(reopened.get().ships[URL]?.phase, "watching");
    assert.deepEqual(acted().filter((call) => call !== "runSnapshot"), []);
  } finally {
    reopened.dispose();
  }
});

test("ready: it says so, and merges only when the person chose that, at the head it watched", async () => {
  for (const mergeWhenReady of [false, true]) {
    const { ports, acted } = fixture(cloudRequest(), () => page());
    const store = createStore(ports);
    await store.restore();
    store.ships.start(URL, WORK, { ...settings, mergeWhenReady }, HEAD);
    await flush();
    assert.equal(store.get().ships[URL]?.phase, mergeWhenReady ? "merged" : "ready");
    assert.deepEqual(acted().filter((call) => call.startsWith("merge")), mergeWhenReady ? [`merge squash ${HEAD}`] : []);
    store.dispose();
  }
});

test("someone else's push stops it, as for a local request", async () => {
  const { ports, acted } = fixture(cloudRequest(), () => page({ headSha: "d".repeat(40) }));
  const store = createStore(ports);
  await store.restore();
  store.ships.start(URL, WORK, { ...settings, mergeWhenReady: true }, HEAD);
  await flush();
  assert.match(store.get().ships[URL]!.words, /^Stopped: someone else pushed/);
  assert.deepEqual(acted().filter((call) => call.startsWith("merge")), []);
  store.dispose();
});
