import assert from "node:assert/strict";
import { test } from "node:test";

import { gridColumnsFor, gridLayout, moveGridFocus, gridThreadShare } from "../src/ui/grid/layout.ts";

test("gridLayout arranges every pane count according to the spec", () => {
  // 2 side by side
  const two = gridLayout(2);
  assert.equal(two.columns, 2);
  assert.equal(two.rows, 1);
  assert.equal(two.trackColumns, 2);
  assert.deepEqual(two.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 1],
    [0, 1, 1],
  ]);

  // 3 as 2 + 1
  const three = gridLayout(3);
  assert.equal(three.columns, 2);
  assert.equal(three.rows, 2);
  assert.equal(three.trackColumns, 2);
  assert.deepEqual(three.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 1],
    [0, 1, 1],
    [1, 0, 2],
  ]);

  // 4 as 2 x 2
  const four = gridLayout(4);
  assert.equal(four.columns, 2);
  assert.equal(four.rows, 2);
  assert.equal(four.trackColumns, 2);
  assert.deepEqual(four.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 1],
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 1],
  ]);

  // 5 as 3 x 2 (3 on row 1, 2 equal on row 2)
  const five = gridLayout(5);
  assert.equal(five.columns, 3);
  assert.equal(five.rows, 2);
  assert.equal(five.trackColumns, 6);
  assert.deepEqual(five.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 2],
    [0, 1, 2],
    [0, 2, 2],
    [1, 0, 3],
    [1, 1, 3],
  ]);

  // 6 as 3 x 2
  const six = gridLayout(6);
  assert.equal(six.columns, 3);
  assert.equal(six.rows, 2);
  assert.equal(six.trackColumns, 3);
  assert.deepEqual(six.cells.map((c) => c.colSpan), [1, 1, 1, 1, 1, 1]);

  // 7 as 4 x 2 (4 on row 1, 3 equal on row 2)
  const seven = gridLayout(7);
  assert.equal(seven.columns, 4);
  assert.equal(seven.rows, 2);
  assert.equal(seven.trackColumns, 12);
  assert.deepEqual(seven.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 3],
    [0, 1, 3],
    [0, 2, 3],
    [0, 3, 3],
    [1, 0, 4],
    [1, 1, 4],
    [1, 2, 4],
  ]);

  // 8 as 4 x 2
  const eight = gridLayout(8);
  assert.equal(eight.columns, 4);
  assert.equal(eight.rows, 2);
  assert.equal(eight.trackColumns, 4);
  assert.deepEqual(eight.cells.map((c) => c.colSpan), [1, 1, 1, 1, 1, 1, 1, 1]);
});

test("gridLayout handles 0, 1 and more than 8 panes safely", () => {
  assert.deepEqual(gridLayout(0).cells, []);
  assert.equal(gridLayout(1).columns, 1);
  assert.equal(gridLayout(1).rows, 1);
  const ten = gridLayout(10);
  assert.equal(ten.columns, 4);
  assert.equal(ten.rows, 3);
  assert.equal(ten.cells.length, 10);
});

test("moveGridFocus moves between panes in 2D across uniform and uneven rows", () => {
  // 2 x 2
  assert.equal(moveGridFocus(4, 0, "ArrowRight"), 1);
  assert.equal(moveGridFocus(4, 1, "ArrowRight"), 1);
  assert.equal(moveGridFocus(4, 1, "ArrowLeft"), 0);
  assert.equal(moveGridFocus(4, 0, "ArrowLeft"), 0);
  assert.equal(moveGridFocus(4, 0, "ArrowDown"), 2);
  assert.equal(moveGridFocus(4, 1, "ArrowDown"), 3);
  assert.equal(moveGridFocus(4, 3, "ArrowUp"), 1);
  assert.equal(moveGridFocus(4, 2, "ArrowUp"), 0);
  assert.equal(moveGridFocus(4, 2, "ArrowDown"), 2);
  assert.equal(moveGridFocus(4, 2, "Home"), 0);
  assert.equal(moveGridFocus(4, 0, "End"), 3);

  // 3 as 2 + 1: both top panes move down to pane 2; pane 2 moves up to pane 0
  assert.equal(moveGridFocus(3, 0, "ArrowDown"), 2);
  assert.equal(moveGridFocus(3, 1, "ArrowDown"), 2);
  assert.equal(moveGridFocus(3, 2, "ArrowUp"), 0);
  assert.equal(moveGridFocus(3, 2, "ArrowRight"), 2);
  assert.equal(moveGridFocus(3, 2, "ArrowLeft"), 2);

  // 5 as 3 + 2: horizontal center alignment between rows
  assert.equal(moveGridFocus(5, 0, "ArrowDown"), 3);
  assert.equal(moveGridFocus(5, 2, "ArrowDown"), 4);
  assert.equal(moveGridFocus(5, 3, "ArrowUp"), 0);
  assert.equal(moveGridFocus(5, 4, "ArrowUp"), 2);

  // Empty or uninitialized focus
  assert.equal(moveGridFocus(0, 0, "ArrowRight"), -1);
  assert.equal(moveGridFocus(4, -1, "ArrowRight"), 0);
  assert.equal(moveGridFocus(4, 1, "Enter"), 1);
});

test("Grid keeps the thread to the mockups' third, but at least 280 px and at most half", () => {
  assert.equal(gridThreadShare(1440, true), 35, "1440: 35 % of 1217 is about the mockups' 424");
  assert.equal(gridThreadShare(1024, true), 35, "1024: 35 % of 800 is the 280 px floor");
  assert.equal(gridThreadShare(880, true), 43, "the minimum window: 280 px of 656");
  assert.equal(gridThreadShare(880, false), 35, "without the sidebar the third is wide enough");
  assert.equal(gridThreadShare(400, false), 50, "never more than Split's half");
});

test("a narrow Grid holds fewer panes a row, balanced, and the arrows follow what it draws", () => {
  // Seven agents where only two panes fit across: 2, 2, 2 and 1, the last one across the row.
  const seven = gridLayout(7, 2);
  assert.equal(seven.columns, 2);
  assert.equal(seven.rows, 4);
  assert.equal(seven.trackColumns, 2);
  assert.deepEqual(seven.cells.map((c) => [c.row, c.col, c.colSpan]), [
    [0, 0, 1], [0, 1, 1], [1, 0, 1], [1, 1, 1], [2, 0, 1], [2, 1, 1], [3, 0, 2],
  ]);
  // Three across: 3, 2 and 2.
  assert.deepEqual(gridLayout(7, 3).cells.map((c) => c.row), [0, 0, 0, 1, 1, 2, 2]);
  // A width that holds the design's columns changes nothing.
  assert.deepEqual(gridLayout(7, 4), gridLayout(7));
  assert.deepEqual(gridLayout(3, 2), gridLayout(3));
  // The arrows move over the narrow grid, not the wide one.
  assert.equal(moveGridFocus(7, 1, "ArrowDown", 2), 3);
  assert.equal(moveGridFocus(7, 5, "ArrowDown", 2), 6);
  assert.equal(moveGridFocus(7, 1, "ArrowRight", 2), 1);
  // Columns from the Grid's width: at least one, at most the design's four.
  assert.equal(gridColumnsFor(0), 1);
  assert.equal(gridColumnsFor(355), 2);
  assert.equal(gridColumnsFor(499), 2);
  assert.equal(gridColumnsFor(560), 3);
  assert.equal(gridColumnsFor(770), 4);
  assert.equal(gridColumnsFor(4000), 4);
});
