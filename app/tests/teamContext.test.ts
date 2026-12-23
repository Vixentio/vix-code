import assert from "node:assert/strict";
import { test } from "node:test";

import { contextLine, passLine } from "../src/model/teamContext.ts";

const given = (over: Record<string, number> = {}) => ({ memory: 0, personal: 0, specs: 0, instructions: 0, skills: 0, ...over });

test("a lane says in one line what its agent was given, from the engine's own counts", () => {
  assert.equal(contextLine({ given: given({ memory: 12, instructions: 2, skills: 3 }) }),
    "Started with 12 team memories, the team’s instructions and 3 skills.");
  assert.equal(contextLine({ given: given({ memory: 1, personal: 1, specs: 1, skills: 1 }) }),
    "Started with 1 team memory, 1 memory of your own, 1 spec and 1 skill.");
  assert.equal(contextLine({ given: given({ instructions: 1 }) }), "Started with the team’s instructions.");
  assert.equal(contextLine({ given: given() }), null, "a project with nothing saved says nothing");
});

test("what didn't arrive is said plainly, beside what did", () => {
  const text = "Started without the team’s memory and skills: Vixentio didn’t answer in time.";
  assert.equal(contextLine({ given: given(), missing: ["memory", "skills"], text }), text);
  assert.equal(contextLine({ given: given({ specs: 2 }), missing: ["memory", "skills"], text }), `Started with 2 specs. ${text}`);
});

test("counts that aren't counts are left out", () => {
  assert.equal(contextLine({ given: { memory: "12", personal: -1, specs: 1.5, instructions: null, skills: 1e9 } }), null);
  assert.equal(contextLine({}), null);
  assert.equal(contextLine({ given: [], text: 4 }), null);
});

test("the pass says what it used only when the agent reported it", () => {
  assert.equal(passLine({ state: "ended", costUSD: 0.0123, durationMs: 14_200 }), "Read this work once more for the team’s memory in 14.2s. Claude reported $0.01.");
  assert.equal(passLine({ state: "ended", durationMs: 900 }), "Read this work once more for the team’s memory in 900ms.");
  assert.equal(passLine({ state: "ended", costUSD: -1, durationMs: "x" }), "Read this work once more for the team’s memory.");
});
