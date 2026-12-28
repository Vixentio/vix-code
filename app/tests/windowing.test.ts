import assert from "node:assert/strict";
import { test } from "node:test";

import { drawsAll, emptyRows, estimatedHeights, rowsBetween, windowParts, type Part, distinctKeys } from "../src/ui/windowing.ts";

const rows = (count: number, height = 10) => Array.from({ length: count }, () => height);

test("rowsBetween finds the rows a span touches", () => {
  assert.equal(rowsBetween([], 0, 100), null);
  assert.deepEqual(rowsBetween(rows(100), 0, 95), [0, 9]);
  assert.deepEqual(rowsBetween(rows(100), 105, 125), [10, 12]);
  // A row is touched only when it reaches past the top.
  assert.deepEqual(rowsBetween(rows(100), 100, 100), [10, 10]);
  // Above the list: its first row; below it: its last.
  assert.deepEqual(rowsBetween(rows(100), -500, -100), [0, 0]);
  assert.deepEqual(rowsBetween(rows(100), 5000, 6000), [99, 99]);
  // Rows of different heights.
  assert.deepEqual(rowsBetween([50, 10, 10, 200, 10], 55, 75), [1, 3]);
});

test("windowParts draws the rows near the viewport and folds the rest into gaps of their height", () => {
  const parts = windowParts({ heights: rows(1000), top: 5000, bottom: 5900, overscan: 200, tail: 0 });
  assert.deepEqual(parts, [
    { kind: "gap", from: 0, to: 480, height: 4800 },
    { kind: "rows", from: 480, to: 611 },
    { kind: "gap", from: 611, to: 1000, height: 3890 },
  ]);
});

test("windowParts always keeps the newest rows and the rows it's told to keep", () => {
  const parts = windowParts({ heights: rows(1000), top: 0, bottom: 100, overscan: 0, tail: 5, keep: [500, 2000, -1] });
  assert.deepEqual(parts, [
    { kind: "rows", from: 0, to: 11 },
    { kind: "gap", from: 11, to: 500, height: 4890 },
    { kind: "rows", from: 500, to: 501 },
    { kind: "gap", from: 501, to: 995, height: 4940 },
    { kind: "rows", from: 995, to: 1000 },
  ]);
});

test("windowParts covers every row exactly once, and the gaps keep the list's height", () => {
  const heights = Array.from({ length: 2000 }, (_, index) => 20 + (index * 37) % 180);
  const total = heights.reduce((sum, height) => sum + height, 0);
  for (const top of [0, 1234, 50_000, total - 300, total + 1000]) {
    const parts = windowParts({ heights, top, bottom: top + 700, overscan: 800, tail: 20, keep: [3, 1500] });
    let next = 0;
    let height = 0;
    for (const part of parts) {
      assert.equal(part.from, next);
      assert.ok(part.to > part.from);
      next = part.to;
      height += part.kind === "gap" ? part.height : heights.slice(part.from, part.to).reduce((sum, h) => sum + h, 0);
    }
    assert.equal(next, heights.length);
    assert.equal(height, total);
    // Gaps and runs alternate.
    parts.slice(1).forEach((part, index) => assert.notEqual(part.kind, parts[index]!.kind));
  }
});

test("a short list, or a viewport over the whole list, has no gaps", () => {
  assert.deepEqual(windowParts({ heights: rows(10), top: 0, bottom: 1000, overscan: 0, tail: 0 }), [{ kind: "rows", from: 0, to: 10 }]);
  assert.deepEqual(windowParts({ heights: [], top: 0, bottom: 1000, overscan: 0, tail: 3 }), []);
});

test("drawsAll answers whether a scroll needs a new window", () => {
  const parts: Part[] = [
    { kind: "gap", from: 0, to: 100, height: 1000 },
    { kind: "rows", from: 100, to: 200 },
    { kind: "gap", from: 200, to: 300, height: 1000 },
  ];
  assert.equal(drawsAll(parts, 120, 180), true);
  assert.equal(drawsAll(parts, 90, 150), false);
  assert.equal(drawsAll(parts, 150, 210), false);
  assert.equal(drawsAll([{ kind: "rows", from: 0, to: 5 }], 0, 4), true);
  assert.equal(drawsAll([{ kind: "rows", from: 0, to: 5 }], 0, 5), false);
  assert.equal(drawsAll([], 0, 0), false);
});

test("estimatedHeights uses a row's own measure, else the middle of what was measured, else the fallback", () => {
  // A few tall rows (a closing message) don't stretch every unmeasured row.
  assert.deepEqual(estimatedHeights(["q"], new Map([["a", 40], ["b", 42], ["c", 44], ["d", 600]]), 48), [43]);
  assert.deepEqual(estimatedHeights(["q"], new Map([["a", 40], ["b", 44], ["d", 600]]), 48), [44]);
  assert.deepEqual(estimatedHeights(["a", "b"], new Map(), 48), [48, 48]);
  assert.deepEqual(estimatedHeights(["a", "b", "c"], new Map([["a", 20], ["x", 40]]), 48), [20, 30, 30]);
});

test("the reader's row is put back by whole pixels only, so a fraction never walks them away", async () => {
  const { scrollCorrection } = await import("../src/ui/windowing.ts");
  for (const fraction of [0.3, -0.3, 0.99, -0.99, 0]) assert.equal(scrollCorrection(fraction), 0, String(fraction));
  assert.equal(scrollCorrection(1), 1);
  assert.equal(scrollCorrection(-1.4), -1);
  assert.equal(scrollCorrection(37.6), 38);
});

test("windowParts draws a list shorter than `from` whole, as one run, wherever the viewport is", () => {
  assert.deepEqual(windowParts({ heights: rows(149), top: 5000, bottom: 5900, overscan: 0, tail: 0, from: 150 }),
    [{ kind: "rows", from: 0, to: 149 }]);
  // At `from` rows the window applies.
  const parts = windowParts({ heights: rows(150), top: 0, bottom: 100, overscan: 0, tail: 0, from: 150 });
  assert.deepEqual(parts[0], { kind: "rows", from: 0, to: 11 });
  assert.equal(parts[1]!.kind, "gap");
  assert.deepEqual(windowParts({ heights: [], top: 0, bottom: 100, overscan: 0, tail: 0, from: 150 }), []);
});

test("emptyRows names the drawn rows that put nothing in the DOM, and never a row in a gap", () => {
  const parts: Part[] = [
    { kind: "rows", from: 0, to: 4 },
    { kind: "gap", from: 4, to: 10, height: 300 },
    { kind: "rows", from: 10, to: 13 },
  ];
  assert.deepEqual(emptyRows(parts, new Set([0, 1, 3, 10, 11, 12])), [2]);
  assert.deepEqual(emptyRows(parts, new Set([0, 1, 2, 3, 10, 11, 12])), []);
  assert.deepEqual(emptyRows(parts, new Set()), [0, 1, 2, 3, 10, 11, 12]);
  assert.deepEqual(emptyRows([], new Set()), []);
  // Counted 0 px, a row that draws nothing leaves no blank space in the gap that stands in for it later.
  const heights = estimatedHeights(["a", "b", "c"], new Map([["a", 40], ["b", 0], ["c", 60]]), 56);
  assert.deepEqual(heights, [40, 0, 60]);
  assert.deepEqual(windowParts({ heights, top: 0, bottom: 10, overscan: 0, tail: 0 }),
    [{ kind: "rows", from: 0, to: 1 }, { kind: "gap", from: 1, to: 3, height: 60 }]);
});

test("a stream stops following on any move up and follows again at the end", async () => {
  const { followsAfterScroll } = await import("../src/ui/windowing.ts");
  // Pinned to the end by the stream itself: follows.
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 5000, lastTop: 4950, held: false }), true);
  // A trackpad's two pixels up while an agent streams: the reader has left, though they are within 24 px.
  assert.equal(followsAfterScroll({ fromEnd: 2, top: 4998, lastTop: 5000, held: false }), false);
  assert.equal(followsAfterScroll({ fromEnd: 300, top: 4700, lastTop: 4998, held: false }), false);
  // Scrolling back down: near the end follows again, far from it doesn't.
  assert.equal(followsAfterScroll({ fromEnd: 20, top: 4980, lastTop: 4700, held: false }), true);
  assert.equal(followsAfterScroll({ fromEnd: 200, top: 4800, lastTop: 4700, held: false }), false);
  // Content that shrank under the reader left them at the end: still following.
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 4000, lastTop: 5000, held: false }), true);
  // Unless they were above it: a turn that folded took them there, they didn't go. Going down to it still follows.
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 668, lastTop: 1700, held: false, following: false }), false);
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 668, lastTop: 668, held: false, following: false }), false);
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 668, lastTop: 640, held: false, following: false }), true);
  // An event that moved nothing keeps what was: a reader 10 px above the end whose row was put back isn't taken to it.
  assert.equal(followsAfterScroll({ fromEnd: 10, top: 4990, lastTop: 4990, held: false, following: false }), false);
  assert.equal(followsAfterScroll({ fromEnd: 10, top: 4990, lastTop: 4990, held: false, following: true }), true);
  // The window's edge is dragged: the area is shorter and its rows taller by the time the event for the last pin comes.
  assert.equal(followsAfterScroll({ fromEnd: 312, top: 1348, lastTop: 1328, held: false, following: true }), true);
  assert.equal(followsAfterScroll({ fromEnd: 312, top: 1328, lastTop: 1328, held: false, following: true }), true);
  // The reader's own move up while it is dragged still leaves the end.
  assert.equal(followsAfterScroll({ fromEnd: 312, top: 1300, lastTop: 1328, held: false, following: true }), false);
  // One that isn't kept at its end now was never at it: a reader halfway down it isn't taken there later.
  assert.equal(followsAfterScroll({ fromEnd: 900, top: 400, lastTop: 100, held: false, following: true, follow: false }), false);
  // The message box got shorter, so the area grew by 44 and its rows moved, while an agent wrote 300 more.
  const grown = { fromEnd: 300, top: 1653, lastTop: 1697, held: false, following: true, grew: 44 };
  assert.equal(followsAfterScroll(grown), true);
  assert.equal(followsAfterScroll({ ...grown, following: false }), false, "a reader above the end stays there");
  assert.equal(followsAfterScroll({ ...grown, top: 1600 }), false, "one who went further up left it");
  assert.equal(followsAfterScroll({ ...grown, top: 1696, grew: 0 }), false, "and so did one who moved a pixel by hand");
  // Find holds the stream wherever it is.
  assert.equal(followsAfterScroll({ fromEnd: 0, top: 5000, lastTop: 5000, held: true }), false);
});

test("rows that share a key are measured apart", () => {
  assert.deepEqual(distinctKeys(["a", "b", "a", "a", "c"]), ["a", "b", "a#2", "a#3", "c"]);
  // Two rows of 38 and 48 px under one key would take turns overwriting one measurement, a pass that never settles.
  const ids = distinctKeys(["notice:400", "tool:1", "notice:400"]);
  const measured = new Map([[ids[0]!, 38], [ids[1]!, 20], [ids[2]!, 48]]);
  assert.deepEqual(estimatedHeights(ids, measured, 56), [38, 20, 48]);
});

test("a reader's place is the first of their rows that is still there, or the line all of it went under", async () => {
  const { placeOf, rowsRead } = await import("../src/ui/windowing.ts");
  const boxes: Record<string, { top: number; bottom: number }> = {
    asked: { top: -900, bottom: -700 }, line: { top: -690, bottom: -660 }, empty: { top: 0, bottom: 0 }, words: { top: -650, bottom: 300 }, next: { top: 310, bottom: 500 }, below: { top: 700, bottom: 800 },
  };
  const read = rowsRead(Object.keys(boxes), (row) => boxes[row]!, { top: 50, bottom: 650 });
  assert.deepEqual(read, { above: "line", rows: [{ row: "words", offset: -700 }, { row: "next", offset: 260 }] });
  const without = (...gone: string[]) => placeOf(read, (row) => !gone.includes(row), 24);
  assert.deepEqual(without(), { row: "words", offset: -700 });
  assert.deepEqual(without("words"), { row: "next", offset: 260 });
  assert.deepEqual(without("words", "next"), { row: "line", offset: 24 });
  assert.equal(without("words", "next", "line"), null);
  // The same words drawn anew (a message that is whole now), with nothing gone: they stand where they stood.
  assert.equal(placeOf(read, (row) => row === "line", null), null);
  // Nothing in view: nothing to go back to.
  assert.equal(placeOf({ above: "line", rows: [] }, () => true, 24), null);
});
