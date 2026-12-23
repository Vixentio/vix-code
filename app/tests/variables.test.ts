// The person's own variables (model/variables.ts): Rust's answers read defensively, never a value, and the page's words.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseOffered, parseVariables, referenceProblem, startTicked, vaultOf, VARIABLE_LIMITS, variableNameProblem } from "../src/model/variables.ts";

test("an answer is names and whether they're set; anything else in it is dropped", () => {
  const read = parseVariables({ agents: "yes", variables: [{ name: "API_KEY", set: true, value: "hunter2" }, { name: "lost" }, { name: "A B", set: true }, 7] });
  assert.deepEqual(read, { agents: false, variables: [{ name: "API_KEY", set: true }, { name: "lost", set: false }] });
  assert.doesNotMatch(JSON.stringify(read), /hunter2/);
  assert.deepEqual(parseVariables(null), { variables: [], agents: false });
  const offered = parseOffered({ id: "i", file: ".env", names: [{ name: "A", replaces: true, value: "hunter2" }, { name: "B" }], refused: ["PATH", 3] });
  assert.deepEqual(offered, { id: "i", file: ".env", names: [{ name: "A", replaces: true }, { name: "B", replaces: false }], refused: ["PATH"] });
  assert.equal(parseOffered({}), null);
});

test("a looked-up variable says where, and only a vault's own shape counts as one", () => {
  assert.deepEqual(parseVariables({ variables: [{ name: "DB", set: true, reference: "op://Dev/Db/password" }, { name: "X", set: true, reference: "hunter2" }] }).variables,
    [{ name: "DB", set: true, reference: "op://Dev/Db/password" }, { name: "X", set: true }]);
  assert.deepEqual(["op://a/b/c", "op://a/b/s/c", "aws-sm://app/dev", "aws-sm://app/dev#KEY", "op://a/b", "aws-sm://", "aws-sm://-x", "aws-sm://a#", "https://a/b/c"].map(vaultOf),
    ["op", "op", "aws", "aws", null, null, null, null, null]);
  assert.equal(referenceProblem("op", "op://a/b/c"), null);
  assert.match(referenceProblem("op", "aws-sm://a")!, /op:\/\//);
});

test("the list starts ticked while the project has room", () => {
  const offered = parseOffered({ id: "i", file: ".env", names: [{ name: "A" }, { name: "B", replaces: true }, { name: "C" }] })!;
  assert.deepEqual(startTicked(offered, 3), ["A", "B", "C"]);
  assert.deepEqual(startTicked(offered, VARIABLE_LIMITS.perProject - 1), ["A", "B"]);
});

test("a name's shape is checked while it's typed; which names are allowed is the core's to say", () => {
  assert.equal(variableNameProblem("lower_case1"), null);
  assert.match(variableNameProblem("1A")!, /digit/);
  assert.match(variableNameProblem("A-B")!, /letters/);
  assert.match(variableNameProblem("A".repeat(65))!, /64/);
  // The same bounds as Rust's.
  const rust = readFileSync(new URL("../../src-tauri/src/personal_env.rs", import.meta.url), "utf8");
  for (const [name, value] of [["MAXIMUM", VARIABLE_LIMITS.perProject], ["MAXIMUM_NAME", VARIABLE_LIMITS.name], ["MAXIMUM_VALUE", VARIABLE_LIMITS.value]] as const) {
    assert.match(rust.replaceAll("_000", "000"), new RegExp(`const ${name}: usize = ${value};`));
  }
});

test("the page keeps no value: it's cleared once Rust took it, and no store or storage holds one", () => {
  const page = readFileSync(new URL("../src/ui/ProjectVariables.tsx", import.meta.url), "utf8");
  assert.match(page, /type="password"/);
  assert.match(page, /ipc\.set\(project, typed, value\) : ipc\.refer\(project, typed, value\.trim\(\)\)\)\) \{ setName\(""\); setValue\(""\); \}/);
  assert.doesNotMatch(page, /Storage|useStore|console\./);
});
