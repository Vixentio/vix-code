import assert from "node:assert/strict";
import { test } from "node:test";
import { branchMatches, sourceName, withTitle } from "../src/model/startPoint.ts";

test("search keeps the full ref even when branch names match", () => {
  const refs = ["refs/heads/topic", "refs/remotes/origin/topic", "refs/heads/main"];
  assert.deepEqual(branchMatches(refs, " TOP "), refs.slice(0, 2));
  assert.deepEqual(branchMatches(refs, "origin/"), [refs[1]]);
  assert.equal(sourceName({ kind: "branch", reference: refs[1]! }), "origin/topic");
  assert.equal(sourceName({ kind: "pull", number: 42, oid: "a".repeat(40) }), "PR #42");
  assert.equal(sourceName({ kind: "default" }), "Latest from origin");
  assert.equal(sourceName(), "Current branch");
});

test("a PR title fills an empty draft or replaces a previous prefill without overwriting edits", () => {
  assert.equal(withTitle("", "Title"), "Title");
  assert.equal(withTitle("Older", "New", "Older"), "New");
  assert.equal(withTitle("Keep this", "Title", "Older"), "Keep this");
});
