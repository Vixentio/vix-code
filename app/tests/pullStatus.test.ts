import assert from "node:assert/strict";
import { test } from "node:test";

import { checkMessage, pullWords, watchPulls, type PullStatus, type PullSnapshot } from "../src/model/pullStatus.ts";

const failure = { name: "Build (macOS)", url: "https://ci.example.org/1" };
const open: PullStatus = { state: "open", conflicts: false, review: "waiting", passing: 3, running: 0, skipped: 0, unknown: false, failures: [] };

test("pull request words keep elapsed work separate from the current review and checks", () => {
  const words = pullWords(open);
  assert.equal(words.state.word, "Open");
  assert.equal(words.review?.word, "Review: waiting");
  assert.deepEqual(words.checks.map(c => c.word), ["Checks passing (3)"]);
  const mixed = pullWords({ ...open, state: "draft", review: "changesRequested", running: 2, failures: [failure], conflicts: true });
  assert.equal(mixed.state.word, "Draft");
  assert.equal(mixed.review?.word, "Review: changes requested");
  assert.equal(mixed.conflict?.word, "Conflicts");
  assert.deepEqual(mixed.checks.map(c => c.word), ["Checks failing (1)", "Checks running (2)", "Checks passing (3)"]);
  assert.equal(pullWords({ ...open, review: "approved" }).review?.word, "Review: approved");
  for (const state of ["merged", "closed"] as const) {
    const done = pullWords({ ...open, state });
    assert.equal(done.state.word, state === "closed" ? "Closed" : "Merged");
    assert.equal(done.review, null);
  }
  assert.equal(pullWords({ ...open, passing: 0 }).checks[0]?.word, "No checks");
  assert.equal(pullWords({ ...open, passing: 0, unknown: true }).checks[0]?.word, "Checks unavailable");
  assert.equal(pullWords({ ...open, passing: 0, skipped: 2 }).checks[0]?.word, "Checks skipped (2)");
});

test("guidance quotes external check details as data without inventing a missing URL", () => {
  assert.ok(checkMessage(failure).includes(failure.name));
  assert.ok(checkMessage(failure).includes(failure.url));
  assert.ok(!checkMessage({ ...failure, url: null }).includes("null"));
});

test("opening, focus and minute ticks refresh visible open or draft pulls once per URL", async () => {
  let visible = false, signedOut = false, probes = 0;
  const reads: string[] = [];
  let snapshot: PullSnapshot = { statuses: {}, signedOut: false };
  const watch = watchPulls(["open","open","merged","closed","draft"], {
    visible: () => visible,
    ready: async () => { probes++; if (signedOut) throw { reason: "ghSignedOut" }; },
    read: async url => { reads.push(url); return { ...open, state: url as PullStatus["state"] }; },
    change: value => { snapshot = value; },
  });
  await watch.refresh();
  assert.equal(probes, 0);
  visible = true;
  await Promise.all([watch.refresh(), watch.refresh()]);
  assert.deepEqual(reads, ["open","merged","closed","draft"]);
  await watch.refresh(true);
  assert.deepEqual(reads.slice(4), ["open","draft"]);
  visible = false;
  await watch.refresh(true);
  assert.equal(probes, 2);
  visible = true; signedOut = true;
  await watch.refresh();
  assert.equal(snapshot.signedOut, true);
  await watch.refresh(true);
  assert.equal(probes, 3);
  assert.equal(reads.length, 6);
  signedOut = false;
  await watch.refresh();
  assert.equal(snapshot.signedOut, false);
  assert.deepEqual(reads.slice(6), ["open","draft"]);
  watch.stop();
  await watch.refresh();
  assert.equal(probes, 4);
});

test("terminal and empty lists do no background work and a stale read never repaints after leaving", async () => {
  let probes = 0, paints = 0;
  const ports = {
    visible: () => true, ready: async () => { probes++; },
    read: async () => ({ ...open, state: "merged" as const }), change: () => { paints++; },
  };
  await watchPulls([], ports).refresh();
  const done = watchPulls(["one"], ports);
  await done.refresh();
  await done.refresh(true);
  await done.refresh();
  assert.equal(probes, 1);
  const before = paints;
  const leaving = watchPulls(["one"], { ...ports, read: async () => { leaving.stop(); return open; } });
  await leaving.refresh();
  assert.equal(paints, before);
});

test("a failed read can recover and losing authentication stops remaining reads", async () => {
  const snapshots: PullSnapshot[] = [];
  let calls = 0;
  const watch = watchPulls(["one","two","three"], {
    visible: () => true, ready: async () => {},
    read: async () => {
      calls++;
      if (calls === 1) throw Error();
      if (calls === 2) throw { reason: "ghSignedOut" };
      return open;
    },
    change: value => snapshots.push(value),
  });
  await watch.refresh();
  assert.equal(calls, 2);
  assert.equal(snapshots.at(-1)?.signedOut, true);
  await watch.refresh();
  assert.equal(snapshots.at(-1)?.statuses.one?.state, "open");
});

test("a minute timer runs only for visible, active pulls and leaves no pending work", async () => {
  let next: (() => Promise<void>) | undefined;
  let visible = true, signedOut = false;
  let result = open;
  const watch = watchPulls(["one"], {
    visible: () => visible,
    ready: async () => { if (signedOut) throw { reason: "ghSignedOut" }; },
    read: async () => result, change: () => {},
    schedule(callback, ms) {
      assert.equal(ms, 60_000);
      next = callback;
      return () => { next = undefined; };
    },
  });
  await watch.refresh();
  assert.equal(typeof next, "function");
  visible = false;
  await watch.refresh();
  assert.equal(typeof next, "undefined");
  visible = true;
  await watch.refresh();
  signedOut = true;
  await next!();
  assert.equal(typeof next, "undefined");
  signedOut = false;
  await watch.refresh();
  result = { ...open, state: "merged" };
  await next!();
  assert.equal(typeof next, "undefined");
});

test("a company's host that gh isn't signed in to doesn't hold github.com's pull requests back, nor the other way round", async () => {
  const here = "https://github.com/acme/web/pull/1", there = "https://git.acme.com/web/shop/pull/2";
  let github = true, company = false, reads: string[] = [], probes = 0;
  let snapshot: PullSnapshot = { statuses: {}, signedOut: false };
  let next: (() => Promise<void>) | undefined;
  const watch = watchPulls([there, here], {
    visible: () => true,
    ready: async () => { probes++; if (!github) throw { reason: "ghSignedOut" }; },
    read: async url => { reads.push(url); if (url === there && !company) throw { reason: "ghSignedOut" }; return open; },
    change: value => { snapshot = value; },
    schedule(callback) { next = callback; return () => { next = undefined; }; },
  });
  await watch.refresh();
  assert.deepEqual([snapshot.statuses[here]?.state, snapshot.statuses[there], snapshot.signedOut, snapshot.hosts], ["open", null, true, ["git.acme.com"]]);
  reads = [];
  await next!();
  assert.deepEqual(reads, [here]);
  github = false; company = true;
  await watch.refresh();
  assert.deepEqual([snapshot.statuses[here], snapshot.statuses[there]?.state, snapshot.hosts], [null, "open", ["GitHub"]]);
  probes = 0;
  await next!();
  assert.equal(probes, 0);
});
