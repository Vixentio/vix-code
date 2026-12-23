import assert from "node:assert/strict";
import { test } from "node:test";

import { trapStep } from "../src/ui/dialogFocus.ts";

test("Tab moves to the next control and wraps from the last to the first", () => {
  assert.equal(trapStep(3, 0, false), 1);
  assert.equal(trapStep(3, 2, false), 0);
});

test("Shift-Tab moves back and wraps from the first to the last", () => {
  assert.equal(trapStep(3, 1, true), 0);
  assert.equal(trapStep(3, 0, true), 2);
});

test("focus outside the sheet's controls comes back to its first, or its last with Shift", () => {
  assert.equal(trapStep(4, -1, false), 0);
  assert.equal(trapStep(4, -1, true), 3);
});

test("one control keeps focus, and a sheet with none has nowhere to go", () => {
  assert.equal(trapStep(1, 0, false), 0);
  assert.equal(trapStep(1, 0, true), 0);
  assert.equal(trapStep(0, -1, false), null);
});
