import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { AGENT_REGISTRY, registryEntry } from "../src/model/agentRegistry.ts";
import {
  LEVELS, SANDBOX_FACTS, SANDBOX_LINE, agentGroups, agentLevel, agentLimitLine, agentLists, agentProblem, agentState, agentStatus, listedAgents, modeProblem, parseAgents, usableChoice,
} from "../src/model/agents.ts";
import { agentRowGroups, agentRows, noAgentReady, runnableNames } from "../src/ui/firstRun.ts";

const runs = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind, installed: true, version: "1.0.0", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: kind === "claudeCode",
  status: "runs", ...extra,
});
const listed = (kind: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({
  kind, name, installed: status === "found", version: null, supported: false, minimumVersion: null, commands: false, vixentioTools: false,
  claudeModels: false, adapter: null, capabilities: { edit: false, shell: false, publish: false, vixentioTools: false }, models: [],
  note: `${name}: what Vix Code needs.`, status, install: null, ...extra,
});

// As the registry engine before OpenCode ran here answered: the three it ran first, then found (OpenCode among them),
// not installed and not offered. An engine that lists OpenCode as found doesn't run it, whatever the table says.
const answer = {
  agents: [
    runs("claudeCode"), runs("codex", { installed: false, version: null, supported: false }), runs("gemini"),
    listed("opencode", "OpenCode", "found", { version: "1.20.0" }),
    listed("aider", "Aider", "found", { version: "0.86.1" }),
    listed("hermes", "Hermes", "notInstalled"),
    listed("qwenCode", "Qwen Code", "notInstalled", { install: "npm install -g @qwen-code/qwen-code" }),
    listed("cursor", "Cursor CLI", "notOffered", { installed: true }),
    listed("deepseek", "DeepSeek", "notOffered"),
  ],
};

test("the engine's status and install line are read; an unknown word or an install line for an installed agent is not", () => {
  const agents = parseAgents(answer);
  assert.deepEqual(agents.map((agent) => [agent.kind, agent.status]), [
    ["claudeCode", "runs"], ["codex", "runs"], ["gemini", "runs"], ["opencode", "found"], ["hermes", "notInstalled"],
    ["qwenCode", "notInstalled"], ["cursor", "notOffered"], ["aider", "found"], ["deepseek", "notOffered"],
  ]);
  assert.equal(agents.find((agent) => agent.kind === "qwenCode")?.install, "npm install -g @qwen-code/qwen-code");
  const odd = parseAgents({ agents: [listed("opencode", "OpenCode", "found", { install: "npm i x" }), runs("codex", { status: "maybe" })] });
  assert.equal(odd.find((agent) => agent.kind === "opencode")?.install, null);
  assert.equal(odd.find((agent) => agent.kind === "codex")?.status, null);
  // An engine before the word lists only agents it runs.
  assert.equal(agentStatus("codex", odd), "runs");
});

test("agents fall into their groups in order: runs here, found, not installed, not offered", () => {
  const agents = parseAgents(answer);
  const groups = agentGroups(agents);
  assert.deepEqual(groups.map((group) => group.status), ["runs", "found", "notInstalled", "notOffered"]);
  assert.deepEqual(groups.map((group) => group.title.replace(/this \w+$/, "this computer")),
    ["Runs here", "Found on this computer", "Not installed", "Not offered"]);
  assert.deepEqual(groups.map((group) => group.kinds), [
    ["claudeCode", "codex", "gemini"], ["opencode", "aider"], ["hermes", "qwenCode"], ["cursor", "deepseek"],
  ]);
  // Empty groups are left out, except the agents Vix Code runs; an older engine's answer is one group.
  assert.deepEqual(agentGroups(parseAgents({ agents: [runs("claudeCode")] })).map((group) => group.status), ["runs"]);
  assert.deepEqual(agentGroups(null).map((group) => group.kinds), [["claudeCode", "codex", "gemini", "opencode"]]);
});

test("an agent the engine lists but doesn't run is never chosen, whatever else its entry says, and says why in the engine's words", () => {
  const agents = parseAgents({ agents: [...answer.agents, listed("goose", "Goose", "found", { supported: true, capabilities: { edit: true, shell: true, publish: true, vixentioTools: true } })] });
  for (const kind of ["opencode", "aider", "hermes", "qwenCode", "cursor", "deepseek", "goose"]) {
    const state = agentState(kind, agents);
    assert.equal(state.usable, false, kind);
    assert.equal(state.tone, "unavailable", kind);
  }
  assert.equal(agentState("opencode", agents).note, "OpenCode: what Vix Code needs.");
  assert.equal(agentState("qwenCode", agents).installHint, "npm install -g @qwen-code/qwen-code");
  assert.equal(agentState("cursor", agents).installHint, null);
  assert.equal(agentState("cursor", agents).updateHint, null);
  // The choice stays on an agent that runs; with none ready, nothing can start, however many others are found.
  assert.equal(usableChoice("opencode", agents), "claudeCode");
  const none = parseAgents({ agents: [runs("claudeCode", { installed: false, supported: false }), ...answer.agents.slice(3)] });
  assert.equal(noAgentReady(none), true);
  assert.equal(listedAgents(none).filter((kind) => agentState(kind, none).usable).length, 0);
});

test("rows under their headings: a dot and word for the agents Vix Code runs, the engine's line for the others", () => {
  const agents = parseAgents(answer);
  const groups = agentRowGroups(agents);
  assert.deepEqual(groups[0]?.rows.map((row) => row.word), ["Found", "Not installed", "Found"]);
  const others = groups.slice(1).flatMap((group) => group.rows);
  assert.deepEqual(others.map((row) => [row.kind, row.word, row.version]), [
    ["opencode", "Not run here yet", "1.20.0"], ["aider", "Not run here yet", "0.86.1"],
    ["hermes", "Not installed", null], ["qwenCode", "Not installed", null],
    ["cursor", "Not offered", null], ["deepseek", "Not offered", null],
  ]);
  assert.ok(others.every((row) => row.tone === "draft" && row.note?.endsWith("what Vix Code needs.")));
  assert.equal(others.find((row) => row.kind === "qwenCode")?.installHint, "npm install -g @qwen-code/qwen-code");
  assert.equal(agentRows(agents).length, 9);
  assert.equal(runnableNames(agents), "Claude Code, Codex or Gemini CLI");
  assert.equal(runnableNames(parseAgents({ agents: [runs("claudeCode")] })), "Claude Code, Codex, Gemini CLI or OpenCode");
});

test("the table names every agent the engine lists, never offered, with nothing assumed and no install line of its own", () => {
  for (const kind of ["hermes", "qwenCode", "aider", "goose", "amp", "copilot", "kiro", "crush", "cursor", "deepseek"]) {
    const entry = registryEntry(kind);
    assert.ok(entry, kind);
    assert.equal(entry.offered, false, kind);
    assert.equal(entry.capabilities, null, kind);
    assert.equal(entry.install, null, kind);
  }
  // OpenCode runs here (engine 2026-12-20): offered, with what it can do before the engine says, and its install line.
  assert.equal(registryEntry("opencode")?.offered, true);
  assert.deepEqual(registryEntry("opencode")?.capabilities, { edit: true, shell: true, publish: false, vixentioTools: false });
  assert.equal(registryEntry("opencode")?.install, "npm install -g opencode-ai");
  // The four Vix Code suggests come first, the agents that only open in a terminal or not at all last, each once.
  const ids = AGENT_REGISTRY.map((entry) => entry.id);
  assert.deepEqual(ids.slice(0, 4), ["claudeCode", "codex", "gemini", "opencode"]);
  assert.deepEqual(ids.slice(-4), ["aider", "crush", "openClaw", "deepseek"]);
  assert.equal(new Set(ids).size, ids.length);
  // Marks only where lobe-icons has one at the pinned commit; Hermes, Aider and Crush get the neutral mark.
  assert.deepEqual(["hermes", "aider", "crush"].map((kind) => registryEntry(kind)?.mark), [null, null, null]);
  assert.equal(registryEntry("qwenCode")?.brandColor, "qwen");
});

// The engine since `agentLevelsV1`: every agent of its table runs, each with its level.
const sandboxed = (kind: string, name: string, extra: Record<string, unknown> = {}) => runs(kind, { name, level: "sandboxed", ...extra });
const leveled = parseAgents({ agents: [
  runs("claudeCode", { level: "asksFirst" }), runs("opencode", { level: "asksFirst" }),
  sandboxed("qwenCode", "Qwen Code", { signIn: "qwen", usualSignIn: true }),
  sandboxed("cursor", "Cursor", { signIn: "cursor-agent login", usualSignIn: false, website: "https://cursor.com/cli" }),
  sandboxed("devin", "Devin", { installed: false, supported: false, version: null, website: "https://devin.ai" }),
  sandboxed("kimiCode", "Kimi Code", { installed: false, supported: false, version: null, install: "npm install -g @moonshot-ai/kimi-code" }),
  sandboxed("custom0123456789ab", "Mine", { command: "my-agent acp" }),
  sandboxed("junie", "Junie", { installed: false, supported: false, website: "javascript:alert(1)" }),
] });

test("the picker lists what's installed, keeps the rest behind Show all, and finds any by name", () => {
  const { installed, rest } = agentLists(leveled);
  assert.deepEqual(installed, ["claudeCode", "opencode", "qwenCode", "cursor", "custom0123456789ab"]);
  assert.deepEqual([...rest].sort(), ["codex", "devin", "gemini", "junie", "kimiCode"]);
  assert.deepEqual(agentLists(leveled, " KIMI "), { installed: [], rest: ["kimiCode"] });
  assert.deepEqual(agentLists(leveled, "mine").installed, ["custom0123456789ab"]);
  // Before the engine answers there is nothing to hide: the four Vix Code suggests, checking.
  assert.deepEqual(agentLists(null), { installed: ["claudeCode", "codex", "gemini", "opencode"], rest: [] });
});

test("each agent's level is the engine's, in one word with what it means, the internet included", () => {
  assert.equal(agentLevel("opencode", leveled), "asksFirst");
  assert.equal(agentLevel("devin", leveled), "sandboxed");
  assert.equal(agentLevel("devin", parseAgents(answer)), null, "an engine without levels claims none");
  assert.equal(parseAgents({ agents: [sandboxed("devin", "Devin", { level: "trusted" })] })[0]!.level, null);
  assert.deepEqual([LEVELS.asksFirst.word, LEVELS.sandboxed.word], ["Asks first", "Sandboxed"]);
  assert.match(LEVELS.sandboxed.detail, /internet/);
});

test("a sandboxed agent can't be chosen in Always Ask, and says why; in the other modes it runs and says how", () => {
  for (const mode of ["auto", "bypassPermissions"] as const) {
    assert.equal(agentState("qwenCode", leveled, mode).usable, true);
    assert.equal(modeProblem("qwenCode", mode, leveled), null);
    assert.match(agentLimitLine("qwenCode", leveled, mode) ?? "", /without asking, in a sandbox.*internet/);
  }
  const always = agentState("qwenCode", leveled, "alwaysAsk");
  assert.equal(always.usable, false);
  assert.equal(always.note, modeProblem("qwenCode", "alwaysAsk", leveled));
  assert.match(always.note ?? "", /Always Ask/);
  assert.equal(agentState("opencode", leveled, "alwaysAsk").usable, true);
  assert.ok(agentProblem("agentNeverAsks", "Qwen Code"));
});

test("a row says how to sign in: the usual command where it counts here, otherwise a sign-in of Vix Code's own", () => {
  const rows = agentRows(leveled);
  const row = (kind: string) => rows.find((item) => item.kind === kind)!;
  assert.equal(row("qwenCode").signIn?.command, "qwen");
  assert.equal(row("cursor").signIn?.command, null);
  assert.match(row("cursor").signIn?.words ?? "", /AI accounts/);
  assert.equal(row("custom0123456789ab").command, "my-agent acp");
  assert.equal(row("devin").website, "https://devin.ai");
  assert.equal(row("junie").website, null, "only a web address is shown");
  assert.equal(row("kimiCode").installHint, "npm install -g @moonshot-ai/kimi-code");
  assert.equal(row("kimiCode").website, null);
  assert.equal(row("claudeCode").signIn, null);
  // The one-line answer to "which agents can I use?" stays the four suggested ones.
  assert.equal(runnableNames(leveled), "Claude Code, Codex, Gemini CLI or OpenCode");
});

test("everything the sandbox doesn't hold is said on Settings › Agents, and the line about the internet without opening anything", () => {
  const said = SANDBOX_FACTS.map((fact) => `${fact.name}: ${fact.detail}`).join("\n");
  for (const warning of [
    /can’t read your other files/, /local network: Both are open, so it can send whatever it reads/, /password in a file with an ordinary name can be read/,
    /keys passed to them as variables/, /run outside the sandbox when you run the project yourself/, /looser sandbox before the agent starts/,
    /checks and dev server of agents that ask first/, /In Never ask it doesn’t/,
  ]) assert.match(said, warning);
  assert.equal(new Set(SANDBOX_FACTS.map((fact) => fact.id)).size, SANDBOX_FACTS.length);
  assert.match(SANDBOX_LINE, /internet.*send what they read/);
  // On the row itself, which shows it folded or not.
  assert.match(readFileSync(new URL("../src/ui/AgentRules.tsx", import.meta.url), "utf8"), /<SettingFold\b[^>]*detail=\{SANDBOX_LINE\}/);
});
