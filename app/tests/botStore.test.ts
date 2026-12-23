import assert from "node:assert/strict";
import { test } from "node:test";

import { createBots, emptyBots, MAXIMUM_PROJECTS, type Bots } from "../src/botStore.ts";
import type { TeamProject } from "../src/model/cloud.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const ROUTINE = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const WORK = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const link: TeamProject = { share: SHARE, project: PROJECT, name: "web", teamTitle: "Northwind", role: "editor" };
const account = { signedIn: true, userId: "u", email: "a@example.test" };

function setup(answers: Record<string, (body: Record<string, unknown>) => unknown>, links: TeamProject[] = [link]) {
  let bots: Bots = emptyBots;
  const calls: [string, Record<string, unknown>][] = [];
  const sharing = async (action: string, body: Record<string, unknown>) => {
    calls.push([action, body]);
    const answer = answers[action];
    if (!answer) throw { reason: "notAllowed" };
    return answer(body);
  };
  const controls = createBots({ sharing, newID: () => "op-1", now: () => 1000 },
    () => ({ bots, account, teamProjects: links }), (change) => { bots = { ...bots, ...change }; });
  return { controls, calls, get: () => bots };
}

const routine = { id: ROUTINE, kind: "schedule", enabled: true, config: { cadence: "daily", hour: 9, title: "Sweep" } };

test("loading reads each project's routines, the team's agents and its Pause all state", async () => {
  const { controls, calls, get } = setup({
    triggerList: () => ({ triggers: [routine], events: [], canEdit: true }),
    teamAgents: () => ({ agents: [{ id: WORK, name: "Triage", hasKey: true }] }),
    budgetsRead: () => ({ budgets: { canPause: true, canResume: false, paused: null } }),
  });
  await controls.load();
  assert.deepEqual(calls.map(([action, body]) => [action, body]), [
    ["triggerList", { share: SHARE, project: PROJECT }], ["teamAgents", { share: SHARE }], ["budgetsRead", { share: SHARE }],
  ]);
  const [team] = get().teams;
  assert.equal(team?.routines[0]?.title, "Sweep");
  assert.equal(team?.agents[0]?.name, "Triage");
  assert.equal(team?.canEdit, true);
  assert.equal(get().loadedAt, 1000);
  assert.equal(get().failure, null);
});

test("a refused part reads in words and the rest still shows; everything refused is the page's failure", async () => {
  const { controls, get } = setup({
    triggerList: () => ({ triggers: [routine], events: [] }),
    teamAgents: () => { throw { reason: "not_in_team" }; },
    budgetsRead: () => { throw { reason: "not_in_team" }; },
  });
  await controls.load();
  assert.equal(get().teams[0]?.routines.length, 1);
  assert.deepEqual(get().teams[0]?.problems, ["You’re no longer in this team. Refresh to see your teams."]);
  assert.equal(get().failure, null);

  const offline = setup({});
  await offline.controls.load();
  assert.equal(offline.get().failure, "Vix Code couldn’t confirm this action. Check the request before trying again.");
});

test("projects past the limit aren't read, and the page knows", async () => {
  const many = Array.from({ length: MAXIMUM_PROJECTS + 2 }, (_, i) => ({ ...link, project: `${PROJECT.slice(0, -2)}${String(i).padStart(2, "0")}` }));
  const { controls, calls, get } = setup({ triggerList: () => ({ triggers: [], events: [] }), teamAgents: () => ({ agents: [] }),
    budgetsRead: () => ({ budgets: {} }) }, many);
  await controls.load();
  assert.equal(calls.filter(([action]) => action === "triggerList").length, MAXIMUM_PROJECTS);
  assert.equal(get().truncated, true);
});

test("Run now sends the routine and a fresh operation, says what happened and reads again", async () => {
  const { controls, calls, get } = setup({
    routineRunNow: () => ({ outcome: "created", start: "started", work: WORK }),
    routineRuns: () => ({ runs: [{ id: WORK, outcome: "created", from: "manual", work: WORK, workTitle: "Sweep", workState: "in_progress" }] }),
    triggerList: () => ({ triggers: [routine], events: [] }), teamAgents: () => ({ agents: [] }), budgetsRead: () => ({ budgets: {} }),
  });
  await controls.runNow(ROUTINE);
  assert.deepEqual(calls[0], ["routineRunNow", { routine: ROUTINE, operation: "op-1" }]);
  assert.deepEqual(get().result, { id: ROUTINE, word: "Made a request and started it.", tone: "running", work: WORK });
  assert.ok(calls.some(([action]) => action === "triggerList"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(get().runs[ROUTINE]?.runs[0]?.workTitle, "Sweep");
  assert.equal(get().pending, null);
});

test("a refused control says why in plain words", async () => {
  const { controls, get } = setup({
    routinePause: () => { throw { reason: "team_role_not_allowed" }; },
    teamAgentsResume: () => { throw { reason: "team_agents_owner_only" }; },
    triggerList: () => ({ triggers: [], events: [] }), teamAgents: () => ({ agents: [] }), budgetsRead: () => ({ budgets: {} }),
  });
  await controls.pause(ROUTINE);
  assert.deepEqual(get().result, { id: ROUTINE, word: "Only the team’s editors and owner do that.", tone: "failed", work: null });
  await controls.resumeAll(SHARE);
  assert.equal(get().result?.word, "Only the team’s owner resumes the team’s agents.");
});

test("Pause all says how many runs stopped", async () => {
  const { controls, get } = setup({
    teamAgentsPause: () => ({ stopped: 2, budgets: { canPause: true, canResume: true, paused: { byName: "Mira" } } }),
    triggerList: () => ({ triggers: [], events: [] }), teamAgents: () => ({ agents: [] }), budgetsRead: () => ({ budgets: {} }),
  });
  await controls.pauseAll(SHARE);
  assert.equal(get().result?.word, "Paused. 2 runs stopped.");
});
