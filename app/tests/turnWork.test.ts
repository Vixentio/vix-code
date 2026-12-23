import assert from "node:assert/strict";
import { test } from "node:test";

import { laneRows } from "../src/model/findInLane.ts";
import type { ChatItem } from "../src/model/thread.ts";
import { groupFolding, turnModel, workGroups, workLine } from "../src/model/turnWork.ts";

const you = (id: string): ChatItem => ({ kind: "you", id, text: "do it" });
const agent = (id: string, at?: number): ChatItem => ({ kind: "agent", id, text: "ok", ...(at === undefined ? {} : { at }) });
const tool = (id: string, summary: string, at?: number, durationMs?: number): ChatItem =>
  ({ kind: "tool", id, summary, ...(at === undefined ? {} : { at }), ...(durationMs === undefined ? {} : { durationMs }) });
const turn = (n: number, at?: number): ChatItem => ({ kind: "turn", id: `t:turn:${n}`, thread: "t", number: n, ...(at === undefined ? {} : { at }) });
const clock = ({ started, ended }: { started: number; ended: number | null }, now: number) => `${Math.round(((ended ?? now) - started) / 1000)}s`;

test("each turn's work gets one line at its start, folding its tool rows", () => {
  const rows = laneRows([
    you("0"), agent("a1", 1000), tool("r1", "Read a.ts", 2000, 100), tool("r2", "Read b.ts", 2100, 100), tool("e1", "Edit a.ts", 3000, 500),
    agent("a2", 4000), turn(1, 9000),
    you("y2"), agent("a3", 20000), turn(2, 26000),
  ], true);
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((g) => [g.key, g.at, g.folds, g.steps, g.turn, g.running]), [
    ["workagenta1", 0, ["readsr1", "toole1"], 3, 1, false],
    ["workagenta3", 6, [], 0, 2, false],
  ]);
  // The end is the checkpoint's time; the start the first time an item carries.
  assert.equal(groups[0]!.started, 1000);
  assert.equal(groups[0]!.ended, 9000);
  assert.equal(workLine(groups[0]!, 0, clock), "Worked for 8s");
  assert.equal(workLine(groups[0]!, 0, () => "0s"), "Worked for a moment");
});

test("the last turn of a working thread runs: it doesn't fold and its clock is live", () => {
  const rows = laneRows([you("0"), agent("a1", 1000), tool("t1", "Run npm test", 2000)], true);
  const [group] = workGroups(rows, true);
  assert.equal(group!.running, true);
  assert.equal(group!.ended, null);
  assert.equal(workLine(group!, 17000, clock), "Working for 16s");
  // Once the thread stops with that call never answered, the turn's end is unknown: it says its steps, no time.
  const [done] = workGroups(rows, false);
  assert.equal(done!.running, false);
  assert.equal(done!.ended, null);
  assert.equal(workLine(done!, 17000, clock), "Worked · 1 step");
  // Had the call come back, the turn ends at the last time an item carries, its duration included.
  const answered = laneRows([you("0"), agent("a1", 1000), tool("t1", "Run npm test", 2000, 500)], true);
  assert.equal(workGroups(answered, false)[0]!.ended, 2500);
});

test("without times the line counts steps instead of inventing a duration", () => {
  const rows = laneRows([you("0"), tool("t1", "Run a"), tool("t2", "Edit b"), agent("a")], true);
  const [group] = workGroups(rows, false);
  assert.equal(workLine(group!, 0, clock), "Worked · 2 steps");
  assert.equal(workLine({ ...group!, running: true }, 0, clock), "Working");
});

test("a turn of words only, without a recorded end, has no line; a person's message closes a turn", () => {
  const rows = laneRows([you("0"), agent("a1", 1), you("y1"), tool("t1", "Run a", 5), you("y2"), agent("a2", 9)], true);
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((g) => g.key), ["worktoolt1"]);
  assert.equal(groupFolding(groups, "toolt1")?.key, "worktoolt1");
  assert.equal(groupFolding(groups, "agenta2"), undefined);
});

test("a turn whose last tool never came back says no time", () => {
  // The engine stopped during `sleep 30`: the call has no result and no duration, so the turn's end is unknown.
  const rows = laneRows([you("0"), tool("e1", "Run echo p-1", 1000, 284), tool("s1", "Run sleep 30", 1300), you("y2")], true);
  const [group] = workGroups(rows, false);
  assert.equal(group!.ended, null);
  assert.equal(workLine(group!, 60_000, clock), "Worked · 2 steps");
});

test("a turn with only its checkpoint says nothing on its line", () => {
  const rows = laneRows([you("0"), agent("a1"), turn(1), turn(2)], true);
  const groups = workGroups(rows, false);
  assert.equal(groups.at(-1)!.turn, 2);
  assert.equal(groups.at(-1)!.steps, 0);
  assert.equal(workLine(groups.at(-1)!, 0, clock), "");
});

test("a checkpoint listed out of order never makes a turn end before it started", () => {
  // Real lanes can list an earlier turn's checkpoint after later work: its time is hours before the turn's items.
  const rows = laneRows([you("0"), tool("e1", "Run echo design-check", 30_000, 185), tool("s1", "Run sleep 20", 30_300, 20_100), agent("a1", 51_000), turn(2, 1_000)], true);
  const [group] = workGroups(rows, false);
  assert.equal(group!.ended, 51_000);
  assert.equal(workLine(group!, 60_000, clock), "Worked for 21s");
});

test("a finished turn names the model that answered in it, never another turn's", () => {
  const rows = laneRows([you("0"), agent("a1", 2000), turn(1, 9000), you("y2"), agent("a2", 20000), turn(2, 26000), you("y3"), turn(3, 31000)], true);
  const run = (model: string | null, startedAt: number, durationMs: number | null, step = "execute") => ({ model, step, startedAt, durationMs, costUSD: null });
  const runs = [run("opencode/a-free", 1000, 7000), run("claude-haiku-5-5", 9500, 300, "memoryPass"), run("deepseek/deepseek-flash", 19000, 6000), run("openai/gpt-7", 30000, 500)];
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((group) => turnModel(group, runs)), ["opencode/a-free", "deepseek/deepseek-flash", null], "a refused turn has none");
  assert.equal(turnModel(groups[1]!, runs.slice(0, 2)), null, "not read yet: nothing is said rather than the turn before's");
  assert.equal(turnModel(groups[0]!, undefined), null);
  assert.equal(turnModel(workGroups(rows.slice(0, 1), true)[0]!, runs), null, "still working");
});
