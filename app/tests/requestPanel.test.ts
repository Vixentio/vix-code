import assert from "node:assert/strict";
import { test } from "node:test";

import type { Lane } from "../src/model/request.ts";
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

test("agents that start together are one line, and each end is one, in the order they happened", () => {
  const lanes = [
    lane("api", "needsReview", {}, [says("s1", "**Added** the route.\nMore.", 9000)], { task: { status: "needsReview", files: 1 } as never }),
    lane("ui", "failed", {}, [], { createdAt: 3000, task: { status: "failed", failure: { code: "x", message: "It ran out of memory." } } as never }),
    lane("note", "applying", {}, [says("n1", "Reading.", 200_500)], { createdAt: 200_000 }),
  ];
  assert.deepEqual(requestTalk({ lanes }).map((entry) => entry.kind === "started" ? ["started", ...entry.agents.map(({ name }) => name)] : entry.kind === "you" ? [] : [entry.kind, entry.name, entry.words]), [
    ["started", "API", "UI"], ["failed", "UI", "It ran out of memory."], ["finished", "API", "Added the route."], ["started", "NOTE"],
  ]);
});

test("a turn that ended before a follow-up stays said, and the follow-up's end is said after it", () => {
  const lanes = [lane("api", "complete", {}, [says("s1", "First.", 2000), { kind: "turn", id: "turn1", thread: "t-api", number: 1, at: 2100 }, you("y", "Again", 3000), says("s2", "Second.", 4000)])];
  assert.deepEqual(requestTalk({ lanes }).slice(1).map((entry) => ("words" in entry ? entry.words : entry.kind)), ["First.", "you", "Second."]);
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
