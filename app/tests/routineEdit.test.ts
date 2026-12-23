import assert from "node:assert/strict";
import { test } from "node:test";

import { botRefusal, parseRoutines, scheduleOf, type Routine, type TeamBots } from "../src/model/bots.ts";
import type { TeamProject } from "../src/model/cloud.ts";
import {
  configOf, draftOf, draftProblem, emptyDraft, fromUTC, routineConfig, routineForm, routineRights, sheetSlot, timeLine, toUTC,
  type RoutineDraft,
} from "../src/model/routineEdit.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const R1 = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const ME = "2e3d4c5b-6a7f-4e8d-9c0b-1a2f3e4d5c6b";
const OTHER = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const link: TeamProject = { share: SHARE, project: PROJECT, name: "web", teamTitle: "Northwind", role: "editor" };

const NEW_YORK = -300, ISTANBUL = 180, INDIA = 330, NEPAL = 345, CHATHAM = 765, NEWFOUNDLAND = -210;

test("the person's hour becomes the UTC hour the server keeps, across a day and a week's edge", () => {
  assert.deepEqual(toUTC("daily", { weekday: null, hour: 8 }, NEW_YORK), { weekday: null, hour: 13 });
  assert.deepEqual(toUTC("daily", { weekday: null, hour: 2 }, ISTANBUL), { weekday: null, hour: 23 });
  assert.deepEqual(toUTC("daily", { weekday: null, hour: 22 }, NEW_YORK), { weekday: null, hour: 3 });
  // Monday 01:00 in Istanbul is Sunday 22:00 UTC; Saturday 21:00 in New York is Sunday 02:00 UTC.
  assert.deepEqual(toUTC("weekly", { weekday: 1, hour: 1 }, ISTANBUL), { weekday: 0, hour: 22 });
  assert.deepEqual(toUTC("weekly", { weekday: 6, hour: 21 }, NEW_YORK), { weekday: 0, hour: 2 });
  // And back.
  assert.deepEqual(fromUTC("weekly", { weekday: 0, hour: 22 }, ISTANBUL), { weekday: 1, hour: 1, minute: 0 });
  assert.deepEqual(fromUTC("daily", { weekday: null, hour: 3 }, NEW_YORK), { weekday: null, hour: 22, minute: 0 });
});

test("a zone that isn't whole hours from UTC rounds to the hour the server can hold, and the line says when it runs", () => {
  // 08:00 in India is 02:30 UTC: it runs at 03:00 UTC, 08:30 there.
  assert.deepEqual(toUTC("daily", { weekday: null, hour: 8 }, INDIA), { weekday: null, hour: 3 });
  assert.deepEqual(fromUTC("daily", { weekday: null, hour: 3 }, INDIA), { weekday: null, hour: 8, minute: 30 });
  assert.deepEqual(timeLine("daily", { weekday: null, hour: 8 }, INDIA), { line: "08:30 your time · 03:00 UTC", rounded: true });
  assert.deepEqual(timeLine("daily", { weekday: null, hour: 8 }, NEW_YORK), { line: "08:00 your time · 13:00 UTC", rounded: false });
  assert.deepEqual(timeLine("weekly", { weekday: 1, hour: 1 }, ISTANBUL), { line: "Monday 01:00 your time · Sunday 22:00 UTC", rounded: false });
  // Monday 00:00 in Newfoundland (UTC−03:30) is Monday 03:30 UTC: 04:00 UTC, so Monday 00:30 there.
  assert.deepEqual(timeLine("weekly", { weekday: 1, hour: 0 }, NEWFOUNDLAND), { line: "Monday 00:30 your time · Monday 04:00 UTC", rounded: true });
  assert.deepEqual(timeLine("daily", { weekday: null, hour: 9 }, NEPAL), { line: "08:45 your time · 03:00 UTC", rounded: true });
});

test("saving a routine's time unchanged keeps its UTC hour in every zone", () => {
  for (let zone = -720; zone <= 840; zone += 15) {
    for (let weekday = 0; weekday < 7; weekday++) {
      for (let hour = 0; hour < 24; hour++) {
        const shown = sheetSlot("weekly", { weekday, hour }, zone);
        assert.deepEqual(toUTC("weekly", shown, zone), { weekday, hour }, `zone ${zone}, ${weekday} ${hour}`);
        const daily = sheetSlot("daily", { weekday: null, hour }, zone);
        assert.deepEqual(toUTC("daily", daily, zone), { weekday: null, hour }, `zone ${zone}, ${hour}`);
      }
    }
  }
  assert.deepEqual(sheetSlot("daily", { weekday: null, hour: 3 }, INDIA), { weekday: null, hour: 8 });
  assert.deepEqual(sheetSlot("daily", { weekday: null, hour: 3 }, CHATHAM), { weekday: null, hour: 16 });
});

const draft = (change: Partial<RoutineDraft> = {}): RoutineDraft => ({ ...emptyDraft(PROJECT), title: "Nightly sweep", brief: "Update dependencies.", ...change });

test("the sheet sends exactly the options Rust and the server take", () => {
  assert.deepEqual(routineConfig(draft({ title: "  Nightly sweep ", brief: "\n Update.\nRun the checks.\t" }), NEW_YORK, null),
    { cadence: "daily", hour: 14, title: "Nightly sweep", brief: "Update.\nRun the checks." });
  assert.deepEqual(routineConfig(draft({ cadence: "weekly", weekday: 1, hour: 1 }), ISTANBUL, "dependencies"),
    { cadence: "weekly", weekday: 0, hour: 22, title: "Nightly sweep", brief: "Update dependencies.", preset: "dependencies" });
  // A daily schedule carries no weekday, whatever the sheet held.
  assert.ok(!("weekday" in routineConfig(draft({ weekday: 3 }), 0, null)));
});

test("the sheet's checks say what's wrong in words", () => {
  const projects = [PROJECT];
  assert.equal(draftProblem(draft(), projects, 0), null);
  assert.equal(draftProblem(draft({ project: R1 }), projects, 0), "Choose the project it makes requests in.");
  assert.equal(draftProblem(draft({ title: "   " }), projects, 0), "Give it a title: the title of each request it makes.");
  assert.equal(draftProblem(draft({ title: "t".repeat(201) }), projects, 0), "Keep the title to 200 characters.");
  assert.equal(draftProblem(draft({ title: "😀".repeat(200) }), projects, 0), null, "characters, not UTF-16 units");
  assert.equal(draftProblem(draft({ title: "Two\nlines" }), projects, 0), "Keep the title on one line.");
  assert.equal(draftProblem(draft({ brief: " \n" }), projects, 0), "Say what the agent should do each time.");
  assert.equal(draftProblem(draft({ brief: "b".repeat(3_001) }), projects, 0), "Keep the brief to 3,000 characters.");
  assert.equal(draftProblem(draft({ brief: "a\u0007b" }), projects, 0), "The brief holds a character that can’t be saved. Take it out.");
  assert.equal(draftProblem(draft({ brief: "Line one\n\tLine two" }), projects, 0), null);
  assert.equal(draftProblem(draft({ hour: 24 }), projects, 0), "Choose the hour it runs.");
  assert.equal(draftProblem(draft({ cadence: "weekly", weekday: 7 }), projects, 0), "Choose the day it runs.");
  assert.equal(draftProblem(draft({ brief: "\"".repeat(3_000) }), projects, 0), "The brief is too long once saved. Shorten it a little.");
});

const row = (change: Record<string, unknown> = {}) => ({
  id: R1, kind: "schedule", enabled: true, owner: ME, ownerName: "Ada", autoStart: null,
  config: { cadence: "weekly", weekday: 0, hour: 22, preset: "dependencies", title: "Nightly sweep", brief: "Update dependencies.\nRun the checks." },
  ...change,
});
const team = (change: Partial<TeamBots> = {}): TeamBots => ({
  share: SHARE, teamTitle: "Northwind", role: "editor", routines: [], agents: [], pause: null, canEdit: true, problems: [], ...change,
});
const routine = (change: Record<string, unknown> = {}): Routine => parseRoutines({ triggers: [row(change)], events: [] }, link).routines[0]!;

test("routines keep their owner and schedule; the list still keeps no brief", () => {
  const r = routine();
  assert.equal(r.owner, ME);
  assert.deepEqual(r.schedule, { cadence: "weekly", hour: 22, weekday: 0, preset: "dependencies" });
  assert.ok(!JSON.stringify(r).includes("Run the checks"));
  assert.deepEqual(scheduleOf({ cadence: "cron", cron: " 30 8 * * 1-5 " }), { cadence: "cron", cron: "30 8 * * 1-5", preset: null });
  assert.equal(scheduleOf({ cadence: "weekly", hour: 9 }), null);
  assert.equal(scheduleOf({ cadence: "daily", hour: 24 }), null);
  assert.equal(routine({ kind: "webhook", config: { title: "Deploy", brief: "x" } }).schedule, null);
});

test("who may change, resume or delete a routine here follows the server's rule", () => {
  assert.deepEqual(routineRights(routine(), team(), ME), { edit: "change", resume: false, remove: true, why: null });
  assert.deepEqual(routineRights(routine({ enabled: false }), team(), ME), { edit: "change", resume: true, remove: true, why: null });
  // Someone else's: only the team's owner.
  assert.deepEqual(routineRights(routine({ owner: OTHER }), team(), ME),
    { edit: null, resume: false, remove: false, why: "Only its owner or the team’s owner changes it." });
  assert.equal(routineRights(routine({ owner: OTHER, enabled: false }), team({ role: "owner" }), ME).resume, true);
  // Viewers get nothing; webhooks, cron and auto-start stay on the web.
  assert.deepEqual(routineRights(routine(), team({ canEdit: false }), ME), { edit: null, resume: false, remove: false, why: null });
  assert.equal(routineRights(routine({ kind: "webhook", config: { title: "D", brief: "x" } }), team(), ME).why, "Webhook routines are changed on the web.");
  assert.deepEqual(routineRights(routine({ config: { cadence: "cron", cron: "0 9 * * 1", title: "C", brief: "x" } }), team(), ME),
    { edit: "view", resume: false, remove: true, why: "This schedule was written as cron on the web." });
  assert.deepEqual(routineRights(routine({ enabled: false, autoStart: { target: "cloud", capMilli: 200000 } }), team({ role: "owner" }), ME),
    { edit: null, resume: false, remove: true, why: "It runs by itself, so it’s changed on the web." });
  assert.equal(routineRights(routine(), team(), null).edit, null, "no account id, no claim of ownership");
});

test("the sheet reads a routine's brief from the server and fills in the person's time", () => {
  const answer = { triggers: [row({ id: R1.toUpperCase() })], events: [] };
  const form = routineForm(answer, R1);
  assert.deepEqual(form, {
    title: "Nightly sweep", brief: "Update dependencies.\nRun the checks.", enabled: true, runsByItself: false,
    schedule: { cadence: "weekly", hour: 22, weekday: 0, preset: "dependencies" },
  });
  assert.deepEqual(draftOf(form, PROJECT, ISTANBUL),
    { project: PROJECT, title: "Nightly sweep", brief: "Update dependencies.\nRun the checks.", cadence: "weekly", weekday: 1, hour: 1 });
  // Resume sends the routine back as it is, the web's preset included.
  assert.deepEqual(configOf(form), { cadence: "weekly", weekday: 0, hour: 22, title: "Nightly sweep", brief: "Update dependencies.\nRun the checks.", preset: "dependencies" });
  assert.equal(routineForm({ triggers: [row({ autoStart: { target: "runners" } })] }, R1).runsByItself, true);
  const cron = routineForm({ triggers: [row({ config: { cadence: "cron", cron: "0 9 * * 1", title: "C", brief: "x" } })] }, R1);
  assert.equal(configOf(cron), null);
  assert.deepEqual(draftOf(cron, PROJECT, 0), { ...emptyDraft(PROJECT), title: "C", brief: "x" });
  assert.throws(() => routineForm({ triggers: [] }, R1), { reason: "routine_not_found" });
  assert.throws(() => routineForm({ triggers: [row({ kind: "webhook" })] }, R1), { reason: "invalid_answer" });
  assert.throws(() => routineForm({}, R1), { reason: "invalid_answer" });
});

test("the server's refusals of a save read in words", () => {
  assert.equal(botRefusal({ reason: "trigger_owner_only" }), "Only its owner or the team’s owner changes it.");
  assert.equal(botRefusal({ reason: "trigger_auto_start_owner_only" }), "Only the team’s owner changes whether it runs by itself. Change it on the web.");
  assert.equal(botRefusal({ reason: "too_many_triggers" }), "This project already has 10 schedule routines. Delete one first.");
  assert.equal(botRefusal({ reason: "secret_in_text" }), "The title or brief looks like it holds a secret. Take it out, then save again.");
  assert.equal(botRefusal({ reason: "trigger_not_found" }), "This routine is gone. Refresh to see the team’s bots.");
  assert.equal(botRefusal({ reason: "project_not_found" }), "That project isn’t in the team any more. Refresh and choose another.");
});
