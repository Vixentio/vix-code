import assert from "node:assert/strict";
import { test } from "node:test";
import { environmentEvent, environmentLine, serverControls, type Environment } from "../src/model/environment.ts";

const lane: Environment = {
  copy: "/lanes/shop", state: "stopped", configured: true, port: 41000, preview: "http://shop.localhost:7777",
};

test("only a running dev server with an available listener can open a preview", () => {
  for (const [state, action, open, word] of [
    ["starting", "Stop", false, "Starting"], ["running", "Stop", true, "Running"],
    ["failed", "Start", false, "Failed"], ["stopped", "Start", false, "Stopped"],
  ] as const) {
    const controls = serverControls({ ...lane, state });
    assert.equal(controls.action, action);
    assert.equal(controls.status.word, word);
    assert.equal(controls.open, open);
    assert.equal(controls.fallback, false);
  }
  assert.equal(serverControls({ ...lane, configured: false }).action, null);
  assert.equal(serverControls({ ...lane, hibernating: true }).status.word, "Idle");
  assert.equal(serverControls({ ...lane, state: "running", preview: undefined }).open, false);
  assert.equal(serverControls({ ...lane, preview: "http://shop.localhost:7778" }).fallback, true);
});

test("events retain the copy and preferences, discard stale failure output and reject invalid states", () => {
  const failed = environmentEvent({ ...lane, stopOnIdle: true }, { state: "failed", port: 41000, lines: ["error", 3] }, true)!;
  assert.deepEqual(failed.lines, ["error"]);
  assert.equal(failed.copy, lane.copy);
  assert.equal(failed.stopOnIdle, true);
  assert.equal(environmentEvent(failed, { state: "starting", port: 41000 }, true)?.lines, undefined);
  assert.equal(environmentEvent(lane, { state: "unknown", port: 41000 }, true), undefined);
  assert.equal(environmentEvent(lane, { state: "running", port: -1 }, true), undefined);
});

test("the environment is one line, and opens itself only for what needs the person", () => {
  const running: Environment = { ...lane, state: "running", preview: "http://localhost:7777", configured: true, error: undefined, lines: undefined };
  assert.deepEqual(environmentLine({ env: running }), { name: "Dev server", server: true, detail: null, needs: false });
  assert.equal(environmentLine({ env: { ...running, state: "stopped" } })?.needs, false);
  // A crashed server, a refused start and a broken project file are the person's; nothing else opens the card.
  assert.equal(environmentLine({ env: { ...running, state: "failed" } })?.needs, true);
  assert.equal(environmentLine({ env: { ...running, error: "The port is taken." } })?.needs, true);
  assert.equal(environmentLine({ env: running, runs: { trusted: false, error: "runs.json can’t be read." } })?.needs, true);
  assert.equal(environmentLine({ env: running, previewError: "The window didn’t open." })?.needs, true);
  // Without a dev server the line names what there is, and with nothing to say there is no line.
  const file = { sha256: "a".repeat(64), actions: [{ name: "Test", command: "npm test", mode: "concurrent" as const }] };
  assert.deepEqual(environmentLine({ env: { ...running, configured: false }, runs: { trusted: true, setup: "npm ci", file }, dependencies: "Shared" }),
    { name: "Workspace", server: false, detail: "Setup, 1 run action, dependencies shared", needs: false });
  assert.equal(environmentLine({ env: { ...running, configured: false } }), null);
  assert.equal(environmentLine({}), null);
  // A file waiting to be trusted keeps its line even before the server is configured.
  assert.deepEqual(environmentLine({ env: { ...running, state: "stopped", configured: false }, pending: true }),
    { name: "Environment", server: true, detail: "Review the project file in the thread to start.", needs: false });
});
