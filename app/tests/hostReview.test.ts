import assert from "node:assert/strict";
import { test } from "node:test";
import { steering } from "../src/model/cloudWatch.ts";
import { resultActions, resultProblem, answerResult, finalMessageLabel, finalMessageReadable, parseFinalMessage, readHostedReview, reviewRun } from "../src/model/hostReview.ts";
import { parseHostState } from "../src/model/host.ts";

const work = "11111111-1111-4111-8111-111111111111";
const run = "22222222-2222-4222-8222-222222222222";
const task = "33333333-3333-4333-8333-333333333333";
const id = "44444444-4444-4444-8444-444444444444";
const hosted = parseHostState({ tasks: [{ task, work, run, state: "readyForReview", status: "needsReview", files: 1 }] }).tasks[0]!;
const latest = { id: run, work, hostKind: "mac", isHost: true, state: "finished", result: "ready_for_review" };
const question = { id, run, work, kind: "result", status: "open", canAnswer: true, answers: ["accept", "revert", "refine"], card: { filesChanged: 1 } };

test("recovery never skips a newer run to decide an old result or another host’s work", () => {
  assert.equal(reviewRun({ runs: [latest] }, hosted), run);
  for (const change of [{ work: task }, { hostKind: "cloud" }, { isHost: false }, { result: "accepted" }, { state: "running" }]) {
    assert.equal(reviewRun({ runs: [{ ...latest, ...change }, latest] }, hosted), "");
  }
});

test("a hosted result shows its activity, matching diff and the agent’s open question", async () => {
  const replies: Record<string, unknown> = {
    runEvents: { events: [{ seq: 1, type: "result", payload: { summary: "I mapped the folders." } }] },
    workHandBacks: { handBacks: [{ work, run: task, note: "Other run", status: "open" }, { work, run, id, note: "Include docs?", status: "open" }] },
    runQuestionsRead: { questions: { questions: [question] } },
    agentChangeRead: { shown: true, change: { run, state: "available", content: [{ path: "docs/map.md", change: "created", diff: "+Map" }] } },
  };
  const read = () => readHostedReview(async (action) => replies[action], hosted);
  const detail = await read();
  assert.equal(detail.change?.kind, "shown");
  assert.equal(detail.handBack?.note, "Include docs?");
  assert.equal(detail.handBack?.open, true);
  assert.deepEqual(detail.result?.answers, ["accept", "revert", "refine"]);
  assert.equal(detail.items[0]?.kind === "agent" && detail.items[0].text, "I mapped the folders.");
  replies.runQuestionsRead = { questions: { questions: [{ ...question, canAnswer: false }, { ...question, run: task }] } };
  replies.agentChangeRead = { shown: true, change: { run: task, state: "available", content: [] } };
  replies.workHandBacks = { handBacks: [{ work, run, id, note: "Answered", status: "continued" }] };
  const other = await read();
  assert.equal(other.handBack?.open, false);
  assert.equal(other.change?.kind, "unavailable");
  assert.deepEqual(other.result?.answers, []);
});

test("the driver sends only an offered decision for this result and checks its receipt", async () => {
  const sent: unknown[] = [];
  const call = async (action: string, body: Record<string, unknown>) => {
    sent.push([action, body]);
    return { question: { ...question, status: "answered", answer: body.answer } };
  };
  for (const choice of ["accept", "revert", "refine"] as const) {
    await answerResult(call, hosted, question, choice, choice === "refine" ? "Include docs." : "");
  }
  assert.deepEqual(sent, ["accept", "revert", "refine"].map(answer =>
    ["runQuestionAnswer", { question: id, answer, ...(answer === "refine" ? { note: "Include docs." } : {}) }]));
  await assert.rejects(answerResult(call, hosted, { ...question, answers: [] }, "accept"));
  await assert.rejects(answerResult(call, hosted, { ...question, run: task }, "revert"));
  await assert.rejects(answerResult(call, hosted, question, "refine", " "));
  await assert.rejects(answerResult(async () => ({ question }), hosted, question, "accept"));
  assert.equal(sent.length, 3);
});

test("a task at review without a patch ends as no_changes and can still have a question", () => {
  const snapshot = { runs: [{ ...latest, result: "no_changes" }] };
  assert.equal(reviewRun(snapshot, { ...hosted, files: 0 }), run);
  assert.equal(reviewRun(snapshot, hosted), "");
});

test("the agent's final message is read from this Mac, whole, and a run that ended asking is labelled as its question", async () => {
  const replies: Record<string, unknown> = {
    runEvents: { events: [] },
    workHandBacks: { handBacks: [{ work, run, id, note: "Include docs?", status: "open" }] },
    runQuestionsRead: { questions: { questions: [question] } },
    agentChangeRead: { shown: true, change: { run, state: "available", content: [] } },
  };
  const asked: string[] = [];
  const long = "Should I **include** the docs?\n\n" + "é".repeat(5000);
  const detail = await readHostedReview(async (action) => replies[action], hosted, undefined,
    async () => { asked.push("final"); return { text: long }; });
  assert.deepEqual(asked, ["final"]);
  assert.equal(detail.finalMessage, long);
  assert.equal(detail.finalMessageFailed, false);
  assert.equal(finalMessageLabel(detail), "The agent’s question");
  assert.equal(finalMessageLabel({ ...detail, handBack: { note: "x", open: false } }), "The agent’s final message");
  assert.equal(finalMessageLabel({ ...detail, handBack: null }), "The agent’s final message");
});

test("no final message is quiet, a failed read says so, and only a run at review or accepted is asked", async () => {
  const replies: Record<string, unknown> = { runEvents: { events: [] }, workHandBacks: { handBacks: [] },
    runQuestionsRead: { questions: { questions: [] } }, agentChangeRead: { shown: true, change: { run, state: "available", content: [] } } };
  const none = await readHostedReview(async (a) => replies[a], hosted, undefined,
    async () => { throw { reason: "messageUnavailable" }; });
  assert.equal(none.finalMessage, null);
  assert.equal(none.finalMessageFailed, false);
  const failed = await readHostedReview(async (a) => replies[a], hosted, undefined, async () => { throw { reason: "offline" }; });
  assert.equal(failed.finalMessage, null);
  assert.equal(failed.finalMessageFailed, true);
  assert.equal(parseFinalMessage({ text: "  " }), null);
  assert.equal(parseFinalMessage({ text: 42 }), null);
  assert.equal(parseFinalMessage(null), null);
  assert.equal(parseFinalMessage({ text: " Done. " }), "Done.");
  assert.equal(finalMessageReadable(hosted), true);
  assert.equal(finalMessageReadable({ ...hosted, state: "accepted" }), true);
  assert.equal(finalMessageReadable({ ...hosted, state: "applying" }), false);
  assert.equal(finalMessageReadable({ ...hosted, run: "" }), false);
});

test("the engine can continue with decided work guidance and share changed files independently", () => {
  const caps = { shareReviewSupported: true, continueWithGuidanceSupported: true };
  const queued = (change = {}, extra = {}) => steering({ steering: { work, workRevision: 1, authority: {}, instructions: [{
    id, work, kind: "guidance", seq: 1, revision: 1, status: "queued", body: "Add a test", decidedAt: "2026-12-21T08:00:00Z", ...change,
  }], ...extra } }, work);
  assert.deepEqual(resultActions(hosted, caps, queued()), { share: true, continue: true });
  assert.deepEqual(resultActions(hosted, { ...caps, continueWithGuidanceSupported: false }, queued()), { share: true, continue: false });
  assert.deepEqual(resultActions(hosted, { ...caps, shareReviewSupported: false }, queued()), { share: false, continue: true });
  assert.deepEqual(resultActions({ ...hosted, files: 0 }, caps, queued()), { share: false, continue: true });
  for (const change of [{ agentId: id }, { run: "" }, { state: "accepted" }, { unavailable: true }, { answerFailed: true }]) {
    assert.deepEqual(resultActions({ ...hosted, ...change }, caps, queued()), { share: false, continue: false });
  }
  for (const change of [{ decidedAt: null }, { agent: task }, { run }, { status: "received" }, { status: "applied" }, { work: id }]) {
    assert.equal(resultActions(hosted, caps, queued(change)).continue, false);
  }
  assert.equal(resultActions(hosted, caps, queued({}, { run: { id } })).continue, false);
});

test("result refusals have fixed words, with no raw server details", () => {
  for (const reason of ["noChanges", "work_not_linked", "review_needs_capture", "review_already_bound", "stale_review_version",
    "team_role_not_allowed", "pictureUploadFailed", "noAcceptedGuidance", "tooManyInstructions", "stale_instruction",
    "instruction_closed", "run_question_closed", "steer_not_allowed", "continuationRefused", "hostNotConfigured", "reviewUnavailable",
    "work_not_found", "run_lease_lost", "operation_conflict", "update_required", "rate_limited", "hostResultFailed"]) {
    const words = resultProblem({ reason, message: "private" });
    assert.notEqual(words, resultProblem(null));
    assert.ok(!words.includes(reason) && !words.includes("private"));
  }
  assert.equal(resultProblem({ reason: "toString" }), resultProblem(null));
});
