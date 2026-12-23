import assert from "node:assert/strict";
import { test } from "node:test";

import type { Routine, RoutineRun, TeamBots } from "../src/model/bots.ts";
import type { BotMessage, LocalBot } from "../src/model/localBots.ts";
import { automationRows, filterAutomations, filterRuns, runCounts, runRows } from "../src/ui/automationRows.ts";

const NOW = new Date(2026, 11, 19, 15, 0).getTime();
const HOUR = 3_600_000;
const B = (n: number) => `0000000${n}-4444-4444-8444-444444444444`;

function bot(n: number, name: string, extra: Partial<LocalBot> = {}): LocalBot {
  return {
    id: B(n), name, purpose: "", instructions: "", project: { id: "p1", name: "acme-web", root: "/w" }, sources: [{ kind: "github" }],
    schedule: { cadence: "weekdays", hour: 9, minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
    face: { seed: B(n) }, createdAt: null, state: "idle", queued: false, lastRunAt: null, nextRunAt: null, lastOutcome: null, unread: 0,
    runsToday: 0, lastLine: null, memory: null, skipUnchanged: null, skippedRuns: 0, unchangedSince: null, agent: "claudeCode", model: "", lastProblem: null, ...extra,
  };
}

function routine(id: string, title: string, extra: Partial<Routine> = {}): Routine {
  return {
    kind: "routine", id, share: "s1", project: "p9", projectName: "acme-api", routineKind: "schedule", title, when: "Daily at 09:00",
    enabled: true, pausedWord: null, autoStart: null, owner: null, ownerName: "Ada", schedule: null, nextRunAt: null, lastFiredAt: null,
    last: null, today: { made: 0, skipped: 0 }, ...extra,
  };
}

function team(routines: Routine[], extra: Partial<TeamBots> = {}): TeamBots {
  return { share: "s1", teamTitle: "Acme", role: "editor", routines, agents: [], pause: null, canEdit: true, problems: [], ...extra };
}

function run(id: string, hoursAgo: number, extra: Partial<RoutineRun> = {}): RoutineRun {
  return {
    id, at: new Date(NOW - hoursAgo * HOUR).toISOString(), outcome: "created", code: null, from: "schedule", actorName: "", start: "started",
    startCode: null, work: null, workTitle: "", workState: "accepted", costMilli: 12_300, ...extra,
  };
}

test("automations are this computer's bots on a schedule and the team's routines, each with when, last run and state", () => {
  const brief = bot(1, "Morning brief", { purpose: "What waits on me", lastRunAt: NOW - 2 * HOUR, lastOutcome: "message" });
  const manual = bot(2, "Ask me", { schedule: { cadence: "manual", hour: null, minute: null } });
  const off = bot(3, "CI watch", { enabled: false, schedule: { cadence: "hourly", hour: null, minute: 30 } });
  const deps = routine("r1", "Weekly dependency update", { last: { at: new Date(NOW - 5 * HOUR).toISOString(), outcome: "created", code: null, start: "started", startCode: null } });
  const paused = routine("r2", "Flaky tests", { enabled: false, pausedWord: "Paused by Ada" });

  const rows = automationRows([brief, manual, off], [team([deps, paused])], NOW);
  assert.deepEqual(rows.map((r) => [r.name, r.when, r.state.word]), [
    ["Morning brief", "Weekdays 09:00", "On"],
    ["CI watch", "Every hour at :30", "Off"],
    ["Weekly dependency update", "Daily at 09:00", "On"],
    ["Flaky tests", "Daily at 09:00", "Paused"],
  ]);
  assert.equal(rows[0]!.does, "What waits on me");
  assert.equal(rows[1]!.does, "Reads GitHub");
  assert.equal(rows[2]!.where, "Acme");
  assert.equal(rows[0]!.where, null);
  assert.deepEqual(rows[0]!.last, { word: "Wrote to you", tone: "review", at: NOW - 2 * HOUR });
  assert.deepEqual(rows[2]!.last, { word: "Made a request and started it", tone: "review", at: NOW - 5 * HOUR });
  assert.equal(rows[3]!.last, null);
  assert.deepEqual(rows[0]!.open, { kind: "bot", id: B(1) });
  assert.deepEqual(rows[2]!.open, { kind: "routine", id: "r1" });
  assert.deepEqual(filterAutomations(rows, { query: "acme-api", where: "all" }).map((r) => r.name), ["Weekly dependency update", "Flaky tests"]);
  assert.deepEqual(filterAutomations(rows, { query: "", where: "here" }).map((r) => r.name), ["Morning brief", "CI watch"]);
});

test("runs come from bots' runs and routines' runs, newest first, with result, project and cost", () => {
  const brief = bot(1, "Morning brief", { lastRunAt: NOW - 30 * 60_000, lastOutcome: "quiet" });
  const ci = bot(2, "CI watch", { project: null });
  const digest: BotMessage = { id: "m1", at: NOW - 26 * HOUR, from: "bot", kind: "digest", text: "x", read: [], suggestions: [], useful: null, run: null };
  const deps = routine("r1", "Weekly dependency update");
  const runs = {
    r1: { loading: false, error: null, runs: [
      run("x1", 3), run("x2", 30, { workState: "failed", costMilli: 0 }), run("x3", 50, { outcome: "already_open", start: null, workState: null, costMilli: null }),
      run("x4", 1, { at: null }),
    ] },
  };
  const rows = runRows([brief, ci], { messages: { [B(1)]: [digest] }, observed: { [B(2)]: [{ at: NOW - 2 * HOUR, outcome: "failed" }] } }, [team([deps])], runs);
  assert.deepEqual(rows.map((r) => [r.automation, r.result.word, r.outcome]), [
    ["Morning brief", "Nothing new", "success"],
    ["CI watch", "Failed", "failure"],
    ["Weekly dependency update", "Accepted", "success"],
    ["Morning brief", "Wrote to you", "success"],
    ["Weekly dependency update", "Run failed", "failure"],
    ["Weekly dependency update", "Skipped: the last request is still open", "other"],
  ]);
  assert.deepEqual(rows.map((r) => r.cost), [null, null, "12.3 Vix", null, null, null]);
  assert.deepEqual(rows.map((r) => r.project), ["acme-web", null, "acme-api", "acme-web", "acme-api", "acme-api"]);
  assert.equal(rows[2]!.how, "Schedule");
  assert.equal(rows[0]!.how, null);
  assert.deepEqual(runCounts(rows, NOW), { ok24: 2, failed24: 1, ok7: 3, failed7: 2 });
  assert.deepEqual(filterRuns(rows, { query: "", where: "all", result: "failure" }).map((r) => r.automation), ["CI watch", "Weekly dependency update"]);
  assert.deepEqual(filterRuns(rows, { query: "brief", where: "here", result: "all" }).length, 2);
  assert.deepEqual(runCounts([], NOW), { ok24: 0, failed24: 0, ok7: 0, failed7: 0 });
});
