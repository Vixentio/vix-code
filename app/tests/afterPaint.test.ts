import assert from "node:assert/strict";
import { test } from "node:test";

import { afterPaint } from "../src/ui/afterPaint.ts";

test("a refresh waits for a paint and can be cancelled on either side of that frame", () => {
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  const frames = {
    requestAnimationFrame(callback: FrameRequestCallback) { pending.set(++id, callback); return id; },
    cancelAnimationFrame(handle: number) { pending.delete(handle); },
  };
  function frame() {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(0);
  }

  const reads: string[] = [];
  const leave = afterPaint(() => reads.push("closed"), frames);
  const change = afterPaint(() => reads.push("previous project"), frames);
  afterPaint(() => reads.push("current project"), frames);
  leave();
  frame();
  assert.deepEqual(reads, []);
  change();
  frame();
  assert.deepEqual(reads, ["current project"]);
  assert.equal(pending.size, 0);
});
