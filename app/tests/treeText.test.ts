import assert from "node:assert/strict";
import { test } from "node:test";

import { clipAtWord, laneMeta, lineBudget, modelWord, runLine, shortAge } from "../src/model/treeText.ts";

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

test("a run's outcome word never truncates: the time shortens to its day, then goes", () => {
  assert.deepEqual(runLine("12:30", "Nothing new", 22), { when: "12:30", word: "Nothing new" });
  assert.deepEqual(runLine("Yesterday 09:02", "Wrote to you", 22), { when: "Yesterday", word: "Wrote to you" });
  assert.deepEqual(runLine("Yesterday 09:02", "Wrote to you", 28), { when: "Yesterday 09:02", word: "Wrote to you" });
  assert.deepEqual(runLine("Yesterday 09:02", "Couldn't finish in time", 22), { when: null, word: "Couldn't finish in time" });
  assert.deepEqual(runLine("Dec 12 09:02 AM", "Failed", 15), { when: "Dec 12", word: "Failed" });
});

test("deeper rows and trailing counts leave fewer characters", () => {
  assert.ok(lineBudget(20) > lineBudget(28));
  assert.ok(lineBudget(20) > lineBudget(20, 32, 16));
  assert.equal(lineBudget(20), 28, "a bot's second line in the 256 px tree");
  // A run's line in a narrow room (21 characters): the time shortens to its short day, then goes; today's keeps its clock.
  assert.deepEqual(runLine("Yesterday 09:02", "Wrote to you", 21), { when: null, word: "Wrote to you" }, "a run under its bot");
  assert.deepEqual(runLine("Yesterday 09:02", "Wrote to you", 21, "Thu"), { when: "Thu", word: "Wrote to you" }, "or its short day");
  assert.deepEqual(runLine("09:01", "Wrote to you", 21, "Fri"), { when: "09:01", word: "Wrote to you" }, "today's keeps its clock");
  assert.equal(lineBudget(400), 8, "never below a usable minimum");
});

test("a line never ends on a small joining word, and a name is cut at a word like its line", async () => {
  const { clipAtWord, nameBudget } = await import("../src/model/treeText.ts");
  assert.equal(clipAtWord("When its webhook is called", 20), "When its webhook…");
  assert.equal(clipAtWord("Nightly flaky test sweep", 20), "Nightly flaky test…");
  assert.equal(clipAtWord("Release captain", 20), "Release captain");
  assert.equal(clipAtWord("Add tests for the filters on the reports page", 23), "Add tests for the…", "too little would be left without them");
  assert.equal(clipAtWord("Install vitest and move the chart tests to it", 23), "Install vitest…");
  assert.equal(nameBudget(24), 24);
  assert.equal(nameBudget(4), 8);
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

test("a model at a row's right end is its label in mono words, nothing for none", () => {
  assert.equal(modelWord("Opus 5.5"), "opus-5.5");
  assert.equal(modelWord("GPT-6.3 Astra"), "gpt-6.3-astra");
  assert.equal(modelWord("  Gemini 4 Neon "), "gemini-4-neon");
  assert.equal(modelWord(null), null);
  assert.equal(modelWord(""), null);
});

test("an agent row's right end keeps its age, and its model only while the name keeps its room", () => {
  assert.equal(laneMeta("Refund API", "opus-5.5", "49m", 24), "opus-5.5 49m", "both fit beside the name");
  assert.equal(laneMeta("Refund API", "opus-5.5", "49m", 22), "49m", "one character short: the age alone");
  assert.equal(laneMeta("Refund dialog", "sonnet-5.5", "2h", 22), "2h", "the model goes first");
  assert.equal(laneMeta("Refund dialog", null, "2h", 22), "2h");
  assert.equal(laneMeta("Tests", "gpt-6.3-astra", null, 22), "gpt-6.3-astra", "a lane with no age yet");
  assert.equal(laneMeta("A very long lane name that fills the row", "opus-5.5", "now", 22), "now", "the age stays whatever the name");
  assert.equal(laneMeta("Refund API", null, null, 22), null);
});
