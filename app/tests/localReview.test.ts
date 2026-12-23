import assert from "node:assert/strict";
import { test } from "node:test";

import { heldForFiles } from "../src/model/cloudFiles.ts";
import { localReview, localReviewWords, mayWaive, reviewHolds, type LocalReview } from "../src/model/localReview.ts";
import { watchLocalReview, type LocalReviewState } from "../src/localReviewWatch.ts";
import { reviewsHere } from "../src/model/engineFeatures.ts";

const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const change = "a".repeat(64);
const raw = (state: string, extra: object = {}) => ({ thread: id(1), state, run: id(2), version: id(3), number: 2, change, pictures: 2, checksCurrent: true, ownsTeam: true, ...extra });
const read = (state: string, extra: object = {}) => localReview(raw(state, extra))!;
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("only an answer that says nothing waits opens Publish", () => {
  for (const state of ["none", "notRequired", "waived", "approved"]) assert.equal(reviewHolds(read(state)), false, state);
  for (const state of ["notShared", "waiting", "cannotSee", "changes", "checks", "unfinished"]) assert.equal(reviewHolds(read(state)), true, state);
  for (const answer of [null, {}, "approved", raw("published"), raw("")]) assert.equal(localReview(answer), null, "an unknown word is no answer");
});

test("Publish without review is the owner's, for a result nobody asked changes to", () => {
  for (const state of ["notShared", "waiting", "cannotSee", "checks"]) assert.equal(mayWaive(read(state)), true, state);
  for (const state of ["changes", "unfinished", "approved", "waived", "none"]) assert.equal(mayWaive(read(state)), false, state);
  assert.equal(mayWaive(read("waiting", { ownsTeam: false })), false);
  assert.equal(mayWaive(read("waiting", { run: null })), false);
  assert.equal(mayWaive(read("waiting", { change: "x" })), false);
});

test("each state says what waits and what sharing sends", () => {
  const words = (review: LocalReview, who: string | null = null) => localReviewWords(review, "Acme", who);
  assert.equal(words(read("waiting"), "Waiting for review by Jun").title, "Waiting for review by Jun");
  assert.match(words(read("waiting")).detail, /^Version 2 is shared with Acme/);
  assert.match(words(read("notShared")).detail, /its 2 pictures and what its checks said, not its code/);
  assert.match(words(read("notShared", { checksCurrent: false })).detail, /haven’t run on this version/);
  assert.match(words(read("notShared", { pictures: 0 })).detail, /there isn’t one yet/);
  for (const state of ["changes", "unfinished"]) assert.match(words(read(state)).detail, /Continue the request/, state);
});

function watcher(answers: { read: () => unknown; share?: () => unknown; waive?: (review: LocalReview) => unknown }) {
  const timers: (() => void)[] = [];
  const states: LocalReviewState[] = [];
  const watch = watchLocalReview({
    read: async () => answers.read(), share: async () => answers.share?.(), waive: async (review) => answers.waive?.(review),
  }, (state) => { states.push(state); }, { schedule: (fn) => { timers.push(fn); return timers.length as unknown as ReturnType<typeof setTimeout>; }, cancel: () => undefined });
  return { watch, timers, last: () => states.at(-1)! };
}

test("an approval read after sharing opens Publish, and a new result waits again", async () => {
  let state = "notShared", shares = 0;
  const w = watcher({ read: () => raw(state), share: () => { shares++; state = "waiting"; } });
  await flush();
  await Promise.all([w.watch.share(), w.watch.share()]);
  await flush();
  assert.equal(shares, 1, "one press, one share");
  assert.equal(w.last().review?.state, "waiting");
  for (const next of ["approved", "notShared"]) {
    state = next;
    w.timers.at(-1)!();
    await flush();
    assert.equal(w.last().review?.state, next);
  }
  w.watch.dispose();
});

test("offline drops the last answer, so an old approval never stands", async () => {
  let offline = false;
  const w = watcher({ read: () => { if (offline) throw { reason: "reviewOffline", message: "Vix Code can’t reach Vixentio." }; return raw("approved"); } });
  await flush();
  assert.equal(w.last().review?.state, "approved");
  offline = true;
  w.timers.at(-1)!();
  await flush();
  assert.equal(w.last().review, null);
  assert.equal(w.last().error, "Vix Code can’t reach Vixentio.");
  w.watch.dispose();
});

test("a refused waiver says why, and a declined question says nothing", async () => {
  let refusal: object = { reason: "team_owner_only", message: "Only the team’s owner can do this." };
  const seen: LocalReview[] = [];
  const w = watcher({ read: () => raw("waiting"), waive: (review) => { seen.push(review); throw refusal; } });
  await flush();
  await w.watch.waive();
  await flush();
  assert.equal(w.last().problem, "Only the team’s owner can do this.");
  assert.deepEqual([seen[0]?.run, seen[0]?.version, seen[0]?.change], [id(2), id(3), change], "it names the result on screen");
  refusal = { reason: "declined", message: "Nothing was changed." };
  await w.watch.waive();
  await flush();
  assert.equal(w.last().problem, null);
  w.watch.dispose();
});

test("an engine that doesn't know the rule isn't asked", () => {
  assert.equal(reviewsHere({ features: { macReview: "available" } }), true);
  for (const word of ["engine", "platform"]) assert.equal(reviewsHere({ features: { macReview: word } }), false);
  assert.equal(reviewsHere({ features: {} }), false);
});

test("only the server's word for files holds a start", () => {
  assert.deepEqual(heldForFiles({ agents: [{ agent: id(1).toUpperCase(), reason: "cloud_files_unavailable" }, { agent: id(2), reason: "insufficient_credits" }], coordinator: "cloud_files_unavailable" }),
    { agents: [id(1)], coordinator: true });
  for (const answer of [null, {}, { agents: "x", coordinator: "paused" }]) assert.deepEqual(heldForFiles(answer), { agents: [], coordinator: false });
});
