// Night shift (model/night.ts, nightStore.ts, docs/night-shift.md): what the queue starts, what stops it, and that it
// never goes on by itself after a restart or sleep.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  afterRestart, begin, continueNight, decide, newItem, newNight, nextAt, onTheClock, nightLine, nightReport, nightTimes, NIGHT_LIMITS, parseNight, SLEPT_MS, startProblem, stopNight,
  todayAt, type Night, type NightFact, type NightItem,
} from "../src/model/night.ts";

const at = (hours: number, minutes = 0, day = 21) => new Date(2026, 11, day, hours, minutes).getTime();
const NOW = at(23);
const TICK = 15_000;

/** On since 23:00, ending at 07:00, with this many drafts. */
function queue(count: number, change: Partial<Night> = {}, items: Partial<NightItem> = {}): Night {
  const night = { ...newNight("n"), ...change, items: Array.from({ length: count }, (_, n) => ({ ...newItem(`i${n}`, { todo: `d${n}` }, "p", `Draft ${n}`, "auto"), ...items })) };
  return begin(night, NOW);
}
/** As the store does: a start has its request at once. */
function step(night: Night, facts: Record<string, NightFact>, now: number, ready = true) {
  const next = decide(night, facts, now, ready);
  for (const action of next.actions) {
    if (action.kind !== "start") continue;
    next.night = { ...next.night, items: next.night.items.map((item) => (item.id === action.item
      ? { ...item, request: `r-${item.id}`, stage: "running", startedAt: now, ran: action.agent === item.agent ? null : action.agent } : item)) };
  }
  return next;
}
const fact = (id: string, stage: NightFact["stage"], more: Partial<NightFact> = {}): Record<string, NightFact> => ({ [id]: { stage, thread: `t-${id}`, cost: null, activeMs: null, ...more } });
const starts = (actions: ReturnType<typeof decide>["actions"]) => actions.filter((action) => action.kind === "start").map((action) => action.item);
const stops = (night: Night) => night.items.map((item) => item.stop);

test("times: now or a time today, and the end is the next one after the start", () => {
  assert.equal(todayAt("24:00", NOW), null);
  assert.equal(nextAt("07:00", NOW), at(7, 0, 22));
  assert.deepEqual(nightTimes({ start: "now", end: "07:00" }, NOW), { startAt: NOW, endAt: at(7, 0, 22) });
  assert.deepEqual(nightTimes({ start: "23:30", end: "23:45" }, NOW), { startAt: at(23, 30), endAt: at(23, 45) });
  assert.match((nightTimes({ start: "09:00", end: "10:00" }, NOW) as { problem: string }).problem, /passed today/);
  assert.match(startProblem(newNight("n"), NOW)!, /Add a draft/);
  assert.match(startProblem({ ...queue(1), maxCost: 0 }, NOW)!, /above zero/);
});

test("requests run in order, as many at once as the person allowed", () => {
  let { night, actions } = step(queue(4, { atOnce: 2 }), {}, NOW);
  assert.deepEqual(starts(actions), ["i0", "i1"]);
  ({ night, actions } = step(night, { ...fact("i0", "running"), ...fact("i1", "running") }, NOW + TICK));
  assert.deepEqual(actions, []);
  ({ night, actions } = step(night, { ...fact("i0", "review"), ...fact("i1", "running") }, NOW + 2 * TICK));
  assert.deepEqual(starts(actions), ["i2"]);
});

test("nothing starts before the start time", () => {
  let night = queue(1, { start: "23:30" });
  for (let now = NOW; now < at(23, 30); now += 60_000) {
    const next = step(night, {}, now);
    assert.deepEqual(next.actions, []);
    night = next.night;
  }
  assert.deepEqual(starts(step(night, {}, at(23, 30)).actions), ["i0"]);
});

test("a question parks its request and the queue goes on, then ends without it", () => {
  let { night, actions } = step(queue(2), {}, NOW);
  ({ night, actions } = step(night, fact("i0", "waiting"), NOW + TICK));
  assert.deepEqual(starts(actions), ["i1"]);
  ({ night } = step(night, { ...fact("i0", "waiting"), ...fact("i1", "review") }, NOW + 2 * TICK));
  assert.deepEqual([night.phase, night.why], ["done", "all"]);
  const report = nightReport(night, NOW + 2 * TICK);
  assert.equal(report.words, "1 done, 1 waiting for you");
  assert.deepEqual(report.lines.map((line) => line.press), ["answer", "review"]);
});

test("the end time stops what runs, starts nothing else and says so", () => {
  let night = step(queue(3), {}, NOW).night;
  let actions;
  night = { ...night, seenAt: at(6, 59, 22) };
  ({ night, actions } = step(night, fact("i0", "running", { cost: 1.5 }), at(7, 0, 22)));
  assert.deepEqual(actions, [{ kind: "stop", item: "i0", thread: "t-i0" }]);
  assert.deepEqual([night.phase, night.why, stops(night)], ["done", "end", ["end", "end", "end"]]);
  const lines = night.items.map((item) => nightLine(item, at(8, 0, 22)));
  assert.deepEqual(lines.map((line) => [line.group, line.press]), [["stopped", "continue"], ["left", "draft"], ["left", "draft"]]);
  assert.equal(lines[0]!.words, "Stopped at the end time");
  // Done stays done.
  assert.deepEqual(decide(night, {}, at(7, 5, 22)).actions, []);
});

test("spending stops it only by what agents reported", () => {
  let night = step(queue(3, { maxCost: 2 }), {}, NOW).night;
  let actions;
  ({ night, actions } = step(night, fact("i0", "review", { cost: 1.2 }), NOW + TICK));
  assert.deepEqual(starts(actions), ["i1"]);
  // One that reports nothing doesn't count, and doesn't undo what was counted.
  ({ night, actions } = step(night, { ...fact("i0", "review"), ...fact("i1", "running") }, NOW + 2 * TICK));
  assert.equal(night.phase, "on");
  ({ night, actions } = step(night, { ...fact("i0", "review"), ...fact("i1", "running", { cost: 0.8 }) }, NOW + 3 * TICK));
  assert.deepEqual([night.why, actions.map((action) => action.kind), stops(night)], ["cost", ["stop"], [null, "cost", "cost"]]);
  assert.equal(nightReport(night, NOW).cost, 2);
});

test("the number of requests holds for every agent, reported cost or not", () => {
  let { night } = step(queue(3, { maxRequests: 2, atOnce: 4 }), {}, NOW);
  assert.deepEqual(stops(night), [null, null, "requests"]);
  assert.equal(night.phase, "on");
  ({ night } = step(night, { ...fact("i0", "done"), ...fact("i1", "review") }, NOW + TICK));
  assert.deepEqual([night.phase, night.why], ["done", "requests"]);
});

test("at a usage limit it waits for a reset that comes before the end, and goes on where it stopped", () => {
  const reset = at(2, 0, 22);
  let { night, actions } = step(queue(2), {}, NOW);
  const limited = fact("i0", "failed", { limit: reset });
  ({ night, actions } = step(night, limited, NOW + TICK));
  // The next request of the same agent waits too; nothing else is started on another one.
  assert.deepEqual([actions, night.phase, night.items[0]!.waitUntil], [[], "on", reset + 60_000]);
  night = { ...night, seenAt: reset };
  assert.deepEqual(step(night, limited, reset + TICK).actions, []);
  ({ night, actions } = step(night, limited, reset + 60_000));
  assert.deepEqual(actions, [{ kind: "resume", item: "i0", thread: "t-i0" }]);
  // The same reset again isn't one to wait for: no loop.
  ({ night, actions } = step(night, limited, reset + 60_000 + TICK));
  assert.deepEqual([actions, night.phase, night.why, stops(night)], [[], "done", "limit", ["limit", "limit"]]);
});

test("a reset after the end, or none given, stops that agent's requests and says so", () => {
  for (const limit of [null, at(9, 0, 22)]) {
    let night = step(queue(2), {}, NOW).night;
    night = step(night, fact("i0", "failed", { limit }), NOW + TICK).night;
    assert.deepEqual([night.phase, night.why, stops(night)], ["done", "limit", ["limit", "limit"]]);
    assert.equal(nightLine(night.items[0]!, NOW).words, "Stopped at its agent’s usage limit");
    assert.equal(nightLine(night.items[1]!, NOW).words, "Not started: its agent was at its usage limit");
  }
});

test("another agent takes over only when the person allowed that one", () => {
  const first = (other: string | null) => step(step(queue(3, { other }), {}, NOW).night, fact("i0", "failed", { limit: null }), NOW + TICK);
  assert.deepEqual(first(null).actions, []);
  const { night, actions } = first("codex");
  assert.deepEqual(actions, [{ kind: "start", item: "i1", agent: "codex" }]);
  assert.equal(night.items[1]!.ran, "codex");
  // And when it reaches its limit too, that's all.
  const last = step(night, { ...fact("i0", "failed", { limit: null }), ...fact("i1", "failed", { limit: null }) }, NOW + 2 * TICK);
  assert.deepEqual([last.actions, last.night.why], [[], "limit"]);
  // A different agent in the queue isn't held up by the first one's limit.
  const mixed = queue(2);
  mixed.items[1]!.agent = "gemini";
  assert.deepEqual(starts(step(step(mixed, {}, NOW).night, fact("i0", "failed", { limit: null }), NOW + TICK).actions), ["i1"]);
});

test("after a restart it says so and starts nothing until Continue", () => {
  const night = step(queue(2), {}, NOW).night;
  const back = afterRestart(parseNight(JSON.parse(JSON.stringify(night)))!);
  assert.deepEqual([back.phase, back.why], ["paused", "restarted"]);
  const facts = fact("i0", "stopped");
  assert.deepEqual(decide(back, facts, NOW + TICK), { night: back, actions: [] });
  const on = continueNight(back, facts, NOW + 60_000) as { night: Night; actions: unknown[] };
  assert.deepEqual(on.actions, [{ kind: "resume", item: "i0", thread: "t-i0" }]);
  assert.deepEqual([on.night.phase, on.night.endAt], ["on", at(7, 0, 22)]);
  // The end time passed meanwhile: the next one the person gives.
  assert.equal((continueNight(back, facts, at(9, 0, 22), "11:00") as { night: Night }).night.endAt, at(11, 0, 22));
  // One the person had stopped, or that finished, isn't started again.
  const other = { ...back, items: back.items.map((item) => ({ ...item, stage: "stopped" as const })) };
  assert.deepEqual((continueNight(other, facts, NOW) as { actions: unknown[] }).actions, []);
});

test("sleep and an engine that stopped pause it, and nothing is stopped or started for it", () => {
  const night = step(queue(2), {}, NOW).night;
  const slept = decide(night, fact("i0", "review"), NOW + SLEPT_MS + 1);
  assert.deepEqual([slept.night.phase, slept.night.why, slept.actions, slept.night.seenAt], ["paused", "slept", [], NOW]);
  // Still nothing on the next look, but the end time holds for what went on by itself after the sleep.
  assert.deepEqual(decide(slept.night, fact("i0", "running"), at(5, 0, 22)), { night: slept.night, actions: [] });
  for (const asleep of [slept.night, night]) {
    const ended = decide(asleep, fact("i0", "running"), at(7, 0, 22));
    assert.deepEqual([ended.night.phase, ended.night.why, ended.actions, onTheClock(ended.night)], ["paused", "slept", [{ kind: "stop", item: "i0", thread: "t-i0" }], false]);
    // Then it's the person's: a new end time, and what was stopped goes on where it was.
    const on = continueNight(ended.night, fact("i0", "stopped"), at(8, 0, 22), "11:00") as ReturnType<typeof decide>;
    assert.deepEqual([on.night.phase, on.night.endAt, on.actions], ["on", at(11, 0, 22), [{ kind: "resume", item: "i0", thread: "t-i0" }]]);
  }
  const spent = decide({ ...slept.night, maxCost: 2 }, fact("i0", "running", { cost: 2 }), at(5, 0, 22));
  assert.deepEqual([spent.night.phase, spent.night.why, spent.actions.length], ["done", "cost", 1]);
  const over = decide(step(queue(1), {}, NOW).night, fact("i0", "review"), at(5, 0, 22));
  assert.deepEqual([over.night.phase, over.night.why], ["done", "all"], "nothing is left to continue");
  const engine = decide(night, fact("i0", "stopped"), NOW + TICK, false);
  assert.deepEqual([engine.night.phase, engine.night.why, engine.actions, engine.night.items[0]!.stage], ["paused", "engine", [], "running"]);
});

test("Stop stops what runs and leaves finished work alone", () => {
  let night = step(queue(3, { atOnce: 2 }), {}, NOW).night;
  night = step(night, { ...fact("i0", "review"), ...fact("i1", "running") }, NOW + TICK).night;
  const { night: ended, actions } = stopNight({ ...night, items: night.items.map((item) => ({ ...item, thread: item.request && `t-${item.id}` })) }, NOW + 2 * TICK);
  assert.deepEqual(actions.map((action) => [action.kind, action.item]), [["stop", "i1"], ["stop", "i2"]]);
  assert.deepEqual([ended.why, stops(ended)], ["person", [null, "person", "person"]]);
});

test("the queue only ever starts, continues or stops, and its limits are Rust's", () => {
  const model = readFileSync(new URL("../src/model/night.ts", import.meta.url), "utf8"), store = readFileSync(new URL("../src/nightStore.ts", import.meta.url), "utf8");
  assert.match(model, /kind: "start"; item: string; agent: AgentKind \} \| \{ kind: "resume" \| "stop";/);
  for (const source of [model, store]) assert.doesNotMatch(source.replace(/\/\/.*|\/\*[^]*?\*\//g, ""), /publish|merge|accept|approve/i);
  const rust = readFileSync(new URL("../../src-tauri/src/night.rs", import.meta.url), "utf8");
  assert.match(rust, new RegExp(`MAX_ITEMS: usize = ${NIGHT_LIMITS.items};`));
  assert.match(rust, new RegExp(`MAX_AT_ONCE: u32 = ${NIGHT_LIMITS.atOnce};`));
  assert.match(rust, new RegExp(`TITLE: usize = ${NIGHT_LIMITS.title};`));
  assert.equal(parseNight({ id: "n", phase: "later", items: [] }), null);
  assert.equal(parseNight({ ...newNight("n"), items: [{ id: "x" }] }), null);
});
