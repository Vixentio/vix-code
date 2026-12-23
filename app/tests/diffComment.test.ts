import assert from "node:assert/strict";
import { test } from "node:test";

import { anchorKey, anchorText, commentGuidance, commentLimit, LINE_TEXT_LIMIT, lineAnchor } from "../src/model/diffComment.ts";
import { QUEUED_TEXT_LIMIT } from "../src/model/queue.ts";

test("a line's anchor names its side and number", () => {
  assert.deepEqual(lineAnchor("a.ts", { kind: "added", text: "x", old: null, new: 42 }), { path: "a.ts", side: "new", line: 42, text: "x" });
  assert.deepEqual(lineAnchor("a.ts", { kind: "removed", text: "y", old: 13, new: null }), { path: "a.ts", side: "old", line: 13, text: "y" });
  assert.deepEqual(lineAnchor("a.ts", { kind: "context", text: "z", old: 3, new: 4 })?.line, 4);
  assert.equal(lineAnchor("a.ts", { kind: "added", text: "x", old: null, new: null }), null);
  assert.equal(anchorKey({ path: "a.ts", side: "new", line: 42 }), "new:42:a.ts");
});

test("the guidance is the comment, then the fixed anchor line and the line in a fence", () => {
  const anchor = { path: "src/charts/Chart.tsx", side: "new" as const, line: 14, text: "const muted = colors.chartMuted" };
  assert.equal(commentGuidance("  Use the token here  ", anchor),
    "Use the token here\n\nAbout `src/charts/Chart.tsx` line 14 (new side):\n```\nconst muted = colors.chartMuted\n```");
  assert.equal(commentGuidance("   ", anchor), null);
});

test("backticks in the path or the line can't break out of the anchor", () => {
  const text = anchorText({ path: "we`ird.ts", side: "old", line: 1, text: "``` and `" });
  assert.equal(text, "About `` we`ird.ts `` line 1 (old side):\n````\n``` and `\n````");
});

test("a long line is cut to 200 characters and the whole message fits one guidance", () => {
  const anchor = { path: "a.ts", side: "new" as const, line: 1, text: "x".repeat(900) };
  const shown = anchorText(anchor).split("\n")[2]!;
  assert.equal(shown.length, LINE_TEXT_LIMIT);
  assert.ok(shown.endsWith("…"));
  const guidance = commentGuidance("y".repeat(5000), anchor)!;
  assert.ok(guidance.length <= QUEUED_TEXT_LIMIT);
  assert.equal(commentLimit(anchor) + anchorText(anchor).length + 2, QUEUED_TEXT_LIMIT);
});
