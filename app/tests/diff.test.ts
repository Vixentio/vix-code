import assert from "node:assert/strict";
import { test } from "node:test";

import { changedFiles, diffScopes, liveChanges, noFilesWords, parseUnifiedDiff, splitPath } from "../src/model/diff.ts";

test("a unified diff becomes hunks with old and new line numbers", () => {
  const text = "--- a/hello.txt\n+++ b/hello.txt\n@@ -1,3 +1,3 @@\n-Hello\n+Hi\n World\n-Bye\n\\ No newline at end of file\n+Later\n";
  const [hunk, ...rest] = parseUnifiedDiff(text);
  assert.equal(rest.length, 0);
  assert.equal(hunk?.header, "@@ -1,3 +1,3 @@");
  assert.deepEqual(hunk?.lines, [
    { kind: "removed", text: "Hello", old: 1, new: null },
    { kind: "added", text: "Hi", old: null, new: 1 },
    { kind: "context", text: "World", old: 2, new: 2 },
    { kind: "removed", text: "Bye", old: 3, new: null },
    { kind: "added", text: "Later", old: null, new: 3 },
  ]);
});

test("a created file counts from line 1 and several hunks keep their own numbers", () => {
  const hunks = parseUnifiedDiff("--- a/new.txt\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n@@ -10,1 +11,1 @@\n-x\n+y\n");
  assert.deepEqual(hunks.map((h) => h.lines.map((l) => [l.kind, l.old, l.new])), [
    [["added", null, 1], ["added", null, 2]],
    [["removed", 10, null], ["added", null, 11]],
  ]);
});

test("the engine's file list is checked", () => {
  const { files, truncated } = changedFiles({ thread: "t", truncated: false, files: [
    { path: "src/a.ts", change: "modified", added: 2, removed: 1 },
    { path: "src/b.ts", change: "renamed", from: "src/old.ts" },
    { path: 5, change: "modified" },
    { path: "src/c.ts", change: "exploded" },
  ] });
  assert.equal(truncated, false);
  assert.deepEqual(files.map((f) => [f.path, f.change, f.from, f.added]), [["src/a.ts", "modified", null, 2], ["src/b.ts", "renamed", "src/old.ts", null]]);
  assert.deepEqual(changedFiles(null), { files: [], truncated: false });
  assert.deepEqual(splitPath("src/charts/Chart.tsx"), ["src/charts/", "Chart.tsx"]);
  assert.deepEqual(splitPath("README.md"), ["", "README.md"]);
});

test("the scope row names the lane's actual base and keeps local choices out of cloud review", () => {
  assert.deepEqual(diffScopes(true, true, "release/stable").map(option => option.label),
    ["This turn", "This agent", "Whole request", "Against release/stable"]);
  assert.deepEqual(diffScopes(true, false).map(option => option.value), ["turn", "agent", "base"]);
  assert.equal(diffScopes(true, false).at(-1)?.label, "Against base");
  assert.deepEqual(diffScopes(false, false).map(option => option.value), ["agent"]);
});

test("git patch lines resembling file headers still advance comment anchors", () => {
  const [hunk] = parseUnifiedDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n--- old\n+++ new\n same\n");
  assert.deepEqual(hunk?.lines.map(line => [line.text, line.old, line.new]), [["-- old", 1, null], ["++ new", null, 1], ["same", 2, 2]]);
});

test("while the agent works, the files it wrote are shown as its copy has them now", () => {
  const row = (path: string, added: number) => ({ path, change: "modified" as const, from: null, added, removed: 0 });
  // The engine records a turn's change when it ends: until then its list is the last turn's.
  const kept = { files: [row("a.ts", 1), row("b.ts", 2)], truncated: false };
  const copy = { files: [row("a.ts", 9), row("c.ts", 3), row("branch-only.ts", 40)], truncated: true };
  assert.deepEqual(liveChanges(kept, copy, ["a.ts", "c.ts"]), { files: [row("a.ts", 9), row("b.ts", 2), row("c.ts", 3)], truncated: false });
  // A file it put back as it was leaves the list; one the copy's cut list can't tell about says the list is cut.
  assert.deepEqual(liveChanges(kept, { ...copy, truncated: false }, ["b.ts"]).files.map((file) => file.path), ["a.ts"]);
  assert.equal(liveChanges(kept, copy, ["b.ts"]).truncated, true);
  assert.deepEqual(liveChanges(null, copy, ["c.ts"]).files, [row("c.ts", 3)]);
});

test("an empty list never says no files changed while the agent works", () => {
  assert.equal(noFilesWords({ working: false }), "No files changed.");
  assert.equal(noFilesWords({ working: true }), "The agent is still working. Files show here as it changes them.");
  assert.equal(noFilesWords({ working: true, unread: 1 }), "The agent is still working. The file it changed shows here when its turn ends.");
  assert.equal(noFilesWords({ working: true, unread: 3 }), "The agent is still working. The 3 files it changed show here when its turn ends.");
  assert.equal(noFilesWords({ working: true, turn: true }), "This turn changed no files.");
});
