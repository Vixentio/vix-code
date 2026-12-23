import assert from "node:assert/strict";
import { test } from "node:test";

import { arrivedAfterOpen } from "../src/ui/motion.ts";

test("only rows that arrive after a view opens move in", () => {
  const seen = new Set<string>();
  assert.equal(arrivedAfterOpen(seen, false, "a"), false, "there when the view opened");
  assert.equal(arrivedAfterOpen(seen, false, "b"), false);
  assert.equal(arrivedAfterOpen(seen, true, "a"), false, "still the same row");
  assert.equal(arrivedAfterOpen(seen, true, "c"), true, "arrived while open");
  assert.equal(arrivedAfterOpen(seen, true, "c"), true, "keeps its class, so the animation isn't restarted or dropped");
});

// WebKit doesn't advance animations in a page nobody can see (a window behind others, minimised or on another Space):
// a row that arrived then with `animate-vx-enter` stayed at its first frame, opacity 0, in the DOM but blank. A lane's
// final answer, which arrives while its browser window covers the app, read as missing in pictures of the window.
test("a row that arrives while the window can't be seen is shown at once, and doesn't move in later", () => {
  const seen = new Set<string>();
  arrivedAfterOpen(seen, false, "a");
  assert.equal(arrivedAfterOpen(seen, true, "final", false), false, "arrived while hidden: no animation, fully shown");
  assert.equal(arrivedAfterOpen(seen, true, "final", true), false, "the window shows again: it was there already");
  assert.equal(arrivedAfterOpen(seen, true, "next", true), true, "a row that arrives while seen still moves in");
});
