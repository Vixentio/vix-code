import assert from "node:assert/strict";
import { test } from "node:test";

import { oneList, oneOfEach, overviews } from "../src/model/oneChange.ts";
import type { Request } from "../src/model/request.ts";

const said = (files: number, ...texts: string[]) => ({ task: { files }, items: texts.map((text) => ({ kind: "agent", text })) });

test("a finished request is told in each agent's own last words", () => {
  const lane = (threadId: string, name: string, thread: unknown) => ({ threadId, name, thread, mode: "auto", writes: true });
  const request = { lanes: [lane("a", "API", said(2, "Starting.", " Added refunds. ")), lane("b", "Dialog", said(1, "Done", "  ")), lane("c", "Reader", said(0, "Read it."))] } as unknown as Request;
  assert.deepEqual(overviews(request).map(({ name, text }) => [name, text]), [["API", "Added refunds."], ["Dialog", "Done"]]);
  const answer = { lanes: [lane("c", "Reader", said(0, "The VAT comes from Stripe.")), lane("d", "Tests", null)] } as unknown as Request;
  assert.deepEqual(overviews(answer).map(({ text }) => text), ["The VAT comes from Stripe."], "work that changed nothing says what it found");
});

test("a file two agents changed is listed once with both counts, and an uncounted one stays uncounted", () => {
  const file = (path: string, added: number | null, removed: number | null) => ({ path, added, removed }) as never;
  const list = oneList([{ lane: "a", files: [file("x.ts", 2, 1), file("logo.png", null, null)] }, { lane: "b", files: [file("x.ts", 3, 0), file("logo.png", 1, 1)] }]);
  assert.deepEqual(list.map(({ path, added, removed, lane }) => [path, added, removed, lane]), [["x.ts", 5, 1, "a"], ["logo.png", null, null, "a"]]);
});

test("a check shows once, as the worst any agent's run of it was", () => {
  const proof = (...states: [string, string][]) => ({ checksVersion: "latest", checks: states.map(([name, state]) => ({ name, state, failedBefore: false })) }) as never;
  assert.deepEqual(oneOfEach([proof(["Tests", "passed"], ["Build", "notRun"]), null, proof(["Tests", "failed"], ["Build", "passed"])]).map(({ name, state }) => [name, state]),
    [["Tests", "failed"], ["Build", "notRun"]]);
});
