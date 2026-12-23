import assert from "node:assert/strict";
import { test } from "node:test";

import { byTeam, currentWork, teams, workAttention, workItems } from "../src/model/work.ts";

test("work rows keep what the list shows and drop what's malformed or archived", () => {
  const items = workItems({ work: [
    { id: "w1", share: "s1", title: "Revenue chart polish", state: "in_progress", projectName: "web", teamTitle: "Acme", updatedAt: "2026-12-17T10:00:00Z", brief: "not shown" },
    { id: "w2", share: "s1", title: "  ", state: "draft", teamTitle: "Acme", createdAt: "2026-12-16T10:00:00Z" },
    { id: "w3", title: "Archived", state: "closed", archived: true },
    { title: "No id", state: "draft" },
    { id: "w4", title: 7, state: "draft" },
  ], protocol: 1 });
  assert.deepEqual(items.map((i) => [i.id, i.title, i.updatedAt]), [["w1", "Revenue chart polish", "2026-12-17T10:00:00Z"], ["w2", "Untitled request", "2026-12-16T10:00:00Z"]]);
  assert.deepEqual(workItems({ error: "x" }), []);
});

test("work rows keep the request's words, who asked and when, and its next step, bounded", () => {
  const ada = "AAAA0000-AAAA-4AAA-8AAA-000000000001";
  const [item, bare] = workItems({ work: [
    { id: "w1", share: "s1", title: "Chart", state: "needs_review", brief: "  Use the **new** tokens.  ", createdBy: ada,
      createdByName: "Ada Park", createdAt: "2026-12-17T09:00:00Z", updatedAt: "2026-12-17T10:00:00Z",
      stateChangedAt: "2026-12-17T09:30:00Z", nextAction: " Review the colours ", nextActionOwnerName: "Jun Ortiz",
      audience: { kind: "restricted", people: [ada] } },
    { id: "w2", title: "Bare", state: "draft", brief: 7, createdBy: "not an id", audience: { kind: "team" }, nextAction: "" },
  ] });
  assert.deepEqual(item, {
    id: "w1", share: "s1", title: "Chart", state: "needs_review", projectName: "", teamTitle: "", updatedAt: "2026-12-17T10:00:00Z",
    brief: "Use the **new** tokens.", createdBy: ada.toLowerCase(), createdByName: "Ada Park", createdAt: "2026-12-17T09:00:00Z",
    stateChangedAt: "2026-12-17T09:30:00Z", nextAction: "Review the colours", nextActionOwner: "Jun Ortiz", restricted: true,
  });
  assert.equal(bare?.brief, "");
  assert.equal(bare?.createdBy, null);
  assert.equal(bare?.createdByName, "");
  assert.equal(bare?.nextAction, "");
  assert.equal(bare?.restricted, false);
  const long = workItems({ work: [{ id: "w3", title: "Long", state: "draft", brief: "x".repeat(30_000) }] })[0];
  assert.equal(long?.brief?.length, 20_000);
});

test("teams and grouping", () => {
  assert.deepEqual(teams({ teams: [{ share: "s1", title: "Acme", role: "editor", unread: 3 }, { title: "No share" }] }), [{ share: "s1", title: "Acme", role: "editor" }]);
  const groups = byTeam(workItems({ work: [
    { id: "a", title: "Old", state: "draft", teamTitle: "Acme", updatedAt: "2026-12-10T00:00:00Z" },
    { id: "b", title: "New", state: "draft", teamTitle: "Beta", updatedAt: "2026-12-17T00:00:00Z" },
    { id: "c", title: "Mid", state: "draft", teamTitle: "Acme", updatedAt: "2026-12-12T00:00:00Z" },
  ] }));
  assert.deepEqual(groups.map((g) => [g.team, g.items.map((i) => i.id)]), [["Beta", ["b"]], ["Acme", ["c", "a"]]]);
});

test("each team lists what needs someone first, then what runs, then the rest, newest first within each", () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`;
  const groups = byTeam(workItems({ work: [
    { id: "draft", title: "d", state: "draft", teamTitle: "Acme", updatedAt: at(17) },
    { id: "done", title: "p", state: "delivered", teamTitle: "Acme", updatedAt: at(16) },
    { id: "run", title: "r", state: "in_progress", teamTitle: "Acme", updatedAt: at(15) },
    { id: "review", title: "v", state: "needs_review", teamTitle: "Acme", updatedAt: at(10) },
    { id: "input", title: "i", state: "needs_input", teamTitle: "Acme", updatedAt: at(12) },
    { id: "ready", title: "y", state: "ready", teamTitle: "Acme", updatedAt: at(14) },
  ] }));
  assert.deepEqual(groups.map((g) => [g.team, g.items.map((i) => i.id)]), [["Acme", ["input", "review", "run", "ready", "draft", "done"]]]);
  assert.deepEqual(["needs_input", "changes_requested", "needs_review", "failed"].map(workAttention), Array(4).fill("needs"));
  assert.deepEqual(["in_progress", "ready"].map(workAttention), ["running", "running"]);
  assert.deepEqual(["draft", "delivered", "accepted", "closed", "cancelled", "something_new"].map(workAttention), Array(6).fill("rest"));
});

test("an open team request follows the list's newer read of it, and keeps the one it opened with when the list drops it", () => {
  const opened = workItems({ work: [{ id: "w1", share: "s1", title: "Chart", state: "draft" }] })[0]!;
  const newer = workItems({ work: [{ id: "w1", share: "s1", title: "Chart", state: "in_progress", brief: "Now running" }] });
  assert.equal(currentWork(newer, opened).state, "in_progress");
  assert.equal(currentWork([], opened), opened);
  const otherTeam = workItems({ work: [{ id: "w1", share: "s2", title: "Elsewhere", state: "closed" }] });
  assert.equal(currentWork(otherTeam, opened), opened);
});
