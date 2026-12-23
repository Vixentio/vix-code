import assert from "node:assert/strict";
import { test } from "node:test";

import { forFile, goalOps, HIDDEN_TASK, mergeGoal, readSharedGoal, readSharedGoals, refusalWords, shareBody, type SharedGoal } from "../src/model/goalShare.ts";
import { addNote, addTask, moveTask, parseGoals, removeTask, type Goal, type GoalNote, type GoalTask } from "../src/model/goals.ts";

const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const share = id(1), me = id(2), jun = id(3);
const task = (n: number, more: Partial<GoalTask> = {}): GoalTask => ({ id: id(n), text: `Task ${n}`, request: null, share: null, set: null, ...more });
const note = (n: number, more: Partial<GoalNote> = {}): GoalNote => ({ id: id(n), title: `Note ${n}`, text: "Words", kind: "note", include: true, from: null, at: 1, ...more });
const answer = (over: Record<string, unknown> = {}) => ({
  goal: { id: id(9), share, project: id(8), projectName: "web", name: "Move billing", outcome: "All of it", due: "2027-01-31", revision: 4, archived: false, changedBy: jun, changedByName: "Jun", updatedAt: "2026-12-22T09:00:00Z" },
  tasks: [
    { id: id(10), words: "Task 10", state: null, work: null, hidden: false, revision: 2, changedBy: jun, changedByName: "Jun" },
    { id: id(11), words: "Task 11", state: "done", work: id(40), hidden: false, revision: 1 },
    { id: id(12), hidden: true, revision: 7 },
  ],
  notes: [{ id: id(20), title: "Note 20", body: "Words", kind: "note", include: true, work: null, revision: 3, createdAt: "2026-12-22T09:00:00Z" }],
  removed: [{ id: id(30), by: me, byName: "Ada", at: "2026-12-22T09:00:00Z" }], canEdit: true, ...over,
});
const read = () => readSharedGoal(answer());
const ofTeam = (each: Pick<GoalTask, "request" | "share">) => (each.share === share ? each.request : null);

test("an answer is read strictly, and one that isn't a goal is refused", () => {
  const goal = read();
  assert.deepEqual([goal.name, goal.tasks.length, goal.tasks[2]!.hidden, goal.notes[0]!.revision, goal.removed[0]!.byName, goal.whole], ["Move billing", 3, true, 3, "Ada", true]);
  for (const wrong of [null, {}, { goal: {} }, answer({ goal: { ...answer().goal, id: "x" } })]) assert.throws(() => readSharedGoal(wrong));
  assert.throws(() => readSharedGoals({}));
  assert.deepEqual(readSharedGoals({ canEdit: true, goals: [{ ...answer().goal, tasks: answer().tasks }, null] }).goals.map((each) => [each.id, each.whole]), [[id(9), false]]);
});

test("the page's goal is the team's, with what only this computer knows", () => {
  const now: Goal = {
    id: id(9), name: "Old", outcome: "", due: null, project: "p1", at: 5, share, skipped: ["a"], limit: { dollars: 5, requests: null, spent: 0, started: 0 },
    tasks: [task(10, { text: "Old words", request: "local", share: null }), task(11), task(99)], notes: [note(21, { here: true }), note(22), note(20, { from: { request: "local", item: "a:1" } })],
  };
  const goal = mergeGoal(read(), now, null);
  assert.deepEqual([goal.name, goal.project, goal.limit!.dollars, goal.skipped], ["Move billing", "p1", 5, ["a"]]);
  assert.deepEqual(goal.tasks.map((each) => [each.text, each.request, each.share, each.set]), [["Task 10", "local", null, null], ["Task 11", id(40), share, "done"], [HIDDEN_TASK, null, null, null]]);
  assert.deepEqual(goal.notes.map((each) => each.id), [id(21), id(20)], "a note removed by the team goes; one of this computer's stays");
  assert.equal(goal.notes[1]!.from!.item, "a:1");
});

test("a list's summary keeps the words this computer last saw", () => {
  const summary: SharedGoal = { ...read(), whole: false, notes: [], tasks: read().tasks.map((each) => ({ ...each, words: "" })) };
  const seen = mergeGoal(read(), undefined, null);
  const goal = mergeGoal(summary, seen, null);
  assert.deepEqual([goal.outcome, goal.tasks[0]!.text, goal.notes.length], ["All of it", "Task 10", 1]);
});

test("an edit is sent as its own changes, from the revision it was made on", () => {
  const before = mergeGoal(read(), undefined, null);
  const ops = (after: Goal) => goalOps(before, after, read(), ofTeam).map((op) => [op.action, op.key, op.expected]);
  assert.deepEqual(ops({ ...before, name: " Move  it all " }), [["goalSave", id(9), 4]]);
  assert.deepEqual(goalOps(before, { ...before, due: null }, read(), ofTeam)[0]!.body, { share, project: id(8), name: "Move billing", outcome: "All of it" });
  assert.deepEqual(ops(addTask(before, id(13), "New")), [["goalTaskSave", id(13), 0]]);
  assert.deepEqual(ops(removeTask(before, id(10))), [["goalTaskRemove", id(10), 2]]);
  assert.deepEqual(ops({ ...before, tasks: before.tasks.map((each) => (each.id === id(11) ? { ...each, set: null } : each)) }), [["goalTaskSave", id(11), 1]]);
  assert.deepEqual(ops({ ...before, notes: [] }), [["goalNoteRemove", id(20), 3]]);
  // What only this computer has.
  assert.deepEqual(ops({ ...before, skipped: ["x"], limit: { dollars: 1, requests: null, spent: 0, started: 0 }, project: "p2" }), []);
  assert.deepEqual(ops(addNote(before, note(21, { here: true }))), []);
  assert.deepEqual(ops({ ...before, tasks: before.tasks.map((each) => (each.id === id(10) ? { ...each, request: "local", share: null } : each)) }), []);
  assert.deepEqual(ops(addNote(before, note(21))), [["goalNoteSave", id(21), 0]]);
});

test("a move names the task before it, past one that can't be seen, and shows the same order at once", () => {
  const before = mergeGoal(read(), undefined, null);
  const orders = [[2, 0, 1], [1, 0, 2], [1, 2, 0], [2, 1, 0]].map((order) => ({ ...before, tasks: order.map((at) => before.tasks[at]!) }));
  for (const after of orders) {
    const ops = goalOps(before, after, read(), ofTeam);
    assert.ok(ops.length > 0 && ops.every((op) => op.action === "goalTaskMove"));
    assert.deepEqual(ops.reduce((goal, op) => op.apply(goal), before).tasks, after.tasks);
  }
  assert.equal("after" in goalOps(before, orders[0]!, read(), ofTeam)[0]!.body, false);
  assert.equal(typeof moveTask, "function");
});

test("sharing sends the notes chosen, no request the team doesn't have, and what's done as done", () => {
  const goal: Goal = { id: id(9), name: "A\u0007 goal", outcome: "", due: null, project: null, at: 0, skipped: [], tasks: [task(10, { request: "local" }), task(11, { request: id(40), share })], notes: [note(20), note(21)] };
  const body = shareBody(goal, share, null, new Set([id(21)]), new Set([id(10)]), ofTeam) as { name: string; tasks: unknown[]; notes: { id: string }[] };
  assert.equal(body.name, "A goal");
  assert.deepEqual(body.tasks, [{ id: id(10), words: "Task 10", state: "done" }, { id: id(11), words: "Task 11", work: id(40) }]);
  assert.deepEqual(body.notes.map((each) => each.id), [id(21)]);
  assert.ok(!JSON.stringify(body).includes("local"));
});

test("the file keeps this computer's goals and its parts of the team's, and an unconfirmed note as its own", () => {
  const shared = { ...mergeGoal(read(), undefined, null) };
  const mine: Goal = { id: id(50), name: "Mine", outcome: "", due: null, project: null, at: 0, skipped: [], tasks: [task(51, { request: id(40) })], notes: [] };
  assert.deepEqual(forFile([shared, mine], new Set(), {}).map((goal) => goal.id), [id(50)], "nothing of a teammate's goal is written");
  const [, kept] = forFile([addNote(shared, note(21)), mine], new Set([id(9)]), { [id(9)]: read() });
  assert.deepEqual(kept!.tasks.map((each) => [each.text, each.request]), [["Task 10", null], ["Task 11", null]], "no hidden task, and a request once");
  assert.deepEqual(kept!.notes.map((each) => each.here ?? false), [true, false]);
  assert.deepEqual(parseGoals([kept])[0], kept, "it reads back the same");
  const cut = forFile([{ ...shared, name: `${"a".repeat(119)}😀` }], new Set([id(9)]), {})[0]!.name;
  assert.equal(cut, "a".repeat(119));
});

test("a refused change says who changed or removed it", () => {
  const goal = read();
  const op = (key: string, name = "Task 10") => ({ key, what: { kind: "task" as const, name } });
  assert.match(refusalWords("stale_revision", op(id(10)), goal, me), /^Jun changed the task “Task 10”/);
  assert.match(refusalWords("stale_revision", op(id(10)), goal, jun), /^You changed the task/);
  assert.match(refusalWords("goal_task_not_found", op(id(30)), goal, jun), /^Ada removed/);
  assert.match(refusalWords("stale_revision", op(id(12)), goal, me), /can’t see/);
  assert.match(refusalWords("something_new", null, null, me), /wasn’t saved/);
});
