import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agentKindOf, agentProblem, agentState, listedAgents, modelRows, modelsForAgent, modelsKey, modelSupport, parseAgents, parseOffered, rememberModels, startModel,
  usableChoice, type OfferedModels,
} from "../src/model/agents.ts";
import { CLOUD_MODELS } from "../src/model/cloud.ts";
import { approvePlan, chooseLaneAgent, laneAgent, laneAgentChoice, lanesFromPlan, newRequest, startLane, withPlanProposal } from "../src/model/request.ts";
import { parseListed, reconcileLane } from "../src/model/restore.ts";
import { apply, newThread } from "../src/model/thread.ts";

const listed = {
  agents: [
    { kind: "gemini", name: "Gemini CLI", installed: true, version: "0.65.0", supported: true, minimumVersion: null, commands: false, vixentioTools: false, claudeModels: false },
    { kind: "claudeCode", name: "Claude Code", installed: true, version: "2.1.300", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: true },
    { kind: "codex", name: "Codex", installed: false, version: null, supported: false, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: false },
    { kind: "codex", installed: true, supported: true },
    { kind: "cursor", installed: true, supported: true },
    "nonsense",
  ],
};

test("agents come back in the table's order, each once, unreadable entries dropped", () => {
  const agents = parseAgents(listed);
  // Cursor is in the table but not offered: it is listed because this engine reported it.
  assert.deepEqual(agents.map((agent) => agent.kind), ["claudeCode", "codex", "gemini", "cursor"]);
  assert.equal(agents[1]?.installed, false);
  assert.equal(agents[2]?.capabilities.shell, false);
  assert.equal(agents[2]?.capabilities.publish, false);
  assert.deepEqual(parseAgents(null), []);
  assert.deepEqual(parseAgents({ agents: "x" }), []);
  // A version that isn't a plain version, and a version for an agent that isn't there, are not shown.
  const odd = parseAgents({ agents: [{ kind: "codex", installed: false, version: "1.0", supported: true }, { kind: "gemini", installed: true, version: "<b>1</b>", supported: true }] });
  assert.equal(odd[0]?.version, null);
  assert.equal(odd[0]?.supported, false);
  assert.equal(odd[1]?.version, null);
});

test("kinds read engine words and backend ids alike", () => {
  assert.equal(agentKindOf("claudeCode"), "claudeCode");
  assert.equal(agentKindOf("claude-code"), "claudeCode");
  assert.equal(agentKindOf("gemini"), "gemini");
  assert.equal(agentKindOf("gemini-cli"), "gemini");
  // Any well-formed id is an agent the engine may report; anything else is not an agent id.
  assert.equal(agentKindOf("opencode"), "opencode");
  for (const bad of ["claude code", "codex; rm -rf /", "GEMINI", "x", "", 3, null]) assert.equal(agentKindOf(bad), null);
  assert.deepEqual(listedAgents(null), ["claudeCode", "codex", "gemini", "opencode"]);
});

test("each agent's state is honest: missing, too old, limited or ready", () => {
  const agents = parseAgents(listed);
  assert.deepEqual(agentState("claudeCode", agents), { kind: "claudeCode", name: "Claude Code", installHint: null, updateHint: null, usable: true, note: null, tone: "ready" });
  const codex = agentState("codex", agents);
  assert.equal(codex.usable, false);
  assert.equal(codex.note, "Codex isn't installed on this Mac.");
  assert.equal(codex.installHint, "npm install -g @openai/codex");
  const gemini = agentState("gemini", agents);
  assert.equal(gemini.usable, true);
  assert.equal(gemini.tone, "limited");
  assert.equal(gemini.note, "Gemini CLI reads and edits only: no commands, no Publish through the agent.");
  const old = parseAgents({ agents: [{ kind: "gemini", installed: true, version: "0.60.0", supported: false, minimumVersion: "0.65.0", commands: false, vixentioTools: false }] });
  assert.equal(agentState("gemini", old).note, "Gemini CLI 0.60.0 is older than 0.65.0. Update it to use it here.");
  assert.equal(agentState("gemini", old).updateHint, "npm install -g @google/gemini-cli@latest");
  assert.equal(agentState("gemini", old).usable, false);
  assert.equal(agentState("codex", old).note, "This engine can't run Codex.");
  // Before the engine answers, only Claude Code (the default) can be chosen.
  assert.equal(agentState("claudeCode", null).usable, true);
  assert.equal(agentState("codex", null).tone, "checking");
  assert.equal(agentState("codex", null).usable, false);
});

test("a choice that becomes unusable falls back in Vixentio's order", () => {
  const agents = parseAgents(listed);
  assert.equal(usableChoice("codex", agents), "claudeCode");
  assert.equal(usableChoice("gemini", agents), "gemini");
  const noClaude = agents.map((agent) => (agent.kind === "claudeCode" ? { ...agent, installed: false, supported: false } : agent));
  assert.equal(usableChoice("claudeCode", noClaude), "gemini");
});

test("the model menu follows the agent and never sends a Claude model to another agent", () => {
  const claude = modelsForAgent("claudeCode");
  assert.deepEqual(claude[0], { id: "", label: "Auto" });
  assert.ok(claude.some((option) => option.id === "claude-sonnet-5-5"));
  assert.deepEqual(modelsForAgent("codex"), [{ id: "", label: "Codex's default" }]);
  assert.equal(startModel("claudeCode", "claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(startModel("claudeCode", ""), null);
  assert.equal(startModel("codex", "claude-opus-5-5"), null);
  rememberModels({ gemini: { state: "notReported", models: [] } });
  assert.equal(startModel("gemini", "made-up"), null);
  rememberModels({});
});

const claudeList = parseOffered({ agent: "claudeCode", profile: "default", state: "reported", models: [
  { id: "claude-opus-5-6", name: "Opus 5.6", detail: "For complex work", efforts: ["low", "high", "xhigh"] },
  { id: "claude-opus-4-6", name: "Opus 4.6", older: true, efforts: ["low", "high"] },
  { id: "claude-opus-5-6[1m]", name: "Opus 5.6 (1M context)" },
  { id: "claude-nova-6", name: "Nova 6", efforts: [] },
  { id: "claude-nova-6", name: "Again" }, { id: "bad id", name: "Bad" }, { name: "No id" }, null,
] })!;

test("a model menu shows what the agent's own CLI offers, Auto first and the older ones last", () => {
  rememberModels({ claudeCode: claudeList });
  const menu = modelsForAgent("claudeCode");
  assert.deepEqual(menu.map((option) => option.id), ["", "claude-opus-5-6", "claude-opus-5-6[1m]", "claude-nova-6", "claude-opus-4-6"]);
  assert.equal(menu[0]?.label, "Auto");
  assert.equal(menu[1]?.detail, "For complex work");
  assert.deepEqual(modelRows(menu, "").map((row) => row.group), [undefined, undefined, undefined, undefined, "Older"]);
  // A new model starts as exactly itself; one the CLI doesn't offer doesn't, except those Vix Code always had.
  assert.equal(startModel("claudeCode", "claude-opus-5-6[1m]"), "claude-opus-5-6[1m]");
  assert.equal(startModel("claudeCode", "claude-nova-7"), null);
  assert.equal(startModel("claudeCode", "claude-fable-5-1"), "claude-fable-5-1");
  // A choice the menu doesn't have is shown as itself, never as Auto.
  assert.deepEqual(modelRows(menu, "claude-fable-5-1").at(-1), { id: "claude-fable-5-1", label: "Fable 5.1", older: true, group: "Older" });
  // A lane's own sign-in can have another list than a new lane's.
  rememberModels({ claudeCode: claudeList, [modelsKey("claudeCode", "t1")]: { state: "notReported", models: [] } });
  assert.deepEqual(modelsForAgent("claudeCode", null, "t1").map((option) => option.id), ["", ...CLOUD_MODELS]);
  assert.equal(modelsForAgent("claudeCode", null, "t2").length, 5);
  rememberModels({ codex: parseOffered({ state: "reported", models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }] })! });
  assert.deepEqual(modelsForAgent("codex"), [{ id: "", label: "Codex's default" }, { id: "gpt-6.3-astra", label: "GPT-6.3-Astra" }]);
  rememberModels({});
});

test("models of several providers stand under their provider, each by the part that differs", () => {
  const ids = ["opencode/zen-free", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6", "openai/gpt-6.3-astra", "acme-lab/large/v2"];
  const list = { state: "reported" as const, models: ids.map((id) => ({ id, name: id })) };
  rememberModels({ opencode: parseOffered(list)! });
  const rows = modelRows(modelsForAgent("opencode"), "openai/gpt-7");
  assert.deepEqual(rows.map((row) => [row.group, row.label]), [
    [undefined, "OpenCode's default"], ["OpenCode", "zen-free"], ["Anthropic", "claude-opus-5-5"], ["Anthropic", "claude-opus-5-6"],
    ["OpenAI", "gpt-6.3-astra"], ["OpenAI", "gpt-7"], ["acme-lab", "large/v2"],
  ]);
  assert.equal(rows[2]?.detail, "anthropic/claude-opus-5-5", "the whole name on its row");
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  // Signed out it runs none of them: only its default is offered, whatever its registry entry lists.
  const agents = parseAgents({ agents: [{ kind: "opencode", installed: true, supported: true, models: [{ id: "anthropic/claude-opus-5-5", name: "x" }] }] });
  rememberModels({ opencode: parseOffered({ state: "signedOut", models: [] })! });
  assert.deepEqual(modelsForAgent("opencode", agents).map((option) => option.id), [""]);
  rememberModels({});
});

test("the default's row says which model it is, once the agent said", () => {
  const list = { state: "reported" as const, models: [{ id: "deepseek/deepseek-flash", name: "deepseek/deepseek-flash", isDefault: true }, { id: "opencode/zen-free", name: "opencode/zen-free" }] };
  rememberModels({ opencode: parseOffered(list)! });
  assert.deepEqual(modelsForAgent("opencode")[0], { id: "", label: "OpenCode's default · DeepSeek Flash", detail: "deepseek/deepseek-flash" });
  assert.equal(modelRows(modelsForAgent("opencode"), "")[0]?.group, undefined, "it stands over the providers");
  rememberModels({});
});

test("until the CLI has said, the menu is the fixed list with the newest models, and a remembered pick stays", () => {
  const failed: Record<string, OfferedModels> = { claudeCode: { state: "unavailable", models: [] }, codex: { state: "signedOut", models: [] } };
  for (const lists of [{}, failed]) {
    rememberModels(lists);
    const ids = modelsForAgent("claudeCode").map((option) => option.id);
    for (const id of ["claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2", ...CLOUD_MODELS]) assert.ok(ids.includes(id), id);
    assert.equal(startModel("claudeCode", "claude-nova-6"), "claude-nova-6");
    assert.equal(startModel("codex", "gpt-6.3-astra"), "gpt-6.3-astra");
    assert.equal(startModel("codex", "claude-opus-5-6"), null);
    assert.equal(startModel("claudeCode", "gpt-6.3-astra"), null);
    assert.equal(startModel("claudeCode", "no spaces; here"), null);
  }
  rememberModels({});
  // The cloud's models stay the server's to decide.
  assert.ok(!(CLOUD_MODELS as readonly string[]).includes("claude-opus-5-6"));
});

test("an answer about models is read defensively", () => {
  assert.equal(parseOffered(null), null);
  assert.equal(parseOffered({ state: "other", models: [] }), null);
  assert.deepEqual(parseOffered({ state: "reported", models: "x" }), { state: "unavailable", models: [] });
  assert.equal(parseOffered({ state: "reported", models: Array.from({ length: 500 }, (_, i) => ({ id: `m${i}`, name: "M" })) })?.models.length, 200);
  assert.equal(parseOffered({ state: "reported", models: [{ id: "m", name: "a\nb" }] })?.models[0]?.label, "a b");
});

test("only the efforts the chosen model takes are offered", () => {
  rememberModels({ claudeCode: claudeList });
  const agents = parseAgents({ agents: [{ kind: "claudeCode", installed: true, supported: true, efforts: ["low", "high", "xhigh"], thinking: true }] });
  assert.deepEqual(modelSupport("claudeCode", agents, null).efforts, ["low", "high", "xhigh"]);
  assert.deepEqual(modelSupport("claudeCode", agents, "claude-opus-4-6"), { efforts: ["low", "high"], thinking: true, fast: false });
  assert.deepEqual(modelSupport("claudeCode", agents, "claude-nova-6").efforts, []);
  assert.deepEqual(modelSupport("claudeCode", agents, "claude-opus-5-6[1m]").efforts, ["low", "high", "xhigh"], "the CLI didn't say");
  rememberModels({});
});

test("a refused start names the agent it was for", () => {
  assert.equal(agentProblem("agentNotInstalled", "codex"), "Codex isn't installed on this Mac. Install it, then try again.");
  assert.equal(agentProblem("agentNeedsUpdate", "gemini"), "Update Gemini CLI, then try again.");
  assert.equal(agentProblem("busy", "gemini"), null);
});

test("a one-agent request runs on the chosen agent and speaks as it", () => {
  const [lane] = lanesFromPlan({ status: "one_agent", readOnly: false, title: "", summary: "" }, "Fix it", ["t1"], { single: { agent: "codex", model: "claude-opus-5-5" } });
  assert.equal(lane?.agent, "codex");
  assert.equal(lane?.name, "Codex");
  assert.equal(lane?.model, undefined);
  const [plain] = lanesFromPlan({ status: "one_agent", readOnly: false, title: "", summary: "" }, "Fix it", ["t2"]);
  assert.equal(plain?.agent, undefined);
  assert.equal(plain?.name, "Claude");
  assert.equal(laneAgent(plain!), "claudeCode");
});

test("planned rows default to Claude Code and take the person's choice before Approve only", () => {
  const proposal = {
    status: "planned" as const, title: "Two", summary: "",
    agents: [
      { slug: "api", name: "API", responsibility: "implement" as const, writes: true, brief: "API", dependsOn: [], areas: [] },
      { slug: "ui", name: "UI", responsibility: "implement" as const, writes: true, brief: "UI", dependsOn: [], areas: [] },
    ],
  };
  let request = withPlanProposal(newRequest("r", "p", "acme", "Do two things", 0), proposal as never, null, 1);
  assert.equal(request.phase, "awaitingApproval");
  assert.deepEqual(laneAgentChoice(request, "ui"), { agent: "claudeCode", model: null });
  request = chooseLaneAgent(request, "ui", { agent: "gemini", model: "claude-haiku-5-5" }, 2);
  assert.deepEqual(laneAgentChoice(request, "ui"), { agent: "gemini", model: null });
  assert.equal(chooseLaneAgent(request, "nope", { agent: "codex", model: null }, 3), request);
  const approved = approvePlan(request, ["a", "b"], 4);
  assert.equal(laneAgent(approved.lanes[0]!), "claudeCode");
  assert.equal(laneAgent(approved.lanes[1]!), "gemini");
  assert.equal(chooseLaneAgent(approved, "api", { agent: "codex", model: null }, 5), approved);
  const started = startLane(approved, "ui", 6);
  assert.equal(started.lanes[1]?.thread?.agent, "gemini");
});

test("the engine's recorded agent wins on the thread and across a restart", () => {
  let thread = newThread("t", "p", "acme", "x", 0, "codex");
  assert.equal(thread.agent, "codex");
  thread = apply(thread, "thread.task", { task: "k", state: "executing", status: "running", agent: "gemini" }, 1);
  assert.equal(thread.agent, "gemini");
  thread = apply(thread, "thread.task", { task: "k", state: "executing", status: "running" }, 2);
  assert.equal(thread.agent, "gemini");
  const lane = parseListed({ thread: "t", project: { id: "p", name: "acme" }, agent: "codex", createdAt: "2026-12-18T00:00:00Z" });
  assert.equal(lane?.agent, "codex");
  assert.equal(parseListed({ thread: "u", project: { id: "p", name: "acme" } })?.agent, "claudeCode");
  const restored = reconcileLane({ id: "main", threadId: "t", name: "Gemini", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread },
    { status: "live", lane: lane! });
  assert.equal(laneAgent(restored), "codex");
});

test("the composer's line about an agent is only for what it can't do", async () => {
  const { agentLimitLine } = await import("../src/model/agents.ts");
  const agents = parseAgents(listed);
  assert.equal(agentLimitLine("gemini", agents), "Gemini CLI reads and edits only: no commands, no Publish through the agent.");
  assert.equal(agentLimitLine("claudeCode", agents), null);
  assert.equal(agentLimitLine("codex", agents), null);
});

test("the server's snake-case backend word names the same agent", () => {
  assert.equal(agentKindOf("claude_code"), "claudeCode");
  assert.equal(agentKindOf("gemini_cli"), "gemini");
  assert.equal(agentKindOf("claude-code"), "claudeCode");
});
