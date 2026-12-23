import assert from "node:assert/strict";
import { test } from "node:test";

import { createCloudPreviews, NO_PREVIEW, parseCloudPreview } from "../src/model/cloudPreview.ts";

const LANE = "70000000-0000-4000-a000-0000000000aa";
const RUN = "70000000-0000-4000-a000-00000000000a";

test("Rust's answer is an open lane or one known word, and nothing else in it is kept", () => {
  assert.deepEqual(parseCloudPreview({ state: "open", lane: LANE, endsAt: 5, origin: "https://x.example", ticket: "vxg1.x" }), { state: "open", lane: LANE, endsAt: 5 });
  assert.deepEqual(parseCloudPreview({ state: "asleep", canWake: true }), { state: "asleep" });
  for (const bad of [null, "open", { state: "open", lane: "x", endsAt: 5 }, { state: "open", lane: LANE }, { state: "awake" }, { state: "constructor" }, {}]) {
    assert.equal(parseCloudPreview(bad), null);
  }
});

test("a run's preview opens once at a time, says why it didn't, and keeps the one that was open", async () => {
  const answers: unknown[] = [{ state: "starting" }, { state: "open", lane: LANE, endsAt: 9 }, { state: "ended" }];
  let asked = 0, told = 0;
  const previews = createCloudPreviews({
    open: async () => { asked += 1; const next = answers.shift(); if (!next) throw { reason: "offline" }; return next; },
    failed: (error) => `failed: ${(error as { reason: string }).reason}`,
  });
  previews.subscribe(() => { told += 1; });
  assert.equal(previews.get(RUN), NO_PREVIEW);
  await Promise.all([previews.open(RUN), previews.open(RUN)]);
  assert.equal(asked, 1);
  assert.deepEqual(previews.get(RUN), { busy: false, open: null, words: "The app is still starting. Try again in a few seconds." });
  await previews.open(RUN);
  assert.deepEqual(previews.get(RUN), { busy: false, open: { lane: LANE, endsAt: 9 }, words: null });
  await previews.open(RUN);
  assert.deepEqual(previews.get(RUN), { busy: false, open: { lane: LANE, endsAt: 9 }, words: "The preview ended with its run." });
  await previews.open(RUN);
  assert.equal(previews.get(RUN).words, "failed: offline");
  assert.equal(told, 8);
});
