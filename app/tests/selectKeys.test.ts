import assert from "node:assert/strict";
import { test } from "node:test";

import { selectKey, typeAhead } from "../../packages/ui/src/selectKeys.ts";

test("a closed select opens on the chosen option with the arrows, Enter and Space", () => {
  const closed = { open: false, active: -1, selected: 2, count: 5 };
  for (const key of ["ArrowDown", "ArrowUp", "Enter", " "]) assert.deepEqual(selectKey(key, closed), { open: 2 }, key);
  assert.deepEqual(selectKey("Home", closed), { open: 0 });
  assert.deepEqual(selectKey("End", closed), { open: 4 });
  assert.equal(selectKey("Escape", closed), null, "Escape on a closed select is left to the dialog around it");
  assert.equal(selectKey("Tab", closed), null);
  assert.deepEqual(selectKey("ArrowDown", { ...closed, selected: -1 }), { open: 0 }, "nothing chosen opens on the first");
  assert.equal(selectKey("ArrowDown", { ...closed, count: 0 }), null);
});

test("an open select moves, stops at the ends, chooses and closes", () => {
  const open = { open: true, active: 1, selected: 2, count: 5 };
  assert.deepEqual(selectKey("ArrowDown", open), { active: 2 });
  assert.deepEqual(selectKey("ArrowUp", open), { active: 0 });
  assert.deepEqual(selectKey("ArrowUp", { ...open, active: 0 }), { active: 0 }, "the first stays");
  assert.deepEqual(selectKey("ArrowDown", { ...open, active: 4 }), { active: 4 }, "the last stays");
  assert.deepEqual(selectKey("Home", open), { active: 0 });
  assert.deepEqual(selectKey("End", open), { active: 4 });
  assert.deepEqual(selectKey("PageDown", open), { active: 4 });
  assert.deepEqual(selectKey("Enter", open), { choose: 1 });
  assert.deepEqual(selectKey(" ", open), { choose: 1 });
  assert.deepEqual(selectKey("ArrowUp", { ...open, altKey: true }), { choose: 1 });
  assert.deepEqual(selectKey("Escape", open), { close: true });
  assert.deepEqual(selectKey("Tab", open), { close: true });
  assert.deepEqual(selectKey("ArrowDown", { ...open, active: -1 }), { active: 3 }, "no active option moves from the chosen one");
  assert.equal(selectKey("x", open), null);
});

test("type-ahead finds the next option that starts with what was typed, and a repeated letter cycles", () => {
  const words = ["Weekdays", "Daily", "Hourly", "Weekly", "Off"];
  assert.equal(typeAhead("w", words, 0), 3, "after the current one");
  assert.equal(typeAhead("w", words, 3), 0, "and around");
  assert.equal(typeAhead("ww", words, 0), 3, "a repeated letter cycles");
  assert.equal(typeAhead("wee", words, 0), 0, "a longer prefix may stay on the current one");
  assert.equal(typeAhead("weekl", words, 0), 3);
  assert.equal(typeAhead("D", words, -1), 1, "case doesn't matter, nothing chosen starts at the top");
  assert.equal(typeAhead("z", words, 0), -1);
  assert.equal(typeAhead("", words, 0), -1);
  assert.equal(typeAhead("0", ["00", "15", "30", "45"], 0), 0, "one match cycles back to itself");
});
