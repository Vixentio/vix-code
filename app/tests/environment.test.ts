import assert from "node:assert/strict";
import { test } from "node:test";
import { environmentEvent, environmentLine, serverControls, whyItFailed, type Environment } from "../src/model/environment.ts";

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
  const why = (kind: unknown, state = "failed") => environmentEvent({ ...failed, kind: "portTaken" }, { state, port: 41000, kind }, true)?.kind;
  assert.deepEqual([why("noAnswer"), why("great"), why(undefined), why("noAnswer", "running")], ["noAnswer", undefined, undefined, undefined]);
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

test("a server that didn't start says why in one line, when its last lines do", () => {
  assert.equal(whyItFailed(["Error: ENOENT: no such file or directory, open 'settings.json'", "    at async readFile (node:internal/fs/promises:2149:14)", "  errno: -2,", "  code: 'ENOENT',", "}"]),
    "ENOENT: no such file or directory, open 'settings.json'");
  assert.equal(whyItFailed(["  File \"app.py\", line 1", "ModuleNotFoundError: No module named 'flask'"]), "ModuleNotFoundError: No module named 'flask'");
  assert.equal(whyItFailed(["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'", "error: script \"dev\" exited with code 1"]), "script \"dev\" exited with code 1");
  assert.equal(whyItFailed(["ready in 200 ms", "The dev server didn't answer on port 41020."]), "The dev server didn't answer on port 41020.");
  assert.equal(whyItFailed(["fatal: not a git repository", "The dev server didn't answer on port 41020."]), "The dev server didn't answer on port 41020. Its last error: fatal: not a git repository", "what is known comes first");
  assert.equal(whyItFailed(["Error: Cannot find module 'express'", "Failed running 'server.js'. Waiting for file changes before restarting...", "The dev server didn't answer on port 41020."]),
    "The dev server didn't answer on port 41020. Its last error: Cannot find module 'express'");
  for (const [said, why] of [
    ["sh: vite: command not found", "sh: vite: command not found"], ["npm error Missing script: \"dev\"", "Missing script: \"dev\""],
    ["[vite] Internal server error: Failed to parse source", "[vite] Internal server error: Failed to parse source"],
  ]) assert.equal(whyItFailed(["> dev", said!, "npm error A complete log of this run can be found in: /x.log"]), why);
  for (const nothing of [undefined, [], ["ready in 200 ms", "0 errors", "    at error: (x)"]]) assert.equal(whyItFailed(nothing), null);
});
