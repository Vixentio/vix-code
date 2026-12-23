import assert from "node:assert/strict";
import { test } from "node:test";

import { auditDetail, decided, didWhat, doer, ofProject, parseAudit, withOlder } from "../src/model/agentAudit.ts";

const WORK = "70000000-0000-4000-a000-00000000000a";
const OTHER = "70000000-0000-4000-a000-00000000000b";
const row = (seq: number, more: Record<string, unknown> = {}) => ({ seq, at: "2026-12-21T09:00:00Z", action: "bash", decision: "allowed", agent: "claude-code",
  command: "git", source: "mac", work: WORK, actorName: "Ada Park", sessionOwnerName: "Ada Park", subjectName: null, teamAgentName: null, ...more });

test("a page of the record reads newest first, and a row that isn't whole is left out", () => {
  const read = parseAudit({ rows: [row(1), row(3, { work: WORK.toUpperCase(), command: "git push origin" }), row(2, { action: "Bad action" }), { seq: 5 }, null, row(4, { at: "x" })], next: 1 })!;
  assert.deepEqual(read.rows.map((each) => each.seq), [3, 1]);
  assert.equal(read.next, 1);
  // Only a command's own word is ever read, never its arguments.
  assert.deepEqual([read.rows[0]!.work, read.rows[0]!.command], [WORK, null]);
  assert.equal(parseAudit({ rows: "x" }), null);
  assert.equal(parseAudit(null), null);
  const older = parseAudit({ rows: [row(1), row(0), { ...row(1), seq: 1 }], next: null })!;
  const more = withOlder({ rows: [read.rows[0]!], next: 3 }, { ...older, rows: older.rows.slice(0, 1) });
  assert.deepEqual([more.rows.map((each) => each.seq), more.next], [[3, 1], null]);
  assert.deepEqual(withOlder(more, more).rows.map((each) => each.seq), [3, 1]);
});

test("a row says who did what, for whom and where, in plain words", () => {
  const one = (more: Record<string, unknown> = {}) => parseAudit({ rows: [row(1, more)] })!.rows[0]!;
  const ran = one();
  assert.equal(`${doer(ran)} ${didWhat(ran)}`, "Claude Code ran git");
  assert.equal(auditDetail(ran), "for Ada Park · on a computer");
  // Refused or asked about, it didn't simply happen.
  assert.equal(didWhat(one({ decision: "denied", command: "curl" })), "tried to run curl");
  assert.equal(didWhat(one({ decision: "asked", action: "edit", command: null })), "asked to edit a file");
  const person = one({ agent: null, command: null, action: "group_member_added", subjectName: "Jun Lee", source: "server", work: null });
  assert.equal(`${doer(person)} ${didWhat(person)}`, "Ada Park added someone to a group");
  assert.equal(auditDetail(person), "about Jun Lee");
  const named = one({ teamAgentName: "Docs keeper", action: "connection_read", command: "search_docs", source: "mcp", sessionOwnerName: "Jun Lee" });
  assert.equal(`${doer(named)} ${didWhat(named)}`, "Docs keeper read through a connector (search_docs)");
  assert.equal(auditDetail(named), "for Ada Park · from a connected assistant · hosted by Jun Lee");
  // A word this app doesn't know, even one named like an object's own, reads as itself.
  const unknown = one({ action: "constructor", command: null, decision: "held_back" });
  assert.equal(didWhat(unknown), "constructor");
  assert.deepEqual([decided("denied").word, decided("asked").word, decided(unknown.decision).word], ["Refused", "Asked", "Held back"]);
});

test("a project's rows are the ones on requests this person can see in it", () => {
  const rows = parseAudit({ rows: [row(3), row(2, { work: OTHER }), row(1, { work: null })] })!.rows;
  const works = [{ id: WORK.toUpperCase(), project: "p1" }, { id: OTHER, project: "p2" }];
  assert.deepEqual(ofProject(rows, "P1", works).map((each) => each.seq), [3]);
  assert.deepEqual(ofProject(rows, null, works).map((each) => each.seq), [3, 2, 1]);
  assert.deepEqual(ofProject(rows, "p3", works), []);
});
