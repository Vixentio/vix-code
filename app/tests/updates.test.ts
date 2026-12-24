import assert from "node:assert/strict";
import { test } from "node:test";

import { updateStatus, updateWords, type UpdateStatus } from "../src/model/updates.ts";

const status = (more: Partial<UpdateStatus>): UpdateStatus =>
  ({ installed: "0.1.0", phase: "upToDate", available: null, restartWhenIdle: false, ...more });

test("each phase has its sentence and only the controls that apply", () => {
  assert.deepEqual(updateWords(status({ phase: "notConfigured" })),
    { line: "Updates aren’t set up in this build.", canCheck: false, canRestart: false });
  assert.deepEqual(updateWords(status({ phase: "upToDate" })), { line: "Up to date", canCheck: true, canRestart: false });
  assert.deepEqual(updateWords(status({ phase: "checking" })), { line: "Checking", canCheck: false, canRestart: false });
  assert.deepEqual(updateWords(status({ phase: "failed" })),
    { line: "Couldn’t check. Vix Code will try again.", canCheck: true, canRestart: false });
  assert.equal(updateWords(status({ phase: "notChecked" })).canCheck, true);
  assert.deepEqual(updateWords(status({ phase: "ready", available: "0.2.0" })),
    { line: "Version 0.2.0 is ready. Restart to update.", canCheck: false, canRestart: true });
});

test("a chosen restart that waits says so and offers nothing more", () => {
  const words = updateWords(status({ phase: "ready", available: "0.2.0", restartWhenIdle: true }));
  assert.equal(words.line, "Version 0.2.0 is ready. Vix Code restarts to update when nothing is running here and every edited file is saved.");
  assert.equal(words.canRestart, false);
  assert.equal(words.canCheck, false);
});

test("the copy has no em dashes or exclamation marks", () => {
  for (const phase of ["notConfigured", "notChecked", "checking", "upToDate", "ready", "failed"] as const) {
    for (const restartWhenIdle of [false, true]) {
      const { line } = updateWords(status({ phase, available: "1.0.0", restartWhenIdle }));
      assert.ok(!/[—!]/.test(line), line);
    }
  }
});

test("only the core's own shape is read", () => {
  assert.deepEqual(updateStatus({ installed: "0.1.0", phase: "ready", available: "0.2.0", restartWhenIdle: true }),
    status({ phase: "ready", available: "0.2.0", restartWhenIdle: true }));
  assert.equal(updateStatus({ ok: true }), null);
  assert.equal(updateStatus({ installed: "0.1.0", phase: "somethingNew" }), null);
  assert.equal(updateStatus(null), null);
  assert.deepEqual(updateStatus({ installed: "0.1.0", phase: "upToDate", available: 3 }), status({}));
});
