import assert from "node:assert/strict";
import { test } from "node:test";

import { edits, fileKey, forgetFiles, openFiles } from "../src/fileStore.ts";
import { updateStatus, updateWords, type UpdateStatus } from "../src/model/updates.ts";

const status = (more: Partial<UpdateStatus>): UpdateStatus =>
  ({ installed: "0.1.0", phase: "upToDate", available: null, restartWhenIdle: false, waitingFor: null, ...more });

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

test("a chosen restart says what it waits for, and offers nothing more", () => {
  const waits = [null, "hosting", "agents", "files", "quitQuestion"] as const;
  const words = waits.map((waitingFor) => updateWords(status({ phase: "ready", available: "0.2.0", restartWhenIdle: true, waitingFor })));
  assert.equal(words[0]!.line, "Version 0.2.0 is ready. Vix Code is restarting.");
  assert.equal(words[3]!.line, "Version 0.2.0 is ready. Vix Code restarts when the file you edited is saved, or closed without saving.");
  assert.equal(new Set(words.map(({ short }) => short)).size, waits.length);
  for (const { line, short, canRestart, canCheck } of words) {
    assert.ok(short && !/[—!]/.test(line + short), line);
    assert.deepEqual([canRestart, canCheck], [false, false]);
  }
});

test("a removed request's unsaved edits hold no restart back", () => {
  let told = 0;
  edits.changed = () => { told++; };
  const edit = { original: { kind: "text" } as never, draft: "x" };
  edits.set(fileKey("lane-1", { project: false, path: "a.ts" }), edit);
  edits.set(fileKey("lane-2", { project: true, path: "a.ts" }), edit);
  openFiles.set("lane-1", { files: [], shown: null });
  forgetFiles(["lane-1"]);
  assert.deepEqual([[...edits.keys()], openFiles.has("lane-1"), told], [["lane-2:project:a.ts"], false, 3]);
  forgetFiles(["lane-2"]);
  assert.equal(edits.size, 0);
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
  assert.deepEqual(updateStatus({ installed: "0.1.0", phase: "ready", available: "0.2.0", restartWhenIdle: true, waitingFor: "agents" }),
    status({ phase: "ready", available: "0.2.0", restartWhenIdle: true, waitingFor: "agents" }));
  assert.equal(updateStatus({ ok: true }), null);
  assert.equal(updateStatus({ installed: "0.1.0", phase: "somethingNew" }), null);
  assert.equal(updateStatus(null), null);
  assert.deepEqual(updateStatus({ installed: "0.1.0", phase: "upToDate", available: 3, waitingFor: "toString" }), status({}));
});
