import assert from "node:assert/strict";
import { test } from "node:test";

import {
  botRefusal, botState, botsOn, costWord, cronWord, dayWord, fromWord, isOn, lastWord, parsePause, parseRoutineRuns, parseRoutines,
  parseTeamAgents, reachWord, runNowWord, runsByItselfWord, runWord, teamsOf, whenWord, type Routine, type TeamBots,
} from "../src/model/bots.ts";
import type { TeamProject } from "../src/model/cloud.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const R1 = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const R2 = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const A1 = "2e3d4c5b-6a7f-4e8d-9c0b-1a2f3e4d5c6b";
const link: TeamProject = { share: SHARE, project: PROJECT, name: "web", teamTitle: "Northwind", role: "editor" };

const schedule = {
  id: R1.toUpperCase(), kind: "schedule", enabled: true, owner: A1, ownerName: "Mira Santos",
  config: { cadence: "weekly", weekday: 1, hour: 9, preset: "dependencies", title: "Dependency sweep", brief: "Update dependencies" },
  autoStart: { target: "cloud", capMilli: 400_000 }, nextRunAt: "2026-12-21T09:00:00Z", lastFiredAt: "2026-12-14T09:00:00Z",
  pausedReason: null, pausedBy: null, hasSecret: null, today: { made: 1, skipped: 0 }, budget: { capMilli: 1 },
};
const webhook = {
  id: R2, kind: "webhook", enabled: false, config: { title: "Deploy alarm", brief: "x" }, autoStart: null, pausedBy: A1,
  pausedByName: "Leo", nextRunAt: "2026-12-21T09:00:00Z", hasSecret: true, today: {},
};

test("a project's routines keep schedules and webhooks, in words, with their latest event", () => {
  const { routines, canEdit } = parseRoutines({
    triggers: [schedule, webhook, { id: A1, kind: "github_issue", enabled: true, config: { label: "bug" } }, { id: "nope", kind: "schedule", enabled: true, config: {} }, null],
    events: [
      { id: A1, trigger: R1, kind: "schedule", outcome: "created", start: "started", at: "2026-12-14T09:00:01Z" },
      { id: R2, trigger: R1, kind: "schedule", outcome: "refused", code: "budget_reached", at: "2026-12-07T09:00:01Z" },
      { id: PROJECT, trigger: R2, kind: "webhook", outcome: "paused", code: "team_agents_paused", at: "2026-12-01T00:00:00Z" },
      "junk",
    ],
    canEdit: true,
  }, link);
  assert.equal(canEdit, true);
  assert.equal(routines.length, 2);
  const [sweep, alarm] = routines as [Routine, Routine];
  assert.equal(sweep.id, R1);
  assert.equal(sweep.title, "Dependency sweep");
  assert.equal(sweep.when, "Weekly on Monday at 09:00 UTC");
  assert.equal(sweep.projectName, "web");
  assert.equal(sweep.pausedWord, null);
  assert.equal(runsByItselfWord(sweep.autoStart), "Runs by itself in the cloud, cap 400 Vix a run");
  assert.equal(sweep.last && lastWord(sweep.last), "Made a request and started it");
  assert.equal(sweep.nextRunAt, "2026-12-21T09:00:00Z");
  assert.equal(alarm.when, "When its webhook is called");
  assert.equal(alarm.pausedWord, "Paused by Leo");
  assert.equal(alarm.nextRunAt, null, "a paused routine has no next run");
  assert.equal(runsByItselfWord(alarm.autoStart), "Makes a Draft until the team’s owner lets it run by itself");
  assert.equal(alarm.last && lastWord(alarm.last), "Paused: the team’s agents are paused");
  // Nothing of the brief or a secret is kept.
  assert.ok(!JSON.stringify(routines).includes("Update dependencies"));
  assert.throws(() => parseRoutines({ events: [] }, link));
});

test("a routine paused by itself says why", () => {
  const { routines } = parseRoutines({ triggers: [{ ...schedule, enabled: false, pausedReason: "budget_reached" },
    { ...schedule, id: R2, enabled: false, pausedReason: "trigger_owner_not_allowed" }], events: [] }, link);
  assert.deepEqual(routines.map((r) => r.pausedWord), ["Paused: its budget for this month is used up", "Paused: its owner can’t own work here any more"]);
});

test("schedules read as the web reads them", () => {
  assert.equal(whenWord("schedule", { cadence: "daily", hour: 7 }), "Daily at 07:00 UTC");
  assert.equal(whenWord("schedule", { cadence: "cron", cron: "30 8 * * 1-5" }), "Every weekday at 08:30 UTC");
  assert.equal(cronWord("0 */6 * * *"), "Every 6 hours at :00 UTC");
  assert.equal(cronWord("0 9 1 * *"), "Monthly on the 1st at 09:00 UTC");
  assert.equal(cronWord("5 4 2 3 *"), "Cron 5 4 2 3 * (UTC)");
  assert.equal(runsByItselfWord({ target: "runners", capMilli: null, playbookTitle: "" }), "Runs by itself on the team’s runners");
  assert.equal(runsByItselfWord({ target: "playbook", capMilli: null, playbookTitle: "Release" }), "Runs the playbook “Release”");
  assert.equal(runsByItselfWord({ target: "plan", capMilli: null, playbookTitle: "" }), "Starts a planning run");
});

test("team agents keep name, role, owner and reach in counts, never a key", () => {
  const agents = parseTeamAgents({
    agents: [
      { id: A1, share: SHARE, name: "Triage", role: "Turns issues into requests", ownerName: "Mira", hasKey: true, active: true, keyHash: "x",
        grants: [{ kind: "project", access: "write" }, { kind: "project", access: "read" }, { kind: "project", access: "read" },
          { kind: "memory", access: "read" }, { kind: "connection", access: "write", connection: "github" }, { kind: "project", access: "none" }] },
      { id: R1, share: SHARE, name: "Scout", hasKey: false, grants: [] },
      { id: R2, share: PROJECT, name: "Other team" },
      { id: "bad", name: "x" },
    ],
  }, SHARE);
  assert.deepEqual(agents.map((a) => a.name), ["Triage", "Scout"]);
  assert.equal(reachWord(agents[0]!.reach), "Writes 1 project, reads 2 projects, 1 project memory, 1 connection");
  assert.equal(reachWord(agents[1]!.reach), "No access yet");
  assert.ok(!JSON.stringify(agents).includes("keyHash"));
  assert.throws(() => parseTeamAgents({}, SHARE));
});

test("the count is the bots that are on; a team's Pause all holds all of them", () => {
  const { routines } = parseRoutines({ triggers: [schedule, webhook], events: [] }, link);
  const agents = parseTeamAgents({ agents: [
    { id: A1, name: "Triage", hasKey: true, active: true },
    { id: R1, name: "Scout", hasKey: false, active: true },
    { id: R2, name: "Gone", hasKey: true, active: false },
  ] }, SHARE);
  const team: TeamBots = { share: SHARE, teamTitle: "Northwind", role: "editor", routines, agents, canEdit: true, problems: [],
    pause: { paused: null, canPause: true, canResume: false } };
  assert.equal(botsOn([team]), 2);
  assert.deepEqual(agents.map((a) => botState(a, team.pause).word), ["On", "No key", "Can’t act"]);
  const paused = { ...team, pause: { paused: { at: null, byName: "Leo" }, canPause: true, canResume: true } };
  assert.equal(isOn(agents[0]!, paused.pause), false);
  assert.equal(isOn(routines[0]!, paused.pause), false);
  assert.equal(botsOn([paused]), 0);
  assert.equal(botsOn([]), 0);
});

test("Pause all's state reads only what Rust keeps", () => {
  assert.deepEqual(parsePause({ budgets: { canPause: true, canResume: false, paused: { at: "2026-12-18T09:00:00Z", byName: "Leo" } } }),
    { paused: { at: "2026-12-18T09:00:00Z", byName: "Leo" }, canPause: true, canResume: false });
  assert.deepEqual(parsePause({ budgets: { canPause: "yes", paused: null } }), { paused: null, canPause: false, canResume: false });
  assert.throws(() => parsePause({}));
});

test("runs, Run now and refusals in words", () => {
  const runs = parseRoutineRuns({ runs: [
    { id: R1, at: "2026-12-14T09:00:00Z", outcome: "created", from: "schedule", start: "started", work: A1, workTitle: "Update deps", workState: "needs_review", costMilli: 4100 },
    { id: R2, outcome: "created", from: "manual", actorName: "Mira", start: "start_failed", startCode: "credit_insufficient", work: null },
    { id: A1, outcome: "already_open", from: "webhook" },
    { id: "x", outcome: "created" },
    { id: PROJECT, outcome: "exploded" },
  ] });
  assert.equal(runs.length, 3);
  assert.deepEqual(runWord(runs[0]!), { word: "In review", tone: "review" });
  assert.equal(costWord(runs[0]!.costMilli), "4.1 Vix");
  assert.equal(costWord(0), null);
  assert.equal(fromWord(runs[1]!), "Run now by Mira");
  assert.equal(runWord(runs[1]!).word, "Not started: not enough Vix");
  assert.equal(fromWord(runs[2]!), "Webhook");
  assert.equal(runWord(runs[2]!).word, "Skipped: the last request is still open");
  assert.throws(() => parseRoutineRuns({}));

  assert.deepEqual(runNowWord({ outcome: "created", start: "started", work: A1 }), { word: "Made a request and started it.", tone: "running", work: A1 });
  assert.equal(runNowWord({ outcome: "created", work: A1 }).word, "Made a Draft for a teammate to start.");
  assert.equal(runNowWord({ outcome: "already_open", work: null }).word, "Its last request is still open, so no new one was made.");
  assert.throws(() => runNowWord({ outcome: "nope" }));

  assert.equal(botRefusal({ reason: "routine_paused" }), "This routine is paused. Resume it on the web first.");
  assert.equal(botRefusal({ reason: "team_agents_owner_only" }), "Only the team’s owner resumes the team’s agents.");
  assert.equal(botRefusal({ reason: "something_else" }), null);
});

test("teams group their projects; days read near and far", () => {
  const other = { ...link, project: R1, name: "api" };
  const teams = teamsOf([link, { ...link, share: R2, teamTitle: "Solo" }, other]);
  assert.deepEqual(teams.map((t) => [t.teamTitle, t.projects.map((p) => p.name)]), [["Northwind", ["web", "api"]], ["Solo", ["web"]]]);
  const now = new Date(2026, 11, 18, 12, 0).getTime();
  assert.equal(dayWord(new Date(2026, 11, 18, 9, 30).toISOString(), now, "en-GB"), "Today 09:30");
  assert.equal(dayWord(new Date(2026, 11, 19, 9, 0).toISOString(), now, "en-GB"), "Tomorrow 09:00");
  assert.equal(dayWord(new Date(2027, 0, 30, 9, 0).toISOString(), now, "en-GB"), "Jan 30");
});
