import assert from "node:assert/strict";
import { test } from "node:test";

import { menuFit } from "../../packages/ui/src/menuFit.ts";

const win = { width: 1024, height: 700 };
const whole = { left: 0, top: 0, right: 1024, bottom: 700 };
const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const trigger = box(988, 6, 28, 28);

test("a menu that fits stays where its classes put it", () => {
  assert.equal(menuFit(box(728, 38, 288, 330), trigger, whole, win), null);
  // To the pane's very edge, and half a pixel over it, isn't cut.
  assert.equal(menuFit(box(728, 38, 288, 330), trigger, { ...whole, left: 728, bottom: 367.5 }, win), null);
});

test("one its pane cuts off keeps its place, above the page", () => {
  // The request's menu with "Get the latest …", over a grid pane 336 px high.
  assert.deepEqual(menuFit(box(728, 38, 288, 330), trigger, { left: 662, top: 0, right: 1024, bottom: 336 }, win), { left: 728, top: 38, maxHeight: 692 });
  // The context meter's figures, past a narrow pane's right edge.
  assert.deepEqual(menuFit(box(505, 295, 320, 329), box(505, 628, 112, 24), { left: 299, top: 40, right: 762, bottom: 672 }, win), { left: 505, top: 295, maxHeight: 692 });
});

test("one past the window's edge moves in, or to the trigger's other side", () => {
  assert.equal(menuFit(box(900, 38, 288, 330), trigger, whole, win)!.left, 732);
  assert.equal(menuFit(box(-60, 38, 288, 330), trigger, whole, win)!.left, 4);
  // Under a trigger near the bottom: over it instead. Over one near the top: under it.
  assert.equal(menuFit(box(100, 654, 200, 200), box(100, 622, 28, 28), whole, win)!.top, 418);
  assert.equal(menuFit(box(100, -120, 200, 200), box(100, 84, 28, 28), whole, win)!.top, 116);
  // No room on either side: as far in as it must; higher than the window: from its top, and it scrolls.
  assert.equal(menuFit(box(100, 354, 200, 500), box(100, 322, 28, 28), whole, win)!.top, 196);
  assert.deepEqual(menuFit(box(100, 354, 200, 900), box(100, 322, 28, 28), whole, win), { left: 100, top: 4, maxHeight: 692 });
});
