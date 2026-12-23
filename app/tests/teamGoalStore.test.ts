import assert from "node:assert/strict";
import { test } from "node:test";

import { goalLocked } from "../src/goalStore.ts";
import { editNote, editTask, type Goal } from "../src/model/goals.ts";
import { teamGoalServer } from "../src/preview/teamGoals.ts";
import { createStore, type Ports } from "../src/store.ts";

const uuid = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const share = uuid(1), ada = { id: "aaaa0000-aaaa-4aaa-8aaa-000000000001", name: "Ada" }, jun = { id: uuid(3), name: "Jun" };
const WORDS = { name: "Move billing", outcome: "Every invoice uses it.", due: null, project: "p1" };
const settled = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function harness(server = teamGoalServer(share), loaded: Goal[] = []) {
  let next = 1_000;
  const sent: [string, Record<string, unknown>][] = [], saved: Goal[][] = [];
  const hold: { before: ((action: string) => unknown) | null; after: ((action: string) => unknown) | null } = { before: null, after: null };
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: ada.id, email: "ada@example.test" }), engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "billing", root: "/work/billing" }], signOut: async () => {},
    workList: async () => ({ work: [{ id: uuid(90), share, title: "Jun's request", state: "in_progress", projectName: "web", teamTitle: "Acme", updatedAt: "2026-12-21T08:00:00Z" }] }),
    start: async () => ({}), planRequest: async () => ({ planner: "none" }), answer: async () => ({}), stop: async () => ({}), archive: async () => {},
    newID: () => uuid(++next), now: () => 1_000,
    // What waits on a running lane never keeps the test open.
    watchTimers: { schedule: (run: () => void, ms: number) => setTimeout(run, ms).unref(), cancel: clearTimeout },
    night: { load: async () => ({ night: null }), save: async () => {}, watch: async () => {} },
    goals: { load: async () => ({ goals: loaded }), save: async (goals: readonly Goal[]) => { saved.push(structuredClone([...goals])); } },
    sharing: async (action: string, body: Record<string, unknown>) => {
      if (!action.startsWith("goal")) throw { reason: "invalid_action" };
      sent.push([action, structuredClone(body)]);
      await hold.before?.(action);
      const answer = server.call(action, body);
      await hold.after?.(action);
      return answer;
    },
  } as unknown as Ports);
  const goal = () => store.get().goals.list[0]!;
  const writes = () => sent.filter(([action]) => action !== "goalList" && action !== "goalRead").map(([action]) => action);
  const team = () => store.get().goals.team;
  return { store, server, sent, saved, hold, goal, writes, team, as: (who: typeof ada, run: () => void) => { server.state.me = who; run(); server.state.me = ada; } };
}

/** Signed in, with a goal of two tasks and two notes shared; the second note stays here. */
async function shared() {
  const h = harness();
  await h.store.load();
  await settled();
  h.store.goals.create(WORDS, undefined, undefined, { tasks: ["One", "Two"], limit: { dollars: 5, requests: null } });
  const { id } = h.goal();
  h.store.goals.addNote(id, { title: "Stays", text: "private words", kind: "note", include: true });
  h.store.goals.addNote(id, { title: "Goes", text: "shared words", kind: "decision", include: true });
  assert.equal(await h.store.goals.team.share(id, share, new Set([h.goal().notes[0]!.id]), new Set()), null);
  await settled();
  const kept = h.server.goals.get(id)!;
  const call = (action: string, body: Record<string, unknown>) => h.as(jun, () => h.server.call(action, { operation: crypto.randomUUID(), goal: id, ...body }));
  return { ...h, id, kept, call };
}

test("a goal goes to the team once, with the chosen note and without the limit or the other note", async () => {
  const { sent, goal, saved, writes, kept } = await shared();
  assert.deepEqual(writes(), ["goalSave"]);
  const body = JSON.stringify(sent.find(([action]) => action === "goalSave")![1]);
  assert.ok(body.includes("shared words") && !body.includes("private words") && !body.includes("dollars"));
  assert.deepEqual([goal().share, goal().limit!.dollars, goal().notes.map((note) => [note.title, note.here ?? false])], [share, 5, [["Stays", true], ["Goes", false]]]);
  assert.equal(kept.notes.length, 1);
  assert.equal(saved.at(-1)![0]!.share, share);
});

test("sharing again after no answer is the same operation", async () => {
  const h = harness();
  await h.store.load(); await settled();
  h.store.goals.create(WORDS);
  let fail = true;
  h.hold.after = (action) => { if (action === "goalSave" && fail) { fail = false; throw { reason: "offline", message: "You’re offline." }; } };
  assert.match((await h.store.goals.team.share(h.goal().id, share, new Set(), new Set()))!, /offline/i);
  assert.equal(h.goal().share, undefined);
  assert.equal(await h.store.goals.team.share(h.goal().id, share, new Set(), new Set()), null);
  const [first, second] = h.sent.filter(([action]) => action === "goalSave");
  assert.deepEqual(first, second);
});

test("quick edits of one task go in order, each from the revision before it", async () => {
  const { store, goal, id, kept, sent } = await shared();
  const task = goal().tasks[0]!.id;
  for (const words of ["One a", "One b", "One c"]) store.goals.change(id, (each) => editTask(each, task, words));
  store.goals.addTask(id, "Three");
  const three = goal().tasks.at(-1)!.id;
  store.goals.change(id, (each) => editTask(each, three, "Three more"));
  assert.deepEqual(goal().tasks.map((each) => each.text), ["One c", "Two", "Three more"], "shown at once");
  await settled();
  assert.deepEqual(kept.tasks.map((each) => each.words), ["One c", "Two", "Three more"]);
  assert.deepEqual(sent.filter(([action]) => action === "goalTaskSave").map(([, body]) => body.expected), [1, 2, 3, 0, 1]);
  assert.equal(store.get().goals.team.refused[id], undefined);
});

test("a teammate's change arrives by the hint, and one made to the same task meanwhile is never written over", async () => {
  const { store, goal, id, kept, call, team } = await shared();
  const [one, two] = goal().tasks.map((each) => each.id);
  call("goalTaskSave", { task: two, expected: 1, words: "Two by Jun" });
  store.goals.team.hint(share, id);
  await settled();
  assert.equal(goal().tasks[1]!.text, "Two by Jun");
  call("goalTaskSave", { task: one, expected: 1, words: "One by Jun" });
  store.goals.change(id, (each) => editTask(each, one!, "One by Ada"));
  store.goals.change(id, (each) => editTask(each, two!, "Two by Ada"));
  await settled();
  assert.deepEqual(kept.tasks.map((each) => each.words), ["One by Jun", "Two by Ada"], "the other change still goes");
  assert.deepEqual(goal().tasks.map((each) => each.text), ["One by Jun", "Two by Ada"]);
  assert.match(team().refused[id]!.words, /^Jun changed the task “One”/);
  assert.equal(team().refused[id]!.text, "One by Ada");
});

test("no answer keeps the change, sends it again as the same operation, and Discard goes back", async () => {
  const { store, goal, id, hold, kept, team, sent } = await shared();
  const task = goal().tasks[0]!.id;
  hold.before = () => { throw { reason: "offline", message: "You’re offline." }; };
  store.goals.change(id, (each) => editTask(each, task, "Later"));
  await settled();
  assert.match(team().waiting[id]!, /offline/i);
  assert.equal(goal().tasks[0]!.text, "Later");
  hold.before = null;
  await store.goals.team.retry(id);
  assert.equal(kept.tasks[0]!.words, "Later");
  assert.equal(team().waiting[id], undefined);
  const tries = sent.filter(([action]) => action === "goalTaskSave");
  assert.deepEqual(tries[0], tries[1]);
  hold.before = () => { throw { reason: "offline", message: "You’re offline." }; };
  store.goals.change(id, (each) => editTask(each, task, "Never"));
  await settled();
  store.goals.team.discard(id);
  assert.deepEqual([goal().tasks[0]!.text, team().waiting[id]], ["Later", undefined]);
});

test("a note leaves this computer only when the person shares it, and comes back when it's refused", async () => {
  const { store, goal, id, kept, writes, saved, team, hold } = await shared();
  const note = () => goal().notes.find((each) => each.title === "Stays")!;
  store.goals.change(id, (each) => editNote(each, note().id, { text: "still private" }));
  await settled();
  assert.deepEqual(writes(), ["goalSave"]);
  const go = () => store.goals.change(id, (each) => ({ ...each, notes: each.notes.map(({ here: _, ...one }) => one) }));
  hold.before = () => { throw { reason: "too_many_goal_notes" }; };
  go();
  hold.before = (action) => { if (action === "goalNoteSave") throw { reason: "too_many_goal_notes" }; };
  await settled();
  assert.deepEqual([note().here, note().text, kept.notes.length], [true, "still private", 1]);
  assert.match(team().refused[id]!.words, /shared notes/);
  hold.before = null;
  go();
  await settled();
  assert.deepEqual([note().here, kept.notes.length], [undefined, 2]);
  assert.equal(saved.at(-1)![0]!.notes.length, 2);
});

test("text with a key in it never leaves", async () => {
  const { store, goal, id, writes, team } = await shared();
  store.goals.change(id, (each) => editTask(each, goal().tasks[0]!.id, `use sk-ant-${"a1B2c3D4".repeat(6)}`));
  await settled();
  assert.deepEqual(writes(), ["goalSave"]);
  assert.equal(goal().tasks[0]!.text, "One");
  assert.match(team().refused[id]!.words, /password or key/);
});

test("a viewer reads and changes nothing, and neither does anyone once it's archived", async () => {
  const { store, goal, id, server, writes, team } = await shared();
  server.state.canEdit = false;
  await store.goals.team.open(id);
  assert.ok(goalLocked(store.get().goals, goal()));
  store.goals.addTask(id, "No");
  assert.equal(goal().tasks.length, 2);
  server.state.canEdit = true;
  await store.goals.team.open(id);
  store.goals.remove(id);
  await settled();
  assert.deepEqual([writes().at(-1), team().reads[id]!.archived, goalLocked(store.get().goals, goal())], ["goalArchive", true, true]);
  assert.deepEqual((await store.goals.team.archived()).map((each) => each.id), [id]);
  store.goals.team.archive(id, false);
  await settled();
  assert.equal(goalLocked(store.get().goals, goal()), false);
});

test("an older server, or goals switched off, offers nothing and keeps this computer's parts", async () => {
  const { store, goal, id, server, team, saved } = await shared();
  server.state.on = false;
  await store.goals.team.open(id);
  assert.deepEqual([team().shares, team().reads], [{}, {}]);
  assert.equal(goal().notes.find((note) => note.title === "Stays")!.text, "private words");
  assert.ok(goalLocked(store.get().goals, goal()));
  store.goals.create({ ...WORDS, name: "Mine" });
  await settled();
  assert.equal(saved.at(-1)!.length, 2);
  const old = harness();
  old.server.state.on = false;
  await old.store.load(); await settled();
  assert.deepEqual([old.team().shares, old.sent.map(([action]) => action)], [{}, ["goalList"]]);
});

test("a teammate's goals are read again after sign-in and gone from this computer after sign-out", async () => {
  const { server, id } = await shared();
  const other = harness(server);
  await other.store.load(); await settled();
  assert.deepEqual(other.store.get().goals.list.map((goal) => [goal.id, goal.name]), [[id, "Move billing"]]);
  await other.store.goals.team.open(id);
  assert.equal(other.goal().tasks[0]!.text, "One");
  assert.deepEqual(other.saved.at(-1) ?? [], []);
  await other.store.signOut();
  assert.deepEqual([other.store.get().goals.list, other.team().reads], [[], {}]);
});

test("a goal removed from the team stays as last seen where it was shared from, until it's removed here", async () => {
  const { store, server, goal, id, saved, team } = await shared();
  server.goals.delete(id);
  await store.goals.team.open(id);
  assert.deepEqual([goal().name, team().reads[id]], ["Move billing", undefined]);
  store.goals.team.forget(id);
  await settled();
  assert.deepEqual([store.get().goals.list, saved.at(-1)], [[], []]);
});

test("a request started from a shared goal keeps its task here, and the team's task follows it once the team has it", async () => {
  const { store, goal, id, kept, writes } = await shared();
  const task = goal().tasks[0]!.id;
  const request = (await store.startRace({ id: "p1", name: "billing", root: "/work/billing" }, "One", "ask" as never, [{ agent: "claude" }, { agent: "claude" }] as never, undefined, undefined, { goal: { goal: id, tasks: [], context: null } }))!;
  const own = store.get().requests[request]!;
  Object.assign(own, { localTeam: { share, teamTitle: "Acme", status: "pending" } });
  store.goals.change(id, (each) => ({ ...each, tasks: each.tasks.filter((one) => one.request !== request).map((one) => (one.id === task ? { ...one, request, share } : one)) }));
  await settled();
  await store.goals.team.open(id);
  assert.deepEqual([goal().tasks[0]!.request, goal().tasks[0]!.share, kept.tasks[0]!.work], [request, null, null]);
  Object.assign(store.get().requests[request]!, { localTeam: { share, teamTitle: "Acme", status: "shared" } });
  store.goals.team.refresh();
  await settled();
  assert.deepEqual([goal().tasks[0]!.share, kept.tasks[0]!.work], [share, request]);
  const sent = writes().length;
  store.goals.team.refresh();
  await settled();
  assert.equal(writes().length, sent);
  // A teammate takes it off again.
  Object.assign(kept.tasks[0]!, { work: null, revision: Number(kept.tasks[0]!.revision) + 1 });
  await store.goals.team.open(id);
  store.goals.team.refresh();
  await settled();
  assert.deepEqual([goal().tasks[0]!.request, writes().length], [null, sent]);
});

test("the night shift never starts a task of a shared goal, also one queued before it was shared", async () => {
  const h = harness();
  await h.store.load();
  await settled();
  h.store.goals.create(WORDS, undefined, undefined, { tasks: ["One"], limit: null });
  const { id, tasks } = h.goal();
  h.store.night.add({ goal: id, task: tasks[0]!.id }, "p1", "One");
  assert.equal(await h.store.goals.team.share(id, share, new Set(), new Set()), null);
  await h.store.night.start();
  await h.store.night.tick();
  await settled();
  assert.deepEqual(h.store.get().night.night!.items.map((item) => [item.stop, item.request]), [["shared", null]]);
});
