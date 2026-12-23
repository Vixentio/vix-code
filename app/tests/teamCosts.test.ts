import assert from "node:assert/strict";
import { test } from "node:test";

import { costNotes, costTrend, parseTeamCosts, perMergeWords, vixAndDollars } from "../src/model/teamCosts.ts";
import { createTeamReads, NOT_READ, READ_FRESH } from "../src/teamReads.ts";

const WORK = "70000000-0000-4000-a000-000000000001";
const answer = (totals: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({ costs: { days: 30, milliPerUSD: 50_000,
  totals: { vixMilli: 84_000, merged: 2, ...totals }, previous: { vixMilli: 200_000, merged: 4 }, merges: [], ...more } });

test("a merged pull request's cost is the period's Vix over its merges, in Vix and dollars, rounded up as the web shows it", () => {
  assert.deepEqual(perMergeWords(parseTeamCosts(answer())!), { figure: "42 Vix ($0.84)", of: "across 2 merged pull requests" });
  assert.deepEqual(perMergeWords(parseTeamCosts(answer({ merged: 1, vixMilli: 82_630 }))!), { figure: "82.7 Vix ($1.66)", of: "across 1 merged pull request" });
  assert.equal(vixAndDollars(1, 50_000), "0.1 Vix ($0.01)");
  assert.equal(vixAndDollars(60_000_000, 50_000), "60000 Vix ($1,200.00)");
  assert.equal(costTrend(parseTeamCosts(answer())!), "Down 16% on the 30 days before");
  assert.equal(costTrend(parseTeamCosts(answer({}, { previous: { vixMilli: 5, merged: 0 } }))!), null);
});

test("what the server doesn't say reads Not reported, never a guess or zero", () => {
  const read = parseTeamCosts(answer({}, { milliPerUSD: undefined, merges: [
    { work: WORK.toUpperCase(), workTitle: " Fix  the footer ", number: 12, at: "2026-12-20T10:00:00Z", onVix: true, agent: "claude-code", vixMilli: 42_000, runs: 2 },
    { work: null, workTitle: "Hidden", number: 13, onVix: false, agent: "codex", vixMilli: 0, runs: 1 },
    { onVix: true, agent: "<b>", vixMilli: -1 }, "x"] }))!;
  assert.equal(vixAndDollars(read.vixMilli, read.milliPerUSD), "84 Vix");
  assert.deepEqual(read.merges.map((each) => [each.work, each.title, each.agent, vixAndDollars(each.vixMilli, 50_000)]), [
    [WORK, "Fix the footer", "claude-code", "42 Vix ($0.84)"], [null, null, "codex", "Not reported"], [null, null, null, "Not reported"]]);
  assert.deepEqual(perMergeWords(parseTeamCosts(answer({ merged: 0, vixMilli: 0, mergedNoVix: 3 }))!), { figure: "Not reported", of: "3 merged pull requests, none from a cloud run" });
  assert.deepEqual(perMergeWords(parseTeamCosts(answer({ merged: 0 }))!), { figure: "None merged yet", of: "84 Vix ($1.68) spent on runs" });
  for (const bad of [null, {}, { costs: {} }, answer({ merged: undefined }), answer({ vixMilli: "1" }), answer({}, { days: 31 })]) assert.equal(parseTeamCosts(bad), null);
});

test("the notes say what the figure leaves out", () => {
  assert.deepEqual(costNotes(parseTeamCosts(answer())!), []);
  const notes = costNotes(parseTeamCosts(answer({ mergedNoVix: 1, ownKeyRuns: 2, reverted: 1, otherVixMilli: 3_000 }))!);
  assert.equal(notes.length, 4);
  assert.match(notes[0]!, /^1 merge from members’ computers or runners isn’t counted/);
  assert.match(notes[3]!, /^3 Vix/);
});

function reads(reply: (body: Record<string, unknown>) => Promise<unknown>) {
  let now = 0;
  const sent: Record<string, unknown>[] = [];
  const store = createTeamReads<number[]>({ sharing: (_, body) => { sent.push(body); return reply(body); }, now: () => now }, "x", (value) => (Array.isArray(value) ? value : null));
  store.account("ada");
  return { store, sent, wait: (ms: number) => { now += ms; } };
}

test("a read is kept a few minutes, read again when asked, and a failed one keeps what was read", async () => {
  let answer: () => Promise<unknown> = async () => [1];
  const { store, sent, wait } = reads(() => answer());
  await store.load("a", {});
  await store.load("a", {});
  assert.equal(sent.length, 1);
  answer = async () => { throw { reason: "offline" }; };
  await store.load("a", {}, { force: true });
  assert.deepEqual([store.get().a!.value, store.get().a!.failure], [[1], "You’re offline. Connect, then try again."]);
  answer = async () => "nonsense";
  wait(READ_FRESH);
  await store.load("a", {});
  assert.deepEqual(store.get().a!.value, [1]);
  assert.match(store.get().a!.failure!, /couldn’t be read/);
  answer = async () => [2];
  await store.load("a", {}, { merge: (before, next) => [...before, ...next] });
  assert.deepEqual(store.get().a!.value, [1, 2]);
  answer = async () => { throw { reason: "unknown_action" }; };
  await store.load("b", {});
  await store.load("b", {}, { force: true });
  assert.equal(store.get().b!.unavailable, true);
  assert.equal(sent.length, 5);
});

test("another account starts empty, and an answer meant for the one before is dropped", async () => {
  let release = (_: unknown) => {};
  const { store } = reads(() => new Promise((resolve) => { release = resolve; }));
  const reading = store.load("a", {});
  store.account("jun");
  release([1]);
  await reading;
  assert.deepEqual(store.get(), {});
  store.account(null);
  await store.load("a", {});
  assert.equal(store.get().a ?? NOT_READ, NOT_READ);
});
