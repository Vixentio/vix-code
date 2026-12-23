import assert from "node:assert/strict";
import test from "node:test";

import { goalUse, limitReached, readLimit, uncountedWords, useWords } from "../src/model/goalLimit.ts";
import { addTask, linkRequest, newGoal, parseGoals, recordGone, setLimit, type Goal } from "../src/model/goals.ts";
import { BUILT_IN_TEMPLATES, parseTemplates, templateOf } from "../src/model/goalTemplates.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";

const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const WORDS = { name: "Move billing", outcome: "Every invoice uses it.", due: "2027-01-31", project: id(10) };

function request(n: number, agent = "claude", extra: Partial<Request> = {}): Request {
  const thread = `t${n}`;
  const task = { task: "k", title: null, state: "complete", status: "complete", attention: null, isDraft: false, failure: null, files: 1, added: 1, removed: 0, model: "m", plan: null };
  const lane = { id: thread, threadId: thread, name: "Main", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, agent,
    thread: { ...newThread(thread, "p1", "billing", "Do it", 1), task } } as unknown as Lane;
  return { ...newRequest(id(n), "p1", "billing", "Do it", 1), phase: "active", lanes: [lane], ...extra };
}
const has = (goal: Goal, ...ids: number[]) => ids.reduce((now, n) => linkRequest(now, [], { id: id(n), share: null, title: `R${n}` }, `k${n}`), goal);
const cost = (costUSD: number | null) => ({ costUSD });

test("only what agents reported counts, and the silent ones are named", () => {
  const goal = setLimit(has(newGoal(id(11), WORDS, 0)!, 20, 21, 22), { dollars: 5, requests: 4 });
  const requests = { [id(20)]: request(20), [id(21)]: request(21, "codex") };
  const use = goalUse(goal, requests, { t20: cost(1.5), t21: cost(null) });
  assert.deepEqual(use, { requests: 3, dollars: 1.5, silent: ["codex"], elsewhere: 1 });
  assert.equal(limitReached(goal.limit, use), null);
  assert.deepEqual(useWords(goal.limit!, use), ["3 of 4 requests", "$1.50 of $5.00 reported"]);
  assert.equal(uncountedWords(goal.limit!, use), "Codex reports no cost, and 1 request ran in the cloud or on another computer, so that isn’t in the dollars. The number of requests covers it.");
  assert.match(uncountedWords({ ...goal.limit!, requests: null }, use)!, /Set a number of requests/);
  // Nothing reported isn't zero dollars.
  assert.deepEqual(useWords(goal.limit!, goalUse(goal, {}, {})), ["3 of 4 requests", "Nothing of $5.00 reported"]);
});

test("at either limit nothing new starts; raised, it does", () => {
  const goal = has(newGoal(id(11), WORDS, 0)!, 20, 21);
  const use = goalUse(setLimit(goal, { dollars: 2, requests: null }), { [id(20)]: request(20), [id(21)]: request(21) }, { t20: cost(1.25), t21: cost(0.75) });
  assert.match(limitReached(setLimit(goal, { dollars: 2, requests: null }).limit, use)!, /reported \$2\.00, and its limit is \$2\.00/);
  assert.match(limitReached(setLimit(goal, { dollars: null, requests: 2 }).limit, use)!, /used its limit of 2 requests/);
  assert.equal(limitReached(setLimit(goal, { dollars: 2.01, requests: 3 }).limit, use), null);
  assert.equal(limitReached(undefined, use), null);
});

test("a removed request makes no room, and only a goal with a limit remembers it", () => {
  const plain = newGoal(id(11), WORDS, 0)!;
  assert.equal(recordGone(plain, 1, 3), plain);
  const limited = recordGone(setLimit(plain, { dollars: 5, requests: 2 }), 1, 3);
  assert.deepEqual(goalUse(limited, {}, {}), { requests: 1, dollars: 3, silent: [], elsewhere: 0 });
  // Raising keeps what was used; taking the limit off forgets it.
  const raised = setLimit(limited, { dollars: 9, requests: null });
  assert.deepEqual(raised.limit, { dollars: 9, requests: null, spent: 3, started: 1 });
  assert.equal("limit" in setLimit(raised, null), false);
  assert.deepEqual(parseGoals([raised])[0]!.limit, raised.limit);
  assert.equal("limit" in parseGoals([{ ...raised, limit: { dollars: -1, requests: "2" } }])[0]!, false);
});

test("the limit's fields are read, or say what to write", () => {
  assert.equal(readLimit(" ", ""), null);
  assert.deepEqual(readLimit("$12.50", ""), { dollars: 12.5, requests: null });
  assert.deepEqual(readLimit("", "8"), { dollars: null, requests: 8 });
  for (const [dollars, requests] of [["0", ""], ["1e3", ""], ["-2", ""], ["200000", ""], ["", "0"], ["", "2.5"], ["", "1001"]]) assert.equal(typeof readLimit(dollars!, requests!), "string", `${dollars} ${requests}`);
});

test("a template carries titles and descriptions, and nothing else of the goal", () => {
  let goal = addTask(newGoal(id(11), WORDS, 0)!, "k1", "Webhooks\nWith backoff");
  goal = linkRequest(goal, ["k1"], { id: id(20), share: "secret-share", title: "Private title" }, "k2");
  goal = setLimit({ ...goal, notes: [{ id: "n1", title: "Finding", text: "The key is private", kind: "finding", include: true }] as never }, { dollars: 5, requests: 2 });
  const template = templateOf(goal, id(30), "  My\n template ")!;
  assert.deepEqual(template, { id: id(30), name: "My template", outcome: WORDS.outcome, tasks: ["Webhooks\nWith backoff"] });
  assert.equal(templateOf(goal, id(30), " \n"), null);
  assert.deepEqual(parseTemplates([{ ...template, notes: ["x"], project: "p" }, { id: "x", name: "No id" }, null]), [template]);
});

test("every built-in template is titles with descriptions", () => {
  assert.deepEqual(BUILT_IN_TEMPLATES.map((each) => each.id), ["feature", "bugs", "migration", "release"]);
  for (const { tasks } of BUILT_IN_TEMPLATES) for (const task of tasks) assert.match(task, /^[^\n]{3,80}\n[^\n]{20,}$/);
});
