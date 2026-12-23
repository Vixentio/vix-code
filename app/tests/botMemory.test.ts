import assert from "node:assert/strict";
import { test } from "node:test";

import { MEMORY, memoryLineProblem, memoryLineSource, memorySwitchWords, parseMemory, skipSwitchWords, unchangedLine } from "../src/model/botMemory.ts";
import { draftOf, formFromTemplate, formOf, parseLocalBot, TEMPLATES, type LocalBot } from "../src/model/localBots.ts";

const at = (h: number, m = 0, day = 21) => new Date(2026, 11, day, h, m).getTime();
const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
const record = (extra: Record<string, unknown> = {}) => ({
  id: BOT, name: "CI watch", purpose: "", instructions: "x", sources: [{ kind: "github" }], schedule: { cadence: "hourly", minute: 0 },
  quiet: { from: "22:00", to: "08:00" }, dailyCap: 6, enabled: true, face: { seed: BOT }, state: "idle", unread: 0, runsToday: 1, ...extra,
});
const bot = (extra: Record<string, unknown> = {}): LocalBot => parseLocalBot(record(extra))!;

test("a bot made before memory reads as off for both, and saving it sends neither", () => {
  const old = bot();
  assert.deepEqual([old.memory, old.skipUnchanged, old.skippedRuns, old.unchangedSince], [null, null, 0, null]);
  const draft = draftOf(formOf(old));
  assert.equal("memory" in draft || "skipUnchanged" in draft, false);
  assert.match(memorySwitchWords(old), /made before bots had a memory/);
  // Turned on by the person: that switch alone is sent.
  assert.equal(draftOf({ ...formOf(old), memory: true }).memory, true);
  assert.equal("skipUnchanged" in draftOf({ ...formOf(old), memory: true }), false);
});

test("both are on for a new bot, and off stays off", () => {
  for (const template of TEMPLATES) {
    const form = formFromTemplate(template, BOT, null);
    assert.deepEqual([form.memory, form.skipUnchanged], [true, true], template.id);
  }
  const off = bot({ memory: false, skipUnchanged: false });
  assert.deepEqual([draftOf(formOf(off)).memory, draftOf(formOf(off)).skipUnchanged], [false, false]);
  assert.match(memorySwitchWords(off), /^Off: it keeps the notes below/);
  assert.match(skipSwitchWords(off), /^Off/);
  assert.equal(bot({ memory: "yes" }).memory, null);
});

test("nothing new: since the last finished run, with the count of skipped runs", () => {
  const now = at(12);
  assert.equal(unchangedLine(bot({ skippedRuns: 3, unchangedSince: at(9) }), now), "Nothing new since 09:00 · 3 runs skipped");
  assert.equal(unchangedLine(bot({ skippedRuns: 1, unchangedSince: at(21, 0, 20) }), now), "Nothing new since yesterday 21:00 · 1 run skipped");
  assert.equal(unchangedLine(bot({ skippedRuns: 0, unchangedSince: at(9) }), now), null);
  assert.equal(unchangedLine(bot(), now), null);
});

test("the notes are read field by field, at most thirty, and say who wrote them", () => {
  const good = { id: "l1", text: "Mira reviews payments.", at: at(9), from: "bot", run: "r1" };
  assert.deepEqual(parseMemory({ lines: [good, { ...good, from: "team" }, { ...good, text: "" }, null, { ...good, id: 4 }] }), [good]);
  assert.equal(parseMemory({ lines: Array.from({ length: 40 }, () => good) })!.length, MEMORY.lines);
  assert.equal(parseMemory({ ok: true }), null);
  const line = parseMemory({ lines: [good] })![0]!;
  assert.equal(memoryLineSource(line, at(12)), "From its run today 09:00");
  assert.equal(memoryLineSource({ ...line, at: at(9, 0, 20) }, at(12)), "From its run yesterday 09:00");
  assert.equal(memoryLineSource({ ...line, from: "person", at: at(9, 0, 18) }, at(12)), "You wrote this Fri 09:00");
});

test("a person's line is one line of 300 characters, while there is room", () => {
  assert.equal(memoryLineProblem("Mira is away until Monday", 29), null);
  assert.equal(memoryLineProblem("  ", 0), "Write a line first.");
  assert.equal(memoryLineProblem("a\nb", 0), "A note is one line.");
  assert.equal(memoryLineProblem("x".repeat(301), 0), "A note is at most 300 characters.");
  assert.match(memoryLineProblem("One more", 30)!, /up to 30/);
});
