// What a project takes from the login shell (model/shellVariables.ts): names only, credentials unticked, plain words.

import assert from "node:assert/strict";
import test from "node:test";

import { direnvLine, parseShell, parseShellOffered, shellLine, shellTicked } from "../src/model/shellVariables.ts";

const offered = (names: object[]) => parseShellOffered({ id: "i", names, refused: [], direnv: "read" })!;

test("an answer is names; anything else in it is dropped", () => {
  const read = parseShell({ available: true, names: [{ name: "JAVA_HOME", set: true, value: "hunter2" }, { name: "A B" }, 4, { name: "X", direnv: true }] });
  assert.deepEqual(read, { available: true, names: [{ name: "JAVA_HOME", direnv: false, set: true }, { name: "X", direnv: true, set: false }] });
  assert.deepEqual(parseShell(null), { available: false, names: [] });
  const list = parseShellOffered({ id: "i", names: [{ name: "A", credential: false, value: "hunter2" }, { name: "B" }], refused: ["GIT_DIR", 2], direnv: "odd" });
  assert.deepEqual(list, {
    id: "i", refused: ["GIT_DIR"], direnv: "failed",
    names: [{ name: "A", direnv: false, credential: false, chosen: false }, { name: "B", direnv: false, credential: true, chosen: false }],
  });
  assert.doesNotMatch(JSON.stringify([read, list]), /hunter2/);
  assert.equal(parseShellOffered({}), null);
});

test("a name that looks like a credential starts unticked, and an earlier choice is kept as it was", () => {
  const plain = { credential: false }, key = { credential: true };
  assert.deepEqual(shellTicked(offered([{ name: "A", ...plain }, { name: "K", ...key }, { name: "B", ...plain }]), 50), ["A", "B"]);
  assert.deepEqual(shellTicked(offered([{ name: "A", ...plain }, { name: "K", ...key, chosen: true }, { name: "B", ...plain }]), 50), ["K"]);
  assert.deepEqual(shellTicked(offered([{ name: "A", ...plain }, { name: "B", ...plain }]), 1), ["A"]);
  assert.deepEqual(shellTicked(offered([{ name: "A", ...plain }]), -2), []);
});

test("the lines say what is given and what direnv did", () => {
  assert.match(shellLine({ available: true, names: [] }), /^Off\./);
  assert.match(shellLine({ available: true, names: [{ name: "A", direnv: false, set: true }] }), /^1 variable, .*starts\.$/);
  assert.match(shellLine({ available: true, names: [{ name: "A", direnv: false, set: true }, { name: "B", direnv: true, set: false }] }), /^2 variables, .* 1 has no value now\.$/);
  assert.match(direnvLine("notAllowed")!, /wasn’t run/);
  assert.equal(direnvLine("missing"), null);
  assert.equal(direnvLine("noFile"), null);
});
