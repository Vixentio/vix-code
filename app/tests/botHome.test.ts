import assert from "node:assert/strict";
import { test } from "node:test";

import { cadenceWord, homeStateLine, parseLocalBot, readSources, scheduleRows, shortAge, type LocalBot } from "../src/model/localBots.ts";

const at = (h: number, m = 0, day = 19) => new Date(2026, 11, day, h, m).getTime();

function bot(extra: Record<string, unknown> = {}): LocalBot {
  const parsed = parseLocalBot({
    id: "6F1C2E9A-2B47-4C8E-9C1D-0A3B4C5D6E7F", name: "Morning brief", purpose: "", instructions: "", sources: [],
    schedule: { cadence: "weekdays", hour: 9, minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
    state: "idle", unread: 0, runsToday: 1, ...extra,
  });
  assert.ok(parsed);
  return parsed;
}

test("a short age reads now, minutes, hours and days, then a date", () => {
  const now = at(12, 0);
  assert.equal(shortAge(now - 20_000, now), "now");
  assert.equal(shortAge(now, now), "now");
  assert.equal(shortAge(now + 60_000, now), "now");
  assert.equal(shortAge(now - 18 * 60_000, now), "18m");
  assert.equal(shortAge(now - 2 * 3_600_000 - 59 * 60_000, now), "2h");
  assert.equal(shortAge(now - 3 * 86_400_000, now), "3d");
  assert.equal(shortAge(at(12, 0, 2), now), "Dec 2");
});

test("the cadence in a few words, for a row's right edge", () => {
  assert.equal(cadenceWord({ cadence: "manual", hour: null, minute: null }), "When you ask");
  assert.equal(cadenceWord({ cadence: "hourly", hour: null, minute: 0 }), "Every hour");
  assert.equal(cadenceWord({ cadence: "hourly", hour: null, minute: 30 }), "Every hour at :30");
  assert.equal(cadenceWord({ cadence: "daily", hour: 14, minute: 0 }), "Daily 14:00");
  assert.equal(cadenceWord({ cadence: "weekdays", hour: 9, minute: 5 }), "Weekdays 09:05");
});

test("the schedule's rows: when, quiet hours and the cap with today's count", () => {
  assert.deepEqual(scheduleRows(bot()), [
    { label: "Runs", value: "Weekdays 09:00" },
    { label: "Quiet hours", value: "22:00 to 08:00" },
    { label: "Daily cap", value: "2 runs, 1 today" },
  ]);
  assert.equal(scheduleRows(bot({ dailyCap: 1, runsToday: 0 }))[2]!.value, "1 run, 0 today");
});

test("the home's state line: on with its next run, running, waiting, off and a held run", () => {
  const now = at(12, 0);
  assert.deepEqual(homeStateLine(bot({ nextRunAt: at(9, 0, 20) }), now), { word: "On · next run tomorrow 09:00", tone: "review" });
  assert.deepEqual(homeStateLine(bot({ nextRunAt: at(14, 0) }), now), { word: "On · next run 14:00", tone: "review" });
  assert.deepEqual(homeStateLine(bot({ state: "running", nextRunAt: at(14, 0) }), now), { word: "Running now", tone: "running" });
  assert.deepEqual(homeStateLine(bot({ state: "running", queued: true }), now), { word: "Waiting to run", tone: "waiting" });
  assert.deepEqual(homeStateLine(bot({ enabled: false, nextRunAt: at(14, 0) }), now), { word: "Off", tone: "draft" });
  assert.deepEqual(homeStateLine(bot({ state: "held", lastOutcome: "quietHours", nextRunAt: at(8, 0, 20) }), now),
    { word: "Waiting for quiet hours to end · next run tomorrow 08:00", tone: "waiting" });
  assert.deepEqual(homeStateLine(bot({ schedule: { cadence: "manual" } }), now), { word: "On · runs when you ask", tone: "review" });
});

test("what a run read, as one entry per readable source with its kind", () => {
  assert.deepEqual(readSources([
    { kind: "git", state: "ready" }, { kind: "github", state: "ready", scope: "you" }, { kind: "vercel", state: "notSignedIn" },
    { kind: "connector", name: "Slack", state: "notConnected" }, { kind: "vixentio", state: "ready" },
  ]), [
    { kind: "git", word: "git", brand: "git" },
    { kind: "github", word: "GitHub: what waits on you", brand: "github" },
    { kind: "vixentio", word: "Your requests here", brand: null },
  ]);
});

test("read chips use the account’s mark where available and keep the link icon otherwise", () => {
  assert.deepEqual(readSources([
    { kind: "account", state: "ready", toolkit: "gmail", detail: "23 mails" },
    { kind: "account", state: "ready", toolkit: "googlecalendar" },
    { kind: "account", state: "ready", toolkit: "notion" },
    { kind: "account", state: "ready", toolkit: "linear" },
    { kind: "account", state: "ready", toolkit: "outlook" },
    { kind: "account", state: "ready", toolkit: "slack" },
    { kind: "account", state: "ready" },
  ]), [
    { kind: "account", word: "Gmail: 23 mails", brand: "gmail" },
    { kind: "account", word: "Google Calendar", brand: "googleCalendar" },
    { kind: "account", word: "Notion", brand: "notion" },
    { kind: "account", word: "Linear", brand: "linear" },
    { kind: "account", word: "Outlook", brand: "outlook" },
    { kind: "account", word: "Slack", brand: null },
    { kind: "account", word: "Connected account", brand: null },
  ]);
});
