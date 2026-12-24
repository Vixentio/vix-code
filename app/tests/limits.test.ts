process.env.TZ = "America/New_York";

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agoWords, creditWords, currentWindows, limitLines, meterWords, nextReset, panelRows, parseLimits, percent, pressing, signInLimits, standWords, stateWords,
  statusMeters, untilWords, windowName, windowTone, windowWords, type AgentLimitRead,
} from "../src/model/limits.ts";
import { createLimits } from "../src/limitsStore.ts";
import { usagePlaces } from "../src/ui/usagePlaces.ts";

const NOW = new Date(2026, 11, 20, 14, 0).getTime();
const H = 3_600_000;

const answer = {
  agents: [
    { agent: "claudeCode", state: "reported", windows: [
      { id: "five_hour", minutes: 300, usedPercent: 41.5, status: "allowed", resetsAt: NOW + 2 * H, observedAt: NOW - 60_000 },
      { id: "seven_day", minutes: 10080, usedPercent: 83, status: "allowed_warning", resetsAt: NOW + 50 * H, observedAt: NOW - 60_000 },
    ] },
    { agent: "codex", state: "signedOut", windows: [] },
    { agent: "gemini", state: "notReported", windows: [] },
  ],
};

test("the engine's answer is read as it reported, bounded and never guessed", () => {
  const reads = parseLimits(answer);
  assert.deepEqual(reads.map((r) => [r.agent, r.state, r.windows.length]), [["claudeCode", "reported", 2], ["codex", "signedOut", 0], ["gemini", "notReported", 0]]);
  assert.deepEqual(reads[0]!.windows[1], { id: "seven_day", minutes: 10080, usedPercent: 83, status: "warning", resetsAt: NOW + 50 * H, observedAt: NOW - 60_000 });
  // Fields the agent didn't report stay unknown; odd values are dropped, not clamped.
  const odd = parseLimits({ agents: [
    { agent: "claudeCode", state: "reported", windows: [{ id: "five_hour", usedPercent: 140, status: "maybe", resetsAt: -4, observedAt: NOW }, { id: "has space", observedAt: NOW }, { id: "x" }] },
    { agent: "Bad Agent", state: "reported", windows: [] },
    { agent: "codex", state: "whatever", windows: [{ id: "a", observedAt: NOW }] },
    { agent: "codex", state: "reported" },
  ] });
  assert.deepEqual(odd, [
    { agent: "claudeCode", state: "reported", windows: [{ id: "five_hour", minutes: null, usedPercent: null, status: null, resetsAt: null, observedAt: NOW }] },
    { agent: "codex", state: "unavailable", windows: [] },
  ]);
  // "reported" with nothing readable is nothing reported.
  assert.equal(parseLimits({ agents: [{ agent: "codex", state: "reported", windows: [{ id: "" }] }] })[0]!.state, "notReported");
  assert.deepEqual(parseLimits(null), []);
  assert.deepEqual(parseLimits({ agents: "no" }), []);
});

test("windows are named by their length and model, and a reset window is dropped", () => {
  assert.equal(windowName({ id: "five_hour", minutes: 300 }), "5-hour");
  assert.equal(windowName({ id: "seven_day", minutes: 10080 }), "Weekly");
  assert.equal(windowName({ id: "seven_day_opus", minutes: 10080 }), "Weekly · Opus");
  assert.equal(windowName({ id: "default:primary:1440m", minutes: 1440 }), "1-day");
  assert.equal(windowName({ id: "odd", minutes: 45 }), "45-minute");
  assert.equal(windowName({ id: "odd", minutes: null }), "Limit");
  const read: AgentLimitRead = { agent: "claudeCode", state: "reported", windows: [
    { id: "a", minutes: 300, usedPercent: 5, status: null, resetsAt: NOW - 1, observedAt: NOW - H },
    { id: "b", minutes: 300, usedPercent: 5, status: null, resetsAt: null, observedAt: NOW - H },
  ] };
  assert.deepEqual(currentWindows(read, NOW).map((w) => w.id), ["b"]);
  assert.deepEqual(currentWindows(undefined, NOW), []);
});

test("tone and words come only from what the agent said", () => {
  const w = { id: "five_hour", minutes: 300, usedPercent: 41.5, status: "allowed" as const, resetsAt: NOW + 3 * H, observedAt: NOW };
  assert.equal(windowTone(w), "ok");
  assert.equal(windowTone({ ...w, usedPercent: 80 }), "warning");
  assert.equal(windowTone({ ...w, usedPercent: null, status: "warning" }), "warning");
  assert.equal(windowTone({ ...w, usedPercent: 12, status: "rejected" }), "reached");
  assert.equal(windowTone({ ...w, usedPercent: 100, status: null }), "reached");
  assert.equal(windowWords(w, NOW, "used", "en-US"), "42 % used · resets 5:00 PM");
  assert.equal(windowWords({ ...w, usedPercent: null, status: "rejected" }, NOW, "used", "en-US"), "Limit reached · resets 5:00 PM");
  assert.equal(windowWords({ ...w, usedPercent: 100, status: "rejected", resetsAt: null }, NOW, "used", "en-US"), "Limit reached");
  assert.equal(windowWords({ ...w, usedPercent: null, status: "warning", resetsAt: null }, NOW, "used", "en-US"), "Near its limit");
  assert.equal(windowWords({ ...w, usedPercent: null, status: null, resetsAt: NOW + 30 * H }, NOW, "used", "en-US"), "Within its limit · resets Mon 8:00 PM");
  assert.equal(stateWords("notReported"), "Not reported");
  assert.equal(stateWords("signedOut"), "Not signed in");
  assert.equal(stateWords("notInstalled"), "Not installed");
  assert.equal(stateWords("unavailable"), "Couldn’t read its limits");
});

test("the status bar shows each agent's most pressing window, and when to read again", () => {
  const reads = parseLimits(answer);
  const meters = statusMeters(reads, NOW);
  assert.deepEqual(meters.map((m) => [m.agent, m.window.id, m.tone]), [["claudeCode", "seven_day", "warning"]]);
  const reached = statusMeters([{ agent: "codex", state: "reported", windows: [
    { id: "p", minutes: 300, usedPercent: 90, status: null, resetsAt: null, observedAt: NOW },
    { id: "s", minutes: 10080, usedPercent: 20, status: "rejected", resetsAt: null, observedAt: NOW },
  ] }], NOW);
  assert.equal(reached[0]!.window.id, "s");
  const bare = (status: "warning" | null) => statusMeters([{ agent: "claudeCode", state: "reported", windows: [
    { id: "w", minutes: 10080, usedPercent: null, status, resetsAt: null, observedAt: NOW },
  ] }], NOW).length;
  assert.deepEqual([bare(null), bare("warning")], [0, 1], "a name with no share says nothing in the bar");
  assert.equal(nextReset(reads, NOW), NOW + 2 * H);
  assert.equal(nextReset([], NOW), null);
  assert.deepEqual(statusMeters(reads, NOW + 60 * H), []);
});

test("the store reads once at a time, keeps the last answer on a failure and knows an older engine", async () => {
  let calls = 0;
  let next: () => Promise<unknown> = async () => answer;
  const store = createLimits({ limits: () => { calls++; return next(); }, now: () => NOW });
  await Promise.all([store.load(), store.load()]);
  assert.equal(calls, 1);
  assert.equal(store.get().engine, "available");
  assert.equal(store.get().reads.length, 3);
  next = async () => { throw { reason: "engineUnavailable", message: "x" }; };
  await store.load();
  assert.equal(store.get().engine, "unavailable");
  assert.equal(store.get().reads.length, 3);
  next = async () => { throw { reason: "protocolMismatch", message: "Update the engine to show usage limits." }; };
  await store.load();
  assert.equal(store.get().engine, "older");
  assert.deepEqual(store.get().reads, []);
  // An engine that says it has no `agentLimitsV1` is never asked.
  store.setEngineWord("engine");
  const before = calls;
  await store.load();
  assert.equal(calls, before);
  assert.equal(store.get().engine, "older");
  const none = createLimits({ now: () => NOW });
  await none.load();
  assert.equal(none.get().engine, "unavailable");
});

test("a nearly full window never rounds up to a refusal and an allowed report stays allowed", () => {
  const w = { id: "five_hour", minutes: 300, usedPercent: 99.97, status: "allowed" as const, resetsAt: NOW + H, observedAt: NOW };
  assert.equal(windowWords(w, NOW, "used", "en-US"), "<100 % used · resets 3:00 PM");
  assert.equal(windowTone({ ...w, usedPercent: 100 }), "warning");
  assert.equal(windowWords({ ...w, usedPercent: 100, status: null }, NOW, "used", "en-US"), "100 % used · resets 3:00 PM");
  assert.equal(windowWords({ ...w, usedPercent: 100 }, NOW, "used", "en-US"), "100 % used · runs allowed · resets 3:00 PM");
  assert.equal(windowWords({ ...w, usedPercent: 100, status: "warning", resetsAt: null }, NOW), "100 % used · runs allowed");
});

test("the menu bar lists every window that still applies, in the words Settings uses", () => {
  const w = { id: "five_hour", minutes: 300, usedPercent: 41, status: "allowed" as const, resetsAt: NOW + H, observedAt: NOW };
  const reads = [
    { agent: "claudeCode", state: "reported" as const, windows: [w, { ...w, minutes: 10_080, usedPercent: null, status: "rejected" as const }, { ...w, resetsAt: NOW - 1 }] },
    { agent: "codex", state: "notReported" as const, windows: [] },
  ];
  assert.deepEqual(limitLines(reads, NOW, () => "Claude Code", "used", "en-US"),
    ["Claude Code · 5-hour · 41 % used · resets 3:00 PM", "Claude Code · Weekly · Limit reached · resets 3:00 PM"]);
});

test("what's left is the same window read the other way, in every place that shows it", () => {
  const w = { id: "five_hour", minutes: 300, usedPercent: 41, status: "allowed" as const, resetsAt: NOW + H, observedAt: NOW };
  assert.equal(windowWords(w, NOW, "left", "en-US"), "59 % left · resets 3:00 PM");
  assert.equal(standWords({ ...w, usedPercent: 99.97 }, "left"), "<1 % left");
  assert.equal(standWords({ ...w, usedPercent: 0.2 }, "left"), "<100 % left");
  assert.equal(standWords({ ...w, usedPercent: 100, status: "rejected" }, "left"), "Limit reached");
  assert.equal(standWords({ ...w, usedPercent: 100 }, "left"), "0 % left · runs allowed");
  assert.deepEqual([meterWords(41, "used"), meterWords(41, "left")], ["41 %", "59 % left"]);
  // The warning is about the window, not about how its share reads.
  assert.equal(windowTone({ ...w, usedPercent: 86 }), "warning");
  assert.deepEqual([percent(0), percent(0.2), percent(41.5), percent(99.9), percent(100)], ["0 %", "<1 %", "42 %", "<100 %", "100 %"]);
  assert.deepEqual(limitLines([{ agent: "codex", state: "reported", windows: [w] }], NOW, () => "Codex", "left", "en-US"), ["Codex · 5-hour · 59 % left · resets 3:00 PM"]);
});

test("times until a reset and since a reading are short, and an old reading says when it's from", () => {
  assert.deepEqual([30_000, 9 * 60_000, 2 * H, 2.5 * H, 70 * H, 48 * H].map((ms) => untilWords(NOW + ms, NOW)),
    ["under a minute", "9 min", "2 h", "2 h 30 min", "2 d 22 h", "2 d"]);
  assert.deepEqual([0, -5_000, 4 * 60_000, 2 * H, 30 * H].map((ms) => agoWords(NOW - ms, NOW, "en-US")),
    ["just now", "just now", "4 min ago", "at 12:00 PM", "at Dec 19, 8:00 AM"]);
});

test("the panel has a row for every agent here, one that reported nothing included", () => {
  const reads = parseLimits({ agents: [...answer.agents, { agent: "goose", state: "notInstalled", windows: [] }] });
  assert.deepEqual(panelRows(reads).map((row) => row.agent), ["claudeCode", "codex", "gemini"]);
  // One this computer doesn't have has no row; one the engine hasn't told about yet keeps its own.
  const here = [{ kind: "claudeCode", installed: true }, { kind: "gemini", installed: false }];
  assert.deepEqual(panelRows(reads, here).map((row) => row.agent), ["claudeCode", "codex"]);
  assert.equal(pressing([]), null);
  assert.equal(pressing(reads[0]!.windows)?.id, "seven_day");
});

test("a plan and credits show only as the agent said them", () => {
  const read = (extra: object) => parseLimits({ agents: [{ agent: "codex", state: "reported", windows: [{ id: "a", observedAt: NOW }], ...extra }] })[0]!;
  assert.deepEqual([read({}).plan, read({}).credits], [undefined, undefined]);
  assert.equal(read({ plan: " Plus " }).plan, "Plus");
  for (const plan of ["", "a\nb", "x".repeat(33), 4, "left\u202eright"]) assert.equal(read({ plan }).plan, undefined);
  assert.equal(creditWords(read({ credits: { unlimited: false, balance: "12.50" } }).credits!), "12.50 left");
  assert.equal(creditWords(read({ credits: { unlimited: true } }).credits!), "Unlimited");
  assert.equal(read({ credits: { unlimited: false, balance: null } }).credits, undefined);
  // An agent that isn't signed in has none to show.
  assert.equal(parseLimits({ agents: [{ agent: "codex", state: "signedOut", plan: "Plus" }] })[0]!.plan, undefined);
});

test("each sign-in keeps what it said last, until it resets or the agent is signed out", async () => {
  const window = (id: string, reset: number, seen: number) => ({ id, minutes: 300, usedPercent: 10, resetsAt: NOW + reset, observedAt: NOW - seen });
  const WORK = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
  let next: unknown = { agents: [{ agent: "claudeCode", state: "reported", windows: [window("usual", 2 * H, H), window("reset", 1, H)] }] };
  const store = createLimits({ limits: async () => next, now: () => NOW });
  await store.load();
  next = { agents: [{ agent: "claudeCode", state: "reported", profile: WORK, windows: [window("work", H, 0)] }] };
  await store.load();
  const list = [{ id: "default", name: null, signedIn: true }, { id: WORK, name: "Work", signedIn: true }, { id: "x", name: "Other", signedIn: false }];
  const groups = signInLimits(store.get().reads[0]!, store.get().kept, list, NOW + 2);
  assert.deepEqual(groups.map((group) => [group.name, group.windows.map((each) => each.id), group.saidAt]),
    [["Your usual sign-in", ["usual"], NOW - H], ["Work", ["work"], NOW], ["Other", [], null]]);
  // An agent without a list of sign-ins has its usual one alone.
  assert.deepEqual(signInLimits(store.get().reads[0]!, [], [], NOW).map((group) => [group.id, group.windows.length]), [["default", 0]]);
  // A failed read keeps them; a signed-out agent drops them.
  next = Promise.reject(new Error("x"));
  await store.load();
  assert.equal(store.get().kept.length, 2);
  next = { agents: [{ agent: "claudeCode", state: "signedOut", windows: [] }] };
  await store.load();
  assert.deepEqual(store.get().kept, []);
});

test("the panel and the one beside it are always whole inside the window", () => {
  for (const width of [586, 760, 880, 1024, 1280, 2000]) for (const left of [0, 200, 700, width - 40]) {
    const height = 700;
    const places = usagePlaces({ left, top: 672, bottom: 694 }, { width, height });
    for (const panel of [places.main, places.side]) {
      assert.ok(panel.left >= 8 && panel.left + panel.width <= width - 8, `${width} ${left}`);
    }
    assert.ok(places.side.over || places.side.left === places.main.left + places.main.width + 4);
    assert.ok(places.bottom! + places.maxHeight <= height - 8);
  }
  assert.equal(usagePlaces({ left: 200, top: 672, bottom: 694 }, { width: 1280, height: 700 }).main.left, 200);
  assert.equal(usagePlaces({ left: 200, top: 672, bottom: 694 }, { width: 586, height: 700 }).side.over, true);
  // Near the top of the window (the Usage page) they open downwards.
  const under = usagePlaces({ left: 200, top: 80, bottom: 104 }, { width: 1280, height: 700 });
  assert.deepEqual([under.top, under.bottom, under.maxHeight], [108, null, 584]);
});
