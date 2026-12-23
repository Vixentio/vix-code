import assert from "node:assert/strict";
import { test } from "node:test";

import { lineMarks, lineSum, numbered, type LineRun } from "../src/model/lineAuthors.ts";
import { highlight, highlightedLines } from "../src/ui/highlight.ts";

const time = () => "14:32";
const run = (from: number, lines: string[], more: Partial<LineRun> = {}): LineRun => ({ from, by: "agent", turn: 2, atMs: 1, sums: lines.map(lineSum), ...more });

test("a line's checksum is the engine's", () => {
  // SidecarLineAuthorsTests.linesAreSplitAsADiffSplitsThem has the same numbers.
  assert.deepEqual(["", "a", "héllo", "a\r"].map(lineSum), [2166136261, 3826002220, 1252296000, 3826002220]);
});

test("each line says who wrote it, and a run says so once", () => {
  const shown = numbered("one\ntwo\nthree\nfour\n");
  const marks = lineMarks([run(1, ["one", "two"]), run(4, ["four"], { by: "person", turn: 1, atMs: undefined })], shown, "Codex", time);
  assert.deepEqual([...marks], [
    [1, { by: "agent", words: "Codex, turn 2 · 14:32", first: true }],
    [2, { by: "agent", words: "Codex, turn 2 · 14:32", first: false }],
    [4, { by: "person", words: "You or a program in this copy, after turn 1", first: true }],
  ]);
  assert.equal(lineMarks([run(3, ["three"], { turn: null })], shown, "Codex", time).get(3)?.words, "Codex · 14:32");
  assert.equal(lineMarks([run(3, ["three"], { by: "person", turn: 0 })], shown, "Codex", time).get(3)?.words, "You or a program in this copy, since the start");
});

test("a file that changed since isn't marked at all, and an author Vix Code doesn't know says nothing", () => {
  const shown = numbered("one\nTWO\n");
  assert.equal(lineMarks([run(1, ["one", "two"])], shown, "Codex", time).size, 0);
  assert.equal(lineMarks([run(1, ["one"], { by: "someone" })], shown, "Codex", time).size, 0);
});

test("a diff shows only some lines: the ones around it are left out, and the mark comes back after a gap", () => {
  const marks = lineMarks([run(1, ["a", "b", "c", "d"])], new Map([[2, "b"], [4, "d"]]), "Codex", time);
  assert.deepEqual([...marks].map(([line, mark]) => [line, mark.first]), [[2, true], [4, true]]);
});

test("highlighted code keeps its colours when it is cut into lines", () => {
  const code = "/* one\n two */\nconst a = 1;\n";
  const lines = highlightedLines(highlight(code, "ts")!);
  const text = (piece: (typeof lines)[number][number]): string => typeof piece === "string" ? piece : piece.children.map(text).join("");
  assert.deepEqual(lines.map((line) => line.map(text).join("")), code.split("\n"));
  assert.ok(lines.slice(0, 2).every((line) => typeof line[0] !== "string" && line[0]?.classes[0] === "hljs-comment"));
});
