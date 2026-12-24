import assert from "node:assert/strict";
import { test } from "node:test";

import { clipAtWord, shortAge } from "../src/model/treeText.ts";

test("a status line that fits shows whole", () => {
  assert.equal(clipAtWord("Runs daily at 14:00", 24), "Runs daily at 14:00");
  assert.equal(clipAtWord("  Working…  ", 24), "Working…");
});

test("a long status line is cut at a word boundary, never after a joining word", () => {
  assert.equal(clipAtWord("3 pull requests wait on you", 24), "3 pull requests wait…");
  assert.equal(clipAtWord("Production deploy failed on main", 24), "Production deploy…");
  assert.equal(clipAtWord("When its webhook is called", 22), "When its webhook…");
  for (const [text, budget] of [["3 pull requests wait on you", 24], ["Prepares release notes from the merged pull requests", 22]] as const) {
    const clipped = clipAtWord(text, budget);
    assert.ok([...clipped].length <= budget, clipped);
    assert.ok(text.startsWith(clipped.slice(0, -1)), "the kept words are the text's own");
  }
});

test("one word longer than the budget is cut inside itself, as the only way to fit", () => {
  assert.equal(clipAtWord("Supercalifragilistic", 8), "Superca…");
});

test("a line never ends on a small joining word, and a name is cut at a word like its line", () => {
  assert.equal(clipAtWord("When its webhook is called", 20), "When its webhook…");
  assert.equal(clipAtWord("Nightly flaky test sweep", 20), "Nightly flaky test…");
  assert.equal(clipAtWord("Release captain", 20), "Release captain");
  assert.equal(clipAtWord("Add tests for the filters on the reports page", 23), "Add tests for the…", "too little would be left without them");
  assert.equal(clipAtWord("Install vitest and move the chart tests to it", 23), "Install vitest…");
  assert.equal(clipAtWord("Partial refunds for EU orders", 23), "Partial refunds for EU…");
});

test("an age at a row's right end is short: now, minutes, hours, then days", () => {
  assert.equal(shortAge(0), "now");
  assert.equal(shortAge(59_000), "now");
  assert.equal(shortAge(-5_000), "now", "a clock a little ahead never says a negative age");
  assert.equal(shortAge(60_000), "1m");
  assert.equal(shortAge(49 * 60_000 + 30_000), "49m");
  assert.equal(shortAge(60 * 60_000), "1h");
  assert.equal(shortAge(23 * 3_600_000 + 59 * 60_000), "23h");
  assert.equal(shortAge(24 * 3_600_000), "1d");
  assert.equal(shortAge(400 * 24 * 3_600_000), "400d");
});

