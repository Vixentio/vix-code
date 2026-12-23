import assert from "node:assert/strict";
import { test } from "node:test";

import { awakeState, awakeStatusLine, awakeWords, type AwakeState } from "../src/model/awake.ts";

const ALL: AwakeState[] = ["off", "unavailable", "approval", "waiting", "battery", "on", "problem"];

test("the core's answer reads as one of its seven words, anything else as none", () => {
  for (const state of ALL) assert.equal(awakeState({ state }), state);
  for (const value of [null, undefined, "on", {}, { state: "enabled" }, { state: true }]) assert.equal(awakeState(value), null);
});

test("off by default: the switch reads off and says what turning it on does, on power only, with the heat caution", () => {
  const off = awakeWords("off");
  assert.equal(off.on, false);
  assert.equal(off.enabled, true);
  assert.equal(off.caution, true);
  assert.match(off.detail, /host or agents run/);
  assert.match(off.detail, /On power only/);
  assert.equal(off.status, null);
});

test("a build that can't do it can't be switched on, and says where it works", () => {
  const words = awakeWords("unavailable");
  assert.equal(words.enabled, false);
  assert.equal(words.on, false);
  assert.match(words.detail, /installed, signed Vix Code app/);
});

test("waiting for approval reads on, names the place to allow it and offers to open it", () => {
  const words = awakeWords("approval");
  assert.equal(words.on, true);
  assert.equal(words.openSettings, true);
  assert.match(words.detail, /System Settings › General › Login Items/);
  assert.deepEqual(words.status, { tone: "waiting", word: "Needs approval" });
});

test("each state says honestly whether the Mac is being kept awake", () => {
  assert.deepEqual(awakeWords("on").status, { tone: "running", word: "Keeping awake" });
  assert.deepEqual(awakeWords("battery").status, { tone: "waiting", word: "Paused on battery" });
  assert.equal(awakeWords("problem").status?.tone, "failed");
  assert.match(awakeWords("problem").detail, /can sleep/);
  assert.equal(awakeWords("waiting").status, null);
  for (const state of ["approval", "waiting", "battery", "on", "problem"] as const) assert.equal(awakeWords(state).on, true);
});

test("the status bar names it only while the helper confirms the Mac is kept awake", () => {
  assert.equal(awakeStatusLine("on"), "Keeping awake");
  for (const state of [null, ...ALL.filter((s) => s !== "on")]) assert.equal(awakeStatusLine(state), null);
});

test("no copy uses an em dash or an exclamation mark", () => {
  for (const state of ALL) assert.doesNotMatch(awakeWords(state).detail, /[—!]/);
});
