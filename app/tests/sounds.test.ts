import assert from "node:assert/strict";
import { test } from "node:test";

import type { Signal } from "../src/attention.ts";
import { decideSounds, DEFAULT_SOUNDS, parseSounds, SYSTEM_SOUNDS } from "../src/model/sounds.ts";

const signal = (id: string, event: Signal["event"], signature: string): Signal => ({
  kind: "request",
  id,
  title: "Test request",
  needsYou: event === "needsYou",
  running: event === null,
  localAgents: 1,
  event,
  signature,
});

test("sounds are off by default and only accept known macOS sounds or off", () => {
  assert.equal(DEFAULT_SOUNDS.enabled, false);
  assert.ok(SYSTEM_SOUNDS.includes("Glass"));
  assert.ok(SYSTEM_SOUNDS.includes("Pop"));

  assert.deepEqual(parseSounds(null), DEFAULT_SOUNDS);
  assert.deepEqual(parseSounds({ enabled: true, needsYou: "../etc/passwd", finished: "Pop" }), {
    enabled: true,
    needsYou: DEFAULT_SOUNDS.needsYou,
    finished: "Pop",
  });
  assert.deepEqual(parseSounds({ enabled: true, needsYou: "none", finished: "Hero" }), {
    enabled: true,
    needsYou: "none",
    finished: "Hero",
  });
});

test("sounds play for needs-you and finished transitions, never on first sight or while looking at that lane", () => {
  const s1 = signal("r1", null, "");
  const first = decideSounds(null, [s1], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(),
  });
  assert.deepEqual(first.sounds, []);

  // Transitions to needsYou while looking away -> plays needsYou sound.
  const needs = signal("r1", "needsYou", "needsYou:q1");
  const second = decideSounds(first.seen, [needs], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(),
  });
  assert.deepEqual(second.sounds, ["Glass"]);

  // Same signature again -> silent.
  const repeat = decideSounds(second.seen, [needs], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(),
  });
  assert.deepEqual(repeat.sounds, []);

  // Transitions to finished while looking at that lane -> silent!
  const done = signal("r1", "needsReview", "needsReview:l1");
  const whileLooking = decideSounds(repeat.seen, [done], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(["request:r1"]),
  });
  assert.deepEqual(whileLooking.sounds, []);

  // Transitions to finished on another lane while looking at r1 -> plays finished sound!
  const r2Start = decideSounds(whileLooking.seen, [done, signal("r2", null, "")], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(["request:r1"]),
  });
  const r2Done = decideSounds(r2Start.seen, [done, signal("r2", "needsReview", "needsReview:l2")], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(["request:r1"]),
  });
  assert.deepEqual(r2Done.sounds, ["Pop"]);

  // When sounds are off -> always silent, still updates seen so turning them on plays no backlog.
  const off = decideSounds(first.seen, [needs], {
    settings: { enabled: false, needsYou: "Glass", finished: "Pop" },
    looking: new Set(),
  });
  assert.deepEqual(off.sounds, []);
  const turnedOn = decideSounds(off.seen, [needs], {
    settings: { enabled: true, needsYou: "Glass", finished: "Pop" },
    looking: new Set(),
  });
  assert.deepEqual(turnedOn.sounds, []);
});
