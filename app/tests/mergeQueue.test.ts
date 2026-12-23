import assert from "node:assert/strict";
import { test } from "node:test";

import { parseMergeQueue, queueReadiness, queueWords } from "../src/model/mergeQueue.ts";
import { page } from "./pullFixtures.ts";

test("a place in the queue is shown only when GitHub gave one", () => {
  assert.deepEqual(parseMergeQueue({ on: true, queued: { place: 2, state: "checking" } }), { on: true, queued: { place: 2, state: "checking" } });
  assert.deepEqual(parseMergeQueue({ on: true, queued: { place: 0, state: "x" } }), { on: true, queued: { place: null, state: "unknown" } });
  assert.deepEqual(parseMergeQueue({ on: false, queued: null }), { on: false, queued: null });
  for (const bad of [null, [], {}, { on: "yes" }]) assert.equal(parseMergeQueue(bad), null);
  assert.equal(queueWords({ place: 1, state: "merging" }).word, "Next to merge");
});

test("the queue takes what a merge would, except that being behind or blocked by the queue itself is fine", () => {
  for (const mergeState of ["clean", "behind", "blocked"] as const) assert.deepEqual(queueReadiness(page({ mergeState })), { ready: true, reason: null }, mergeState);
  const check = (result: "failing" | "running") => page({ checks: [{ name: "unit", result, url: null, job: null }] });
  for (const [refused, words] of [
    [page({ state: "draft" }), /draft/], [page({ state: "merged" }), /isn’t open/], [page({ mergeable: "conflicting" }), /conflicts with main/],
    [check("failing"), /failing/], [check("running"), /still running/], [page({ checksUnknown: true }), /couldn’t be read/],
    [page({ review: "changesRequested" }), /Changes were requested/], [page({ review: "required" }), /approving review/],
    [page({ mergeable: "unknown" }), /still working out/],
  ] as const) {
    const answer = queueReadiness(refused);
    assert.equal(answer.ready, false);
    assert.match(answer.reason!, words);
  }
});
