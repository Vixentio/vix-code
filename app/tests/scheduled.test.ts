import test from "node:test";
import assert from "node:assert/strict";

import { due, newTask, nextRun, parseScheduled, ran, runWord, titleOf, whenWords, type ScheduledTask } from "../src/model/scheduled.ts";
import { newRequest, type Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";
import { createScheduled, EMPTY_SCHEDULED, type ScheduledState } from "../src/scheduledStore.ts";
import type { State } from "../src/store.ts";

const at = (day: number, hour: number, minute = 0, month = 11) => new Date(2026, month, day, hour, minute).getTime();
const task = (more: Partial<ScheduledTask> = {}): ScheduledTask => ({ ...newTask("t", "p", at(1, 8)), title: "Update", text: "Update it", ...more });
const PROJECT = { id: "p", name: "acme", root: "/acme" };

function request(status: string, files = 0): Request {
  const id = "r";
  return { ...newRequest(id, "p", "acme", "Update it", 1), phase: "active", lanes: [{
    id: "lane", threadId: id, name: "Claude", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
    thread: { ...newThread(id, "p", "acme", "Update it", 1), task: { task: "k", title: "", state: status, status, attention: null, isDraft: false, failure: null, files, added: 0, removed: 0, model: null, plan: null } },
  }] } as Request;
}

test("a task's next time is after now, on its day, in the person's own time", () => {
  // 24 December 2026 is a Thursday.
  const now = at(24, 9);
  assert.equal(nextRun(task({ repeat: "daily", hour: 9 }), now), at(25, 9));
  assert.equal(nextRun(task({ repeat: "daily", hour: 10 }), now), at(24, 10));
  assert.equal(nextRun(task({ repeat: "weekdays", hour: 8 }), at(25, 9)), at(28, 8));
  assert.equal(nextRun(task({ repeat: "weekly", weekday: 4, hour: 9 }), now), at(31, 9));
  assert.equal(nextRun(task({ repeat: "weekly", weekday: 1, hour: 9 }), now), at(28, 9));
  assert.equal(nextRun(task({ repeat: "hourly", minute: 30 }), now), at(24, 9, 30));
  assert.equal(nextRun(task({ repeat: "hourly", minute: 0 }), now), at(24, 10));
  assert.equal(nextRun(task({ repeat: "monthly", day: 31, hour: 9 }), now), at(31, 9));
  assert.equal(nextRun(task({ repeat: "monthly", day: 31, hour: 9 }), new Date(2027, 1, 1).getTime()), new Date(2027, 1, 28, 9).getTime());
  assert.equal(nextRun(task({ repeat: "monthly", day: 1, hour: 9 }), now), new Date(2027, 0, 1, 9).getTime());
});

test("a due task starts once for all the times it missed, and waits for the run before", () => {
  const now = at(24, 12);
  const missed = task({ repeat: "daily", hour: 9, nextAt: at(20, 9) });
  assert.deepEqual(due(missed, now, [PROJECT], {}), { kind: "start" });
  const after = ran(missed, { at: now, request: "r", why: null }, now);
  assert.equal(after.nextAt, at(25, 9));
  assert.equal(due(after, now, [PROJECT], {}), null);
  const again = { ...after, nextAt: now };
  assert.deepEqual(due(again, now, [PROJECT], { r: request("executing") }), { kind: "skip", why: "busy" });
  assert.deepEqual(due(again, now, [PROJECT], { r: request("needsReview", 2) }), { kind: "start" });
  assert.deepEqual(due(again, now, [], {}), { kind: "skip", why: "gone" });
  assert.equal(due({ ...again, enabled: false }, now, [PROJECT], {}), null);
  assert.equal(Array.from({ length: 30 }).reduce<ScheduledTask>((each) => ran(each, { at: now, request: null, why: "busy" }, now), missed).runs.length, 20);
});

test("a run says what came of its request", () => {
  const run = { at: 1, request: "r", why: null };
  assert.equal(runWord(run, {}).word, "Started a request");
  assert.equal(runWord(run, { r: request("needsReview", 2) }).word, "Finished, to review");
  assert.equal(runWord(run, { r: request("failed") }).tone, "failed");
  assert.equal(runWord({ at: 1, request: null, why: "busy" }, {}).tone, "done");
  assert.equal(whenWords(task({ repeat: "monthly", day: 22 })), "Monthly on the 22nd, 09:00");
  assert.equal(whenWords(task()), "Mondays 09:00");
  assert.equal(titleOf(" ", "First line\nsecond"), "First line");
  assert.deepEqual(parseScheduled({ tasks: [{ id: 1 }, null] }), { tasks: [], locked: false });
});

function store(tasks: ScheduledTask[], save: (tasks: ScheduledTask[]) => Promise<void> = async () => undefined) {
  let state = { scheduled: { ...EMPTY_SCHEDULED }, projects: [PROJECT], requests: {}, engine: { state: "ready" }, loaded: true } as unknown as State;
  const started: string[] = [];
  const clock = { now: at(24, 12) };
  const scheduled = createScheduled({ now: () => clock.now, newID: () => "new", scheduled: { load: async () => ({ tasks, locked: false }), save } },
    () => state, (change: Partial<ScheduledState>) => { state = { ...state, scheduled: { ...state.scheduled, ...change } }; }, (error) => error as never,
    { start: (project, title) => { started.push(`${project.id}:${title}`); return `r${started.length}`; } });
  return { scheduled, started, clock, get: () => state.scheduled, patch: (more: object) => { state = { ...state, ...more }; } };
}

test("the store starts what's due once, only when the engine is there", async () => {
  const saved: ScheduledTask[][] = [];
  const s = store([task({ nextAt: at(24, 9) }), task({ id: "later", nextAt: at(30, 9) })], async (tasks) => { saved.push(tasks); });
  s.scheduled.tick();
  assert.deepEqual(s.started, []);
  await s.scheduled.load();
  s.patch({ engine: { state: "starting" } });
  s.scheduled.tick();
  assert.deepEqual(s.started, []);
  s.patch({ engine: { state: "ready" } });
  s.scheduled.tick();
  s.scheduled.tick();
  assert.deepEqual(s.started, ["p:Update"]);
  assert.equal(s.get().tasks[0]!.runs[0]!.request, "r1");
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(saved.length, 1);
});

test("a sheet saves only a whole task, and a save that fails stays open", async () => {
  let fails = false;
  const s = store([], async () => { if (fails) throw { message: "Disk full" }; });
  await s.scheduled.load();
  s.scheduled.openSheet();
  assert.equal(await s.scheduled.saveSheet(), false);
  assert.equal(s.get().sheet?.problem, "Say what the agent should do.");
  s.scheduled.editSheet({ text: "Fix flaky tests\nand say why" });
  fails = true;
  assert.equal(await s.scheduled.saveSheet(), false);
  assert.equal(s.get().sheet?.problem, "Disk full");
  assert.equal(s.get().tasks.length, 0);
  fails = false;
  assert.equal(await s.scheduled.saveSheet(), true);
  assert.equal(s.get().sheet, null);
  assert.equal(s.get().tasks[0]!.title, "Fix flaky tests");
  assert.ok(s.get().tasks[0]!.nextAt > s.clock.now);
  await s.scheduled.toggle("new");
  assert.equal(s.get().tasks[0]!.enabled, false);
  await s.scheduled.remove("new");
  assert.equal(s.get().tasks.length, 0);
});
