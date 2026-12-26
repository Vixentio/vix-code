import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanPreferences, findingCounts, findingDraft, openFindings, parseReviewActivity, placeFindings, reviewActivity, reviewEngineStopped,
  reviewInFlight, reviewRefused, reviewShows, reviewStarted, reviewStarting, setFinding, severityCounts, usageWords, type AiFinding,
} from "../src/model/aiReview.ts";
import { anchorText, batchGuidance, commentLimit } from "../src/model/diffComment.ts";
import { createStore, type Ports } from "../src/store.ts";

const T = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const end = (extra: Record<string, unknown> = {}) => parseReviewActivity({ thread: T, review: R, kind: "end", ...extra })!;
const finding = (extra: Partial<AiFinding> = {}): AiFinding => ({
  id: "f", file: "src/a.ts", line: 4, severity: "should-fix", title: "Unchecked index", body: "It can be -1.", dismissed: false, drafted: false, ...extra,
});

test("a review starts, reads, and ends with its findings in the engine's order", () => {
  let run = reviewStarting("agent", 7);
  assert.equal(run.turn, null, "only a turn review keeps its turn");
  assert.equal(reviewInFlight(run), true);
  // Activity that arrives before `thread.review` answered belongs to the review waiting for its id.
  run = reviewActivity(run, parseReviewActivity({ thread: T, review: R, kind: "progress", reads: 2 })!);
  assert.equal(run.review, R);
  assert.equal(run.status, "reviewing");
  run = reviewStarted(run, { thread: T, review: R, scope: "agent", files: 3, model: "claude-sonnet-5-5" });
  assert.equal(run.files, 3);
  assert.equal(run.model, "claude-sonnet-5-5");
  // Progress never goes back.
  run = reviewActivity(run, parseReviewActivity({ thread: T, review: R, kind: "progress", reads: 1 })!);
  assert.equal(run.reads, 2);
  // Another review's activity changes nothing.
  assert.equal(reviewActivity(run, parseReviewActivity({ thread: T, review: OTHER, kind: "end", succeeded: true })!), run);
  run = reviewActivity(run, end({
    succeeded: true, summary: "  Adds paging. ", dropped: 2, model: "claude-sonnet-5-5", usage: { inputTokens: 1200, outputTokens: 340, costUSD: 0.0123 },
    findings: [
      { file: "src/a.ts", line: 4, severity: "blocker", title: "Off by one", body: "The last page is skipped." },
      { file: "src/a.ts", severity: "nit", title: "Name", body: "Say `page`." },
      { file: "src/b.ts", line: 0, severity: "nit", title: "Line zero", body: "" },
      { file: "src/b.ts", line: "3", severity: "nit", title: "A string line", body: "" },
      { file: "src/b.ts", line: 3, severity: "critical", title: "Unknown severity", body: "" },
      { file: "src/b.ts", line: 3, severity: "nit", title: "   ", body: "" },
      { file: "", line: 3, severity: "nit", title: "No file", body: "" },
    ],
  }));
  assert.equal(run.status, "done");
  assert.equal(run.summary, "Adds paging.");
  assert.equal(run.dropped, 2);
  assert.deepEqual(run.findings.map((found) => [found.title, found.line, found.severity]), [["Off by one", 4, "blocker"], ["Name", null, "nit"]]);
  assert.deepEqual(run.usage, { inputTokens: 1200, outputTokens: 340, costUSD: 0.0123 });
  assert.equal(reviewInFlight(run), false);
  // An end after the end changes nothing.
  assert.equal(reviewActivity(run, end({ succeeded: false, reason: "failed" })), run);
});

test("a review that didn't finish says why in plain words, and invents no findings", () => {
  const reviewing = reviewStarted(reviewStarting("base", null), { review: R });
  const stopped = reviewActivity(reviewing, end({ reason: "stopped" }));
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.problem, null);
  const empty = reviewActivity(reviewing, end({ reason: "noAnswer", findings: [{ file: "a", severity: "nit", title: "x", body: "" }] }));
  assert.equal(empty.status, "failed");
  assert.equal(empty.problem, "Claude Code finished without findings Vix Code could read.");
  assert.deepEqual(empty.findings, []);
  assert.equal(reviewActivity(reviewing, end({ reason: "usageLimited" })).problem, "Claude Code’s usage limit was reached. Review again later.");
  assert.equal(reviewActivity(reviewing, end({ reason: "somethingNew" })).problem, "The review couldn’t finish.");
  assert.equal(reviewRefused(reviewStarting("agent", null), "aiReviewUnavailable", "x").problem, "AI review works with Claude Code agents.");
  assert.equal(reviewRefused(reviewStarting("agent", null), "reviewPreferencesSecret", "x").problem?.startsWith("Your review preferences look like"), true);
  assert.equal(reviewRefused(reviewStarting("agent", null), "other", "The engine said this.").problem, "The engine said this.");
  assert.equal(reviewEngineStopped(reviewing).status, "failed");
  assert.equal(reviewEngineStopped(stopped), stopped);
  // An answer without the review's id is no start.
  assert.equal(reviewStarted(reviewStarting("agent", null), { files: 2 }).status, "starting");
  assert.equal(parseReviewActivity({ thread: T, review: R, kind: "other" }), null);
  assert.equal(parseReviewActivity({ thread: T, kind: "end" }), null);
});

test("findings belong to the diff they reviewed, go on their lines, and can be dismissed", () => {
  const done = reviewActivity(reviewStarted(reviewStarting("turn", 2), { review: R }), end({ succeeded: true, findings: [
    { file: "src/a.ts", line: 4, severity: "blocker", title: "Off by one", body: "b" },
    { file: "src/a.ts", line: 90, severity: "nit", title: "Far away", body: "b" },
    { file: "src/a.ts", severity: "should-fix", title: "No test", body: "b" },
    { file: "src/c.ts", line: 1, severity: "nit", title: "Elsewhere", body: "b" },
  ] }));
  assert.equal(reviewShows(done, "turn", 2), true);
  assert.equal(reviewShows(done, "turn", 3), false);
  assert.equal(reviewShows(done, "agent", null), false);
  assert.deepEqual(findingCounts(done), { "src/a.ts": 3, "src/c.ts": 1 });
  assert.deepEqual(severityCounts(openFindings(done)).map((count) => count.words), ["1 blocker", "1 should fix", "2 nits"]);
  const placed = placeFindings(openFindings(done), "src/a.ts", new Set([3, 4, 5]));
  assert.deepEqual([...placed.byLine.keys()], [4]);
  // A line the diff doesn't show now, and a finding about the whole file, go over the diff.
  assert.deepEqual(placed.file.map((found) => found.title), ["Far away", "No test"]);
  const dismissed = setFinding(done, openFindings(done)[0]!.id, { dismissed: true });
  assert.deepEqual(findingCounts(dismissed), { "src/a.ts": 2, "src/c.ts": 1 });
  assert.equal(setFinding(done, "unknown", { dismissed: true }), done);
  assert.deepEqual(openFindings(reviewStarting("agent", null)), []);
});

test("a finding goes to the agent as a comment on its line, or about the whole file, in one message", () => {
  const onLine = findingDraft(finding(), "  const last = pages[i];");
  assert.deepEqual(onLine.anchor, { path: "src/a.ts", side: "new", line: 4, text: "  const last = pages[i];" });
  assert.equal(onLine.words, "From an AI review (should fix): Unchecked index\n\nIt can be -1.");
  assert.match(batchGuidance([onLine])!, /About `src\/a\.ts` line 4 \(new side\):\n```\n {2}const last = pages\[i\];\n```$/);
  const whole = findingDraft(finding({ line: null, severity: "nit" }), null);
  assert.equal(whole.anchor.whole, true);
  assert.equal(anchorText(whole.anchor), "About `src/a.ts` (the whole file).");
  // A line the diff doesn't show goes about the file, naming the line.
  const notShown = findingDraft(finding({ line: 90 }), null);
  assert.equal(notShown.anchor.whole, true);
  assert.match(notShown.words, /Unchecked index \(line 90\)/);
  // A long body is cut to fit one message, with "…", and the batch still takes it.
  const long = findingDraft(finding({ body: "x".repeat(5000) }), "line");
  assert.equal(long.words.length, commentLimit(long.anchor));
  assert.ok(long.words.endsWith("…"));
  assert.ok(batchGuidance([long]));
});

test("usage is what the agent reported, and preferences are kept short", () => {
  assert.equal(usageWords({ inputTokens: 1200, outputTokens: 340, costUSD: 0.0123 }), "1,540 tokens · $0.01");
  assert.equal(usageWords({ inputTokens: null, outputTokens: null, costUSD: 0.004 }), "$0.0040");
  assert.equal(usageWords({ inputTokens: 10, outputTokens: null, costUSD: null }), "10 tokens");
  assert.equal(usageWords(null), null);
  assert.equal(parseReviewActivity({ thread: T, review: R, kind: "end", usage: { costUSD: -1 } })!.usage, null);
  assert.equal(cleanPreferences("  focus on security \0"), "focus on security");
  assert.equal(cleanPreferences("x".repeat(600)).length, 500);
});

// The store

const project = { id: "p1", name: "acme", root: "/work/acme" };

function fakePorts(overrides: Partial<Ports> = {}) {
  const calls: unknown[] = [];
  const kept = new Map<string, string>();
  let id = 0;
  const ports: Ports = {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null, features: { aiReview: "available" } }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); },
    start: async (thread) => ({ thread, copy: "/c" }),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    restoreRequests: async () => ({ lanes: {}, saved: { requests: [] } }),
    aiReview: {
      review: async (thread, request) => { calls.push(["review", thread, request]); return { thread, review: R, scope: request.scope, files: 2, model: "claude-sonnet-5-5" }; },
      reviewStop: async (thread, review) => { calls.push(["stop", thread, review]); return {}; },
    },
    preferences: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) },
    newID: () => `00000000-0000-4000-8000-00000000000${++id}`,
    now: () => 1000,
    ...overrides,
  };
  return { ports, calls, kept };
}

async function started(overrides: Partial<Ports> = {}) {
  const fake = fakePorts(overrides);
  const store = createStore(fake.ports);
  await store.load();
  store.useLocally();
  const thread = await store.startThread(project, "Tidy the parser", "auto");
  store.notification("thread.task", { thread, task: "k", title: "Tidy the parser", state: "readyForReview", status: "needsReview", files: 1 });
  return { ...fake, store, thread };
}

test("the store asks the lane's agent, sends the project's preferences, folds the activity in and forgets the lane", async () => {
  const { store, thread, calls, kept } = await started();
  assert.equal(store.aiReviews.preferences("p1"), "");
  store.aiReviews.setPreferences("p1", "  focus on security, ignore style ");
  assert.equal(kept.get("vix.reviewPreferences.p1"), "focus on security, ignore style");
  assert.equal(await store.aiReviews.start(thread, { scope: "agent", project: "p1" }), true);
  assert.deepEqual(calls[0], ["review", thread, { scope: "agent", turn: null, threads: null, preferences: "focus on security, ignore style" }]);
  assert.equal(store.get().aiReviews[thread]?.status, "reviewing");
  // One at a time per lane.
  assert.equal(await store.aiReviews.start(thread, { scope: "base" }), false);
  store.notification("thread.reviewActivity", { thread, review: R, kind: "progress", reads: 3 });
  assert.equal(store.get().aiReviews[thread]?.reads, 3);
  await store.aiReviews.stop(thread);
  assert.deepEqual(calls[1], ["stop", thread, R]);
  store.notification("thread.reviewActivity", { thread, review: R, kind: "end", succeeded: true, summary: "Fine.", findings: [
    { file: "a.ts", line: 2, severity: "nit", title: "Name", body: "b" },
  ] });
  const run = store.get().aiReviews[thread]!;
  assert.equal(run.status, "done");
  store.aiReviews.drafted(thread, run.findings[0]!.id);
  assert.equal(store.get().aiReviews[thread]!.findings[0]!.drafted, true);
  store.aiReviews.dismiss(thread, run.findings[0]!.id);
  assert.deepEqual(openFindings(store.get().aiReviews[thread]), []);
  // The whole request sends its writers; a turn its turn.
  await store.aiReviews.start(thread, { scope: "whole", threads: [thread, OTHER] });
  assert.deepEqual(calls[2], ["review", thread, { scope: "whole", turn: null, threads: [thread, OTHER], preferences: null }]);
  store.notification("thread.reviewActivity", { thread, review: R, kind: "end", reason: "stopped" });
  await store.aiReviews.start(thread, { scope: "turn", turn: 2 });
  assert.deepEqual(calls[3], ["review", thread, { scope: "turn", turn: 2, threads: null, preferences: null }]);
  store.aiReviews.clear(thread);
  assert.ok(store.get().aiReviews[thread], "a review on its way isn't cleared");
  store.aiReviews.forget(thread);
  assert.equal(store.get().aiReviews[thread], undefined);
});

test("a finished review's reported cost is kept with its lane, once, for Usage", async () => {
  const { store, thread } = await started();
  const costs = () => store.get().requests[Object.keys(store.get().requests)[0]!]!.lanes[0]!.reviewCosts;
  await store.aiReviews.start(thread, { scope: "agent" });
  store.notification("thread.reviewActivity", { thread, review: R, kind: "end", succeeded: true, summary: "Fine.", usage: { inputTokens: 10, costUSD: 0.12 } });
  assert.deepEqual(costs()?.map((cost) => cost.costUSD), [0.12]);
  // The same end again changes nothing; a review that reported no cost adds nothing.
  store.notification("thread.reviewActivity", { thread, review: R, kind: "end", succeeded: true, summary: "Fine.", usage: { costUSD: 0.12 } });
  await store.aiReviews.start(thread, { scope: "base" });
  store.notification("thread.reviewActivity", { thread, review: R, kind: "end", reason: "stopped" });
  assert.deepEqual(costs()?.map((cost) => cost.costUSD), [0.12]);
});

test("a refused review says why, and a review on its way ends when the engine stops", async () => {
  const refusing = await started({
    aiReview: {
      review: async () => { throw { reason: "aiReviewUnavailable", message: "Codex can't review." }; },
      reviewStop: async () => ({}),
    },
  });
  await refusing.store.aiReviews.start(refusing.thread, { scope: "agent" });
  assert.equal(refusing.store.get().aiReviews[refusing.thread]?.problem, "AI review works with Claude Code agents.");

  const { store, thread } = await started();
  await store.aiReviews.start(thread, { scope: "agent" });
  // Activity for another lane, or a lane this window didn't ask, changes nothing.
  store.notification("thread.reviewActivity", { thread: OTHER, review: R, kind: "end", succeeded: true });
  assert.equal(store.get().aiReviews[thread]?.status, "reviewing");
  store.aiReviews.engineStopped();
  assert.equal(store.get().aiReviews[thread]?.status, "failed");
  assert.equal(store.get().aiReviews[thread]?.problem, "The engine stopped, so the review ended. Review again once it’s running.");
});
