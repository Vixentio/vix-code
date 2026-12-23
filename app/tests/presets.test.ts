import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAgents, rememberModels } from "../src/model/agents.ts";
import {
  applyDefaultPreset,
  applyPresetSelection,
  modeStrictness,
  parsePresets,
  parseProjectPresets,
  presetNeedsConfirmation,
  validatePreset,
  type AgentPreset,
} from "../src/model/presets.ts";

const agents = parseAgents({
  agents: [
    {
      kind: "claudeCode",
      installed: true,
      version: "2.0.0",
      supported: true,
      claudeModels: true,
      efforts: ["low", "medium", "high", "max"],
      thinking: true,
      fast: true,
      status: "runs",
    },
    {
      kind: "codex",
      installed: false,
      version: null,
      supported: false,
      models: [{ id: "o4-mini", name: "o4-mini" }],
      efforts: ["low", "medium", "high"],
      status: "runs",
    },
    {
      kind: "gemini",
      installed: true,
      version: "1.0.0",
      supported: true,
      models: [{ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }],
      efforts: ["low", "high"],
      status: "runs",
    },
  ],
});

const preset = (overrides: Partial<AgentPreset> = {}): AgentPreset => ({
  id: "p1",
  name: "Deep review",
  agent: "claudeCode",
  model: "claude-sonnet-5-5",
  effort: "high",
  mode: "auto",
  ...overrides,
});

test("a preset whose agent is gone says so and cannot start", () => {
  const missingAgent = preset({ name: "Codex fast", agent: "codex", model: null });
  const check = validatePreset(missingAgent, agents);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.equal(check.reason, "missingAgent");
    assert.match(check.message, /Codex/);
    assert.match(check.message, /Codex fast/);
  }

  const applied = applyPresetSelection(missingAgent, agents, true);
  assert.equal(applied.ok, false);
  if (!applied.ok) assert.equal(applied.reason, "missingAgent");
});

test("a preset whose model is gone says so and cannot start", () => {
  const missingModel = preset({ name: "Old Gemini", agent: "gemini", model: "gemini-1.0-gone" });
  // While nobody has said what Gemini CLI offers, the preset isn't called broken.
  assert.equal(validatePreset(missingModel, agents).ok, true);
  rememberModels({ gemini: { state: "notReported", models: [] } });
  const check = validatePreset(missingModel, agents);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.equal(check.reason, "missingModel");
    assert.match(check.message, /gemini-1\.0-gone/);
    assert.match(check.message, /Old Gemini/);
  }

  rememberModels({});

  // An available model on Gemini passes cleanly.
  const validGemini = preset({ name: "Gemini Pro", agent: "gemini", model: "gemini-2.5-pro", effort: "high" });
  assert.equal(validatePreset(validGemini, agents).ok, true);

  // Null model (Auto / default) always passes for a usable agent.
  const defaultModel = preset({ name: "Claude default", agent: "claudeCode", model: null });
  assert.equal(validatePreset(defaultModel, agents).ok, true);
});

test("choosing a preset in Never ask requires native confirmation and refuses without it", () => {
  const bypass = preset({ name: "Full speed", mode: "bypassPermissions" });
  assert.equal(presetNeedsConfirmation(bypass), true);
  assert.equal(presetNeedsConfirmation(preset({ mode: "auto" })), false);
  assert.equal(presetNeedsConfirmation(preset({ mode: "alwaysAsk" })), false);

  const unconfirmed = applyPresetSelection(bypass, agents, false);
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) {
    assert.equal(unconfirmed.reason, "needsConfirmation");
    assert.match(unconfirmed.message, /Never ask/);
  }

  const confirmed = applyPresetSelection(bypass, agents, true);
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) {
    assert.equal(confirmed.mode, "bypassPermissions");
    assert.equal(confirmed.agent, "claudeCode");
    assert.equal(confirmed.effort, "high");
  }
});

test("a project default preset never silently selects Bypass or loosens a stricter permission mode", () => {
  const bypass = preset({ name: "Unattended", mode: "bypassPermissions" });
  const autoDefault = applyDefaultPreset(bypass, agents, "auto");
  assert.equal(autoDefault.ok, true);
  if (autoDefault.ok) {
    // Agent, model and effort apply, but mode NEVER silently becomes bypassPermissions!
    assert.equal(autoDefault.mode, null);
    assert.equal(autoDefault.pendingBypass, true);
  }

  // A project set to Always Ask keeps Always Ask even if its default preset says Auto.
  const autoPreset = preset({ name: "Fast", mode: "auto" });
  const strictProject = applyDefaultPreset(autoPreset, agents, "alwaysAsk");
  assert.equal(strictProject.ok, true);
  if (strictProject.ok) {
    assert.equal(strictProject.mode, "alwaysAsk");
    assert.equal(strictProject.pendingBypass, false);
  }

  // A default preset that is stricter than the project (Always Ask vs Auto) is allowed to tighten.
  const strictPreset = preset({ name: "Careful", mode: "alwaysAsk" });
  const tightened = applyDefaultPreset(strictPreset, agents, "auto");
  assert.equal(tightened.ok, true);
  if (tightened.ok) {
    assert.equal(tightened.mode, "alwaysAsk");
    assert.equal(tightened.pendingBypass, false);
  }

  assert.ok(modeStrictness("alwaysAsk") > modeStrictness("auto"));
  assert.ok(modeStrictness("auto") > modeStrictness("bypassPermissions"));
});

test("damaged preset data is dropped without crashing", () => {
  const parsed = parsePresets([
    null,
    { id: "", name: "Bad", agent: "claudeCode", mode: "auto" },
    { id: "p1", name: "Good", agent: "claudeCode", model: null, effort: "high", mode: "auto" },
    { id: "p1", name: "Duplicate id", agent: "claudeCode", model: null, effort: null, mode: "auto" },
    { id: "p2", name: "Bad mode", agent: "claudeCode", model: null, effort: null, mode: "neverAskSilently" },
    { id: "p3", name: "Bad agent", agent: "bad agent!", model: null, effort: null, mode: "auto" },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.id, "p1");

  // Project defaults referencing deleted presets are dropped.
  const defaults = parseProjectPresets({ proj1: "p1", proj2: "gone", proj3: 123 }, parsed);
  assert.deepEqual(defaults, { proj1: "p1" });
});
