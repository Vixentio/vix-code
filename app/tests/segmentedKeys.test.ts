import { test } from "node:test";
import assert from "node:assert/strict";
import { segmentStep } from "../../packages/ui/src/segmentedKeys.ts";

test("arrows move to the next segment and wrap at either end", () => {
  const none = [false, false, false];
  assert.equal(segmentStep(none, 0, "ArrowRight"), 1);
  assert.equal(segmentStep(none, 2, "ArrowRight"), 0);
  assert.equal(segmentStep(none, 0, "ArrowLeft"), 2);
  assert.equal(segmentStep(none, 1, "ArrowUp"), 0);
  assert.equal(segmentStep(none, 1, "ArrowDown"), 2);
});

test("Home and End go to the first and last usable segment", () => {
  assert.equal(segmentStep([false, false, false], 1, "Home"), 0);
  assert.equal(segmentStep([false, false, false], 1, "End"), 2);
  assert.equal(segmentStep([true, false, true], 1, "Home"), 1);
  assert.equal(segmentStep([true, false, true], 1, "End"), 1);
});

test("disabled segments are skipped", () => {
  assert.equal(segmentStep([false, true, false], 0, "ArrowRight"), 2);
  assert.equal(segmentStep([false, true, false], 2, "ArrowRight"), 0);
});

test("other keys, an empty group and an all-disabled group go nowhere", () => {
  assert.equal(segmentStep([false, false], 0, "Enter"), null);
  assert.equal(segmentStep([], 0, "ArrowRight"), null);
  assert.equal(segmentStep([true, true], 0, "ArrowRight"), null);
});
