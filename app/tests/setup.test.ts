import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAgents } from "../src/model/agents.ts";
import { parseComfort, serializeComfort } from "../src/model/comfort.ts";
import { createStore, type Ports } from "../src/store.ts";
import { setupAgents } from "../src/ui/onboarding/setup.ts";

const agents = parseAgents({ agents: [
  { kind: "claudeCode", name: "Claude Code", installed: true, supported: true, version: "2.8.14", claudeModels: true, efforts: ["low", "high"] },
  { kind: "codex", name: "Codex", installed: true, supported: true, version: "0.171.0" },
  { kind: "gemini", name: "Gemini CLI", installed: false, supported: false },
  { kind: "opencode", name: "OpenCode", installed: true, supported: false, version: "0.1.0" },
  { kind: "openClaw", name: "OpenClaw", installed: true, supported: true, status: "found" },
] });

test("setup lists only the agents on this computer that Vix Code can run, signed-in ones first", () => {
  assert.equal(setupAgents(null, null), null, "nothing is claimed before the engine answers");
  const profile = (signedIn: boolean) => ({ id: "default", name: null, signedIn });
  const listed = setupAgents(agents, [{ agent: "claudeCode", profiles: [profile(false)] }, { agent: "codex", profiles: [profile(true)] }])!;
  assert.deepEqual(listed.map((agent) => [agent.id, agent.state]), [["codex", "ready"], ["claudeCode", "signIn"]]);
  assert.deepEqual(setupAgents(parseAgents({ agents: [{ kind: "gemini", installed: false }] }), null), []);
});

test("a model in setup carries the efforts its agent takes, with the default first", () => {
  const claude = setupAgents(agents, null)!.find((agent) => agent.id === "claudeCode")!;
  assert.equal(claude.models[0]!.name, "Auto");
  assert.deepEqual(claude.models[0]!.efforts.map((effort) => effort.id), ["", "low", "high"]);
  assert.deepEqual(setupAgents(agents, null)!.find((agent) => agent.id === "codex")!.models[0], { id: "", name: "Default", detail: "Whatever Codex is set to.", efforts: [] });
});

test("what setup chose is kept, and a damaged value is dropped alone", () => {
  const settings = { ...parseComfort(null), agents: ["codex"], defaultAgent: "codex", agentDefaults: { codex: { model: "gpt-6.3-astra", effort: "high" } } };
  assert.deepEqual(parseComfort(serializeComfort(settings)), settings);
  const damaged = parseComfort(JSON.stringify({ version: 1, agents: [], defaultAgent: "codex", agentDefaults: { codex: { model: 4, effort: "HIGH!" }, claudeCode: { model: "claude-opus-5-6" } } }));
  assert.equal(damaged.agents, null);
  assert.deepEqual(damaged.agentDefaults, { claudeCode: { model: "claude-opus-5-6", effort: null } });
});

function open(kept: Record<string, string>, { signedIn = false, projects = 0 } = {}) {
  const preferences = { getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; } };
  return createStore({
    preferences, now: () => 0, newID: () => "id",
    accountState: async () => ({ signedIn, userId: signedIn ? "aaaa0000-aaaa-4aaa-8aaa-000000000001" : null, email: null }),
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => Array.from({ length: projects }, (_, i) => ({ id: `p${i}`, name: "p", root: "/p" })),
  } as unknown as Ports);
}

test("setup shows on the first open only, and never to someone who used Vix Code before it", async () => {
  const kept: Record<string, string> = {};
  const first = open(kept);
  await first.load();
  assert.equal(first.get().setup, true);
  first.finishSetup();
  assert.equal(first.get().setup, false);
  assert.equal(first.get().localOnly, true, "without an account it goes on without one");
  const again = open(kept);
  await again.load();
  assert.equal(again.get().setup, false);
  for (const before of [open({ localOnly: "no" }), open({}, { signedIn: true }), open({}, { projects: 1 })]) {
    await before.load();
    assert.equal(before.get().setup, false);
    before.openSetup();
    assert.equal(before.get().setup, true, "Settings opens it again");
  }
});
