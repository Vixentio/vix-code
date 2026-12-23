import assert from "node:assert/strict";
import { test } from "node:test";

import { createHostGuidance, emptyHostGuidance, type HostGuidanceState } from "../src/hostGuidanceStore.ts";
import type { TeamProject } from "../src/model/cloud.ts";
import { hostedCounts, hostedCountWords, parseHostState, teammateReach, type HostTeamState } from "../src/model/host.ts";
import { guidanceError, guidanceOutcome, guidanceWaiting, hostedGuidance, pendingGuidance } from "../src/model/hostGuidance.ts";
import { steering } from "../src/model/cloudWatch.ts";
import { moveText } from "../src/model/move.ts";
import { inboxItems } from "../src/ui/selectors.ts";

const share = "11111111-1111-4111-8111-111111111111";
const web = "22222222-2222-4222-8222-222222222222";
const api = "33333333-3333-4333-8333-333333333333";
const work = "44444444-4444-4444-8444-444444444444";
const run = "55555555-5555-4555-8555-555555555555";
const task = "66666666-6666-4666-8666-666666666666";
const agent = "77777777-7777-4777-8777-777777777777";
const g1 = "88888888-8888-4888-8888-888888888881";
const g2 = "88888888-8888-4888-8888-888888888882";
const g3 = "88888888-8888-4888-8888-888888888883";
const g4 = "88888888-8888-4888-8888-888888888884";
const other = "99999999-9999-4999-8999-999999999999";

const link = (project: string, name: string, extra: Partial<TeamProject> = {}): TeamProject =>
  ({ share, project, name, teamTitle: "vixentio-check-app", role: "owner", localProjectIds: ["local"], ...extra });
const live = (extra: Partial<HostTeamState> = {}): HostTeamState => ({
  id: share, name: "vixentio-check-app", live: true, accepts: true, acceptsOwn: true, runningAgents: 0, maxAgents: null,
  planAgents: false, awakeWithLidClosed: false, asleep: false, projects: [web], problem: null, problemMessage: null, ...extra,
});
const reach = (extra: Partial<Parameters<typeof teammateReach>[0]> = {}) => teammateReach({
  enabled: true, takeover: false, team: live(), projects: [link(web, "web")], access: { limited: false, people: [] }, ...extra,
});

test("teammates can ask when this computer is live for the team, accepts now and offers the project", () => {
  assert.deepEqual(reach(), { ready: true, text: "Every editor can ask this Mac now." });
  assert.deepEqual(reach({ access: { limited: true, people: [other] } }), { ready: true, text: "The people you chose can ask this Mac now." });
  // Without a saved choice the server answers every editor (no row is every editor), so the line says so.
  assert.deepEqual(reach({ access: null }), { ready: true, text: "Every editor can ask this Mac now." });
});

test("teammates can't ask, and the line says why, in the server's order", () => {
  assert.equal(reach({ enabled: false }).text, "Teammates can’t ask this Mac while hosting is off.");
  assert.equal(reach({ takeover: true }).text, "Teammates can’t ask while Vixentio Bridge is hosting.");
  assert.equal(reach({ access: { limited: true, people: [] } }).text, "Teammates can’t ask: no one is chosen. Only your own requests reach this Mac.");
  assert.equal(reach({ projects: [link(web, "web", { role: "viewer" })] }).text,
    "Teammates can’t ask: you can host only for teams where you’re an editor or owner.");
  assert.equal(reach({ team: undefined, projects: [link(web, "web", { localProjectIds: [] })] }).text,
    "Teammates can’t ask yet. Add a clone of web in Projects.");
  assert.equal(reach({ team: undefined }).text, "Teammates can’t ask yet: this Mac isn’t connected to this team.");
  assert.equal(reach({ team: live({ live: false }) }).text, "Teammates see this Mac as offline.");
  assert.equal(reach({ team: live({ live: false, problemMessage: "Sign in again." }) }).text, "Sign in again.");
  assert.equal(reach({ team: live({ asleep: true }) }).text, "Teammates see this Mac as asleep.");
  assert.equal(reach({ team: live({ accepts: false }) }).text, "Teammates can’t ask right now: it’s outside the hours you allow.");
  assert.equal(reach({ team: live({ projects: [] }) }).text, "Teammates can’t ask yet. Add a clone of web in Projects.");
  for (const extra of [{ enabled: false }, { team: live({ live: false }) }, { team: live({ accepts: false }) }]) {
    assert.equal(reach(extra).ready, false);
  }
});

test("a project the computer doesn't offer is named, and the others still take requests", () => {
  assert.deepEqual(reach({ projects: [link(web, "web"), link(api, "api")] }), {
    ready: true, text: "Every editor can ask for web. Add a clone of api in Projects to take its requests too.",
  });
});

function hosted(extra: Record<string, unknown>) {
  return parseHostState({ tasks: [{ task, run, work, agent, title: "Fix the footer", askerName: "Ada", projectName: "web", ...extra }] }).tasks[0]!;
}

test("the hosting status counts runs working and runs to review, never finished ones as hosting", () => {
  const runs = [hosted({ status: "applying" }), { ...hosted({ status: "needsReview", state: "needsReview" }), id: other },
    { ...hosted({ status: "complete", state: "complete" }), id: g1 }, { ...hosted({ status: "needsReview", state: "needsReview" }), id: g2 }];
  assert.deepEqual(hostedCounts(runs), { working: 1, review: 2 });
  assert.deepEqual(hostedCountWords(hostedCounts(runs)), ["1 teammate run working", "2 teammate runs to review"]);
  assert.deepEqual(hostedCountWords({ working: 0, review: 0 }), []);
});

function snapshot(instructions: Record<string, unknown>[], canDecide = true) {
  return steering({ steering: { work, workRevision: 3, authority: { driver: other, driverName: "Sam", canDecide, canPropose: true },
    instructions: instructions.map((item, i) => ({ kind: "guidance", seq: i + 1, revision: 1, status: "received", author: other,
      authorName: "Ada", run: null, agent: null, ...item })) } }, work);
}

test("a hosted run shows its own guidance and the request's, not another agent's, another run's or a move", () => {
  const steer = snapshot([
    { id: g1, body: "Use the brand blue" },
    { id: g2, body: "For the API lane", agent: other },
    { id: g3, body: "For an older run", run: other },
    { id: g4, body: moveText, agent, run },
  ]);
  const run_ = hosted({ status: "applying" });
  assert.deepEqual(hostedGuidance(run_, steer).map((g) => g.id), [g1]);
  assert.deepEqual(pendingGuidance(run_, steer).map((g) => [g.author, g.body, g.canDecide]), [["Ada", "Use the brand blue", true]]);
  // Decided guidance stays listed with what became of it, never as waiting.
  const decided = snapshot([{ id: g1, body: "Use the brand blue", status: "applied" }]);
  assert.deepEqual(pendingGuidance(run_, decided), []);
  assert.equal(hostedGuidance(run_, decided)[0]!.canDecide, false);
  // Someone else drives: the card waits for them and offers no buttons.
  assert.equal(pendingGuidance(run_, snapshot([{ id: g1, body: "x" }], false))[0]!.canDecide, false);
});

test("accepting says plainly where the words go, and that a finished run takes them only in its next run", () => {
  assert.equal(guidanceOutcome(hosted({ status: "applying" })), "If you accept, the agent gets it at its next step.");
  assert.equal(guidanceOutcome(hosted({ status: "needsReview", state: "needsReview" })),
    "This run has finished. If you accept, the guidance waits for the next run of this request.");
  assert.equal(guidanceError({ reason: "stale_instruction" }), "This guidance changed meanwhile. It shows as it is now.");
  assert.equal(guidanceError({ reason: "not_driver" }), "Only the request’s driver can decide this guidance.");
  assert.equal(guidanceError(new Error("x")), "Vix Code couldn’t send your answer. Try again.");
});

function guidanceStore(answers: Record<string, unknown>, options: { decide?: (body: Record<string, unknown>) => unknown;
  finalMessage?: (task: string, run: string) => Promise<unknown> } = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const timers: (() => void)[] = [];
  const account = { signedIn: true, userId: other };
  const state = {
    account, localOnly: false, hostGuidance: emptyHostGuidance as HostGuidanceState,
    host: { enabled: true, takeover: false, live: { tasks: [hosted({ status: "applying" }), { ...hosted({ status: "applying" }), id: other }] } },
  };
  const store = createHostGuidance({
    sharing: async (action, body) => {
      calls.push([action, body]);
      if (action === "steerDecide" && options.decide) return options.decide(body);
      return answers[action];
    },
    newID: () => "op-1",
    ...(options.finalMessage ? { host: { finalMessage: options.finalMessage } as never } : {}),
    watchTimers: { schedule: (fn) => { timers.push(fn); return 0 as unknown as ReturnType<typeof setTimeout>; }, cancel: () => {} },
  }, () => state as never, (change) => {
    state.hostGuidance = { ...state.hostGuidance, ...change };
    // The app's store tells its listeners about every change, and the watcher is one of them.
    store.sync();
  });
  return { store, state, calls, timers };
}

const answer = (status = "received") => ({ steering: { work, workRevision: 3, authority: { canDecide: true, driverName: "You" },
  instructions: [{ id: g1, kind: "guidance", seq: 1, revision: 2, status, author: other, authorName: "Ada", body: "Use the brand blue" }] } });

test("the store reads each hosted request's guidance once per pass while hosting is on", async () => {
  const { store, state, calls, timers } = guidanceStore({ steerSnapshot: answer() });
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  // Two runs of one request read it once.
  assert.deepEqual(calls, [["steerSnapshot", { work }]]);
  assert.equal(state.hostGuidance.steering[work]!.instructions[0]!.id, g1);
  assert.equal(timers.length, 1);
  // Hosting off: nothing is read and the guidance leaves.
  state.host = { ...state.host, enabled: false };
  store.sync();
  assert.deepEqual(state.hostGuidance.steering, {});
});

test("Accept sends the driver's answer with the revision it saw, then reads the guidance as it is now", async () => {
  const { store, state, calls } = guidanceStore({ steerSnapshot: answer() });
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await store.decide(work, g1, true), true);
  assert.deepEqual(calls[1], ["steerDecide", { operation: "op-1", instruction: g1, expected: 2, accept: true }]);
  assert.equal(calls[2]![0], "steerSnapshot");
  assert.deepEqual(state.hostGuidance.busy, []);
  // Nothing is sent for guidance that isn't waiting, or that the person may not decide.
  state.hostGuidance = { ...state.hostGuidance, steering: { [work]: snapshot([{ id: g1, body: "x" }], false) } };
  assert.equal(await store.decide(work, g1, false), false);
  assert.equal(calls.filter(([action]) => action === "steerDecide").length, 1);
});

test("a refused answer stays on its card in plain words", async () => {
  const { store, state } = guidanceStore({ steerSnapshot: answer() }, { decide: () => { throw { reason: "stale_instruction" }; } });
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await store.decide(work, g1, true), false);
  assert.equal(state.hostGuidance.errors[g1], "This guidance changed meanwhile. It shows as it is now.");
});

function inbox(tasks: ReturnType<typeof hosted>[], guidance?: HostGuidanceState) {
  return inboxItems({
    order: [], requests: {}, projects: [], environments: { lanes: {}, prompts: [] },
    host: { live: { incoming: [], tasks, questions: [] } }, moves: { asks: [] }, hostGuidance: guidance,
  } as unknown as Parameters<typeof inboxItems>[0]);
}

test("Needs you lists a teammate's guidance for a hosted run with Accept and Decline, once per guidance", () => {
  const guidance = { ...emptyHostGuidance, steering: { [work]: snapshot([{ id: g1, body: "Use the\nbrand blue" }]) } };
  const working = hosted({ status: "applying" });
  const items = inbox([working, { ...working, id: other }], guidance);
  assert.deepEqual(items.map((item) => [item.id, item.group, item.action, item.deny, item.asked]), [
    [`guidance:${g1}`, "host", "Accept", "Decline", "Ada suggests: Use the brand blue"],
  ]);
  assert.deepEqual(items[0]!.target, { kind: "guidance", task, work, instruction: g1 });
  // A finished run's guidance opens its card first, which says it waits for the next run.
  assert.equal(inbox([hosted({ status: "needsReview", state: "needsReview" })], guidance).find((i) => i.group === "host")!.action, "Open");
  // Guidance someone else decides isn't the person's to answer.
  const theirs = { ...emptyHostGuidance, steering: { [work]: snapshot([{ id: g1, body: "x" }], false) } };
  assert.deepEqual(inbox([working], theirs), []);
});

test("a teammate's finished run is listed under Reviews, from whom and what it changed", () => {
  const items = inbox([hosted({ status: "needsReview", state: "needsReview", files: 1 }), { ...hosted({ status: "applying" }), id: other }]);
  assert.deepEqual(items.map((item) => [item.group, item.title, item.asked, item.action]), [
    ["reviews", "Fix the footer", "From Ada: 1 file changed", "Open"],
  ]);
  assert.deepEqual(items[0]!.target, { kind: "hosted", task });
});

test("the lease ends before guidance arrives, but the task keeps its run through review", async () => {
  const data = answer();
  const { store, state, timers } = guidanceStore({ steerSnapshot: data });
  state.host.live.tasks = [hosted({ status: "applying" })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  state.host.live.tasks = [hosted({ run: undefined, state: "readyForReview", status: "needsReview" })];
  store.sync();
  Object.assign(data.steering.instructions[0]!, { run, agent });
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.hostGuidance.runs[task], run);
  assert.equal(inbox(state.host.live.tasks, state.hostGuidance).find(i => i.id === "guidance:" + g1)?.deny, "Decline");
  // Accepting the result doesn't drop a teammate's guidance still waiting: it stays with its run until it's decided.
  state.host.live.tasks = [hosted({ state: "accepted", status: "complete" })];
  store.sync();
  assert.equal(state.hostGuidance.steering[work]?.instructions[0]?.status, "received");
  assert.equal(state.hostGuidance.runs[task], run);
  assert.equal(inbox(state.host.live.tasks, state.hostGuidance).find(i => i.id === "guidance:" + g1)?.deny, "Decline");
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.hostGuidance.steering[work]?.instructions[0]?.status, "received", "it is still read while it waits");
  // Once decided (on the web or here), the done run's guidance is no longer read.
  data.steering.instructions[0]!.status = "rejected";
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.hostGuidance.steering, {});
  assert.deepEqual(state.hostGuidance.runs, {});
});

test("a fast run already at review recovers its ID and keeps polling while a read fails", async () => {
  const data = answer();
  Object.assign(data.steering.instructions[0]!, { run });
  const replies = { runSnapshot: { runs: [{ id: run, work, hostKind: "mac", isHost: true, state: "finished", result: "ready_for_review" }] },
    steerSnapshot: data as unknown };
  const { store, state, timers } = guidanceStore(replies);
  state.host.live.tasks = [hosted({ run: null, agent: null, status: "needsReview", state: "readyForReview" })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.hostGuidance.runs[task], run);
  replies.steerSnapshot = null;
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(inbox(state.host.live.tasks, state.hostGuidance).some(i => i.id === "guidance:" + g1));
});

test("a failed steering read is visible until a successful poll, including before the first snapshot", async () => {
  const replies = { steerSnapshot: null as unknown };
  const { store, state, timers } = guidanceStore(replies);
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.hostGuidance.unread, [work]);
  replies.steerSnapshot = answer();
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.hostGuidance.unread, []);
});

test("Needs you shows the agent's open question instead of calling a no-change run finished", async () => {
  const replies = { steerSnapshot: answer("applied"), workHandBacks: { handBacks: [
    { id: g2, work, run: other, status: "open", note: "Unrelated question" },
    { id: g3, work, run, status: "open", note: "Map the packages instead?" },
  ] } };
  const { store, state, timers } = guidanceStore(replies);
  state.host.live.tasks = [hosted({ status: "needsReview", state: "readyForReview", agent: null, files: 0 })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  const item = () => inbox(state.host.live.tasks, state.hostGuidance)[0]!;
  assert.equal(item().group, "host");
  assert.match(item().asked, /Map the packages instead/);
  replies.workHandBacks.handBacks[1]!.status = "continued";
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(item().group, "reviews");
  assert.doesNotMatch(item().asked, /finished/);
});

test("a restored run says when its copy is gone or its answer didn't apply", () => {
  const restored = parseHostState({ tasks: [
    { task, run, work, state: "readyForReview", status: "needsReview", unavailable: true },
    { task: other, run, work, state: "readyForReview", status: "needsReview", answerFailed: true },
    { task: g1, run, work, state: "readyForReview", status: "needsReview", unavailable: "yes", answerFailed: 1 },
  ] }).tasks;
  assert.deepEqual(restored.map((t) => [t.unavailable, t.answerFailed]), [[true, false], [false, true], [false, false]]);
  // A decision this Mac couldn't apply needs the person: it's listed under Needs you, not Reviews.
  const items = inbox(restored.slice(1, 2));
  assert.deepEqual(items.map((i) => [i.group, i.asked, i.action]), [["host", "This Mac couldn’t apply the decision", "Open"]]);
});

test("guidance nobody here may decide names who does, in the web's words", () => {
  const [mine] = pendingGuidance(hosted({ status: "applying" }), snapshot([{ id: g1, body: "x" }], false));
  assert.equal(guidanceWaiting(mine!), "Waiting for Sam");
  assert.equal(guidanceWaiting({ ...mine!, driverName: "" }), "Waiting for an approver");
});

test("the run page asks this Mac for the agent's final message of the run it shows, and only that run", async () => {
  const asked: [string, string][] = [];
  const { store, state } = guidanceStore({ steerSnapshot: answer(), runEvents: { events: [] }, workHandBacks: { handBacks: [] },
    runQuestionsRead: { questions: { questions: [] } } }, { finalMessage: async (t, r) => { asked.push([t, r]); return { text: "All set." }; } });
  state.host.live.tasks = [hosted({ state: "readyForReview", status: "needsReview", agent: null, files: 0 })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  const detail = await store.review({ ...state.host.live.tasks[0]!, run });
  assert.deepEqual(asked, [[task, run]]);
  assert.equal(detail.finalMessage, "All set.");
  // A run that is still working has no final message to ask for.
  state.host.live.tasks = [hosted({ state: "applying", status: "applying", agent: null })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await store.review({ ...state.host.live.tasks[0]!, run })).finalMessage, null);
  assert.equal(asked.length, 1);
});

test("a run already done when it's listed (after a restart) reads its guidance once, and keeps it only while it waits", async () => {
  const data = answer();
  const { store, state, calls, timers } = guidanceStore({ steerSnapshot: data });
  state.host.live.tasks = [hosted({ state: "accepted", status: "complete" })];
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.hostGuidance.steering[work]?.instructions[0]?.status, "received");
  assert.equal(state.hostGuidance.runs[task], run);
  data.steering.instructions[0]!.status = "rejected";
  timers.at(-1)!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.hostGuidance.steering, {});
  // Nothing waits: the done run isn't read again on every pass.
  const reads = calls.filter(([action]) => action === "steerSnapshot").length;
  store.sync();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter(([action]) => action === "steerSnapshot").length, reads);
});

test("a finished run with nothing waiting is read once, not over and over", async () => {
  const { store, state, calls } = guidanceStore({ steerSnapshot: answer("rejected") });
  state.host.live.tasks = [hosted({ state: "accepted", status: "complete" })];
  store.sync();
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter(([action]) => action === "steerSnapshot").length, 1);
  // Two runs of one request, one still working: the request is read once a pass, for the working one.
  const both = guidanceStore({ steerSnapshot: answer("rejected") });
  both.state.host.live.tasks = [hosted({ state: "accepted", status: "complete" }), { ...hosted({ status: "applying" }), id: other }];
  both.store.sync();
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(both.calls.filter(([action]) => action === "steerSnapshot").length <= 2);
});
