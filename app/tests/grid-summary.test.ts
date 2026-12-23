import assert from "node:assert/strict";
import { test } from "node:test";

import type { Lane } from "../src/model/request.ts";
import { apply, newThread } from "../src/model/thread.ts";
import { formatNameList, laneSummary, oneLine } from "../src/ui/grid/summary.ts";

function makeLane(overrides: Partial<Lane> & Pick<Lane, "id" | "name">): Lane {
  return {
    threadId: `thread-${overrides.id}`,
    responsibility: "implement",
    writes: true,
    brief: `Work on ${overrides.name}`,
    dependsOn: [],
    dependsOnLaneIds: [],
    areas: [],
    started: false,
    thread: null,
    ...overrides,
  };
}

test("laneSummary reports a live running lane with current step, activity tail, model and elapsed time", () => {
  let thread = newThread("thread-api", "p1", "billing", "Implement partial refunds", 1_000);
  thread = apply(thread, "thread.task", {
    task: "t1",
    title: "Refund API",
    status: "applying",
    model: "claude-sonnet-5-5",
    files: 3,
    added: 48,
    removed: 9,
  }, 5_000);
  thread = apply(thread, "thread.activity", { kind: "narration", text: "Reading existing refund types.\nChecking VAT." }, 6_000);
  for (let i = 1; i <= 5; i += 1) {
    thread = apply(thread, "thread.activity", { kind: "tool", id: `t${i}`, text: `Read src/file${i}.ts` }, 6_000 + i * 1_000);
    thread = apply(thread, "thread.activity", { kind: "toolFinished", id: `t${i}`, succeeded: true }, 6_500 + i * 1_000);
  }
  thread = apply(thread, "thread.activity", { kind: "tool", id: "t6", text: "Write src/server/refunds/partial.ts" }, 15_000);

  const lane = makeLane({
    id: "refund-api",
    threadId: "thread-api",
    name: "Refund API",
    started: true,
    thread,
    areas: ["src/server/refunds/**"],
  });

  const summary = laneSummary(thread, lane, {
    now: 126_000,
    host: "Cloud",
    cost: "31 Vix",
    branch: "vix/partial-refunds/api",
  });

  assert.equal(summary.id, "refund-api");
  assert.equal(summary.name, "Refund API");
  assert.equal(summary.agentMark, "claudeCode");
  assert.equal(summary.agentName, "Claude");
  assert.deepEqual(summary.host, { name: "Cloud", kind: "cloud" });
  assert.equal(summary.model, "Sonnet 5.5");
  assert.deepEqual(summary.status, { word: "Making changes", tone: "running" });
  assert.equal(summary.live, true);
  assert.equal(summary.needsYou, false);
  assert.equal(summary.waiting, false);
  assert.equal(summary.elapsed, "2m 5s");
  assert.equal(summary.cost, "31 Vix");
  assert.equal(summary.branch, "vix/partial-refunds/api");
  assert.equal(summary.currentStep, "Write src/server/refunds/partial.ts");
  assert.equal(summary.currentStepAction, "Write");
  assert.equal(summary.currentStepTarget, "src/server/refunds/partial.ts");
  assert.equal(summary.files, 3);
  assert.equal(summary.added, 48);
  assert.equal(summary.removed, 9);
  assert.equal(summary.activity.length, 5);
  assert.equal(summary.activity[0]?.text, "Read src/file2.ts");
  assert.equal(summary.activity.at(-1)?.text, "Write src/server/refunds/partial.ts");
  assert.equal(summary.activity.at(-1)?.live, true);
});

test("laneSummary clamps maxLines to 4..6 and never invents unknown cost, model or branch", () => {
  let thread = newThread("thread-a", "p1", "web", "Fix header", 1_000);
  for (let i = 1; i <= 8; i += 1) {
    thread = apply(thread, "thread.activity", { kind: "tool", id: `t${i}`, text: `Read file-${i}.ts` }, 1_000 + i * 100);
    thread = apply(thread, "thread.activity", { kind: "toolFinished", id: `t${i}`, succeeded: true }, 1_050 + i * 100);
  }
  const low = laneSummary(thread, null, { now: 10_000, maxLines: 2 });
  const high = laneSummary(thread, null, { now: 10_000, maxLines: 12 });

  assert.equal(low.activity.length, 4);
  assert.equal(high.activity.length, 6);
  assert.equal(low.cost, null);
  assert.equal(low.model, null);
  assert.equal(low.branch, null);
  assert.deepEqual(low.host, { name: "This Mac", kind: "local" });
  assert.equal(low.elapsed, "9s");
});

test("laneSummary identifies Needs you from open permission questions and pauses live spinner", () => {
  let thread = newThread("thread-tests", "p1", "billing", "Write VAT tests", 2_000);
  thread = apply(thread, "thread.task", { task: "t2", status: "applying", model: "gemini-4-neon", files: 2 }, 3_000);
  thread = apply(thread, "thread.activity", { kind: "tool", id: "t1", text: "Run npm test -- vat" }, 4_000);
  thread = apply(thread, "thread.question", {
    question: "q1",
    summary: "Confirm the €500 approval rule",
    reason: "Needs confirmation before writing the threshold test.",
  }, 5_000);

  const lane = makeLane({ id: "vat-tests", threadId: "thread-tests", name: "VAT tests", started: true, thread });
  const summary = laneSummary(thread, lane, { now: 62_000, host: "Jun's Mac" });

  assert.equal(summary.agentMark, "gemini");
  assert.equal(summary.agentName, "Gemini");
  assert.deepEqual(summary.host, { name: "Jun's Mac", kind: "computer" });
  assert.deepEqual(summary.status, { word: "Needs you", tone: "needs-you" });
  assert.equal(summary.needsYou, true);
  assert.equal(summary.live, false);
  assert.equal(summary.currentStep, "Confirm the €500 approval rule");
  assert.equal(summary.currentStepAction, null);
  assert.equal(summary.elapsed, null, "a lane waiting on the person shows no clock");
  assert.equal(summary.activity.some((line) => line.live), false);
  assert.equal(summary.activity.at(-1)?.kind, "question");
  assert.equal(summary.activity.at(-1)?.detail, "Needs confirmation before writing the threshold test.");

  const cmdQuestion = apply(thread, "thread.question", {
    question: "q2",
    summary: "Run npm test -- billing/webhooks",
    reason: "Auto asks before opening a socket.",
  }, 6_000);
  const cmdSummary = laneSummary(cmdQuestion, lane, { now: 62_000 });
  assert.equal(cmdSummary.currentStepAction, "Run");
  assert.equal(cmdSummary.currentStepTarget, "npm test -- billing/webhooks");
});

test("laneSummary infers codex mark from GPT or Codex model names and respects explicit agentKind", () => {
  let thread = newThread("thread-c", "p1", "web", "Refactor worker", 0);
  thread = apply(thread, "thread.task", { status: "applying", model: "gpt-6.3-astra" }, 1_000);
  assert.equal(laneSummary(thread, null, { now: 2_000 }).agentMark, "codex");
  assert.equal(laneSummary(thread, null, { now: 2_000 }).agentName, "Codex");
  assert.equal(laneSummary(thread, null, { now: 2_000, agentKind: "claudeCode" }).agentMark, "claudeCode");
});

test("laneSummary gives honest waiting, ready and blocked states from lane dependencies", () => {
  const apiThread = apply(newThread("t-api", "p1", "billing", "API", 1_000), "thread.task", { status: "applying" }, 2_000);
  const doneThread = apply(newThread("t-schema", "p1", "billing", "Schema", 1_000), "thread.task", { status: "complete" }, 2_000);
  const failedThread = apply(newThread("t-fail", "p1", "billing", "Failing", 1_000), "thread.task", {
    status: "failed",
    failure: { code: "err", message: "Build failed" },
  }, 2_000);

  const schema = makeLane({ id: "schema", threadId: "t-schema", name: "Schema", started: true, thread: doneThread });
  const api = makeLane({ id: "refund-api", threadId: "t-api", name: "Refund API", started: true, thread: apiThread });
  const failed = makeLane({ id: "broken", threadId: "t-fail", name: "Broken", started: true, thread: failedThread });

  const waiting = makeLane({
    id: "credit-note",
    name: "Credit note email",
    dependsOn: ["Schema", "Refund API"],
    dependsOnLaneIds: ["schema", "refund-api"],
    areas: ["src/emails/credit-note/**"],
  });
  const ready = makeLane({
    id: "docs",
    name: "Docs",
    dependsOn: ["Schema"],
    dependsOnLaneIds: ["schema"],
  });
  const blocked = makeLane({
    id: "cleanup",
    name: "Cleanup",
    dependsOn: ["Broken"],
    dependsOnLaneIds: ["broken"],
  });

  const allLanes = [schema, api, failed, waiting, ready, blocked];

  const waitingSummary = laneSummary(null, waiting, { allLanes });
  assert.deepEqual(waitingSummary.status, { word: "Waiting", tone: "waiting" });
  assert.equal(waitingSummary.waiting, true);
  assert.equal(waitingSummary.blocked, false);
  assert.equal(waitingSummary.elapsed, null);
  assert.deepEqual(waitingSummary.waitingFor, ["Refund API"]);
  assert.equal(waitingSummary.waitingText, "Waits for Refund API");
  assert.equal(waitingSummary.currentStep, "Waits for Refund API");
  assert.deepEqual(waitingSummary.areas, ["src/emails/credit-note/**"]);

  const readySummary = laneSummary(null, ready, { allLanes });
  assert.deepEqual(readySummary.status, { word: "Queued", tone: "waiting" });
  assert.equal(readySummary.waitingText, "Ready to start");
  assert.deepEqual(readySummary.waitingFor, []);

  const blockedSummary = laneSummary(null, blocked, { allLanes });
  assert.deepEqual(blockedSummary.status, { word: "Blocked", tone: "waiting" });
  assert.equal(blockedSummary.blocked, true);
  assert.deepEqual(blockedSummary.waitingFor, ["Broken"]);
  assert.equal(blockedSummary.waitingText, "Blocked by Broken");
  assert.equal(blockedSummary.currentStep, "Blocked by Broken");

  // Without allLanes, falls back directly to lane.dependsOn.
  const standaloneWaiting = laneSummary(null, waiting);
  assert.equal(standaloneWaiting.waitingText, "Waits for Schema and Refund API");
});

test("laneSummary handles completed, review, failed and stopping states cleanly", () => {
  let thread = newThread("t1", "p1", "web", "Task", 1_000);
  thread = apply(thread, "thread.task", { status: "needsReview", files: 2, added: 10, removed: 4 }, 11_000);
  const review = laneSummary(thread, null, { now: 99_000 });
  assert.deepEqual(review.status, { word: "Needs review", tone: "review" });
  assert.equal(review.live, false);
  assert.equal(review.currentStep, "Ready for review");
  assert.equal(review.elapsed, null, "a lane in review shows no clock");
  assert.equal(review.ended, 11_000);

  const failed = apply(newThread("t2", "p1", "web", "Task", 1_000), "thread.failed", { message: "No git repo found" }, 4_000);
  const failedSummary = laneSummary(failed, null, { now: 20_000 });
  assert.deepEqual(failedSummary.status, { word: "Failed", tone: "failed" });
  assert.equal(failedSummary.live, false);
  assert.equal(failedSummary.currentStep, "No git repo found");
  assert.equal(failedSummary.elapsed, null);

  const stopping = { ...apply(newThread("t3", "p1", "web", "Task", 1_000), "thread.task", { status: "applying" }, 2_000), stopping: true };
  const stoppingSummary = laneSummary(stopping, null, { now: 5_000 });
  assert.deepEqual(stoppingSummary.status, { word: "Stopping", tone: "waiting" });
  assert.equal(stoppingSummary.live, false);
  assert.equal(stoppingSummary.currentStep, "Stopping the agent");
  assert.equal(stoppingSummary.elapsed, null);

  const working = apply(newThread("t4", "p1", "web", "Task", 1_000), "thread.task", { status: "applying" }, 2_000);
  assert.equal(laneSummary(working, null, { now: 5_000 }).elapsed, "4s", "a working lane shows its time");
  const gone = makeLane({ id: "gone", name: "Gone", started: true, gone: "copy", thread: working });
  assert.equal(laneSummary(working, gone, { now: 5_000 }).elapsed, null, "a lane no longer on this computer shows no clock");

  const cancelled = makeLane({ id: "later", name: "Credit note", started: false, cancelled: true, thread: null, dependsOn: ["Refund API"], dependsOnLaneIds: ["refund-api"] });
  const cancelledSummary = laneSummary(null, cancelled, { allLanes: [cancelled] });
  assert.deepEqual(cancelledSummary.status, { word: "Stopped", tone: "done" });
  assert.equal(cancelledSummary.live, false);
  assert.equal(cancelledSummary.waiting, false);
  assert.equal(cancelledSummary.blocked, false);
  assert.equal(cancelledSummary.currentStep, "Stopped");
});

test("formatting helpers normalize text and join lists cleanly", () => {
  assert.equal(oneLine("\n  First   line\nSecond line"), "First line");
  assert.equal(oneLine("   \n  "), "");
  assert.equal(formatNameList([]), "");
  assert.equal(formatNameList(["Refund API"]), "Refund API");
  assert.equal(formatNameList(["Refund API", "VAT tests"]), "Refund API and VAT tests");
  assert.equal(formatNameList(["Schema", "API", "UI"]), "Schema, API and UI");
});

test("laneSummary prefers the lane's own agent over hints from the model's name", () => {
  const gemini = apply(newThread("thread-g", "p1", "web", "Tidy docs", 0, "gemini"), "thread.task", { status: "applying", model: "gpt-like" }, 1_000);
  assert.equal(laneSummary(gemini, null, { now: 2_000 }).agentMark, "gemini");
  assert.equal(laneSummary(gemini, null, { now: 2_000 }).agentName, "Gemini");
  const recorded = apply(newThread("thread-r", "p1", "web", "Tidy docs", 0), "thread.task", { status: "applying", agent: "claudeCode", model: "gpt-like" }, 1_000);
  assert.equal(laneSummary(recorded, null, { now: 2_000 }).agentMark, "claudeCode");
  assert.equal(laneSummary(null, makeLane({ id: "x", name: "X", agent: "codex" }), { now: 2_000 }).agentMark, "codex");
});

test("laneSummary shows an agent's Markdown as its words, without the marks", () => {
  let thread = newThread("thread-md", "p1", "billing", "Ask where", 1_000);
  thread = apply(thread, "thread.task", { task: "t1", title: "Where", status: "needsReview", files: 0, added: 0, removed: 0 }, 2_000);
  thread = apply(thread, "thread.activity", { kind: "narration", text: "- **Nereye?** `src/a.ts`\nmore" }, 3_000);
  const summary = laneSummary(thread, null, { now: 4_000 });
  assert.equal(summary.activity.at(-1)?.text, "Nereye? src/a.ts");
  thread = apply(thread, "thread.question", { question: "q1", summary: "Allow `pnpm refresh-vat`?", reason: "It **connects**.", offersAlwaysAllow: false }, 5_000);
  const asked = laneSummary(thread, null, { now: 6_000 }).activity.at(-1);
  assert.equal(asked?.text, "Allow pnpm refresh-vat?");
  assert.equal(asked?.detail, "It connects.");
});
