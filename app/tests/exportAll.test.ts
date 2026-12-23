import assert from "node:assert/strict";
import { test } from "node:test";

import { exportIndex, requestFile, requestText } from "../src/model/exportAll.ts";
import type { Request } from "../src/model/request.ts";
import type { ChatItem } from "../src/model/thread.ts";

const items: ChatItem[] = [
  { kind: "you", id: "1", text: "Add a logout button" },
  { kind: "tool", id: "2", summary: "Read `App.tsx`", succeeded: true },
  { kind: "tool", id: "3", summary: "Run npm test", succeeded: false },
  { kind: "agent", id: "4", text: "Done.\n\nIt’s in the header." },
];
const request = (change: Partial<Request> = {}) => ({
  id: "r1", projectId: "p", projectName: "Web", instruction: "Add a logout button", title: "Çıkış düğmesi / ekle!", createdAt: 0, updatedAt: 60_000,
  phase: "running", mode: "auto", followed: null, handoffs: [], interactionId: null, proposal: null, planError: null, notes: "Ask Ada first",
  lanes: [{ name: "Agent", slug: "agent", threadId: "t1", started: true, thread: { id: "t1", items: items.slice(3), task: null, createdAt: 0, updatedAt: 0 } }],
  ...change,
}) as unknown as Request;

test("a request's file has the words, the notes and the whole conversation, steps as one list", () => {
  const text = requestText(request(), { t1: items });
  assert.match(text, /^# Çıkış düğmesi \/ ekle!\n\n- Project: Web\n- Started: 1970-01-01T00:00:00\.000Z\n/);
  assert.match(text, /## What was asked\n\nAdd a logout button\n\n## Your notes\n\nAsk Ada first\n\n## Agent \(/);
  assert.match(text, /\*\*You:\*\* Add a logout button\n\n- Read `App\.tsx`\n- Run npm test \(failed\)\n\n\*\*[^:]+:\*\* Done\.\n\nIt’s in the header\.\n$/);
});

test("a history that can't be read is said, with what's still in hand", () => {
  const text = requestText(request(), { t1: null });
  assert.match(text, /couldn’t be read from this computer\.\n\n\*\*[^:]+:\*\* Done\./);
});

test("names are plain, numbered and allowed by Rust, whatever the title", () => {
  const allowed = /^requests\/[a-z0-9-]{1,80}\.md$/;
  assert.equal(requestFile(request(), 0), "requests/0001-cikis-dugmesi-ekle.md");
  for (const title of ["", "../../etc", "日本語", "a".repeat(300), "-- x --"]) assert.match(requestFile(request({ title }), 11), allowed, title);
  assert.equal(requestFile(request({ title: "日本語" }), 11), "requests/0012-request.md");
});

test("the index lists what's there and keeps a bot's account and folder out", () => {
  const bot = { id: "b", name: "Mail", purpose: "p", instructions: "i", project: { id: "p", name: "Web", root: "/Users/someone/web" }, sources: [{ kind: "app", toolkit: "gmail", account: "acct_1" }],
    schedule: { cadence: "daily", hour: 9, minute: 0 }, quiet: { from: "22:00", to: "07:00" }, dailyCap: 3, enabled: true };
  const files = exportIndex({ at: 0, requests: [request()], goals: [], bots: [bot] as never, lessons: [], commands: [], presets: [] });
  assert.deepEqual(files.map((file) => file.name), ["requests.json", "goals.json", "bots.json", "lessons.json", "commands.json", "presets.json", "readme.md"]);
  const all = files.map((file) => file.text).join("");
  assert.ok(!all.includes("/Users/") && !all.includes("acct_1"));
  assert.equal(JSON.parse(files[0]!.text)[0].file, requestFile(request(), 0));
});
