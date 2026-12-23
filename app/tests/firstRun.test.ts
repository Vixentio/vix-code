import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAgents } from "../src/model/agents.ts";
import {
  agentRows, fillExample, isFirstRequest, modelHint, noAgentReady, PICKER_HINTS_KEY, pickerHints, REQUEST_EXAMPLES,
  rememberPickerHints, signInFailure, signedOutNote, whatHappensNext,
} from "../src/ui/firstRun.ts";

const agent = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind, installed: true, version: "1.0.0", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: kind === "claudeCode", ...extra,
});
const missing = (kind: string) => agent(kind, { installed: false, version: null, supported: false });

test("before the engine answers, every agent is still being checked and nothing is called missing", () => {
  const rows = agentRows(null);
  assert.deepEqual(rows.map((row) => [row.name, row.word, row.tone]), [
    ["Claude Code", "Checking", "draft"], ["Codex", "Checking", "draft"], ["Gemini CLI", "Checking", "draft"], ["OpenCode", "Checking", "draft"],
  ]);
  assert.equal(noAgentReady(null), false);
});

test("found agents show the version this computer reported, and a limit in the picker's own words", () => {
  const rows = agentRows(parseAgents({ agents: [agent("claudeCode", { version: "2.1.300" }), missing("codex"), agent("gemini", { commands: false, vixentioTools: false })] }));
  assert.deepEqual(rows[0], { kind: "claudeCode", name: "Claude Code", version: "2.1.300", installHint: null, updateHint: null, tone: "review", word: "Found", note: null,
    level: null, signIn: null, website: null, command: null });
  assert.equal(rows[1]!.word, "Not installed");
  assert.equal(rows[1]!.version, null);
  assert.equal(rows[1]!.installHint, "npm install -g @openai/codex");
  assert.equal(rows[2]!.word, "Found");
  assert.match(rows[2]!.note ?? "", /reads and edits only/);
});

test("an agent too old to run asks for an update and names both versions", () => {
  const rows = agentRows(parseAgents({ agents: [agent("claudeCode", { version: "1.0.12", supported: false, minimumVersion: "2.0.0" }), missing("codex"), missing("gemini")] }));
  assert.equal(rows[0]!.word, "Needs an update");
  assert.equal(rows[0]!.installHint, null);
  assert.match(rows[0]!.note ?? "", /1\.0\.12 is older than 2\.0\.0/);
});

test("an engine that can't run an agent says so rather than calling it missing", () => {
  const rows = agentRows(parseAgents({ agents: [agent("claudeCode")] }));
  assert.equal(rows[1]!.word, "Not available");
  assert.match(rows[1]!.note ?? "", /can't run Codex/);
});

test("no agent ready only when the engine named its agents and none can run", () => {
  assert.equal(noAgentReady(parseAgents({ agents: [missing("claudeCode"), missing("codex"), missing("gemini")] })), true);
  assert.equal(noAgentReady(parseAgents({ agents: [agent("claudeCode", { supported: false }), missing("codex"), missing("gemini")] })), true);
  assert.equal(noAgentReady(parseAgents({ agents: [missing("claudeCode"), missing("codex"), agent("gemini", { commands: false })] })), false);
  assert.equal(noAgentReady([]), false);
});

test("the first request is the one asked before any other in this window", () => {
  assert.equal(isFirstRequest([]), true);
  assert.equal(isFirstRequest(["r1"]), false);
});

test("example requests are short and plain, and filling one leaves the caret where the person types next", () => {
  assert.ok(REQUEST_EXAMPLES.length >= 3 && REQUEST_EXAMPLES.length <= 4);
  for (const example of REQUEST_EXAMPLES) {
    assert.ok(example.label.length <= 40, example.label);
    assert.doesNotMatch(example.label + example.text, /[!—]/);
    const filled = fillExample(example, "");
    assert.equal(filled.text, example.text);
    assert.ok(filled.caret >= 0 && filled.caret <= filled.text.length);
  }
  const blank = REQUEST_EXAMPLES.find((example) => example.label === "Explain how … works")!;
  const filled = fillExample(blank, "");
  assert.equal(filled.text, "Explain how  works");
  assert.equal(filled.text.slice(0, filled.caret), "Explain how ");
  const tests = fillExample(REQUEST_EXAMPLES.find((example) => example.label === "Add tests for…")!, "");
  assert.deepEqual(tests, { text: "Add tests for ", caret: "Add tests for ".length });
});

test("an example never replaces words the person already typed", () => {
  const example = REQUEST_EXAMPLES[0]!;
  assert.deepEqual(fillExample(example, "Make the header sticky"), { text: "Make the header sticky", caret: "Make the header sticky".length });
  // Spaces alone are nothing typed.
  assert.equal(fillExample(example, "  ").text, example.text);
});

test("the pickers' lines show until the first request is sent, remembered in the app's preferences", () => {
  const stored = new Map<string, string>();
  const preferences = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
  assert.equal(pickerHints(preferences), true);
  rememberPickerHints(preferences);
  assert.equal(stored.get(PICKER_HINTS_KEY), "seen");
  assert.equal(pickerHints(preferences), false);
  // No preferences (a test host, a locked-down webview): the lines show, and remembering is a no-op.
  assert.equal(pickerHints(undefined), true);
  assert.doesNotThrow(() => rememberPickerHints(undefined));
  const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(pickerHints(throwing), true);
  assert.doesNotThrow(() => rememberPickerHints(throwing));
});

test("the model line says who picks: Vixentio routes Claude Code's, other agents use their own default", () => {
  assert.match(modelHint("claudeCode"), /Auto picks a Claude model for each step/);
  assert.match(modelHint("codex"), /Codex's own default/);
  assert.match(modelHint("gemini"), /Gemini CLI's own default/);
});

test("what happens on Send follows who can split it: an agent for each part, after approval in Always Ask, else one agent", () => {
  assert.match(whatHappensNext({ planned: true, project: "acme-web" }), /an agent for each/);
  assert.doesNotMatch(whatHappensNext({ planned: true, project: "acme-web" }), /approve/);
  assert.match(whatHappensNext({ planned: true, project: "acme-web", mode: "alwaysAsk" }), /approve the split/);
  assert.match(whatHappensNext({ planned: false, project: "acme-web" }), /^One agent starts at once in its own copy of acme-web/);
  for (const planned of [true, false]) {
    const line = whatHappensNext({ planned, project: "acme-web" });
    assert.match(line, /stop/);
    assert.doesNotMatch(line, /Orchestrator|!|—/);
  }
});

test("signed out, the features an account adds are named once, plainly", () => {
  assert.equal(signedOutNote, "Team work, team bots and cloud runs come with a Vixentio account.");
});

test("a refused sign-in reads in Rust's own sentence, or in plain words for what it couldn't say", () => {
  assert.equal(signInFailure({ reason: "invalidCredentials", message: "That email and password don't match an account." }),
    "That email and password don't match an account.");
  assert.equal(signInFailure({ reason: "invalidCredentials", message: "" }), "That email and password don't match an account.");
  assert.equal(signInFailure({ reason: "offline" }), "Vix Code can't reach Vixentio. Check the connection and try again.");
  assert.equal(signInFailure({ reason: "rateLimited" }), "Too many tries. Wait a minute, then try again.");
  assert.equal(signInFailure({ reason: "server" }), "Vixentio didn't accept the sign-in just now. Try again in a moment.");
  assert.equal(signInFailure(new Error("boom")), "Vixentio didn't accept the sign-in just now. Try again in a moment.");
  assert.equal(signInFailure(null), "Vixentio didn't accept the sign-in just now. Try again in a moment.");
});
