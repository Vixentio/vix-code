import assert from "node:assert/strict";
import { test } from "node:test";

import { ago, failureSentence, hostNoun, sectionOf, taskStatusWord, workStateWord } from "../src/model/words.ts";

test("work states read as the web's stateWord", () => {
  assert.deepEqual(workStateWord("delivered"), { word: "Published", tone: "done" });
  assert.deepEqual(workStateWord("needs_input"), { word: "Needs you", tone: "needs-you" });
  assert.deepEqual(workStateWord("in_progress"), { word: "In progress", tone: "running" });
  // A word a newer server sends reads generically.
  assert.deepEqual(workStateWord("on_hold"), { word: "On hold", tone: "waiting" });
});

test("a thread's task reads in the fleet's words and lands in the right section", () => {
  assert.deepEqual(taskStatusWord("applying", "permission"), { word: "Needs you", tone: "needs-you" });
  assert.deepEqual(taskStatusWord("draft", "planApproval"), { word: "Approve the plan", tone: "needs-you" });
  assert.deepEqual(taskStatusWord("applying"), { word: "Making changes", tone: "running" });
  assert.deepEqual(taskStatusWord("needsReview"), { word: "Needs review", tone: "review" });
  assert.equal(sectionOf(taskStatusWord("needsReview").tone), "needs-you");
  assert.equal(sectionOf(taskStatusWord("applying").tone), "running");
  assert.equal(sectionOf(taskStatusWord("stopped").tone), "done");
  assert.equal(sectionOf(taskStatusWord("failed").tone), "needs-you");
});

test("times read short", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  assert.equal(ago("2026-12-17T11:59:40Z", now), "just now");
  assert.equal(ago("2026-12-17T11:45:00Z", now), "15 min ago");
  assert.equal(ago("2026-12-17T09:00:00Z", now), "3 h ago");
  assert.equal(ago("not a date", now), "");
});

test("failures read as our sentences, never raw text we didn't write", () => {
  assert.equal(failureSentence({ reason: "engineNotReady", message: "x" }), "The engine is starting. Try again in a moment.");
  assert.equal(failureSentence({ reason: "server", message: "Vixentio couldn't do that right now." }), "Vixentio couldn't do that right now.");
  assert.equal(failureSentence(null), "Something went wrong.");
});

test("this computer is named as its platform names it, in one place", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
  const linux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  assert.deepEqual(hostNoun(mac), { name: "This Mac", inSentence: "this Mac" });
  assert.deepEqual(hostNoun(windows), { name: "This PC", inSentence: "this PC" });
  assert.deepEqual(hostNoun(linux), { name: "This computer", inSentence: "this computer" });
  assert.deepEqual(hostNoun(""), { name: "This Mac", inSentence: "this Mac" }, "with nothing to go on, the Mac's words");
});
