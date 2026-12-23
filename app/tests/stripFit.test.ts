import assert from "node:assert/strict";
import { test } from "node:test";

import { GAP, ICON, PADDING, fittingIcons } from "../../packages/ui/src/stripFit.ts";

const drawn = (icons: number, more: boolean) => PADDING + (icons + Number(more)) * (ICON + GAP) - GAP;

test("every icon stays while they fit, and nothing is ever wider than its room", () => {
  // A local agent has seven views; 410 px (a 1440 px window) holds them all.
  assert.deepEqual(fittingIcons(7, 0, 321), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(fittingIcons(7, 0, drawn(7, false)), [0, 1, 2, 3, 4, 5, 6]);
  // The panel of a 1024 px window: 172 px before the window's own controls. Seven icons need 220.
  assert.deepEqual(fittingIcons(7, 0, 172), [0, 1, 2, 3]);
  for (let room = drawn(1, true); room < 400; room++) {
    for (let chosen = 0; chosen < 7; chosen++) {
      const shown = fittingIcons(7, chosen, room);
      assert.ok(drawn(shown.length, shown.length < 7) <= room, `${shown.length} icons in ${room} px`);
      assert.ok(shown.includes(chosen), "the chosen view is always drawn");
      assert.deepEqual(shown, [...new Set(shown)].sort((a, b) => a - b), "in order, each once");
    }
  }
});

test("a hidden view that is chosen takes the last icon's place", () => {
  assert.deepEqual(fittingIcons(7, 6, 172), [0, 1, 2, 6]);
  assert.deepEqual(fittingIcons(7, 3, 172), [0, 1, 2, 3]);
  assert.deepEqual(fittingIcons(7, 5, 40), [5], "with no room at all, only the chosen one");
});

test("a chosen view that writes its name counts its whole width", () => {
  assert.equal(fittingIcons(4, 0, 130).length, 4);
  assert.deepEqual(fittingIcons(4, 0, 130, 90), [0]);
  assert.deepEqual(fittingIcons(3, 1, 200, 90), [0, 1, 2]);
});
