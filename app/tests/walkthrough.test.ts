import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanPreferences, parseReviewActivity, REVIEW_PREFERENCES_LIMIT } from "../src/model/aiReview.ts";
import type { ChatItem } from "../src/model/thread.ts";
import type { LaneTurns } from "../src/model/turns.ts";
import {
  coveredWords, excerpt, fileTurns, MOVED_AT_START, NO_STEPS, parseSteps, rangeWords, readChange, starting, stepsByLine, unexplained, unexplainedWords,
  WALKTHROUGH_REQUEST, walkthroughActivity, walkthroughKey, walkthroughMarkdown, type ChangeReader,
} from "../src/model/walkthrough.ts";
import { createStore, type Ports } from "../src/store.ts";

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";

// src/a.ts: new lines 2, 3 and 12 added, old lines 2 and 11 removed, in two hunks (shown: new 1–4 and 11–13).
const A = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n+two and a half\n three\n@@ -10,3 +11,3 @@\n ten\n-eleven\n+ELEVEN\n twelve\n";
const B = "@@ -0,0 +1,2 @@\n+first\n+second\n";
const texts: Record<string, { diff?: string; reason?: string }> = { "src/a.ts": { diff: A }, "src/b.ts": { diff: B }, "logo.png": { reason: "binary" } };
const reader = (files: Record<string, { diff?: string; reason?: string }> = texts, truncated = false): ChangeReader => ({
  list: async () => ({ truncated, files: Object.keys(files).map((path) => ({ path, change: "modified", from: null, added: null, removed: null })) }),
  file: async (path) => files[path]!,
});
const step = (title: string, body: string, file = "src/a.ts") => ({ file, title, body });

test("the words asked for fit where a review's preferences go, whole", () => {
  assert.ok([...WALKTHROUGH_REQUEST].length <= REVIEW_PREFERENCES_LIMIT);
  assert.equal(cleanPreferences(WALKTHROUGH_REQUEST), WALKTHROUGH_REQUEST);
});

test("steps come in their order, one step over several files, each with its exact changed lines", async () => {
  const change = await readChange(reader());
  const { steps, dropped } = parseSteps([
    step("2. Add the second file", "+1-2 It holds the words the first one uses.", "src/b.ts"),
    step("1. Shout", "+1-3 -2\nThe request asks for capitals."),
    step("1. Shout", "`+12`, -11 The same for the rest."),
  ], change);
  assert.equal(dropped, 0);
  assert.deepEqual(steps, [
    { number: 1, title: "Shout", why: "The request asks for capitals.\n\nThe same for the rest.", files: [{ path: "src/a.ts", old: [2, 11], new: [2, 3, 12] }] },
    { number: 2, title: "Add the second file", why: "It holds the words the first one uses.", files: [{ path: "src/b.ts", old: [], new: [1, 2] }] },
  ]);
  const by = stepsByLine(steps, "src/a.ts");
  assert.deepEqual([...by.entries()], [["old:2", [1]], ["old:11", [1]], ["new:2", [1]], ["new:3", [1]], ["new:12", [1]]]);
});

test("a step that points outside the change is dropped whole, and its lines are unexplained", async () => {
  const change = await readChange(reader());
  for (const [why, finding] of [
    ["a line past the file's diff", step("1. X", "+2-3 +400 why")],
    ["lines between two hunks", step("1. X", "+2-12 why")],
    ["the wrong side", step("1. X", "-13 +2 why")],
    ["only lines that didn't change", step("1. X", "+1 why")],
    ["a file outside the change", step("1. X", "+2 why", "src/c.ts")],
    ["a file without lines", step("1. X", "+1 why", "logo.png")],
    ["a range backwards", step("1. X", "+3-2 why")],
    ["line zero", step("1. X", "+0-2 why")],
    ["a huge range", step("1. X", "+1-9999999 why")],
    ["no range", step("1. X", "Because it was asked for.")],
    ["no reason", step("1. X", "+2-3")],
    ["a range glued to words", step("1. X", "+2-3because")],
    ["no number", step("Shout", "+2-3 why")],
  ] as const) {
    const { steps, dropped } = parseSteps([finding], change);
    assert.deepEqual(steps, [], why);
    assert.equal(dropped, 1, why);
    assert.equal(unexplained(change, steps).lines, 7, why);
  }
  // One bad part takes the step's good part with it; the others stay, numbered again from 1.
  const { steps, dropped } = parseSteps([step("1. Shout", "+2-3 why"), step("1. Shout", "+90 why", "src/b.ts"), step("5. Second", "+1 why", "src/b.ts")], change);
  assert.deepEqual(steps.map(({ number, title }) => [number, title]), [[1, "Second"]]);
  assert.equal(dropped, 1);
});

test("the answer is bounded", async () => {
  const change = await readChange(reader());
  const many = Array.from({ length: 50 }, (_, at) => step(`${at + 1}. Step`, "+2 why"));
  const { steps, dropped } = parseSteps(many, change);
  assert.equal(steps.length, 30);
  assert.equal(dropped, 20);
  assert.deepEqual(parseSteps([step("1. X", `${"+2 ".repeat(100)}why`)], change).steps, [], "too many ranges");
  const long = parseSteps([step("1. " + "t".repeat(400), "+2 " + "w".repeat(9_000))], change).steps[0]!;
  assert.equal(long.title.length, 120);
  assert.equal(long.why.length, 4_000);
});

test("lines nobody explained are counted and listed, with the files that have none to show", async () => {
  const change = await readChange(reader());
  const { steps } = parseSteps([step("1. Shout", "+2 -2 why")], change);
  const left = unexplained(change, steps);
  assert.deepEqual(left.files, [{ path: "src/a.ts", old: [11], new: [3, 12] }, { path: "src/b.ts", old: [], new: [1, 2] }]);
  assert.deepEqual([left.lines, left.of, left.noLines.map((part) => [part.path, part.reason])], [5, 7, [["logo.png", "binary"]]]);
  assert.equal(unexplainedWords(left), "5 of 7 changed lines, and 1 file without lines to show");
  const whole = unexplained(change, parseSteps([step("1. A", "+2-3 +12 -2 -11 why"), step("2. B", "+1-2 why", "src/b.ts")], change).steps);
  assert.equal(whole.lines, 0);
  assert.equal(unexplainedWords(whole), "1 file without lines to show");
  assert.equal(unexplainedWords({ ...whole, noLines: [] }), null);
  assert.equal(coveredWords(left.files[0]!), "lines 3, 12, removed 11");
  assert.equal(rangeWords([1, 2, 3, 7, 9, 10]), "1–3, 7, 9–10");
});

test("a step's excerpt holds its lines and a little around them", async () => {
  const change = await readChange(reader());
  const cut = excerpt(change.files[0]!.hunks, { path: "src/a.ts", old: [], new: [12] }, 1);
  assert.deepEqual(cut.map((hunk) => [hunk.header, hunk.lines.map((line) => line.text)]), [["@@ -11,2 +12,2 @@", ["eleven", "ELEVEN", "twelve"]]]);
  assert.equal(excerpt(change.files[0]!.hunks, { path: "src/a.ts", old: [2], new: [12] }).length, 2);
});

test("a version is the same only for the same files with the same lines", async () => {
  const before = await readChange(reader());
  assert.equal((await readChange(reader())).version, before.version);
  assert.notEqual((await readChange(reader({ ...texts, "src/b.ts": { diff: B.replace("second", "SECOND") } }))).version, before.version);
  assert.notEqual((await readChange(reader({ "src/a.ts": { diff: A }, "src/b.ts": { diff: B } }))).version, before.version);
  assert.notEqual((await readChange(reader({ ...texts, "logo.png": { reason: "tooLarge" } }))).version, before.version);
  assert.notEqual((await readChange(reader(texts, true))).version, before.version);
  await assert.rejects(readChange({ ...reader(), file: async () => { throw new Error("gone"); } }));
});

test("the Markdown holds every step and what nobody explained", async () => {
  const change = await readChange(reader());
  const { steps } = parseSteps([step("1. Shout", "+2-3 -2 The request asks for capitals.")], change);
  assert.equal(walkthroughMarkdown(change, steps), [
    "## Walkthrough", "### 1. Shout", "The request asks for capitals.", "- `src/a.ts`: lines 2–3, removed 2", "### Not explained",
    "4 of 7 changed lines, and 1 file without lines to show.", "- `src/a.ts`: line 12, removed 11\n- `src/b.ts`: lines 1–2\n- `logo.png`\n",
  ].join("\n\n"));
});

test("which turn and message changed a file is said only when the lane's record has it", () => {
  const you = (id: string, text: string, from?: "coordinator"): ChatItem => ({ kind: "you", id, text, ...(from ? { from } : {}) });
  const divider = (number: number): ChatItem => ({ kind: "turn", id: `t${number}`, thread: T, number });
  const turn = (number: number, paths: string[], state: "current" | "abandoned" = "current") => ({
    number, base: number - 1, at: number, state, expires: null, files: paths.map((path) => ({ path, change: "modified" as const, added: 1, removed: 0 })),
    filesChanged: paths.length, added: 1, removed: 0, truncated: false,
  });
  const lane: LaneTurns = { turns: [turn(1, ["a"]), turn(2, ["a", "b"]), turn(3, ["a"], "abandoned"), turn(4, ["c"])], current: 4, reason: null };
  const items = [you("1", "Tidy\n the  parser"), divider(1), you("2", "Now the tests", "coordinator"), you("3", "And lint"), divider(2), divider(4)];
  assert.deepEqual(fileTurns({ items }, lane, "a"), [
    { turn: 2, message: "Now the tests", planner: true, more: 1 }, { turn: 1, message: "Tidy the parser", planner: false, more: 0 },
  ]);
  assert.deepEqual(fileTurns({ items }, lane, "c"), [{ turn: 4, message: null, planner: false, more: 0 }], "no message of its own: none is guessed");
  // The conversation's start is no longer kept: the turn is known, its message isn't.
  assert.deepEqual(fileTurns({ items: [] }, lane, "b"), [{ turn: 2, message: null, planner: false, more: 0 }]);
  assert.deepEqual(fileTurns({ items }, lane, "never"), []);
  assert.deepEqual(fileTurns({ items }, undefined, "a"), []);
  // Its start was trimmed, or the turn before it has no divider: the message found may be another one's.
  assert.equal(fileTurns({ items, earlier: 4 }, lane, "a")[1]?.message, null);
  assert.equal(fileTurns({ items: items.filter((item) => item.id !== "t1") }, lane, "b")[0]?.message, null);
});

test("an answer without a single step is no walkthrough; steps that all point outside are said to be left out", async () => {
  const change = await readChange(reader());
  const run = { ...starting(T), change, review: R, status: "writing" as const };
  const end = (findings: unknown[], extra: Record<string, unknown> = {}) => parseReviewActivity({ thread: T, review: R, kind: "end", succeeded: true, findings, ...extra })!;
  const finding = (title: string, body: string) => ({ file: "src/a.ts", severity: "nit", title, body });
  assert.equal(walkthroughActivity(run, end([finding("Unchecked index", "It can be -1.")])).problem, NO_STEPS);
  assert.equal(walkthroughActivity(run, end([])).problem, NO_STEPS);
  const outside = walkthroughActivity(run, end([finding("1. X", "+900 why")], { dropped: 2 }));
  assert.equal(outside.status, "idle");
  assert.deepEqual([outside.written!.steps.length, outside.written!.dropped], [0, 3]);
  // Another run's activity, and activity before the change was read, change nothing.
  assert.equal(walkthroughActivity({ ...run, review: T }, end([])).status, "writing");
  assert.equal(walkthroughActivity(starting(T), end([])).status, "starting");
  assert.equal(walkthroughActivity(run, end([], { succeeded: false, reason: "usageLimited" })).problem, "Claude Code’s usage limit was reached. Write it again later.");
});

test("a turn, a lane's change and the whole request each keep their own", () => {
  assert.equal(walkthroughKey({ thread: T, scope: "agent", turn: 3 }), `agent:${T}`);
  assert.notEqual(walkthroughKey({ thread: T, scope: "turn", turn: 1 }), walkthroughKey({ thread: T, scope: "turn", turn: 2 }));
  // The whole request's stays whichever of its lanes is followed.
  assert.equal(walkthroughKey({ thread: T, scope: "whole", turn: null, threads: [T, R] }), walkthroughKey({ thread: R, scope: "whole", turn: null, threads: [R, T] }));
});

// The store

const project = { id: "p1", name: "acme", root: "/work/acme" };
async function started(review?: () => Promise<unknown>) {
  const calls: unknown[][] = [];
  let id = 0;
  const ports: Ports = {
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null, features: { aiReview: "available" } }),
    listProjects: async () => [project], workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); }, start: async (thread) => ({ thread, copy: "/c" }), answer: async () => ({}),
    approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}), restoreRequests: async () => ({ lanes: {}, saved: { requests: [] } }),
    aiReview: {
      review: async (thread, request) => { calls.push(["review", thread, request]); return review ? review() : { thread, review: R, scope: request.scope, files: 3, model: "claude-sonnet-5-5" }; },
      reviewStop: async (thread, run) => { calls.push(["stop", thread, run]); return {}; },
    },
    newID: () => `00000000-0000-4000-8000-00000000000${++id}`, now: () => 1000,
  };
  const store = createStore(ports);
  await store.load();
  store.useLocally();
  const thread = await store.startThread(project, "Tidy the parser", "auto");
  store.notification("thread.task", { thread, task: "k", title: "Tidy the parser", state: "readyForReview", status: "needsReview", files: 1 });
  const target = { thread, scope: "agent" as const, turn: null };
  const run = () => store.get().walkthroughs[walkthroughKey(target)];
  const end = (extra: Record<string, unknown> = {}) => store.notification("thread.reviewActivity", { thread, review: R, kind: "end", succeeded: true, model: "claude-sonnet-5-5",
    findings: [{ file: "src/a.ts", severity: "nit", title: "1. Shout", body: "+2-3 -2 The request asks for capitals." }], ...extra });
  return { store, thread, calls, target, run, end };
}

test("the person's lane writes it with the review run's own call, and it takes the lane's one place", async () => {
  const { store, thread, calls, target, run, end } = await started();
  assert.equal(calls.length, 0, "never by itself");
  assert.equal(await store.walkthroughs.start(target, reader()), true);
  assert.deepEqual(calls, [["review", thread, { scope: "agent", turn: null, threads: null, preferences: WALKTHROUGH_REQUEST }]]);
  assert.equal(run()?.status, "writing");
  // One read-only run per lane: neither another walkthrough nor a review starts.
  assert.equal(await store.walkthroughs.start({ ...target, scope: "base" }, reader()), false);
  assert.equal(await store.aiReviews.start(thread, { scope: "agent" }), false);
  assert.equal(store.get().aiReviews[thread], undefined);
  store.notification("thread.reviewActivity", { thread, review: R, kind: "progress", reads: 3 });
  assert.equal(run()?.reads, 3);
  end({ usage: { inputTokens: 10, costUSD: 0.12 } });
  assert.deepEqual([run()?.status, run()?.now, run()?.written?.steps.length], ["idle", "same", 1]);
  const costs = () => Object.values(store.get().requests)[0]!.lanes[0]!.reviewCosts;
  assert.deepEqual(costs(), [{ at: 1000, costUSD: 0.12, what: "walkthrough" }]);
  end({ usage: { costUSD: 0.12 } });
  assert.equal(costs()?.length, 1);
  // A review on its way holds the place too.
  await store.aiReviews.start(thread, { scope: "agent" });
  assert.equal(await store.walkthroughs.start(target, reader()), false);
});

test("when the change moves on it's for an earlier version, until it's written again or the change is back", async () => {
  const { store, target, run, end } = await started();
  await store.walkthroughs.check(target, reader());
  assert.equal(run(), undefined);
  await store.walkthroughs.start(target, reader());
  end();
  await store.walkthroughs.check(target, reader());
  assert.equal(run()?.now, "same");
  const moved = { ...texts, "src/b.ts": { diff: B.replace("second", "2nd") } };
  await store.walkthroughs.check(target, reader(moved));
  assert.equal(run()?.now, "moved");
  assert.deepEqual(run()?.written?.change.files[1]?.hunks[0]?.lines[1]?.text, "second", "it still shows the lines it was written for");
  await store.walkthroughs.check(target, { ...reader(), list: async () => { throw new Error("down"); } });
  assert.equal(run()?.now, "unknown", "a change that can't be read is never called current");
  await store.walkthroughs.check(target, reader());
  assert.equal(run()?.now, "same");
  // An older, slower read doesn't overrule a newer one.
  let release = () => {};
  const slow = store.walkthroughs.check(target, { ...reader(), list: async () => { await new Promise<void>((resolve) => { release = resolve; }); return reader().list(); } });
  await store.walkthroughs.check(target, reader(moved));
  release();
  await slow;
  assert.equal(run()?.now, "moved");
  // Written again: the old one stays until the new one is there.
  await store.walkthroughs.start(target, reader(moved));
  assert.equal(run()?.written?.steps.length, 1);
  end({ succeeded: false, reason: "stopped" });
  assert.deepEqual([run()?.status, run()?.now, run()?.written?.steps.length], ["stopped", "moved", 1]);
  await store.walkthroughs.start(target, reader(moved));
  end();
  assert.deepEqual([run()?.status, run()?.now], ["idle", "same"]);
});

test("a change that moves while the engine takes its copy is never explained by the answer", async () => {
  const { store, thread, calls, target, run, end } = await started();
  let reads = 0;
  const moving: ChangeReader = { ...reader(), file: async (path) => path === "src/b.ts" && reads++ ? { diff: B.replace("first", "1st") } : texts[path]! };
  await store.walkthroughs.start(target, moving);
  assert.deepEqual(calls.at(-1), ["stop", thread, R]);
  // Even an answer that was already on its way is left out.
  end();
  assert.deepEqual([run()?.status, run()?.problem, run()?.written], ["failed", MOVED_AT_START, null]);
});

test("a walkthrough that can't start or finish says why, and goes with its lane", async () => {
  const refused = await started(async () => { throw { reason: "aiReviewUnavailable", message: "x" }; });
  await refused.store.walkthroughs.start(refused.target, reader());
  assert.equal(refused.run()?.problem, "Walkthroughs work with Claude Code agents.");
  const { store, thread, calls, target, run } = await started();
  await store.walkthroughs.start(target, reader({}));
  assert.equal(run()?.problem, "There are no changes to explain.");
  assert.equal(calls.length, 0);
  await store.walkthroughs.start(target, reader());
  await store.walkthroughs.stop(thread);
  assert.deepEqual(calls.at(-1), ["stop", thread, R]);
  store.walkthroughs.clear(target);
  assert.ok(run(), "one on its way isn't cleared");
  store.walkthroughs.engineStopped();
  assert.equal(run()?.status, "failed");
  assert.deepEqual(store.walkthroughs.without([thread]), {});
  store.walkthroughs.clear(target);
  assert.equal(run(), undefined);
});

