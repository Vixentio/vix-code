import assert from "node:assert/strict";
import { test } from "node:test";

import {
  OFF, OVERRIDE_CHOICES, PROJECT_OVERRIDE_CHOICES, newRequestMode, overrideOf, parseRunWithoutAsking, type RunWithoutAsking,
} from "../src/model/runWithoutAsking.ts";

const on: RunWithoutAsking = { on: true, projects: {}, agents: {} };
const project = "4f1c2b7e-0000-4000-8000-000000000001";

test("the request's own pick always wins", () => {
  for (const settings of [OFF, on, { on: true, projects: { [project]: "alwaysAsk" as const }, agents: { codex: "auto" as const } }]) {
    for (const pick of ["auto", "alwaysAsk", "bypassPermissions"] as const) {
      assert.equal(newRequestMode({ pick, project, agent: "codex", settings }), pick);
    }
  }
});

test("a project's own setting wins over the agent's, the agent's over the switch, the switch over Auto", () => {
  // Nothing set: today's default.
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: OFF }), "auto");
  // The switch.
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: on }), "bypassPermissions");
  // The agent's own setting, with the switch on or off.
  const agentAsks = { ...on, agents: { claudeCode: "alwaysAsk" as const } };
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: agentAsks }), "alwaysAsk");
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: { ...agentAsks, on: false } }), "alwaysAsk");
  assert.equal(newRequestMode({ project, agent: "codex", settings: agentAsks }), "bypassPermissions", "only that agent");
  // The project's over the agent's.
  const both = { ...agentAsks, projects: { [project]: "auto" as const } };
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: both }), "auto");
  assert.equal(newRequestMode({ project: "another", agent: "claudeCode", settings: both }), "alwaysAsk");
});

test("a team request never takes Never ask from the switch, but keeps its own pick and the narrower settings", () => {
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: on, team: true }), "auto");
  assert.equal(newRequestMode({ project, agent: "claudeCode", settings: { ...on, projects: { [project]: "alwaysAsk" } }, team: true }), "alwaysAsk");
  assert.equal(newRequestMode({ pick: "bypassPermissions", project, agent: "claudeCode", settings: on, team: true }), "bypassPermissions");
});

test("no project or agent yet reads the switch alone", () => {
  assert.equal(newRequestMode({ project: null, agent: null, settings: on }), "bypassPermissions");
  assert.equal(newRequestMode({ project: null, agent: null, settings: OFF }), "auto");
});

test("a setting reads as follow, Always Ask or Auto", () => {
  const settings = { on: true, projects: { [project]: "auto" as const }, agents: { codex: "alwaysAsk" as const } };
  assert.equal(overrideOf(settings, "project", project), "auto");
  assert.equal(overrideOf(settings, "agent", "codex"), "alwaysAsk");
  assert.equal(overrideOf(settings, "agent", "gemini"), "follow");
});

test("Rust's answer is read defensively: anything unexpected is off, and only a project's own setting is Never ask", () => {
  assert.deepEqual(parseRunWithoutAsking({ on: true, projects: { [project]: "auto" }, agents: { codex: "alwaysAsk" } }),
    { on: true, projects: { [project]: "auto" }, agents: { codex: "alwaysAsk" } });
  assert.deepEqual(parseRunWithoutAsking({ on: true }), on);
  assert.deepEqual(parseRunWithoutAsking(null), OFF);
  assert.deepEqual(parseRunWithoutAsking({ on: "yes" }), OFF);
  // An override that isn't one of the known words is dropped, never read as Never ask; an agent's can't be it at all.
  assert.deepEqual(parseRunWithoutAsking({ on: false, projects: { [project]: "bypass" }, agents: { codex: 3, gemini: "bypassPermissions" } }), OFF);
  assert.deepEqual(OVERRIDE_CHOICES.map((choice) => choice.value), ["follow", "alwaysAsk", "auto"]);
});

test("a project set to Never ask starts every new request there in it, and only there", () => {
  const settings = parseRunWithoutAsking({ on: false, projects: { [project]: "bypassPermissions" }, agents: { codex: "alwaysAsk" } });
  assert.deepEqual(settings, { on: false, projects: { [project]: "bypassPermissions" }, agents: { codex: "alwaysAsk" } });
  assert.equal(overrideOf(settings, "project", project), "bypassPermissions");
  assert.equal(PROJECT_OVERRIDE_CHOICES.at(-1)?.label, "Never ask");
  for (const agent of ["claudeCode", "qwenCode"]) assert.equal(newRequestMode({ project, agent, settings }), "bypassPermissions");
  assert.equal(newRequestMode({ project: "other", agent: "claudeCode", settings }), "auto");
  assert.equal(newRequestMode({ pick: "alwaysAsk", project, agent: "claudeCode", settings }), "alwaysAsk");
});
