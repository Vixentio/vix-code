import assert from "node:assert/strict";
import { test } from "node:test";

import { buildOn, carriedWords, landing, moveOffer, orderNote, parsePullStack, type Beside, type PullStack } from "../src/model/pullStack.ts";
import { startSource } from "../src/model/startPoint.ts";
import { createStore, type Ports } from "../src/store.ts";
import { page } from "./pullFixtures.ts";

const beside = (number: number, change: Partial<Beside> = {}): Beside => ({
  number, url: `https://github.com/acme/web/pull/${number}`, title: `Change ${number}`, state: "open", base: "main", head: "vixentio/a", ...change,
});
const stack = (change: Partial<PullStack> = {}): PullStack => ({
  number: 13, state: "open", base: "vixentio/a", head: "vixentio/b", headSha: "a".repeat(40), defaultBranch: "main", fork: false, mine: true,
  baseGone: false, below: beside(12), above: [], more: 0, started: null, carries: null, ...change,
});

test("Rust’s answer is checked field by field at the edge", () => {
  const good = stack({ above: [beside(14, { base: "vixentio/b", head: "vixentio/c" })] });
  assert.deepEqual(parsePullStack(good), good);
  for (const bad of [null, "x", {}, { ...good, number: "13" }, { ...good, state: "gone" }, { ...good, above: {} }]) assert.equal(parsePullStack(bad), null);
  const odd = parsePullStack({
    ...good, base: "a b", defaultBranch: 7, headSha: "HEAD", more: -1, mine: "yes", fork: undefined, carries: 1,
    below: beside(12, { url: "https://evil.example/pull/12" }), above: [beside(14, { url: "javascript:alert(1)" }), 3, beside(15)],
  })!;
  assert.deepEqual([odd.base, odd.defaultBranch, odd.headSha, odd.more, odd.mine, odd.carries, odd.below], [null, null, null, 0, false, null, null]);
  // Without a word on it, nothing is offered: it reads as a fork.
  assert.equal(odd.fork, true);
  assert.deepEqual(odd.above.map((pull) => pull.number), [15]);
});

test("the order’s sentence says which one comes first", () => {
  assert.equal(orderNote(stack()), "Merge #12 first. This pull request shows only its own change on top of it.");
  assert.equal(orderNote(stack({ below: null })), null);
  assert.equal(orderNote(stack({ below: null, above: [beside(14)] })), "Merge this one first.");
  assert.equal(orderNote(stack({ below: null, above: [beside(14), beside(15)] })), "Merge this one first. They don’t depend on each other.");
  assert.equal(orderNote(stack({ below: null, state: "merged", above: [beside(14, { base: "vixentio/b" })] })),
    "This one is merged. #14 still goes into vixentio/b: open it to move it on.");
  assert.equal(orderNote(stack({ below: null, state: "merged", above: [beside(14), beside(15)] })),
    "This one is merged. 2 pull requests still go into vixentio/b: open each to move it on.");
  assert.equal(orderNote(stack({ below: null, state: "closed", above: [beside(14)] })), "This one was closed without merging, and #14 still carries its changes.");
});

test("a cycle, an ended lower one and a deleted branch each have a plain answer", () => {
  assert.equal(orderNote(stack({ above: [beside(12)] })),
    "This one and #12 each go into the other’s branch, so neither comes first. Change where one of them goes on GitHub.");
  assert.equal(orderNote(stack({ below: beside(12, { state: "merged" }) })),
    "#12 was merged into main. This pull request still goes into vixentio/a, so its change won’t reach main from here.");
  assert.equal(orderNote(stack({ below: beside(12, { state: "closed" }) })),
    "#12 was closed without merging, and its changes are still in this branch. Reopen it on GitHub, or move this one to main with both changes.");
  assert.equal(orderNote(stack({ below: null, baseGone: true })), "vixentio/a, the branch this goes into, was deleted on GitHub. Choose another base there.");
  // An ended pull request has nothing left to do about its order.
  assert.equal(orderNote(stack({ state: "merged", below: beside(12, { state: "merged" }) })), null);
  assert.equal(orderNote(stack({ state: "closed", below: null, baseGone: true })),
    "vixentio/a, the branch this went into, was deleted on GitHub. To go on with this one, restore that branch there and reopen it.");
  assert.equal(orderNote(stack({ state: "merged", below: null, baseGone: true })), null);
});

test("a move is offered only once the lower one ended, to the branch that one went into", () => {
  assert.equal(moveOffer(stack()), null);
  assert.equal(moveOffer(stack({ below: null })), null);
  assert.deepEqual(moveOffer(stack({ below: beside(12, { state: "merged" }) })), { from: "vixentio/a", to: "main", lower: 12 });
  assert.deepEqual(moveOffer(stack({ below: beside(12, { state: "closed" }) })), { from: "vixentio/a", to: "main", lower: 12 });
  assert.deepEqual(moveOffer(stack({ below: beside(12, { state: "merged", base: "vixentio/z" }) })), { from: "vixentio/a", to: "vixentio/z", lower: 12 });
  for (const no of [
    stack({ state: "merged", below: beside(12, { state: "merged" }) }), stack({ below: beside(12, { state: "merged", base: null }) }),
    stack({ below: beside(12, { state: "merged", base: "vixentio/a" }) }), stack({ below: beside(12, { state: "merged", base: "vixentio/b" }) }),
    stack({ headSha: null, below: beside(12, { state: "merged" }) }),
  ]) assert.equal(moveOffer(no), null);
});

test("after a squash the upper one says its lower commits still show, and never speaks of a rebase it won’t do", () => {
  const moved = stack({ base: "main", below: null, started: beside(12, { state: "merged" }), carries: true });
  assert.equal(carriedWords(moved), "#12 went into main as a new commit, so GitHub still lists its changes here too. Merging the newest main into this branch leaves only this one’s. Vix Code never rewrites a branch.");
  for (const no of [{ carries: false }, { carries: null }, { started: null }, { state: "merged" as const }]) assert.equal(carriedWords({ ...moved, ...no }), null);
});

test("the next request can build on an open pull request of the person’s own, and otherwise says why not", () => {
  assert.deepEqual(buildOn(stack()), { can: true });
  assert.deepEqual(buildOn(stack({ state: "draft" })), { can: true });
  assert.deepEqual(buildOn(stack({ fork: true })), { can: false, why: "The next request can’t build on this one: its branch is in a fork, and a pull request here can’t go into it." });
  assert.deepEqual(buildOn(stack({ mine: false })),
    { can: false, why: "The next request can’t build on this one here: someone else opened it, and Vix Code stacks only on pull requests you opened." });
  assert.equal(buildOn(stack({ state: "merged" })), null);
  assert.equal(buildOn(stack({ state: "closed" })), null);
  assert.equal(buildOn(stack({ head: null })), null);
});

test("merging into a branch that isn’t the default is said first", () => {
  assert.equal(landing(page({ defaultBranch: "main" })), null);
  assert.equal(landing(page({ base: "vixentio/a", defaultBranch: "main" })), "This goes into vixentio/a, not main. Its change reaches main only when that branch is merged into main after it.");
  assert.equal(landing(page({ defaultBranch: null })), "Vix Code couldn’t read which branch is the repository’s main one. This goes into main.");
  assert.equal(landing(page({ base: null, defaultBranch: "main" })), null);
});

test("starting on a pull request opens New request on its commit, names where the next one goes, and starts nothing", async () => {
  const calls: string[] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: false }), engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [],
    start: async () => { calls.push("start"); return {}; }, newID: () => "n1", now: () => 1000,
  } as unknown as Ports);
  store.startFromPull("p1", { number: 12, oid: "a".repeat(40) }, "vixentio/a");
  const { view, requestPrefill } = store.get();
  assert.equal(view.kind, "new");
  assert.deepEqual(startSource(requestPrefill), { project: "p1", point: { kind: "pull", number: 12, oid: "a".repeat(40) }, into: "vixentio/a" });
  assert.equal(requestPrefill?.text, "");
  assert.deepEqual(calls, []);
});
