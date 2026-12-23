import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_ID, AGENT_REGISTRY, DEFAULT_AGENT, OFFERED_AGENTS, registryEntry } from "../src/model/agentRegistry.ts";
import {
  agentName, agentState, agentVoice, listedAgents, modelsForAgent, parseAgents, rememberAgents, startModel, usableChoice,
} from "../src/model/agents.ts";
import { agentRows } from "../src/ui/firstRun.ts";
import { laneSummary } from "../src/ui/grid/summary.ts";
import { newThread } from "../src/model/thread.ts";

test("the table's invariants: unique ids and aliases, well-formed ids, words for every entry, the default offered", () => {
  const words = AGENT_REGISTRY.flatMap((entry) => [entry.id, ...entry.aliases]);
  assert.equal(new Set(words).size, words.length);
  for (const entry of AGENT_REGISTRY) {
    assert.match(entry.id, AGENT_ID, entry.id);
    assert.ok(entry.name.trim() && entry.shortName.trim(), entry.id);
    // Every offered agent says what to install and how to update, and states what it can do for older engines.
    if (entry.offered) assert.ok(entry.install && entry.update && entry.capabilities, entry.id);
    // A brand colour only goes with a vendor mark.
    if (entry.brandColor) assert.ok(entry.mark, entry.id);
  }
  assert.deepEqual(OFFERED_AGENTS, ["claudeCode", "codex", "gemini", "opencode"]);
  assert.equal(registryEntry(DEFAULT_AGENT)?.offered, true);
  assert.equal(registryEntry("claude-code")?.id, "claudeCode");
});

// The engine's real answer after the registry change (its own test), plus an agent the table doesn't know.
const engine = {
  agents: [
    { adapter: "cli", capabilities: { edit: true, publish: true, shell: true, vixentioTools: true }, claudeModels: true, commands: true, installed: true, kind: "claudeCode", minimumVersion: null, models: [], name: "Claude Code", note: null, supported: true, version: "2.1.300", vixentioTools: true },
    { adapter: "acp", capabilities: { edit: true, publish: false, shell: false, vixentioTools: false }, claudeModels: false, commands: false, installed: true, kind: "gemini", minimumVersion: null, models: [], name: "Gemini CLI", note: "Reads and edits only: no shell commands and no Vixentio tools.", supported: true, version: "0.65.0", vixentioTools: false },
    { adapter: "acp", kind: "exampleAgent", name: "Example\u0007 Agent", installed: true, supported: true, version: "0.3.1", models: [{ id: "example-large", name: "Example Large" }, { id: "bad id" }] },
  ],
};

test("the registry engine's answer reads as before, with its adapter and capabilities", () => {
  const agents = parseAgents(engine);
  assert.deepEqual(agents.map((agent) => [agent.kind, agent.adapter]), [["claudeCode", "cli"], ["gemini", "acp"], ["exampleAgent", "acp"]]);
  assert.equal(agents[0]!.claudeModels, true);
  assert.equal(agentState("gemini", agents).note, "Gemini CLI reads and edits only: no commands, no Publish through the agent.");
});

test("an agent the app has never heard of is listed, selectable, named by the engine and trusted with nothing it didn't state", () => {
  const agents = parseAgents(engine);
  rememberAgents(agents);
  const unknown = agents.find((agent) => agent.kind === "exampleAgent")!;
  assert.equal(unknown.name, "Example Agent");
  assert.deepEqual(unknown.capabilities, { edit: true, shell: false, publish: false, vixentioTools: false });
  assert.deepEqual(listedAgents(agents), ["claudeCode", "codex", "gemini", "opencode", "exampleAgent"]);
  const state = agentState("exampleAgent", agents);
  assert.equal(state.usable, true);
  assert.equal(state.tone, "limited");
  assert.equal(state.installHint, null);
  assert.equal(usableChoice("exampleAgent", agents), "exampleAgent");
  // Named from the engine's last answer even where the list isn't passed (a lane's row, a chat line).
  assert.equal(agentName("exampleAgent"), "Example Agent");
  assert.equal(agentVoice("exampleAgent"), "Example Agent");
  // Its own models (only well-formed ids), never Claude's.
  assert.deepEqual(modelsForAgent("exampleAgent").map((option) => option.id), ["", "example-large"]);
  assert.equal(startModel("exampleAgent", "example-large"), "example-large");
  assert.equal(startModel("exampleAgent", "claude-opus-5-5"), null);
  // The first-request list and a Grid pane carry it too; the pane's mark falls back to the neutral one by id.
  assert.equal(agentRows(agents).at(-1)?.name, "Example Agent");
  const summary = laneSummary(newThread("t", "p", "acme", "x", 0, "exampleAgent"), null, { now: 1 });
  assert.equal(summary.agentMark, "exampleAgent");
  assert.equal(summary.agentName, "Example Agent");
  rememberAgents([]);
  assert.equal(agentName("exampleAgent"), "exampleAgent");
});

test("capabilities decide, not ids: an agent without publish is said not to publish through itself, whatever it is called", () => {
  const stated = parseAgents({ agents: [{ kind: "codex", installed: true, supported: true, capabilities: { edit: true, shell: true, publish: false, vixentioTools: false } }] });
  assert.equal(stated[0]!.capabilities.publish, false);
  assert.equal(agentState("codex", stated).note, "Codex can't publish through the agent. Publish from Vix Code instead.");
  // An older engine without `capabilities`: the old fields still decide.
  const older = parseAgents({ agents: [{ kind: "codex", installed: true, supported: true, commands: true, vixentioTools: true }] });
  assert.equal(older[0]!.capabilities.publish, true);
  assert.equal(agentState("codex", older).tone, "ready");
  // Nothing stated at all: the table's values for agents it knows, the conservative ones otherwise.
  const bare = parseAgents({ agents: [{ kind: "gemini", installed: true, supported: true }, { kind: "newAgent", installed: true, supported: true }] });
  assert.equal(bare[0]!.capabilities.shell, false);
  assert.equal(bare[1]!.capabilities.publish, false);
  assert.match(agentState("newAgent", bare).note ?? "", /no Publish through the agent/);
});
