import assert from "node:assert/strict";
import { test } from "node:test";

import {
  askSignal, attention, decideNotices, hostedSignal, keyOf, noticeText, requestSignal, trayReport, TRAY_ITEMS,
  type Signal,
} from "../src/attention.ts";
import { linkAttention, looking } from "../src/attentionLink.ts";
import type { HostedRun, HostRequest } from "../src/model/host.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { apply, newThread, type Thread } from "../src/model/thread.ts";
import type { State, View } from "../src/store.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function thread(id: string, status: string | null, extra: Record<string, unknown> = {}): Thread {
  const fresh = newThread(id, "p1", "Shop", "Do it", 1000);
  return status ? apply(fresh, "thread.task", { task: `task-${id}`, status, ...extra }, 1010) : fresh;
}

function lane(id: string, laneThread: Thread | null, more: Partial<Lane> = {}): Lane {
  return {
    id, threadId: laneThread?.id ?? id, name: id, responsibility: "implement", writes: true, brief: "", dependsOn: [],
    dependsOnLaneIds: [], areas: [], started: !!laneThread, thread: laneThread, ...more,
  };
}

function request(n: number, title: string, lanes: Lane[], more: Partial<Request> = {}): Request {
  return { ...newRequest(uuid(n), "p1", "Shop", title, 1000), title, phase: "active", lanes, ...more };
}

const question = (t: Thread, id: string) =>
  apply(t, "thread.question", { question: id, summary: "Run the migration", reason: "", offersAlwaysAllow: false }, 1020);

const running = (n: number, title = "Revenue chart") => request(n, title, [lane("main", thread(uuid(100 + n), "applying"))]);

test("a running local lane is running, with one agent here and nothing to say", () => {
  const signal = requestSignal(running(1));
  assert.deepEqual([signal.running, signal.needsYou, signal.localAgents, signal.event, signal.signature], [true, false, 1, null, ""]);
  const cloud = requestSignal({ ...running(2), cloud: { share: uuid(9), teamTitle: "Team", plan: false } });
  assert.equal(cloud.localAgents, 0);
  assert.equal(cloud.running, true);
});

test("a plan that waits for approval needs you, but quitting or updating stops nothing of it", () => {
  const plan = thread(uuid(101), "draft", { attention: "planApproval" });
  const signal = requestSignal(request(1, "Filter tests", [lane("main", plan)]));
  assert.deepEqual([signal.needsYou, signal.localAgents], [true, 0]);
  assert.equal(requestSignal(request(1, "Filter tests", [lane("main", question(plan, uuid(501)))])).localAgents, 1, "an agent that asks is at work");
});

test("a question needs you, and another question is a new event", () => {
  const asked = question(thread(uuid(101), "applying"), uuid(501));
  const once = requestSignal(request(1, "Filter tests", [lane("main", asked)]));
  assert.deepEqual([once.needsYou, once.running, once.event, once.localAgents], [true, false, "needsYou", 1]);
  const twice = requestSignal(request(1, "Filter tests", [lane("main", question(asked, uuid(502)))]));
  assert.notEqual(twice.signature, once.signature);
  assert.equal(twice.title, "Filter tests");
});

test("finished means ready for review or failed, only once nothing else still works", () => {
  const review = thread(uuid(101), "needsReview", { files: 2, added: 3, removed: 1 });
  assert.equal(requestSignal(request(1, "A", [lane("main", review)])).event, "needsReview");
  const failed = thread(uuid(102), "failed", { failure: { code: "x", message: "Stopped" } });
  assert.equal(requestSignal(request(1, "A", [lane("main", failed)])).event, "failed");
  const stillWorking = requestSignal(request(1, "A", [lane("a", review), lane("b", thread(uuid(103), "applying"))]));
  assert.deepEqual([stillWorking.event, stillWorking.running], [null, true]);
  const queued = requestSignal(request(1, "A", [lane("a", review), lane("b", null, { dependsOnLaneIds: ["a"] })]));
  assert.equal(queued.event, null);
  assert.equal(requestSignal(request(1, "A", [lane("main", thread(uuid(104), "complete"))])).event, null);
});

test("a publish or rewind blocker needs you", () => {
  const done = thread(uuid(101), "needsReview", { files: 1 });
  const blocked = requestSignal(request(1, "A", [lane("main", done)], { publication: { title: "A", body: "", draft: false, status: "blocked" } }));
  assert.equal(blocked.event, "needsYou");
  const rewind = requestSignal(request(1, "A", [lane("main", done)]), (t) => t === uuid(101));
  assert.equal(rewind.event, "needsYou");
  assert.notEqual(rewind.signature, blocked.signature);
});

const ask = (n: number): HostRequest => ({
  id: uuid(n), share: uuid(9), work: uuid(8), title: "Fix login", projectId: uuid(7), project: "Shop", askerId: uuid(6),
  asker: "Ada", team: "Team", mode: "Auto", modeId: "auto", note: "", isOwn: false, agentId: "", agent: "", backend: null, model: "", reviewers: null,
  expiresAt: "",
});
const hosted = (n: number, more: Partial<HostedRun> = {}): HostedRun => ({
  backend: "claudeCode", run: uuid(n + 1), teamProject: uuid(7), id: uuid(n), request: uuid(n + 2), share: uuid(9), work: uuid(8), projectId: uuid(7),
  project: "Shop", title: "Pricing page", asker: "Ada", team: "Team", mode: "Auto", modeId: "auto", agentId: "", agent: "",
  state: "running", status: null, attention: null, isDraft: false, files: 0, added: 0, removed: 0, model: "", failureCode: null,
  publishHoldup: null, pullRequestUrl: null, pullRequestNumber: null, unavailable: false, answerFailed: false, ...more,
});

test("host asks need you; hosted runs run here and need you only for a question or a blocker", () => {
  assert.deepEqual([askSignal(ask(1)).needsYou, askSignal(ask(1)).event, askSignal(ask(1)).title], [true, "needsYou", "Fix login"]);
  const work = hostedSignal(hosted(10), []);
  assert.deepEqual([work.running, work.needsYou, work.localAgents, work.event], [true, false, 1, null]);
  const asked = hostedSignal(hosted(10), [{ id: uuid(20), task: uuid(10), work: uuid(8), agent: "", summary: "Run", reason: "" }]);
  assert.deepEqual([asked.needsYou, asked.event, asked.localAgents], [true, "needsYou", 1]);
  const finished = hostedSignal(hosted(10, { state: "needsReview" }), []);
  assert.deepEqual([finished.running, finished.localAgents, finished.event], [false, 0, null]);
  assert.equal(hostedSignal(hosted(10, { state: "needsReview", publishHoldup: "signed_out" }), []).event, "needsYou");
});

test("the tray lists what needs you first, counts items and stops at eight", () => {
  const requests: Record<string, Request> = {};
  const order: string[] = [];
  for (let n = 1; n <= 9; n++) {
    requests[uuid(n)] = running(n, `Running ${n}`);
    order.push(uuid(n));
  }
  requests[uuid(10)] = request(10, "Asks", [lane("main", question(thread(uuid(110), "applying"), uuid(600)))]);
  order.push(uuid(10));
  const summary = attention({ order, requests, host: { incoming: [ask(30)], tasks: [hosted(40)], questions: [] } });
  assert.deepEqual([summary.running, summary.needsYou, summary.localAgents], [10, 2, 11]);
  const report = trayReport(summary, true);
  assert.equal(report.items.length, TRAY_ITEMS);
  assert.deepEqual(report.items.slice(0, 3).map((i) => [i.kind, i.title, i.needsYou]),
    [["request", "Asks", true], ["ask", "Fix login", true], ["request", "Running 1", false]]);
  assert.equal(report.hosting, true);
  assert.deepEqual(Object.keys(report.items[0]!).sort(), ["id", "kind", "needsYou", "title"]);
  const empty = trayReport(attention({ order: [], requests: {} }), null);
  assert.deepEqual(empty, { running: 0, needsYou: 0, localAgents: 0, items: [], hosting: null, limits: [], unsaved: false });
  assert.equal(trayReport(summary, null, [], true).unsaved, true, "a restart to update waits for it");
});

function signal(id: number, event: Signal["event"], signature = event ? `${event}:${id}` : ""): Signal {
  return { kind: "request", id: uuid(id), title: `Request ${id}`, needsYou: event === "needsYou", running: false, localAgents: 0, event, signature };
}
const quiet = { enabled: true, looking: new Set<string>() };

test("notices: nothing at first sight, one per new event, never twice, never while looking or switched off", () => {
  const first = decideNotices(null, [signal(1, "needsYou")], quiet);
  assert.deepEqual(first.notices, []);
  // A request seen for the first time says nothing, even when it already needs you (a restored list).
  const added = decideNotices(first.seen, [signal(1, "needsYou"), signal(2, "failed")], quiet);
  assert.deepEqual(added.notices, []);
  const working = decideNotices(added.seen, [signal(1, null), signal(2, "failed")], quiet);
  assert.deepEqual(working.notices, []);
  const asks = decideNotices(working.seen, [signal(1, "needsYou"), signal(2, "failed")], quiet);
  assert.deepEqual(asks.notices, [{ kind: "request", id: uuid(1), title: "Request 1", event: "needsYou" }]);
  assert.deepEqual(decideNotices(asks.seen, [signal(1, "needsYou"), signal(2, "failed")], quiet).notices, []);
  // A second event on the same request is a new notice (Rust replaces the first).
  const again = decideNotices(asks.seen, [signal(1, "needsYou", "needsYou:1,2")], quiet);
  assert.equal(again.notices.length, 1);
  const shown = decideNotices(working.seen, [signal(1, "needsReview")], { enabled: true, looking: new Set([keyOf(signal(1, null))]) });
  assert.deepEqual(shown.notices, []);
  assert.deepEqual(decideNotices(shown.seen, [signal(1, "needsReview")], quiet).notices, []);
  const off = decideNotices(working.seen, [signal(1, "failed")], { enabled: false, looking: new Set() });
  assert.deepEqual(off.notices, []);
  assert.deepEqual(decideNotices(off.seen, [signal(1, "failed")], quiet).notices, []);
});

test("notices are capped and worded with fixed words around the title", () => {
  const before = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [keyOf(signal(i, null)), ""]));
  const many = decideNotices(before, Array.from({ length: 12 }, (_, i) => signal(i, "needsYou")), quiet);
  assert.equal(many.notices.length, TRAY_ITEMS);
  assert.equal(noticeText({ title: "Partial refunds for EU orders", event: "needsYou" }), "Partial refunds for EU orders needs you");
  assert.equal(noticeText({ title: "Filter tests", event: "needsReview" }), "Filter tests is ready for review");
  assert.equal(noticeText({ title: "Revenue chart", event: "failed" }), "Revenue chart failed");
});

const host = (incoming: HostRequest[] = [], tasks: HostedRun[] = []) =>
  ({ live: { incoming, tasks, questions: [] }, supported: true, enabled: false }) as unknown as State["host"];

test("the focused window's view is what the person is looking at", () => {
  const state = (view: View) => ({ view, host: host([ask(30)]) });
  assert.deepEqual([...looking(state({ kind: "thread", id: uuid(1) }), true)], [`request:${uuid(1)}`]);
  assert.deepEqual([...looking(state({ kind: "thread", id: uuid(1) }), false)], []);
  assert.deepEqual([...looking(state({ kind: "asks" }), true)], [`ask:${uuid(30)}`]);
  assert.deepEqual([...looking(state({ kind: "hosted", id: uuid(40) }), true)], [`hosted:${uuid(40)}`]);
  assert.deepEqual([...looking(state({ kind: "new" }), true)], []);
});

test("the link reports changes once, sends notices, and opens what was chosen", async () => {
  let state = {
    account: { signedIn: true, userId: uuid(5), email: null }, localOnly: false, host: host([], [hosted(40)]),
    order: [uuid(1)], requests: { [uuid(1)]: running(1, "Filter tests") }, checkpoints: {},
    notifications: { on: true, available: true }, view: { kind: "new" } as View,
  } as unknown as State;
  const listeners = new Set<() => void>();
  const shown: View[] = [];
  const hostCalls: string[] = [];
  const store = {
    get: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    show: (view: View) => { shown.push(view); },
    hosting: {
      notification: (method: string, params: Record<string, unknown>) => { hostCalls.push(`${method}:${String(params.reason)}`); },
      refresh: async () => { hostCalls.push("refresh"); },
    },
  } as unknown as Parameters<typeof linkAttention>[0];
  const reports: Parameters<Parameters<typeof linkAttention>[1]["report"]>[0][] = [];
  const link = linkAttention(store, { report: async (report) => { reports.push(report); }, focused: () => false });
  const change = (next: Partial<State>) => { state = { ...state, ...next }; for (const l of listeners) l(); };

  link.update();
  link.update();
  assert.equal(reports.length, 1);
  assert.deepEqual([reports[0]!.running, reports[0]!.localAgents, reports[0]!.hosting, reports[0]!.notices], [2, 2, false, []]);

  const asked = request(1, "Filter tests", [lane("main", question(thread(uuid(101), "applying"), uuid(501)))]);
  change({ requests: { [uuid(1)]: asked } });
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1]!.notices, [{ kind: "request", id: uuid(1), title: "Filter tests", event: "needsYou" }]);
  assert.deepEqual([reports[1]!.needsYou, reports[1]!.items[0]!.needsYou], [1, true]);

  change({ localOnly: true });
  assert.equal(reports.at(-1)!.hosting, null);

  link.open("request", uuid(1));
  link.open("request", uuid(99));
  link.open("ask", uuid(30));
  link.open("hosted", uuid(40));
  link.open("hosted", uuid(41));
  assert.deepEqual(shown, [{ kind: "thread", id: uuid(1) }, { kind: "asks" }, { kind: "hosted", id: uuid(40) }]);

  await link.hosting({ ok: false, reason: "signedOut" });
  await link.hosting({ ok: false, reason: "bridgeRunning" });
  await link.hosting({ ok: true });
  assert.deepEqual(hostCalls, ["host.error:signedOut", "refresh", "refresh", "refresh"]);
  assert.deepEqual(shown.slice(3), [{ kind: "settings", section: "hosting" }, { kind: "settings", section: "hosting" }]);
});

test("a bot that wrote a new message gives its name and fixed words, once, and never counts as an agent at work", async () => {
  const { botSignal, decideNotices, noticeText, attention } = await import("../src/attention.ts");
  const { parseLocalBots } = await import("../src/model/localBots.ts");
  const bot = (extra: Record<string, unknown>) => parseLocalBots({ bots: [{
    id: "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f", name: "CI watch", state: "idle", unread: 0, runsToday: 0, ...extra,
  }] })[0]!;
  const quiet = bot({ lastRunAt: 1, lastOutcome: "quiet" });
  const wrote = bot({ lastRunAt: 2, lastOutcome: "message", unread: 1 });
  const running = bot({ state: "running", lastRunAt: 2, lastOutcome: "message", unread: 1 });
  assert.equal(botSignal(quiet).event, null);
  const summary = attention({ order: [], requests: {}, bots: [running] });
  assert.deepEqual([summary.running, summary.localAgents, summary.needsYou], [0, 0, 0]);
  const first = decideNotices(null, [botSignal(quiet)], { enabled: true, looking: new Set() });
  const next = decideNotices(first.seen, [botSignal(wrote)], { enabled: true, looking: new Set() });
  assert.deepEqual(next.notices, [{ kind: "bot", id: wrote.id, title: "CI watch", event: "botUpdate" }]);
  assert.equal(noticeText(next.notices[0]!), "CI watch has an update");
  // The same message again sends nothing; switched off or looking at its home sends nothing.
  assert.deepEqual(decideNotices(next.seen, [botSignal(wrote)], { enabled: true, looking: new Set() }).notices, []);
  assert.deepEqual(decideNotices(first.seen, [botSignal(wrote)], { enabled: false, looking: new Set() }).notices, []);
  assert.deepEqual(decideNotices(first.seen, [botSignal(wrote)], { enabled: true, looking: new Set([`bot:${wrote.id}`]) }).notices, []);
});

test("Quit counts working agents, including one still working alongside a retained result", () => {
  const review = hosted(1, { state: "readyForReview", status: { word: "Needs review", tone: "review" } });
  const count = (tasks: HostedRun[]) => trayReport(attention({ order: [], requests: {}, host: { incoming: [], tasks, questions: [] } }), true).localAgents;
  assert.equal(count([review]), 0);
  assert.equal(count([review, hosted(2, { state: "executing" })]), 1);
  for (const state of ["accepted", "undone", "undoConflict", "interrupted", "cancelled", "stoppedByGuard", "readyForReview"]) {
    assert.equal(count([hosted(1, { state })]), 0);
  }
  // Still working: the agent's turn, a refinement, an undo and a publish step.
  for (const state of ["executing", "refining", "undoing", "publishing"]) assert.equal(count([hosted(1, { state })]), 1);
});
