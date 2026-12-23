import assert from "node:assert/strict";
import { test } from "node:test";

import { canUseGrid, effectiveView, nextViewForKey } from "../src/ui/grid/switchLogic.ts";

test("canUseGrid requires two or more lanes and effectiveView falls back to split", () => {
  assert.equal(canUseGrid(0), false);
  assert.equal(canUseGrid(1), false);
  assert.equal(canUseGrid(2), true);
  assert.equal(canUseGrid(4), true);
  assert.equal(canUseGrid(Number.NaN), false);

  assert.equal(effectiveView("grid", true), "grid");
  assert.equal(effectiveView("split", true), "split");
  assert.equal(effectiveView("grid", false), "split");
  assert.equal(effectiveView("split", false), "split");
});

test("nextViewForKey toggles on Cmd+G or Ctrl+G only when available", () => {
  assert.equal(nextViewForKey({ key: "g", metaKey: true }, "split", true), "grid");
  assert.equal(nextViewForKey({ key: "G", metaKey: true }, "grid", true), "split");
  assert.equal(nextViewForKey({ key: "g", ctrlKey: true }, "split", true), "grid");
  assert.equal(nextViewForKey({ key: "g", metaKey: true }, "split", false), null);
  assert.equal(nextViewForKey({ key: "g", metaKey: true, shiftKey: true }, "split", true), null);
  assert.equal(nextViewForKey({ key: "g", metaKey: true, altKey: true }, "split", true), null);
  assert.equal(nextViewForKey({ key: "g" }, "split", true), null);
  assert.equal(nextViewForKey({ key: "g", metaKey: true, defaultPrevented: true }, "split", true), null);
  assert.equal(nextViewForKey({ key: "g", metaKey: true, isComposing: true }, "split", true), null);
});

test("nextViewForKey returns to Split on Escape only when in Grid and unblocked", () => {
  assert.equal(nextViewForKey({ key: "Escape" }, "grid", true), "split");
  assert.equal(nextViewForKey({ key: "Escape" }, "grid", false), "split");
  assert.equal(nextViewForKey({ key: "Escape" }, "split", true), null);
  assert.equal(nextViewForKey({ key: "Escape", targetBlocksEscape: true }, "grid", true), null);
  assert.equal(nextViewForKey({ key: "Escape", metaKey: true }, "grid", true), null);
  assert.equal(nextViewForKey({ key: "Escape", defaultPrevented: true }, "grid", true), null);
});
