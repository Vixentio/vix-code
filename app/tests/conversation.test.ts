import assert from "node:assert/strict";
import { test } from "node:test";

import { checksWord, oneChange } from "../src/model/oneChange.ts";
import type { Proof, ProofCheck } from "../src/model/proof.ts";
import type { Lane, Request } from "../src/model/request.ts";
import { apply, newThread } from "../src/model/thread.ts";
import { agentRow, askTitle } from "../src/ui/agentRow.ts";

type Step = [string, Record<string, unknown>];
const lane = (id: string, name: string, steps: Step[] | null, over: Partial<Lane> = {}): Lane => ({
  id, threadId: id, name, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: !!steps,
  thread: steps ? steps.reduce((thread, [kind, params], at) => apply(thread, kind, params, 1_000 + at), newThread(id, "p1", "web", name, 0)) : null, ...over,
});
const request = (...lanes: Lane[]) => ({ id: "r", instruction: "Refunds", phase: "active", lanes, followed: lanes[0]?.threadId ?? null, handoffs: [] }) as unknown as Request;
const row = (...lanes: Lane[]) => { const { doing, code } = agentRow(request(...lanes), lanes[0]!); return code ? `${doing} \`${code}\`` : doing; };

test("an agent's row says what it does now in a few words, from what it reported", () => {
  const working: Step = ["thread.task", { status: "applying" }];
  const tool = (text: string): Step => ["thread.activity", { kind: "tool", id: "t", text }];
  assert.equal(row(lane("a", "Refund API", [working, tool("Edit src/server/refunds/routes.ts")])), "Editing routes.ts", "a file by its name");
  assert.equal(row(lane("a", "Refund API", [working, tool("Run pnpm typecheck")])), "Checking the types", "a command by what it does");
  assert.equal(row(lane("a", "VAT tests", [working, ["thread.question", { question: "q", summary: "Run it?" }]])), "Waiting for your answer");
  assert.equal(row(lane("b", "Credit note", null, { dependsOn: ["Refund API"], dependsOnLaneIds: ["a"] }), lane("a", "Refund API", [working])), "Starts after Refund API");
});

test("a finished agent's row is its own last words; one that changed nothing says so", () => {
  const done: Step = ["thread.task", { status: "needsReview", files: 2, added: 24, removed: 3 }];
  const finished = lane("a", "Router", [["thread.activity", { kind: "narration", text: "Added the **three routes**.\n\nAnd more." }], done]);
  assert.equal(row(finished), "Added the three routes.");
  assert.deepEqual([agentRow(request(finished), finished).added, agentRow(request(finished), finished).removed], [24, 3]);
  assert.equal(row(lane("a", "Router", [["thread.task", { status: "needsReview", files: 0 }]])), "Finished without changing a file");
  const out = lane("a", "Router", [["thread.task", { status: "failed", files: 2, added: 24, removed: 3 }]], { leftOut: true });
  const { state, doing, added } = agentRow(request(out), out);
  assert.deepEqual([state, doing, added], [{ word: "Left out", tone: "draft" }, "Left out", 0], "one the person goes on without isn't a failure any more");
});

test("a question names the agent by its work, and what would run reads as code", () => {
  assert.equal(askTitle("Claude Code wants to run `pnpm add -D vitest`", "VAT tests"), "VAT tests wants to run `pnpm add -D vitest`");
  assert.equal(askTitle("Gemini CLI wants to run npx playwright install chromium", "Tests"), "Tests wants to run `npx playwright install chromium`");
  assert.equal(askTitle("Codex wants to edit src/a.ts", "Router"), "Router wants to edit src/a.ts");
  assert.equal(askTitle("Allow the network?", "VAT tests"), "VAT tests: Allow the network?", "one that names nobody is led by who asks");
});

test("finished work is one change: its files only when the count is certain, and nothing while an agent works", () => {
  const done = (id: string, files: number, added: number, removed: number, paths: string[] = []): Lane => {
    const each = lane(id, id, [["thread.task", { status: "needsReview", files, added, removed }]]);
    return { ...each, thread: { ...each.thread!, written: paths } };
  };
  assert.deepEqual(oneChange(request(done("a", 3, 20, 4))), { changes: 1, files: 3, added: 20, removed: 4 });
  assert.deepEqual(oneChange(request(done("a", 2, 20, 4, ["x", "y"]), done("b", 2, 5, 1, ["y", "z"]))), { changes: 1, files: 3, added: 25, removed: 5 }, "a file two agents changed counts once");
  assert.equal(oneChange(request(done("a", 2, 20, 4, ["x"]), done("b", 1, 5, 1, ["z"])))?.files, null, "a file nobody named leaves the count out");
  assert.equal(oneChange(request(done("a", 1, 2, 0), lane("b", "b", [["thread.task", { status: "applying" }]]))), null);
  assert.equal(oneChange(request(lane("a", "a", [["thread.task", { status: "complete", files: 0 }]]))), null, "nothing changed");
  const reviewed = { ...request(done("a", 2, 20, 4)), publication: { files: [{ path: "x", added: 7, removed: 1 }] } } as unknown as Request;
  assert.deepEqual(oneChange(reviewed), { changes: 1, files: 1, added: 7, removed: 1 }, "Review's own list is the change");
});

test("the checks' word needs every agent's checks to have passed on the change as it is now", () => {
  const proof = (states: ProofCheck["state"][], checksVersion: Proof["checksVersion"] = "current") =>
    ({ supported: false, app: false, automatic: false, pictures: [], checksVersion, checks: states.map((state, at) => ({ name: `${at}`, state, failedBefore: false })) }) as Proof;
  assert.equal(checksWord([proof(["passed", "passed"]), proof(["passed"])]), "passed");
  assert.equal(checksWord([proof(["passed"]), proof(["failed"])]), "failed");
  assert.equal(checksWord([proof(["passed"]), proof([])]), null, "one agent has none to run");
  assert.equal(checksWord([proof([])]), null, "what it ran itself is in its own message");
  assert.equal(checksWord([proof(["passed"]), null]), null, "one that can't be read says nothing");
  assert.equal(checksWord([proof([]), null]), null);
  assert.equal(checksWord([proof(["passed", "notRun"])]), null, "some ran: neither passed nor not run");
  assert.equal(checksWord([proof(["notRun"])]), "notRun");
  assert.equal(checksWord([proof(["passed"], "earlier")]), "notRun", "an earlier version's checks say nothing of this one");
  assert.equal(checksWord([]), null);
});
