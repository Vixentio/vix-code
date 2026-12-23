import assert from "node:assert/strict";
import { test } from "node:test";

import { activityClearable, activitySections } from "../src/ui/activity.ts";
import type { InboxItem } from "../src/ui/selectors.ts";
import type { LocalBot } from "../src/model/localBots.ts";

const ask = (id: string, group: InboxItem["group"], at?: number): InboxItem => ({
  id, group, title: id, project: "acme", asked: "asks", action: "Open", target: { kind: "request", request: "r1", thread: null },
  ...(at === undefined ? {} : { at }),
});
const bot = (id: string, unread: number, lastRunAt: number | null = null) => ({ id, name: id, unread, lastRunAt }) as unknown as LocalBot;

test("Activity lists what waits on you, then bots with news, then finished work, newest first in each", () => {
  const sections = activitySections(
    [ask("q", "questions", 10), ask("p", "plans", 30), ask("s", "stopped"), ask("rev", "reviews", 20), ask("h", "host"), ask("rev2", "reviews", 40)],
    [bot("quiet", 0, 99), bot("brief", 2, 50)],
  );
  assert.deepEqual(sections.map((section) => [section.group, section.label, section.rows.map((row) => row.id)]), [
    // Undated asks (a stop, this Mac's asks) keep their order after the dated ones.
    ["waiting", "Waiting on you", ["p", "q", "s", "h"]],
    // Only a bot that wrote since it was last opened.
    ["bots", "Bots", ["bot:brief"]],
    ["finished", "Finished", ["rev2", "rev"]],
  ]);
  assert.equal(sections[1]!.rows[0]!.at, 50);
});

test("an empty group isn't listed; nothing at all is an empty list", () => {
  assert.deepEqual(activitySections([], [bot("quiet", 0)]), []);
  assert.deepEqual(activitySections([ask("rev", "reviews", 1)], []).map((section) => section.group), ["finished"]);
});

test("mark as seen takes off what needs no answer: finished work, stops and bots' news; questions and plans stay", () => {
  const sections = activitySections([ask("q", "questions", 1), ask("p", "plans"), ask("s", "stopped"), ask("rev", "reviews", 2), ask("h", "host")],
    [bot("brief", 1)]);
  assert.deepEqual(activityClearable(sections), { done: ["s", "rev"], bots: ["brief"] });
  assert.deepEqual(activityClearable(activitySections([ask("q", "questions")], [])), { done: [], bots: [] });
});
