import assert from "node:assert/strict";
import { test } from "node:test";

import { agentRecords, hintWords, keptWords, mostKept, outcomeOf, sentBack, type AgentRecord } from "../src/model/agentRecord.ts";
import type { AgentKind } from "../src/model/agents.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { apply, newThread, type ChatItem } from "../src/model/thread.ts";

let count = 0;
function lane(agent: AgentKind, change: Partial<Lane> = {}, items: ChatItem[] = [], files = 2, status = "needsReview"): Lane {
  const id = `t${++count}`;
  const thread = apply(newThread(id, "p1", "acme", "x", 0), "thread.task", { status, state: "readyForReview", files }, 1);
  return { id, threadId: id, name: id, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, agent, thread: { ...thread, items }, ...change };
}
const request = (lanes: Lane[], change: Partial<Request> = {}): Request => ({ ...newRequest(`r${++count}`, "p1", "acme", "x", 0), phase: "active", lanes, ...change });
const pull = (url = `https://github.com/a/b/pull/${++count}`) => ({ publication: { status: "published", pullRequest: { number: 1, url } } }) as unknown as Partial<Request>;
const thrown = { archived: { at: 1, lanes: {} } } as Partial<Request>;
const many = (agent: AgentKind, kept: number, not: number) =>
  [...Array.from({ length: kept }, () => request([lane(agent)], pull())), ...Array.from({ length: not }, () => request([lane(agent)], thrown))];

test("kept, not used and undecided", () => {
  const [a, b] = [lane("claudeCode"), lane("codex")];
  assert.equal(outcomeOf(request([a], pull()), a), "kept");
  assert.equal(outcomeOf(request([a], { ...pull(), ...thrown }), a), "kept", "published, then archived");
  assert.equal(outcomeOf(request([a], { archived: { at: 1, lanes: {}, merged: true } }), a), "kept");
  assert.equal(outcomeOf(request([a], thrown), a), "notUsed");
  assert.equal(outcomeOf(request([a]), a), null);
  const race = request([a, b], { race: { winner: a.id, lanes: [a.id, b.id] } as never });
  assert.deepEqual([outcomeOf(race, a), outcomeOf(race, b)], ["kept", "notUsed"]);
  assert.equal(outcomeOf(request([a, b], { race: { lanes: [a.id, b.id] } as never }), a), null, "still comparing");
  assert.equal(outcomeOf({ ...race, ...thrown }, a), "notUsed", "picked, then thrown away");
});

test("only this project’s own finished work with changes is counted", () => {
  const others = [
    request([lane("codex")], { ...pull(), projectId: "p2" }),
    request([lane("codex")], { ...pull(), cloud: { share: "s", teamTitle: "Acme", plan: false } }),
    request([lane("codex", { cloud: true } as never)], pull()),
    request([lane("codex", { writes: false })], pull()),
    request([lane("codex", {}, [], 0)], pull()),
    request([lane("codex", {}, [], 2, "applying")], pull()),
  ];
  assert.deepEqual(agentRecords(others, "p1"), []);
  const [record] = agentRecords([...others, request([lane("codex")])], "p1");
  assert.deepEqual([record!.results, record!.waiting], [0, 1]);
});

test("what needed changes, what a review asked for, time and cost carry their own counts", () => {
  const turn = { kind: "turn", id: "n", thread: "t", number: 1 } as ChatItem;
  const you = (from?: "coordinator" | "app") => ({ kind: "you", id: "y", text: "Use the tokens", ...(from ? { from } : {}) }) as ChatItem;
  assert.deepEqual([sentBack(lane("codex", {}, [you(), turn])), sentBack(lane("codex", {}, [turn, you()])), sentBack(lane("codex", {}, [turn, you("coordinator")])), sentBack(lane("codex", {}, [turn, you("app")]))], [false, true, false, false]);
  const rewound = lane("codex");
  const list = [
    request([lane("codex", { usage: { activeMs: 60_000, costUSD: 0.5, turns: 1 } }, [turn, you()])], pull("https://github.com/a/b/pull/901")),
    request([rewound], pull("https://github.com/a/b/pull/902")),
    request([lane("codex", { usage: { activeMs: 120_000, costUSD: null, turns: 1 } })], pull("https://github.com/a/b/pull/903")),
    request([lane("codex")], thrown),
  ];
  const [record] = agentRecords(list, "p1", {
    tookBack: new Set([rewound.threadId]), ships: { "https://github.com/a/b/pull/901": { answered: [11, 12] }, "https://github.com/a/b/pull/903": { answered: [] } },
    pulls: { "https://github.com/a/b/pull/902": { review: "changesRequested" } as never }, usage: { [rewound.threadId]: { activeMs: 30_000, costUSD: 0.25, turns: 1 } },
  });
  assert.deepEqual({ ...record, models: 0, kinds: 0 }, { agent: "codex", results: 4, kept: 3, waiting: 0, changed: 2, published: 3, reviewed: 3, reviewAsked: 2,
    activeMs: 210_000, timed: 3, costUSD: 0.75, priced: 2, models: 0, kinds: 0 });
});

test("models and kinds: a kind only where a plan gave the part one", () => {
  const planned = request([lane("codex", { responsibility: "test", model: "a" }), lane("codex", { model: "b" })], { ...pull(), proposal: { status: "planned" } as never });
  const single = request([lane("codex", { model: "a" })], thrown);
  const [record] = agentRecords([planned, single], "p1");
  assert.deepEqual(record!.models, [{ key: "a", kept: 1, results: 2 }, { key: "b", kept: 1, results: 1 }]);
  assert.deepEqual(record!.kinds.map(({ key, results }) => [key, results]).sort(), [["implement", 1], ["test", 1], ["whole", 1]]);
});

test("under five results there are no figures, and the count is still said", () => {
  const [four] = agentRecords(many("codex", 4, 0), "p1");
  assert.equal(keptWords(four!), "Not enough yet (4 of 5 results)");
  const [six] = agentRecords(many("codex", 4, 2), "p1");
  assert.equal(keptWords(six!), "4 of 6 kept");
});

test("the line needs enough results of two agents, seven in ten kept and twenty points between them", () => {
  const best = (...lists: Request[][]) => mostKept(agentRecords(lists.flat(), "p1"));
  assert.equal(hintWords(best(many("codex", 7, 2), many("claudeCode", 3, 4))!), "Codex’s results were kept most often here (7 of 9).");
  assert.equal(best(many("codex", 9, 0)), null, "nothing to compare with");
  assert.equal(best(many("codex", 9, 0), many("claudeCode", 0, 4)), null, "the other has too few");
  assert.equal(best(many("codex", 4, 0), many("claudeCode", 1, 9)), null, "too few of its own");
  assert.equal(best(many("codex", 6, 3), many("claudeCode", 1, 9)), null, "under seven in ten");
  assert.equal(best(many("codex", 8, 2), many("claudeCode", 7, 3)), null, "too close");
  assert.equal((best(many("codex", 9, 1), many("claudeCode", 7, 3)) as AgentRecord).agent, "codex", "exactly twenty points");
  assert.equal(best(many("codex", 10, 0), many("claudeCode", 9, 1), many("cursor", 0, 9)), null, "the second best decides");
});

test("a pull request whose review nobody read here isn’t counted as one that asked for nothing", () => {
  const url = (n: number) => `https://github.com/a/b/pull/${n}`;
  const published = [1, 2, 3].map((n) => request([lane("codex")], { publication: { status: "published", pullRequest: { number: n, url: url(n) } } as never }));
  const [record] = agentRecords(published, "p1", { pulls: { [url(1)]: { review: "approved" } as never } });
  assert.deepEqual([record!.published, record!.reviewed, record!.reviewAsked], [3, 1, 0]);
});
