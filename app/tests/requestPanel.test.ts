import assert from "node:assert/strict";
import { test } from "node:test";

import { base, version, type Finish } from "../src/model/finish.ts";
import { needsYouItems, summariseRequest, type Lane, type Request } from "../src/model/request.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { requestTalk } from "../src/model/requestTalk.ts";
import { changesByAgent, taskGroups, taskTitle } from "../src/model/requestTasks.ts";
import type { ChatItem, Thread } from "../src/model/thread.ts";
import { rightPanel } from "../src/ui/rightPanel.ts";

const lane = (id: string, status: string | null, extra: Partial<Lane> = {}, items: ChatItem[] = [], thread: Partial<Thread> = {}): Lane => ({
  id, threadId: `t-${id}`, name: id.toUpperCase(), responsibility: "write", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [],
  started: status !== null,
  thread: status === null ? null : {
    id: `t-${id}`, projectId: "p", projectName: "acme", instruction: "", createdAt: 1000, updatedAt: 1000, written: [], stopping: false,
    task: { task: id, title: null, state: status, status, attention: null, failure: null, isDraft: false, files: 0, added: 0, removed: 0 },
    items: [{ kind: "you", id: `${id}:you:0`, text: "the brief" }, ...items], ...thread,
  } as unknown as Thread,
  ...extra,
} as Lane);
const you = (id: string, text: string, at: number): ChatItem => ({ kind: "you", id, text, at });
const says = (id: string, text: string, at: number): ChatItem => ({ kind: "agent", id, text, at });

test("tasks stand in a few plain groups, and an empty group isn't drawn", () => {
  const lanes = [lane("api", "applying"), lane("ui", "needsReview", {}, [], { task: { status: "needsReview", files: 2 } as never }), lane("tests", "failed"),
    lane("note", null, { dependsOnLaneIds: ["api"], dependsOn: ["API"] }), lane("docs", "stopped"), lane("db", "applying", { pinned: true })];
  assert.deepEqual(taskGroups({ lanes }).map(({ label, lanes }) => [label, lanes.map(({ id }) => id)]),
    [["Needs you", ["tests"]], ["Working", ["db", "api"]], ["Next", ["note"]], ["Stopped", ["docs"]], ["Done", ["ui"]]]);
  assert.deepEqual(taskGroups({ lanes: [] }), []);
});

test("a task is the first sentence of what the agent was asked, or its name when that says nothing of its own", () => {
  const a = lane("api", "applying", { brief: "Split src/checkout/Page.tsx into steps. Keep the form state.\n\nMore." });
  const b = lane("ui", "applying", { brief: "" });
  assert.equal(taskTitle({ lanes: [a, b] }, a), "Split src/checkout/Page.tsx into steps");
  assert.equal(taskTitle({ lanes: [a, b] }, b), "UI");
  const how = lane("docs", "applying", { brief: "Make orders over 5000 cents ship free, with tests covering the edge." });
  assert.equal(taskTitle({ lanes: [how, b] }, how), "Make orders over 5000 cents ship free");
  const list = lane("steps", "applying", { brief: "Add routes for address, delivery and payment" });
  assert.equal(taskTitle({ lanes: [list, b] }, list), "Add routes for address, delivery and payment");
  const race = [lane("race-1", "applying", { brief: "Same words here." }), lane("race-2", "applying", { brief: "Same words here." })];
  assert.equal(taskTitle({ lanes: race }, race[0]!), "RACE-1", "the same words for several name nobody");
});

test("changed files are counted once across agents, and not at all when an agent named fewer than it changed", () => {
  const wrote = (id: string, written: string[], files: number) => lane(id, "applying", {}, [], { written, task: { status: "applying", files, added: 1, removed: 0 } as never });
  assert.equal(changesByAgent({ lanes: [wrote("a", ["x.ts", "y.ts"], 2), wrote("b", ["y.ts"], 1), lane("c", null)] }).count, 2);
  assert.equal(changesByAgent({ lanes: [wrote("a", ["x.ts"], 3)] }).count, null);
  assert.equal(changesByAgent({ lanes: [lane("c", null)] }).count, 0);
});

test("a message sent to every agent is said once; one sent to a single agent says whom", () => {
  const lanes = [
    lane("api", "applying", {}, [you("a1", "Round each line", 5000), you("a2", "Only you", 60_000)]),
    lane("ui", "applying", {}, [you("u1", "Round each line", 5002)]),
    lane("note", null),
  ];
  assert.deepEqual(requestTalk({ lanes }).flatMap((entry) => (entry.kind === "you" ? [[entry.text, entry.to]] : [])),
    [["Round each line", null], ["Only you", ["API"]]]);
});

test("the same words sent again to an agent are a new message, and another's words aren't the person's", () => {
  const lanes = [lane("api", "applying", {}, [you("a1", "Go on", 5000), you("a2", "Go on", 6000), { ...you("a3", "From the coordinator", 7000), from: "coordinator" } as ChatItem])];
  assert.equal(requestTalk({ lanes }).filter((entry) => entry.kind === "you").length, 2);
});

test("what an agent answers to the person is said after the message; that it started, planned or finished isn't", () => {
  const turn = (n: number, at: number): ChatItem => ({ kind: "turn", id: `turn${n}`, thread: "t-api", number: n, at });
  const done = { task: { status: "needsReview", files: 1 } as never };
  const planned = lane("api", "needsReview", {}, [says("p", "Here is my plan.", 1500), turn(1, 1600), says("s1", "Built the route.", 2000), turn(2, 2100)], done);
  assert.deepEqual(requestTalk({ lanes: [planned, lane("ui", "failed")] }), [], "two turns of its own are no news");
  const asked = lane("api", "needsReview", {}, [says("s1", "Built the route.", 2000), turn(1, 2100), you("y", "Why a queue?", 3000), says("s2", "Looking.", 3500), says("s3", "# Answer\n\nTo keep the order.\n\nMore.", 4000), turn(2, 4100)], done);
  assert.deepEqual(requestTalk({ lanes: [asked, lane("ui", "applying")] }).map((entry) => (entry.kind === "you" ? ["you", entry.text, entry.to] : [entry.name, entry.text])),
    [["you", "Why a queue?", ["API"]], ["API", "To keep the order."]]);
  const still = lane("api", "applying", {}, [you("y", "Why a queue?", 3000), says("s2", "Looking.", 3500)]);
  assert.equal(requestTalk({ lanes: [still] }).length, 1, "not before it's done");
});

const planned = (lanes: Lane[], more: Partial<Request> = {}): Request => ({ id: "r", projectId: "p", phase: "active", mode: "auto", handoffs: [], lanes, updatedAt: 1,
  proposal: { status: "planned", title: "T", summary: "S", readOnly: false, agents: [] }, ...more } as unknown as Request);
const wrote = { task: { status: "needsReview", state: "needsReview", files: 1, added: 1, removed: 0 } as never };
const lines = (request: Request, joins = true) => requestProgress(request, undefined, joins)!.stages.map(({ mark, label, note, count }) => [mark, label, note, count]);

test("a request's progress is a few stages with real counts, however often its agents took a turn", () => {
  const building = planned([lane("api", "needsReview", {}, [says("a", "x", 1), says("b", "y", 2)], wrote), lane("ui", "applying"), lane("docs", "applying"), lane("note", null, { dependsOnLaneIds: ["ui"], dependsOn: ["UI"] })]);
  assert.deepEqual(lines(building), [["review", "Plan", "", "4 tasks"], ["running", "Building", "UI and DOCS", "1 of 4"], ["waiting", "Put together", "", ""], ["waiting", "Check", "", ""]]);
  assert.deepEqual(lines(building, false).map(([, label]) => label), ["Plan", "Building"], "an engine that can't put it together promises nothing");
  const failed = requestProgress(planned([lane("api", "failed"), lane("ui", "needsReview", {}, [], wrote)]), undefined, true)!;
  assert.deepEqual([failed.stages[1]!.mark, failed.stages[1]!.count, failed.stuck.map(({ name }) => name), failed.settled], ["failed", "1 of 2", ["API"], false]);
  const task = { task: "Checkout" };
  const shared = planned([lane("api", "needsReview", task, [], wrote), lane("ui", "applying", task), lane("docs", "needsReview", {}, [], wrote)]);
  assert.equal(requestProgress(shared, undefined, true)!.stages[1]!.count, "1 of 2", "a task is done when all of its agents are");
  assert.equal(requestProgress(planned([lane("api", "applying")]), undefined, true), null, "one agent's own conversation says it");
});

test("all agents being done isn't a finished request until their work was put together and checked", () => {
  const lanes = [lane("api", "needsReview", {}, [], wrote), lane("ui", "needsReview", {}, [], wrote)];
  const none = requestProgress(planned(lanes), undefined, true)!;
  assert.equal(none.settled, false);
  assert.equal(none.stages[1]!.label, "Built");
  const finish = (more: Partial<Finish>): Request => {
    const request = planned(lanes);
    return { ...request, finish: { app: "a", phase: "ready", of: version(request), base: base(request), told: 0, rounds: 0, checks: [], checked: true, ...more } };
  };
  assert.deepEqual(lines(finish({ phase: "joining" })).at(-2), ["running", "Putting the work together", "", ""]);
  assert.deepEqual(lines(finish({ phase: "settling", overlaps: ["src/styles.css"] })).at(-2), ["running", "Settling what overlaps", "src/styles.css", ""]);
  const checking = finish({ phase: "checking", server: true, checks: [{ name: "npm test", role: "test", state: "running" }, { name: "tsc", role: "typecheck", state: "passed" }], checked: false });
  assert.deepEqual(lines(checking).at(-1), ["running", "Checking", "Starting the app and Tests", "1 of 4"]);
  const ready = requestProgress(finish({ server: true, started: true, page: { opened: true, blank: false, errors: [] }, checks: [{ name: "npm test", role: "test", state: "passed" }] }), undefined, true)!;
  assert.deepEqual([ready.settled, ready.summary], [true, "Built 2 tasks · put together · 3 checks passed"]);
  const unchecked = requestProgress(finish({ server: true, started: true, page: null, checks: null }), undefined, true)!;
  assert.equal(unchecked.stages.at(-1)!.count, "1 of 2 passed");
  const stuck = requestProgress(finish({ phase: "needsYou", overlaps: ["src/styles.css"], why: "x" }), undefined, true)!;
  assert.deepEqual([stuck.settled, stuck.stages.at(-2)!.mark, stuck.stages.at(-2)!.label], [false, "needs-you", "Not put together"]);
});

test("a final pass that an agent still waits for is shown when it fails or is stopped; one nobody waits for isn't", () => {
  const failure = { task: { status: "failed", state: "failed", files: 0, added: 0, removed: 0, failure: { code: "limit", message: "The usage limit is reached." } } as never };
  const writers = [lane("api", "needsReview", {}, [], wrote), lane("ui", "needsReview", {}, [], wrote)];
  const pass = lane("final", "failed", { name: "Final pass", responsibility: "integrate", dependsOnLaneIds: ["api", "ui"] }, [], failure);
  const reader = lane("read", null, { writes: false, dependsOn: ["Final pass"], dependsOnLaneIds: ["final"] });
  const waits = planned([...writers, reader, pass]);
  assert.deepEqual(needsYouItems(waits).filter(({ kind }) => kind === "failed").map((item) => [item.laneName, "summary" in item && item.summary]), [["Final pass", "The usage limit is reached."]]);
  const progress = requestProgress(waits, undefined, true)!;
  assert.deepEqual([progress.stages[1]!.mark, progress.stages[1]!.count, progress.stuck.map(({ name }) => name), progress.lanes.length], ["failed", "2 of 3", ["Final pass"], 4]);
  const { state, section, counts } = summariseRequest(waits);
  assert.deepEqual([state.tone, section, counts.failed, counts.blocked, counts.total], ["failed", "needs-you", 1, 1, 4]);
  const stopped = requestProgress(planned([...writers, reader, { ...pass, started: false, thread: null, cancelled: true }]), undefined, true)!;
  assert.deepEqual([stopped.stages[1]!.mark, stopped.stuck.map(({ name }) => name)], ["paused", ["Final pass"]]);
  // The one that waited was stopped too, or nobody ever did: the others' work stands without it.
  for (const lanes of [[...writers, { ...reader, cancelled: true }, pass], [...writers, pass]]) {
    const alone = planned(lanes);
    assert.equal(needsYouItems(alone).some(({ kind }) => kind === "failed"), false);
    assert.equal(requestProgress(alone, undefined, true)!.stuck.some(({ name }) => name === "Final pass"), false);
    assert.equal(summariseRequest(alone).counts.failed, 0);
  }
});

test("the request's list is there until it's hidden, and in a narrow window only when it's asked for", () => {
  assert.equal(rightPanel.isListed("r"), true);
  assert.equal(rightPanel.isListed("r", true), false);
  assert.equal(rightPanel.list("r"), "tasks");
  rightPanel.show("r", "agents");
  assert.equal(rightPanel.list("r"), "agents");
  assert.equal(rightPanel.isListed("r", true), true);
  rightPanel.roomy();
  assert.equal(rightPanel.isListed("r", true), false, "narrowing again doesn't cover the conversation");
  rightPanel.hide("r");
  assert.equal(rightPanel.isListed("r"), false);
  assert.equal(rightPanel.isListed("other"), true);
  rightPanel.show("r");
  assert.equal(rightPanel.list("r"), "agents", "it comes back as it was");
});
