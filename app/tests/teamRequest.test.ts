import assert from "node:assert/strict";
import { test } from "node:test";

import { hostedHere, opensWebInPage, teamRequestPage } from "../src/model/teamRequest.ts";
import { teamQuestions, teamRuns, type TeamState } from "../src/model/team.ts";
import type { WorkItem } from "../src/model/work.ts";

const me = "11111111-1111-4111-8111-111111111111";
const jun = "22222222-2222-4222-8222-222222222222";
const run = "33333333-3333-4333-8333-333333333333";
const offerID = "44444444-4444-4444-8444-444444444444";
const work = "55555555-5555-4555-8555-555555555555";
const older = "66666666-6666-4666-8666-666666666666";
const question = "77777777-7777-4777-8777-777777777777";

const item: WorkItem = {
  id: "w1", share: "s1", title: "Revenue chart uses the new tokens", state: "in_progress", projectName: "acme-web",
  teamTitle: "Acme", updatedAt: "2026-12-17T10:00:00Z", brief: "Use the chart tokens.", createdBy: jun,
  createdByName: "Jun Ortiz", createdAt: "2026-12-17T09:00:00Z", nextAction: "", nextActionOwner: "", restricted: false,
};
const steering = { driver: jun, driverName: "Jun", workRevision: 2, canPropose: true, canDecide: false, instructions: [] };
// Rows as `private.work_run_json` writes them: a run on Jun's computer, still working.
const macRun = { id: run, work, host: jun, hostName: "Jun Ortiz", hostKind: "mac", backend: "claude-code", state: "running",
  step: "editing", stepSummary: "Editing src/theme/tokens.ts", startedAt: "2026-12-17T09:30:00Z", endedAt: null };
function team(change: Partial<TeamState> = {}): TeamState {
  return {
    work: "w1", user: me, people: [], members: [{ user: jun, name: "Jun Ortiz", eligible: true }],
    handoffs: { driver: jun, name: "Jun Ortiz", run, previous: null, canTransfer: false, offer: null,
      runHost: { kind: "mac", user: jun, name: "Jun Ortiz" } },
    steering, busy: false, error: null, unavailable: false,
    runs: teamRuns({ runs: [macRun] }, work), ...change,
  };
}

test("a running request: who asked, its words, its run and who drives it, and a box to suggest guidance", () => {
  const page = teamRequestPage(item, team());
  assert.deepEqual(page.asker, { name: "Jun Ortiz", you: false });
  assert.equal(page.words, "Use the chart tokens.");
  assert.deepEqual(page.state, { word: "In progress", tone: "running" });
  assert.deepEqual(page.runs, [{ id: run, agent: "claudeCode", name: "Claude Code", model: "",
    host: { kind: "mac", user: jun, name: "Jun Ortiz" }, status: { word: "Making changes", tone: "running" },
    clock: { started: Date.parse("2026-12-17T09:30:00Z"), ended: null }, cost: null, primary: true }]);
  assert.equal(page.driver, "Jun Ortiz drives");
  assert.equal(page.idle, null);
  assert.deepEqual(page.chip, page.state, "no card says the state, so the chip does");
  assert.deepEqual(page.needs, []);
  assert.deepEqual(page.guidance, { mode: "compose", placeholder: "Suggest guidance…", driver: "Jun Ortiz drives", line: null });
});

test("the asker is you, and a request without words shows its title", () => {
  const page = teamRequestPage({ ...item, createdBy: me, brief: "" }, team());
  assert.deepEqual(page.asker, { name: "Jun Ortiz", you: true });
  assert.equal(page.words, item.title);
  assert.equal(teamRequestPage({ ...item, createdBy: null, createdByName: "" }, team()).asker, null);
});

test("the driver guides; nobody drives; a run's absence is said plainly", () => {
  const driving = team({ handoffs: { ...team().handoffs!, driver: me, name: "" }, steering: { ...steering, driver: me, canDecide: true } });
  assert.equal(teamRequestPage(item, driving).guidance.placeholder, "Guide the agent…");
  assert.equal(teamRequestPage(item, driving).guidance.driver, "You drive");
  const nobody = team({ handoffs: { ...team().handoffs!, driver: null, name: "", run: null, runHost: null }, steering: { ...steering, driver: null }, runs: [] });
  const page = teamRequestPage(item, nobody);
  assert.equal(page.guidance.driver, "No driver");
  assert.deepEqual(page.runs, []);
  assert.deepEqual(page.idle, { sentence: "No agent is working on it right now.", web: false });
});

test("a draft nobody started says so and points to the web", () => {
  const draft = team({ handoffs: { ...team().handoffs!, run: null, runHost: null, driver: null, name: "" }, runs: [] });
  const page = teamRequestPage({ ...item, state: "draft" }, draft);
  assert.deepEqual(page.state, { word: "Draft", tone: "draft" });
  assert.deepEqual(page.idle, { sentence: "Nobody has started this request yet.", web: true });
});

test("what needs someone: an offer of control to you, the request's state, and its next step", () => {
  const offered = team({ handoffs: { ...team().handoffs!, offer: { id: offerID, recipient: me, name: "", revision: 3, waitingForHost: false } } });
  const page = teamRequestPage({ ...item, state: "needs_review", nextAction: "Check the colours", nextActionOwner: "Mira Patel" }, offered);
  assert.deepEqual(page.needs.map((need) => need.kind), ["offer", "state", "next"]);
  assert.deepEqual(page.needs[0], { kind: "offer", id: offerID, revision: 3, from: "Jun Ortiz" });
  assert.deepEqual(page.needs[1], { kind: "state", tone: "review", word: "Needs review",
    title: "The result is ready for review.", detail: "This Mac doesn’t have this run. It’s reviewed where it ran: on the web for a cloud run, or on the computer that ran it." });
  assert.deepEqual(page.needs[2], { kind: "next", text: "Check the colours", owner: "Mira Patel" });
  // An offer to someone else, or one already accepted and waiting for its host, asks nothing of you.
  const theirs = team({ handoffs: { ...team().handoffs!, offer: { id: offerID, recipient: jun, name: "Jun", revision: 1, waitingForHost: false } } });
  assert.deepEqual(teamRequestPage(item, theirs).needs, []);
  const accepted = team({ handoffs: { ...team().handoffs!, offer: { id: offerID, recipient: me, name: "", revision: 4, waitingForHost: true } } });
  assert.deepEqual(teamRequestPage(item, accepted).needs, []);
  assert.equal(teamRequestPage(item, accepted).guidance.driver, "Waiting for the host to hand over");
  for (const state of ["needs_input", "changes_requested", "failed"]) {
    assert.equal(teamRequestPage({ ...item, state }, team()).needs[0]?.kind, "state");
  }
});

test("a reader who can't guide is told why in one line; loading and failure are said too", () => {
  const reader = teamRequestPage(item, team({ steering: { ...steering, canPropose: false } }));
  assert.deepEqual(reader.guidance, { mode: "read", placeholder: "", driver: "Jun Ortiz drives", line: "Your role in Acme can read this request, not guide it." });
  assert.equal(teamRequestPage(item, team({ steering: null })).guidance.mode, "loading");
  assert.equal(teamRequestPage(item, team({ steering: null, unavailable: true })).guidance.mode, "unavailable");
  const loading = teamRequestPage(item, null);
  assert.equal(loading.guidance.mode, "loading");
  assert.deepEqual(loading.runs, []);
  assert.equal(loading.reading, true);
  assert.equal(loading.idle, null);
  assert.equal(teamRequestPage(item, team({ runs: null })).reading, true);
  const lost = teamRequestPage(item, team({ handoffs: null, steering: null, unavailable: true }));
  assert.deepEqual(lost.idle, { sentence: "Can’t read its runs right now.", web: true });
  // Nothing was read, so nothing is said about a driver.
  assert.equal(lost.guidance.driver, "");
  assert.equal(loading.guidance.driver, "");
});

test("the title bar offers the web only when the page doesn't already", () => {
  assert.equal(opensWebInPage(teamRequestPage(item, team())), false);
  assert.equal(opensWebInPage(teamRequestPage({ ...item, state: "needs_review" }, team())), true);
  const draft = team({ handoffs: { ...team().handoffs!, run: null, runHost: null }, runs: [] });
  assert.equal(opensWebInPage(teamRequestPage({ ...item, state: "draft" }, draft)), true);
  assert.equal(opensWebInPage(teamRequestPage({ ...item, state: "in_progress" }, draft)), false);
});

test("runs as rows: a cloud run working, an ended run with its cost, newest first, the driven one marked", () => {
  const cloud = { id: run, work, host: jun, hostName: "Jun Ortiz", hostKind: "cloud", backend: "codex", model: "gpt-6.3-astra",
    state: "running", step: "validating", startedAt: "2026-12-17T09:50:00Z", publish: { started: false } };
  const ended = { id: older, work, host: me, hostName: "Ada Park", hostKind: "mac", backend: "claude-code", state: "finished",
    result: "ready_for_review", resultSummary: "Changed src/a.ts and ran npm test", startedAt: "2026-12-17T09:00:00Z",
    endedAt: "2026-12-17T09:12:30Z", costMilli: 12_340 };
  const page = teamRequestPage(item, team({ runs: teamRuns({ runs: [cloud, ended] }, work) }));
  assert.deepEqual(page.runs.map((r) => [r.name, r.model, r.host.kind, r.status.word, r.primary, r.cost]), [
    ["Codex", "gpt-6.3-astra", "cloud", "Checking the result", true, null],
    ["Claude Code", "", "mac", "Needs review", false, "12.4 Vix"],
  ]);
  assert.deepEqual(page.runs[0]!.clock, { started: Date.parse("2026-12-17T09:50:00Z"), ended: null });
  assert.deepEqual(page.runs[1]!.clock, { started: Date.parse("2026-12-17T09:00:00Z"), ended: Date.parse("2026-12-17T09:12:30Z") });
  // Never a run's own words: no summary of any kind reaches a row.
  assert.ok(!JSON.stringify(page.runs).includes("src/"));
});

test("a run's row: an unknown agent reads neutrally, runners and a waiting permission in the lane's words", () => {
  const runs = teamRuns({ runs: [
    { id: run, work, hostKind: "cloud", runner: { id: older, name: "ci-1" }, backend: "newagent", state: "running" },
    { id: older, work, hostKind: "mac", host: jun, backend: null, state: "waiting_permission" },
    { id: question, work, hostKind: "cloud", backend: "claude-code", state: "running", purpose: "plan" },
    { id: offerID, work: older, hostKind: "cloud", state: "running" },
    { id: "bad", work, state: "running" },
  ] }, work);
  assert.deepEqual(runs.map((r) => [r.agent, r.host.kind, r.status.word]), [["newagent", "runner", "Running"], [null, "mac", "Needs you"]]);
  const page = teamRequestPage(item, team({ runs }));
  assert.deepEqual(page.runs.map((r) => [r.agent, r.name, r.clock]), [["newagent", "newagent", null], ["", "Agent", null]]);
  assert.throws(() => teamRuns({ runs: null }, work));
});

test("a failed read of its runs keeps the last rows and says it can't read them", () => {
  const page = teamRequestPage(item, team({ runsFailed: true }));
  assert.equal(page.runs.length, 1);
  assert.deepEqual(page.idle, { sentence: "Can’t read its runs right now.", web: true });
  assert.equal(page.reading, false);
});

test("the question's own words in the card, with the answers this person may give from here", () => {
  const read = (kind: string, canAnswer: boolean, answers: string[], card: Record<string, unknown>) => teamQuestions({ questions: {
    authority: { canDecide: true },
    questions: [{ id: question, run, work, kind, status: "open", canAnswer, answers, card }],
  } });
  const permission = read("permission", true, ["allow_once", "allow_always", "deny"], { summary: "Run `npm test`?", reason: "It checks the change." });
  const page = teamRequestPage({ ...item, state: "needs_input" }, team({ questions: permission }));
  assert.equal(page.chip, null, "the card says the state; the chip doesn't again");
  assert.deepEqual(page.needs[0], { kind: "state", tone: "needs-you", word: "Needs you", title: "Run `npm test`?",
    detail: "It checks the change.", question: { id: question, run, kind: "permission", summary: "Run `npm test`?",
      reason: "It checks the change.", answers: ["allow_once", "deny"] } });
  assert.equal(opensWebInPage(page), false, "answered here, so the title bar offers the web");
  // Someone the server doesn't let answer reads it, and answers on the web.
  const reader = teamRequestPage({ ...item, state: "needs_input" }, team({ questions: read("permission", false, ["allow_once", "deny"], { summary: "Run it?" }) }));
  assert.deepEqual((reader.needs[0] as { question?: { answers: string[] } }).question?.answers, []);
  assert.equal(opensWebInPage(reader), true);
  // A result is a review of a change the page doesn't show: the web.
  const result = read("result", true, ["accept", "revert", "refine"], { summary: "Ready for review" });
  assert.deepEqual(result[0]!.answers, []);
  assert.deepEqual(read("plan", true, ["approve", "decline"], { goals: ["Add a limit", "Test it"] })[0]!.answers, ["approve", "decline"]);
  // No question read: the card's own sentence.
  assert.equal(teamRequestPage({ ...item, state: "needs_input" }, team()).needs[0]!.kind === "state" &&
    (teamRequestPage({ ...item, state: "needs_input" }, team()).needs[0] as { title: string }).title, "The agent asked a question.");
});

test("after an answer from this page the card says it went through, with nothing left to do", () => {
  const page = teamRequestPage({ ...item, state: "needs_input" }, team({ questions: [], answered: true }));
  assert.deepEqual(page.needs[0], { kind: "state", tone: "running", word: "Answered", title: "Your answer went through.",
    detail: "The agent carries on from here.", answered: true });
  assert.equal(opensWebInPage(page), false, "nothing to do on the web either");
  const unanswered = teamRequestPage({ ...item, state: "needs_input" }, team({ questions: [] }));
  assert.equal((unanswered.needs[0] as { title: string }).title, "The agent asked a question.");
});

test("a published request shows its pull request when the server has one", () => {
  const pullRequest = { number: 57, url: "https://github.com/acme/web/pull/57" };
  assert.deepEqual(teamRequestPage({ ...item, state: "delivered" }, team({ pullRequest })).pullRequest, pullRequest);
  assert.equal(teamRequestPage({ ...item, state: "delivered" }, team()).pullRequest, null);
});

test("a request this Mac hosts points to its run page here, where its result is decided, not to the web", () => {
  const here = { id: "t1", agentId: "", work: "w1", status: { word: "Needs review", tone: "review" as const }, unavailable: false };
  const review = teamRequestPage({ ...item, state: "needs_review" }, team(), here);
  assert.deepEqual(review.needs, [{ kind: "hosted", task: "t1", tone: "review", word: "Needs review",
    title: "The result is on this Mac.", detail: "Accept it, ask for changes or discard it on its run page." }]);
  assert.equal(opensWebInPage(review), false);
  assert.ok(!JSON.stringify(review).includes("publish it on the web"));
  const asking = teamRequestPage({ ...item, state: "needs_input" }, team(), { ...here, status: { word: "Needs you", tone: "needs-you" } });
  assert.deepEqual(asking.needs.map((n) => n.kind === "hosted" && [n.title, n.detail]), [["The agent asked a question.", "Answer it on its run page on this Mac."]]);
  const working = teamRequestPage(item, team(), { ...here, status: { word: "Making changes", tone: "running" } });
  assert.deepEqual(working.needs.map((n) => n.kind === "hosted" && [n.word, n.title]), [["Making changes", "This Mac runs this request."]]);
  const gone = teamRequestPage({ ...item, state: "needs_review" }, team(), { ...here, unavailable: true });
  assert.equal(gone.needs[0]!.kind === "hosted" && gone.needs[0]!.detail, "This Mac no longer has its working copy. Its run page keeps what happened.");
  // A failed run still sends the person to the web, where it starts again.
  assert.deepEqual(teamRequestPage({ ...item, state: "failed" }, team(), here).needs.map((n) => n.kind), ["hosted", "state"]);
});

test("the run this Mac hosts for a request: its own run first, an agent's otherwise, none for other work", () => {
  const run = (id: string, work: string, agentId: string) => ({ id, work, agentId, status: null, unavailable: false });
  const tasks = [run("a", "w1", "agent-1"), run("b", "w2", ""), run("c", "w1", "")];
  assert.equal(hostedHere(tasks, "w1")?.id, "c");
  assert.equal(hostedHere(tasks.slice(0, 2), "w1")?.id, "a");
  assert.equal(hostedHere(tasks, "w3"), null);
});

test("a read that fails says why, for its runs and its guidance", () => {
  const page = teamRequestPage(item, team({ handoffs: null, steering: null, unavailable: true, problem: "Your team didn’t answer in time." }));
  assert.deepEqual(page.idle, { sentence: "Can’t read its runs. Your team didn’t answer in time.", web: true });
  assert.deepEqual(page.guidance, { mode: "unavailable", placeholder: "", driver: "", line: "Your team didn’t answer in time." });
});

test("a page without a watch never promises pending reads or publishing from the web", () => {
  const page = teamRequestPage({ ...item, state: "needs_review" }, undefined);
  assert.equal(page.reading, false);
  assert.equal(page.guidance.mode, "unavailable");
  assert.ok(page.idle?.sentence);
  assert.doesNotMatch(JSON.stringify(page.needs), /publish it on the web/);
});
