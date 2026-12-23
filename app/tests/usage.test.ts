// Windows are calendar days in this computer's own time zone; pin one with a daylight-saving change so the boundaries
// are tested where 24-hour steps would be wrong.
process.env.TZ = "America/New_York";

import assert from "node:assert/strict";
import { test } from "node:test";

import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread, type Thread } from "../src/model/thread.ts";
import {
  agentDayWords, agentsInWindow, agentsToday, cloudCostWords, costCell, dollarWords, durationWords, extraWords, keptUsage, laneWords, localUsage, parseCalls, parseUsage, reportedWords, reviewCostsOf, requestCost, requestWords, resetWords, usedToday,
  stepWords, teamCloudUsage, totalsWords, usageFromRestore, usageTotals, windowStart, type Invocation, type LaneUsage,
} from "../src/model/usage.ts";
import { createUsage } from "../src/usageStore.ts";

const T = (n: number) => `0000000${n}-1111-4111-8111-111111111111`;
const R = (n: number) => `0000000${n}-2222-4222-8222-222222222222`;
const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const NOW = new Date(2026, 11, 19, 15, 30).getTime();
const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).getTime();

function task(files: number, model = "claude-sonnet-5-5") {
  return { task: "k", title: null, state: "complete", status: "complete", attention: null, isDraft: false, failure: null, files, added: 1, removed: 0, model, plan: null };
}

function lane(thread: string, name: string, start: number, files: number | null, extra: Partial<Lane> = {}, threadExtra: Partial<Thread> = {}): Lane {
  const base = newThread(thread, "p1", "acme", "Do it", start);
  return {
    id: name.toLowerCase(), threadId: thread, name, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true, thread: { ...base, task: files === null ? null : task(files), ...threadExtra }, ...extra,
  };
}

function request(id: string, start: number, lanes: Lane[], extra: Partial<Request> = {}): Request {
  return { ...newRequest(id, "p1", "acme", "Partial refunds for EU orders", start), title: "Partial refunds", phase: "active", lanes, ...extra };
}

test("the engine's usage is narrowed, and a figure it didn't send stays unknown", () => {
  assert.deepEqual(parseUsage({ activeMs: 90_000, costUSD: 0.42, turns: 3 }), { activeMs: 90_000, costUSD: 0.42, turns: 3, invocations: [] });
  assert.deepEqual(parseUsage({}), { activeMs: null, costUSD: null, turns: null, invocations: [] });
  assert.deepEqual(parseUsage({ activeMs: -1, costUSD: "1", turns: 1.5 }), { activeMs: null, costUSD: null, turns: null, invocations: [] });
  assert.equal(parseUsage(null), null);
  assert.equal(parseUsage([1]), null);
  const usage = parseUsage({ invocations: [{ model: "claude-opus-5-5", step: "plan", startedAt: 1, durationMs: 2_000, costUSD: null }, "x", null] })!;
  assert.deepEqual(usage.invocations, [{ model: "claude-opus-5-5", step: "plan", startedAt: 1, durationMs: 2_000, costUSD: null }]);
});

test("restore's lanes say whether this engine reports usage", () => {
  const live = (thread: string, usage?: unknown) => ({ status: "live", lane: { thread, ...(usage === undefined ? {} : { usage }) } });
  const read = usageFromRestore({ engine: true, lanes: { [T(1)]: live(T(1).toUpperCase(), { activeMs: 1_000, costUSD: null }), [T(2)]: { status: "gone" } },
    orphans: [{ thread: T(3), usage: { activeMs: 5 } }] });
  assert.equal(read.engine, "reports");
  assert.deepEqual(Object.keys(read.lanes).sort(), [T(1), T(3)], "keys are lowercase; gone lanes carry nothing");
  assert.equal(usageFromRestore({ engine: true, lanes: { [T(1)]: live(T(1)) }, orphans: [] }).engine, "older");
  assert.equal(usageFromRestore({ engine: true, lanes: {}, orphans: [] }).engine, "unknown", "no lane to tell by");
  assert.equal(usageFromRestore({ engine: false, lanes: {} }).engine, "unavailable");
  assert.equal(usageFromRestore(null).engine, "unavailable");
});

test("windows start at local midnight, counting calendar days across a daylight-saving change", () => {
  assert.equal(windowStart("today", NOW), new Date(2026, 11, 19).getTime());
  assert.equal(windowStart("week", NOW), new Date(2026, 11, 13).getTime());
  assert.equal(windowStart("month", NOW), new Date(2026, 10, 20).getTime());
  const march = new Date(2026, 2, 10, 12).getTime(); // clocks went forward on March 8
  assert.equal(windowStart("week", march), new Date(2026, 2, 4).getTime());
  assert.notEqual(windowStart("week", march), windowStart("today", march) - 6 * 86_400_000, "not six 24-hour steps");
});

test("a request counts in the window it started in, from midnight to now", () => {
  const requests = [
    request(R(1), at(19, 0), [lane(T(1), "Claude", at(19, 0), 2)]),
    request(R(2), at(18, 23), [lane(T(2), "Claude", at(18, 23), 1)]),
    request(R(3), at(13, 0), [lane(T(3), "Claude", at(13, 0), 1)]),
    request(R(4), at(12, 23), [lane(T(4), "Claude", at(12, 23), 1)]),
  ];
  const ids = (window: "today" | "week" | "month") => localUsage(requests, {}, window, NOW).map((line) => line.requestId);
  assert.deepEqual(ids("today"), [R(1)], "midnight itself is today");
  assert.deepEqual(ids("week"), [R(1), R(2), R(3)], "newest first; the sixth day back starts at its midnight");
  assert.deepEqual(ids("month"), [R(1), R(2), R(3), R(4)]);
});

test("with the engine's usage: agent time, turns, files and the cost an agent reported", () => {
  const usage: Record<string, LaneUsage> = {
    [T(1)]: { activeMs: 120_000, costUSD: 0.42, turns: 3, invocations: [] },
    [T(2)]: { activeMs: 60_000, costUSD: null, turns: 1, invocations: [] },
  };
  const requests = [request(R(1), at(19), [lane(T(1), "API", at(19), 3), lane(T(2), "Dialog", at(19), 2, { agent: "codex" }, { agent: "codex" })])];
  const [line] = localUsage(requests, usage, "today", NOW);
  assert.equal(line!.activeMs, 180_000);
  assert.equal(line!.files, 5);
  assert.equal(line!.costUSD, 0.42, "summed only over lanes that reported");
  assert.equal(line!.reported, 1);
  assert.equal(requestWords(line!), "2 agents · 5 files");
  assert.equal(laneWords(line!.lanes[0]!), "Claude Code · Sonnet 5.5 · 3 turns · 3 files");
  assert.deepEqual(costCell(line!.lanes), { figure: "$0.42", by: "reported by Claude Code" });
  assert.equal(costCell([line!.lanes[1]!]), null, "no figure: the cell says the subscription, never 0");
  const totals = usageTotals([line!]);
  assert.deepEqual(totals, { requests: 1, agents: 2, activeMs: 180_000, timed: 2, files: 5, costUSD: 0.42, reported: 1, planningUSD: null, coordinatorUSD: null, reviewUSD: null });
  assert.deepEqual(totalsWords(totals), ["1 request", "2 agents", "3 min of agent time", "5 files changed"]);
  assert.deepEqual(reportedWords(totals), { figure: "$0.42 reported by agents", of: "1 of 2 agents reported a cost", extra: null });
});

test("a freed race lane keeps the cost it reported, so every agent that reported counts", () => {
  // The engine still lists the winner; the losers were freed, their figures kept on their lanes when they went.
  const usage: Record<string, LaneUsage> = { [T(1)]: { activeMs: 60_000, costUSD: 0.5, turns: 2, invocations: [] } };
  const kept = (cost: number) => ({ gone: "copy" as const, usage: { activeMs: 30_000, costUSD: cost, turns: 1 } });
  const requests = [request(R(1), at(19), [lane(T(1), "Claude", at(19), 1), lane(T(2), "Codex", at(19), 1, kept(0.25)),
    lane(T(3), "Gemini", at(19), 1, kept(0.125)), lane(T(4), "Claude 2", at(19), 1, kept(0.125))])];
  const totals = usageTotals(localUsage(requests, usage, "today", NOW));
  assert.equal(totals.costUSD, 1);
  assert.equal(reportedWords(totals)!.of, "4 of 4 agents reported a cost");
  // The engine's own figure wins while it still lists the lane.
  const listed = usageTotals(localUsage(requests, { ...usage, [T(2)]: { activeMs: 1, costUSD: 2, turns: 1, invocations: [] } }, "today", NOW));
  assert.equal(listed.costUSD, 2.75);
  // Only what was reported is kept; nothing reported keeps nothing.
  assert.deepEqual(keptUsage({ activeMs: 5, costUSD: 0.1, turns: 1, invocations: [{ model: "m" }] }), { activeMs: 5, costUSD: 0.1, turns: 1 });
  assert.equal(keptUsage({ invocations: [] }), null);
  assert.equal(keptUsage("x"), null);
});

test("what planning cost counts once, for a plan across projects and for one that started one agent", () => {
  const usage: Record<string, LaneUsage> = { [T(1)]: { activeMs: 60_000, costUSD: 0.5, turns: 2, invocations: [] } };
  // Planned twice (the first try failed), then one agent; and a plan across projects, which has no lane of its own.
  const one = request(R(1), at(19), [lane(T(1), "Claude", at(19), 1)], { planCosts: [{ at: at(18), costUSD: 9 }, { at: at(19), costUSD: 0.01 }, { at: at(19, 11), costUSD: 0.02 }] });
  const across = request(R(2), at(19), [], { planCosts: [{ at: at(19), costUSD: 0.2 }] });
  const lines = localUsage([one, across], usage, "today", NOW);
  assert.deepEqual(lines.map((line) => [line.requestId, line.extras.map(({ label, costUSD }) => [label, costUSD])]).sort(),
    [[R(1), [["Planning", 0.01], ["Planning", 0.02]]], [R(2), [["Planning", 0.2]]]]);
  const totals = usageTotals(lines);
  assert.equal(totals.costUSD!.toFixed(2), "0.73");
  assert.equal(reportedWords(totals)!.extra, "Includes $0.23 for planning");
  assert.equal(extraWords({ planningUSD: 0.23, coordinatorUSD: 0.4, reviewUSD: 0.12 }), "Includes $0.23 for planning, $0.40 for coordinators and $0.12 for AI reviews");
  // The status bar, the agent's card and a goal's spending count it too.
  assert.equal(agentsToday([one, across], usage, NOW)[0]!.costUSD!.toFixed(2), "0.73");
  assert.equal(agentsInWindow(lines)[0]!.planningUSD!.toFixed(2), "0.23");
  assert.equal(requestCost(across, {}).dollars, 0.2);
  // Removed from the list, its figures go with it, as its lanes', coordinator's and reviews' do.
  assert.equal(usageTotals(localUsage([one], usage, "today", NOW)).planningUSD!.toFixed(2), "0.03");
});

test("a coordinator's own run and AI reviews count in the cost, named as what they were", () => {
  const usage: Record<string, LaneUsage> = { [T(1)]: { activeMs: 60_000, costUSD: 0.5, turns: 2, invocations: [] } };
  const coordinated = request(R(1), at(19), [lane(T(1), "Schema", at(19), 1, { reviewCosts: [{ at: at(19, 11), costUSD: 0.12 }, { at: at(18), costUSD: 9 }] })], {
    coordinator: { id: "c", agents: ["claudeCode"], limits: { lanes: 4, messages: 20, minutes: 60 }, model: null, state: "ended", startedAt: at(19), endedAt: at(19, 12),
      used: { lanes: 1, messages: 0 }, entries: [], end: { reason: null, succeeded: true, usage: { costUSD: 0.4 } } } as never,
  });
  // A coordinator that started no lane still counts.
  const alone = request(R(2), at(19), [], { coordinator: { ...coordinated.coordinator!, endedAt: at(19, 13) } });
  const lines = localUsage([coordinated, alone], usage, "today", NOW);
  assert.equal(lines.length, 2);
  const line = lines.find((each) => each.requestId === R(1))!;
  assert.deepEqual(line.extras.map((extra) => [extra.kind, extra.label, extra.costUSD]), [["coordinator", "Coordinator", 0.4], ["aiReview", "AI review of Schema", 0.12]]);
  assert.equal(line.costUSD, 1.02, "yesterday's review isn't in today's window");
  const totals = usageTotals(lines);
  assert.equal(totals.costUSD, 1.42);
  assert.equal(totals.coordinatorUSD, 0.8);
  assert.equal(totals.reviewUSD, 0.12);
  assert.deepEqual(reportedWords(totals), { figure: "$1.42 reported by agents", of: "1 of 1 agent reported a cost", extra: "Includes $0.80 for coordinators and $0.12 for AI reviews" });
  assert.equal(extraWords({ planningUSD: null, coordinatorUSD: null, reviewUSD: null }), null);
  // The status bar's day and the page's agent cards count them for the agent that ran them.
  const [day] = agentsToday([coordinated], usage, NOW);
  assert.deepEqual(day, { agent: "claudeCode", activeMs: 60_000, costUSD: 1.02, planningUSD: null, coordinatorUSD: 0.4, reviewUSD: 0.12 });
  assert.equal(agentDayWords(day!), "Claude Code · 1 min · $1.02 reported · including $0.40 for coordinators and $0.12 for AI reviews");
  const [card] = agentsInWindow(lines);
  assert.equal(card!.costUSD, 1.42);
  assert.equal(card!.reported, 1);
  // The status bar counts up to now, not to its last read: a review or coordinator that ended after it counts at once.
  assert.deepEqual(usedToday([coordinated], usage, null, NOW), []);
  const readAt = at(19, 11) + 30 * 60_000;
  assert.equal(agentsToday([coordinated], usage, readAt)[0]!.costUSD, 0.62, "up to the read, the coordinator that ended at 12:00 was missed");
  assert.deepEqual(usedToday([coordinated], usage, readAt, NOW), [day]);
  // Saved review costs are checked.
  assert.deepEqual(reviewCostsOf([{ at: 5, costUSD: 0.1 }, { at: -1, costUSD: 1 }, { at: 6, costUSD: "x" }, "y"]), [{ at: 5, costUSD: 0.1 }]);
});

test("without the engine's usage: no time, no cost, turns from recorded checkpoints", () => {
  const items = [{ kind: "turn" as const, id: "t1", thread: T(1), number: 1 }, { kind: "turn" as const, id: "t2", thread: T(1), number: 2 }];
  const base = lane(T(1), "Claude", at(19), 4);
  const requests = [request(R(1), at(19), [{ ...base, thread: { ...base.thread!, items: [...base.thread!.items, ...items] } }])];
  const [line] = localUsage(requests, {}, "today", NOW);
  assert.equal(line!.lanes[0]!.turns, 2);
  assert.equal(line!.activeMs, null);
  assert.equal(line!.costUSD, null);
  const totals = usageTotals([line!]);
  assert.deepEqual(totalsWords(totals), ["1 request", "1 agent", "4 files changed"], "agent time is left out, never guessed");
  assert.equal(reportedWords(totals), null);
});

test("mixed: time from some agents says how many; invocations give time and models when the totals don't", () => {
  const usage: Record<string, LaneUsage> = {
    [T(1)]: { activeMs: null, costUSD: null, turns: null, invocations: [
      { model: "claude-opus-5-5", step: "plan", startedAt: at(19), durationMs: 30_000, costUSD: 0.1 },
      { model: "claude-sonnet-5-5", step: "execute", startedAt: at(19), durationMs: 45_000, costUSD: 0.2 },
    ] },
  };
  const requests = [request(R(1), at(19), [lane(T(1), "A", at(19), null), lane(T(2), "B", at(19), 1)])];
  const [line] = localUsage(requests, usage, "today", NOW);
  assert.equal(line!.lanes[0]!.activeMs, 75_000);
  assert.deepEqual(line!.lanes[0]!.models, ["claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.equal(line!.lanes[0]!.files, null, "no task yet: files unknown");
  assert.deepEqual(totalsWords(usageTotals([line!])), ["1 request", "2 agents", "1 min of agent time from 1 of 2 agents", "1 file changed"]);
});

test("cloud requests, cloud lanes and lanes that never started are not this computer's", () => {
  const cloudLane = lane(T(2), "Cloud", at(19), 1, { cloud: { agentId: "a", backend: "claude_code", capMilli: 200_000, model: null, integration: false } });
  const waiting = { ...lane(T(3), "Later", at(19), 1), started: false };
  const requests = [
    request(R(1), at(19), [lane(T(1), "Here", at(19), 1), cloudLane, waiting]),
    request(R(2), at(19), [lane(T(4), "Run", at(19), 1)], { cloud: { share: SHARE, teamTitle: "Acme", plan: false } }),
  ];
  const lines = localUsage(requests, {}, "today", NOW);
  assert.deepEqual(lines.map((l) => l.lanes.map((x) => x.name)), [["Here"]]);
});

test("words: time, dollars to the cent, Vix rounded up, the month's reset", () => {
  assert.equal(durationWords(0), "0 s");
  assert.equal(durationWords(44_600), "45 s");
  assert.equal(durationWords(12 * 60_000 + 20_000), "12 min");
  assert.equal(durationWords(72 * 60_000), "1 h 12 min");
  assert.equal(durationWords(120 * 60_000), "2 h");
  assert.equal(dollarWords(1.844), "$1.84");
  assert.equal(dollarWords(1.845), "$1.85");
  assert.equal(dollarWords(0), "$0.00");
  assert.equal(dollarWords(0.004), "under $0.01");
  assert.equal(dollarWords(1234.5), "$1,234.50");
  assert.equal(cloudCostWords(12_340), "12.4 Vix");
  assert.equal(cloudCostWords(1), "0.1 Vix");
  assert.equal(cloudCostWords(null), "No Vix reported yet");
  assert.equal(resetWords("December"), "Resets on January 1");
  assert.equal(resetWords("June"), "Resets on July 1");
  assert.equal(resetWords("Smarch"), null);
  assert.equal(costCell([{ agent: "claude_code", costUSD: 0.1 }, { agent: "codex", costUSD: 0.2 }])!.by, "reported by the agents");
});

test("a team's cloud requests this month, with the Vix their runs reported", () => {
  const cloud = { share: SHARE, teamTitle: "Acme", plan: false };
  const run = (thread: string, costMilli: number | null) =>
    lane(thread, "Run", at(19), 1, {}, { cloud: { costMilli } as unknown as NonNullable<Thread["cloud"]> });
  const requests = [
    request(R(1), at(18), [run(T(1), 12_340), run(T(2), null)], { cloud }),
    request(R(2), at(19), [run(T(3), null)], { cloud }),
    request(R(3), new Date(2026, 10, 30).getTime(), [run(T(4), 5_000)], { cloud }),
    request(R(4), at(19), [run(T(5), 5_000)], { cloud: { ...cloud, share: "other" } }),
  ];
  const lines = teamCloudUsage(requests, SHARE, NOW);
  assert.deepEqual(lines.map((l) => [l.requestId, l.runs, l.costMilli]), [[R(2), 1, null], [R(1), 2, 12_340]]);
});

test("the store reads usage once at a time, and a failed read leaves the engine unasked", async () => {
  let calls = 0;
  const usage = createUsage({ now: () => 7, restoreRequests: async () => { calls += 1; return { engine: true, lanes: { [T(1)]: { status: "live", lane: { thread: T(1), usage: { activeMs: 3 } } } } }; } });
  let heard = 0;
  usage.subscribe(() => { heard += 1; });
  await Promise.all([usage.load(), usage.load()]);
  assert.equal(calls, 1);
  assert.equal(usage.get().engine, "reports");
  assert.equal(usage.get().lanes[T(1)]!.activeMs, 3);
  assert.equal(usage.get().loadedAt, 7);
  assert.ok(heard >= 2);
  // A turn that ends while a read runs isn't in that read: it asks for one more, shared by every such caller.
  await Promise.all([usage.load(), usage.load(true), usage.load(true), usage.load()]);
  assert.equal(calls, 3, "one read under way, then one more");
  const failing = createUsage({ now: () => 9, restoreRequests: async () => { throw new Error("no"); } });
  await failing.load();
  assert.deepEqual([failing.get().engine, failing.get().loading], ["unavailable", false]);
  const none = createUsage({ now: () => 1 });
  await none.load();
  assert.equal(none.get().engine, "unavailable");
});

test("the engine's usage word comes with its status; only without one are the lanes the sign", () => {
  const live = { status: "live", lane: { thread: T(1) } };
  // An engine that says usageV1 reports usage even when no lane carries any yet; one that doesn't is older.
  assert.equal(usageFromRestore({ engine: true, lanes: {}, orphans: [] }, "available").engine, "reports");
  assert.equal(usageFromRestore({ engine: true, lanes: { [T(1)]: live }, orphans: [] }, "engine").engine, "older");
  assert.equal(usageFromRestore({ engine: false, lanes: {} }, "available").engine, "unavailable", "an engine that didn't answer");
  assert.equal(usageFromRestore({ engine: true, lanes: { [T(1)]: live }, orphans: [] }, undefined).engine, "older");
});

const call = (startedAt: number, durationMs: number | null, costUSD: number | null, step = "execute"): Invocation =>
  ({ model: "claude-sonnet-5-5", step, startedAt, durationMs, costUSD });

test("a lane's calls are read newest first, in plain step words", () => {
  const calls = parseCalls({ thread: T(1), invocations: [call(1, 10, null), call(5, 20, 0.1, "analyze"), "x"], turns: 2, costUSD: 0.1, agent: "claudeCode" })!;
  assert.deepEqual(calls.map((c) => c.startedAt), [5, 1]);
  assert.equal(parseCalls({ turns: 1 }), null);
  assert.equal(parseCalls(null), null);
  assert.equal(stepWords("analyze"), "Planning");
  assert.equal(stepWords("execute"), "Making changes");
  assert.equal(stepWords("somethingNew"), "somethingNew");
  assert.equal(stepWords(null), "A call");
});

test("with a lane's calls, time and cost go to the days the calls ran", () => {
  const usage: Record<string, LaneUsage> = { [T(1)]: { activeMs: 600_000, costUSD: 3, turns: 3, invocations: [] } };
  // Started six days before today; one call then, two today.
  const requests = [request(R(1), at(13, 9), [lane(T(1), "Claude", at(13, 9), 4)])];
  const calls = { [T(1)]: [call(at(19, 11), 120_000, 0.5), call(at(19, 10), 60_000, null), call(at(13, 9), 420_000, 2.5)] };
  // Without the calls the request counts on the day it started, with its whole figures.
  assert.deepEqual(localUsage(requests, usage, "today", NOW), []);
  const [week] = localUsage(requests, usage, "week", NOW);
  assert.equal(week!.activeMs, 600_000);
  // With them, today has the two calls of today, and the week all three.
  const [today] = localUsage(requests, usage, "today", NOW, calls);
  assert.equal(today!.requestId, R(1));
  assert.equal(today!.activeMs, 180_000);
  assert.equal(today!.costUSD, 0.5);
  assert.equal(today!.lanes[0]!.calls!.length, 2);
  const [all] = localUsage(requests, usage, "week", NOW, calls);
  assert.equal(all!.activeMs, 600_000);
  assert.equal(all!.costUSD, 3);
  // A window with no call of a request started before it leaves it out.
  const quiet = { [T(1)]: [call(at(13, 9), 420_000, 2.5)] };
  assert.deepEqual(localUsage(requests, usage, "today", NOW, quiet), []);
});

test("the store reads a lane's calls only when asked, and a failed read keeps what it had", async () => {
  const asked: string[] = [];
  let fail = false;
  const store = createUsage({
    restoreRequests: async () => ({ engine: true, lanes: {}, orphans: [] }),
    usage: async (thread) => {
      asked.push(thread);
      if (fail) throw { reason: "threadNotFound", message: "x" };
      return { thread, invocations: [call(1, 10, null)], turns: 1, costUSD: null, agent: "claudeCode" };
    },
    now: () => NOW,
  });
  store.setEngineWord("available");
  await store.load();
  assert.equal(store.get().engine, "reports");
  assert.deepEqual(asked, [], "nothing is read for every lane on open");
  await store.readCalls(T(1));
  assert.deepEqual(asked, [T(1)]);
  assert.equal(store.get().calls[T(1)]!.calls!.length, 1);
  fail = true;
  await store.readCalls(T(1));
  assert.deepEqual([store.get().calls[T(1)]!.failed, store.get().calls[T(1)]!.calls!.length], [true, 1]);
});

test("the status bar: each agent's day, only from what it reported, from local midnight", () => {
  const usage: Record<string, LaneUsage> = {
    [T(1)]: { activeMs: 41 * 60_000, costUSD: 1.2, turns: 3, invocations: [] },
    [T(2)]: { activeMs: 7 * 60_000, costUSD: null, turns: 1, invocations: [] },
    [T(3)]: { activeMs: null, costUSD: null, turns: null, invocations: [] },
    [T(4)]: { activeMs: 30 * 60_000, costUSD: 4, turns: 2, invocations: [] },
    [T(5)]: { activeMs: 60_000, costUSD: 0.05, turns: 1, invocations: [] },
  };
  const requests = [
    request(R(1), at(19, 9), [
      lane(T(1), "API", at(19, 9), 1),
      lane(T(2), "Tests", at(19, 9), 1, { agent: "codex" }, { agent: "codex" }),
      lane(T(3), "Dialog", at(19, 9), 1, { agent: "gemini" }, { agent: "gemini" }),
    ]),
    // Yesterday, a minute before midnight: not today's.
    request(R(2), new Date(2026, 11, 18, 23, 59).getTime(), [lane(T(4), "Old", new Date(2026, 11, 18, 23, 59).getTime(), 1)]),
    // Just after midnight: today's, and Claude Code's figures add up.
    request(R(3), new Date(2026, 11, 19, 0, 0, 30).getTime(), [lane(T(5), "Early", new Date(2026, 11, 19, 0, 0, 30).getTime(), 1)]),
  ];
  const days = agentsToday(requests, usage, NOW);
  assert.deepEqual(days, [
    { agent: "claudeCode", activeMs: 42 * 60_000, costUSD: 1.25, planningUSD: null, coordinatorUSD: null, reviewUSD: null },
    { agent: "codex", activeMs: 7 * 60_000, costUSD: null, planningUSD: null, coordinatorUSD: null, reviewUSD: null },
  ], "Gemini CLI reported nothing, so it isn't shown; yesterday's request isn't counted");
  assert.equal(agentDayWords(days[0]!), "Claude Code · 42 min · $1.25 reported");
  assert.equal(agentDayWords(days[1]!), "Codex · 7 min", "no cost reported: no cost shown, never $0");
  assert.deepEqual(agentsToday(requests, {}, NOW), [], "an engine that reports nothing hides the line");
  assert.deepEqual(agentsToday(requests, usage, new Date(2026, 11, 20, 0, 1).getTime()), [], "the next day starts empty");
});

test("the page's agents: each agent's lanes, time, files and the cost it reported in the window, busiest first", () => {
  const lane = (agent: "claudeCode" | "codex", activeMs: number | null, costUSD: number | null, files: number | null) =>
    ({ threadId: "t", name: "n", agent, model: null, startedAt: 0, turns: null, activeMs, files, costUSD, models: [], calls: null });
  const line = (lanes: ReturnType<typeof lane>[]) =>
    ({ requestId: "r", title: "t", projectName: "p", startedAt: 0, lanes, extras: [], activeMs: null, files: null, costUSD: null, reported: 0 });
  const agents = agentsInWindow([
    line([lane("codex", 60_000, null, 2), lane("claudeCode", 120_000, 1.5, 3)]),
    line([lane("claudeCode", null, 0.25, null), lane("codex", null, null, null)]),
  ]);
  assert.deepEqual(agents, [
    { agent: "claudeCode", lanes: 2, activeMs: 120_000, timed: 1, files: 3, costUSD: 1.75, reported: 2, planningUSD: null, coordinatorUSD: null, reviewUSD: null },
    { agent: "codex", lanes: 2, activeMs: 60_000, timed: 1, files: 2, costUSD: null, reported: 0, planningUSD: null, coordinatorUSD: null, reviewUSD: null },
  ]);
  // Nothing ran: no agent, never a zero made up for one.
  assert.deepEqual(agentsInWindow([]), []);
});
