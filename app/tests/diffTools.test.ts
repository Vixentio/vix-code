import assert from "node:assert/strict";
import { test } from "node:test";

import { diffRows, keptMarks, parseUnifiedDiff, viewedFile } from "../src/model/diff.ts";
import { batchGuidance, rangeAnchor } from "../src/model/diffComment.ts";
import { shortcutFor, shortcutsOf } from "../src/ui/shortcuts.ts";

const lines = parseUnifiedDiff("@@ -4,5 +6,6 @@\n one\n two\n-three\n-four\n+THREE\n+FOUR\n+FIVE\n six\n")[0]!.lines;

test("split aligns replacements, pads unequal sides and pairs context again", () => {
  const rows = diffRows(lines, true, false);
  assert.deepEqual(rows.map(row => row.map(cell => cell?.text)), [
    ["one", "one"], ["two", "two"], ["three", "THREE"], ["four", "FOUR"], [undefined, "FIVE"], ["six", "six"],
  ]);
  assert.deepEqual(diffRows(lines, false, false).flat(), lines);
});

test("ignore whitespace hides whitespace edits without renumbering later lines", () => {
  const sample = parseUnifiedDiff("@@ -1,3 +1,3 @@\n-a b\n+  a  b\n c\n-d\n+e\n")[0]!.lines;
  for (const split of [true, false]) {
    const shown = diffRows(sample, split, true).flat();
    assert.equal(shown.some(line => line?.kind === "removed" && line.old === 1), false);
    assert.equal(shown.find(line => line?.text === "e")?.new, 3);
  }
});

test("a viewed file resets after a change with identical counts", () => {
  assert.equal(viewedFile("+a", "+a"), true);
  assert.equal(viewedFile("+a", "+b"), false);
  assert.equal(viewedFile(undefined, undefined), false);
});

test("viewed marks come back with the panel unless something was written meanwhile", () => {
  const written = ["a.ts"];
  const agent = JSON.stringify(["local", "agent", undefined, "a.ts"]), turn = JSON.stringify(["local", "turn", 2, "a.ts"]);
  const kept = { marks: { [agent]: "+a", [turn]: "+b" }, stamp: [written, 1] };
  assert.deepEqual(keptMarks(undefined, [written, 1]), {});
  assert.deepEqual(keptMarks(kept, [written, 1]), kept.marks);
  assert.deepEqual(keptMarks(kept, [["a.ts"], 1]), { [turn]: "+b" }, "written again, though the list reads the same");
  assert.deepEqual(keptMarks(kept, [written, 1, written]), { [turn]: "+b" });
});

test("ranges run in either direction on one side and cannot cross missing lines", () => {
  assert.deepEqual(rangeAnchor("f", lines, "new", 10, 7), { path: "f", side: "new", line: 7, end: 10, text: "two\nTHREE\nFOUR\nFIVE" });
  assert.equal(rangeAnchor("f", lines, "old", 5, 7)?.text, "two\nthree\nfour");
  assert.equal(rangeAnchor("f", lines, "old", 2, 6), null);
  assert.equal(rangeAnchor("f", lines.slice(2), "new", 6, 8), null);
});

test("a batch quotes each range in order and refuses oversize messages", () => {
  const a = { anchor: rangeAnchor("a", lines, "new", 8, 9)!, words: "Check" };
  const b = { anchor: rangeAnchor("b", lines, "old", 5, 5)!, words: "Explain" };
  assert.equal(batchGuidance([a, b]), "Check\n\nAbout `a` lines 8-9 (new side):\n```\nTHREE\nFOUR\n```\n\nExplain\n\nAbout `b` line 5 (old side):\n```\ntwo\n```");
  assert.equal(batchGuidance([a, { ...b, words: "x".repeat(4000) }]), null);
  assert.equal(batchGuidance([]), null);
});

test("diff navigation leaves fields and app shortcuts alone", () => {
  const keys = [...shortcutsOf("diff"), ...shortcutsOf("app"), ...shortcutsOf("lanes")];
  assert.equal(shortcutFor({ key: "n" }, keys, false), "changeNext");
  assert.equal(shortcutFor({ key: "p" }, keys, false), "changePrevious");
  assert.equal(shortcutFor({ key: "n" }, keys, true), null);
  assert.equal(shortcutFor({ key: "n", metaKey: true }, keys, false), "newRequest");
});

test("reverting a hunk shifts later line numbers and keeps their original patch indices", async () => {
  const { remainingHunks } = await import("../src/model/diff.ts");
  const parsed = parseUnifiedDiff("@@ -1 +1,2 @@\n a\n+b\n@@ -9 +10 @@\n-old\n+new\n");
  const remaining = remainingHunks(parsed, [0]);
  assert.equal(remaining[0]?.index, 1);
  assert.equal(remaining[0]?.lines[1]?.new, 9);
  assert.equal(remaining[0]?.header, "@@ -9 +9 @@");
  assert.deepEqual(remainingHunks(parsed, [null]), []);
});
