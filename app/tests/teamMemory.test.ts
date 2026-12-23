import assert from "node:assert/strict";
import { test } from "node:test";

import {
  authorWord, deciderWord, draftProblem, earlierWord, editDraft, EMPTY_DRAFT, hiddenNote, kindWord, mayWrite, memoryGroups, memoryNotOnServer, memoryWords,
  parseMemoryFeature,
  parseMemoryItem, parseTeamMemory, planMemoryLines, proposeBody, proposeOutcome, reasonWord, withItem, type MemoryItem,
} from "../src/model/teamMemory.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const OLIVE = "00000000-0000-4000-a000-0000000000a1";
const MIRA = "00000000-0000-4000-a000-0000000000a2";
const I = (n: number) => `6c1d2e3f-4a5b-4c6d-8e7f-${String(n).padStart(12, "0")}`;

const row = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: I(n), kind: "fact", topic: "command", text: "Tests run with npm test", state: "saved", agent: "claude-code", model: "claude-sonnet-5-5",
  createdAt: `2026-12-${String(10 + n).padStart(2, "0")}T10:00:00Z`, seen: 3, mayDecide: false, ...overrides,
});

const answer = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  memory: { full: true, items, counts: { saved: 4, asked: 2 }, ...extra },
  protocol: { version: 1, minimum: 1, capabilities: ["workV1", "runV1", "memoryBrainV1", "memoryComputerRunsV1", "teamMemoryWriteV1"] },
});

test("a project's memory reads people's and agents' items, each once, and the server's words", () => {
  const memory = parseTeamMemory(answer([
    row(1),
    row(2, { author: "person", proposedBy: OLIVE.toUpperCase(), agent: null, kind: "rule", topic: "command", state: "asked", reason: "proposed",
      mayWithdraw: true, links: [{ kind: "item", id: I(1), relation: "supersedes" }] }),
    row(1, { text: "again" }),
    row(3, { kind: "work_log", topic: null, text: "Fixed the login form" }),
    row(4, { state: "forgotten" }), row(5, { kind: "note" }), { id: "nope" }, null,
    row(6, { text: null, rationale: "x", anchors: { paths: ["src/app.ts", 7, ""], components: [], other: ["x"] } }),
  ]));
  assert.deepEqual(memory.items.map((item) => item.id), [I(1), I(2), I(3), I(6)]);
  const [agent, person, log, hidden] = memory.items as [MemoryItem, MemoryItem, MemoryItem, MemoryItem];
  assert.equal(agent.author, "agent");
  assert.equal(agent.agent, "claudeCode");
  assert.equal(person.author, "person");
  assert.equal(person.proposedBy, OLIVE);
  // A rule has no topic; the change it makes is named.
  assert.equal(person.topic, null);
  assert.equal(person.supersedes, I(1));
  assert.equal(person.mayWithdraw, true);
  assert.equal(log.kind, "work_log");
  assert.equal(hidden.text, null);
  assert.deepEqual(hidden.anchors, { paths: ["src/app.ts"], components: [], routes: [] });
  assert.deepEqual(memory.counts, { saved: 4, asked: 2 });
  assert.ok(memory.capabilities.includes("teamMemoryWriteV1"));
  assert.deepEqual(parseTeamMemory(null), { items: [], counts: { saved: 0, asked: 0 }, full: false, capabilities: [] });
});

test("the page groups what waits, the team's memory, run logs and earlier items", () => {
  const { items } = parseTeamMemory(answer([
    row(1, { kind: "fact", topic: "pitfall" }), row(2, { kind: "rule", topic: null }), row(3, { topic: "convention" }), row(4, { state: "asked" }),
    row(5, { state: "asked" }), row(6, { kind: "work_log", topic: null }), row(7, { state: "undone" }), row(8, { state: "dismissed", withdrawn: true }),
  ]));
  const groups = memoryGroups(items);
  assert.deepEqual(groups.waiting.map((i) => i.id), [I(5), I(4)]);
  assert.deepEqual(groups.saved.map((i) => i.id), [I(2), I(3), I(1)]);
  assert.deepEqual(groups.logs.map((i) => i.id), [I(6)]);
  assert.deepEqual(groups.earlier.map((i) => [i.id, earlierWord(i)]), [[I(8), "Withdrawn"], [I(7), "Retired"]]);
});

test("items say what they are, who wrote them and why they wait", () => {
  const { items } = parseTeamMemory(answer([row(1), row(2, { author: "person", proposedBy: OLIVE, agent: null, kind: "rule", decidedBy: MIRA }),
    row(3, { author: "person", proposedBy: MIRA }), row(4, { agent: "gemini", reason: "contradicts" }), row(5, { agent: "something-new" })]));
  const names = { [OLIVE]: "Olive Park" };
  assert.deepEqual(items.map((i) => kindWord(i)), ["Command", "Rule", "Command", "Command", "Command"]);
  assert.equal(kindWord({ kind: "fact", topic: null }), "Fact");
  assert.equal(kindWord({ kind: "work_log", topic: null }), "Work log");
  assert.deepEqual(items.map((i) => authorWord(i, names, MIRA)), ["Claude Code", "Olive Park", "You", "Gemini CLI", "An agent"]);
  assert.equal(authorWord(items[1]!, {}, null), "A teammate");
  assert.equal(deciderWord(items[1]!, names, MIRA), "you");
  assert.equal(deciderWord(items[0]!, names, MIRA), null);
  assert.equal(reasonWord(items[3]!), "Disagrees with a saved item");
  assert.equal(reasonWord(items[0]!), null);
});

test("a decision's or proposal's answer goes in the list, and a saved change retires what it changes", () => {
  const { items } = parseTeamMemory(answer([row(1), row(2)]));
  const changed = parseMemoryItem({ item: row(3, { author: "person", proposedBy: OLIVE, links: [{ kind: "item", id: I(1), relation: "supersedes" }] }) })!;
  const next = withItem(items, changed);
  assert.deepEqual(next.map((i) => [i.id, i.state]), [[I(3), "saved"], [I(1), "superseded"], [I(2), "saved"]]);
  const asked = parseMemoryItem({ item: row(4, { state: "asked", links: [{ kind: "item", id: I(2), relation: "supersedes" }] }) })!;
  assert.deepEqual(withItem(items, asked).map((i) => i.state), ["asked", "saved", "saved"]);
  const decided = parseMemoryItem({ item: row(2, { state: "undone" }) })!;
  assert.deepEqual(withItem(items, decided).map((i) => [i.id, i.state]), [[I(1), "saved"], [I(2), "undone"]]);
  assert.equal(parseMemoryItem({}), null);
});

test("a person's fact or rule is checked, then sent in the form Rust checks", () => {
  assert.equal(draftProblem(EMPTY_DRAFT), "Write the fact.");
  assert.equal(draftProblem({ ...EMPTY_DRAFT, kind: "rule", text: "  \n " }), "Write the rule.");
  assert.equal(draftProblem({ ...EMPTY_DRAFT, text: "é".repeat(501) }), "Keep it to 500 characters.");
  assert.equal(draftProblem({ ...EMPTY_DRAFT, text: "ok", rationale: "x".repeat(501) }), "Keep the reason to 500 characters.");
  assert.equal(draftProblem({ ...EMPTY_DRAFT, text: "é".repeat(500) }), null);
  assert.deepEqual(proposeBody({ kind: "fact", topic: "command", text: " Tests run\nwith  npm test ", rationale: " ", supersedes: null }, I(9), SHARE, PROJECT),
    { item: I(9), share: SHARE, project: PROJECT, kind: "fact", text: "Tests run with npm test", topic: "command" });
  // A rule never carries a topic; a change names what it changes.
  assert.deepEqual(proposeBody({ kind: "rule", topic: "command", text: "Keep commits small", rationale: "Easier review", supersedes: I(1) }, I(9), SHARE, PROJECT),
    { item: I(9), share: SHARE, project: PROJECT, kind: "rule", text: "Keep commits small", rationale: "Easier review", supersedes: I(1) });
  const { items } = parseTeamMemory(answer([row(1, { rationale: "From the README" })]));
  assert.deepEqual(editDraft(items[0]!), { kind: "fact", topic: "command", text: "Tests run with npm test", rationale: "From the README", supersedes: I(1) });
});

test("writing waits for the server's word and a role that may", () => {
  const memory = parseTeamMemory(answer([]));
  assert.ok(mayWrite(memory, "owner") && mayWrite(memory, "editor"));
  assert.ok(!mayWrite(memory, "commenter") && !mayWrite(memory, "viewer") && !mayWrite(memory, null));
  // An older server reads and decides, but its people can't write.
  assert.ok(!mayWrite(parseTeamMemory({ memory: { items: [] }, protocol: { capabilities: ["memoryBrainV1"] } }), "owner"));
  assert.ok(!mayWrite(null, "owner"));
  // The rollout's answer: off keeps everyone out; on, or not known (an older server), leaves it to the role.
  assert.ok(!mayWrite(memory, "owner", false) && mayWrite(memory, "owner", true) && mayWrite(memory, "editor", null));
  assert.equal(proposeOutcome("owner"), "Saved for the team at once.");
  assert.equal(proposeOutcome("editor"), "Waits for an approver to save it for the team.");
});

test("the rollout's answer is on, off or not known", () => {
  assert.equal(parseMemoryFeature({ on: true }), true);
  assert.equal(parseMemoryFeature({ on: false }), false);
  assert.equal(parseMemoryFeature({ on: null }), null);
  assert.equal(parseMemoryFeature({ on: "yes" }), null);
  assert.equal(parseMemoryFeature(null), null);
  assert.equal(memoryWords({ reason: "feature_off" }), "Team memory isn’t on for your account yet.");
});

test("what the person doesn't read in full is said by its real reason", () => {
  const full = parseTeamMemory({ memory: { full: true, items: [] } });
  const partial = parseTeamMemory({ memory: { full: false, items: [] } });
  // Reading everything, or the owner, who reads every item in full even when the project doesn't share code: no note.
  assert.equal(hiddenNote(full, "editor"), null);
  assert.equal(hiddenNote(partial, "owner"), null);
  // An editor lacks code access only because the project doesn't share code with the team.
  assert.equal(hiddenNote(partial, "editor"),
    "Facts and rules from teammates’ runs are left out, and run logs show without their files, because this project doesn’t share code with the team.");
  // Commenters and viewers never get code access.
  for (const role of ["commenter", "viewer", null]) {
    assert.equal(hiddenNote(partial, role),
      "Facts and rules from teammates’ runs are left out, and run logs show without their files, because your role doesn’t include the project’s code.");
  }
  assert.equal(hiddenNote(null, "editor"), null);
});

test("every refusal reads in plain words, and an older server's leaves the page out", () => {
  for (const code of ["invalid_memory", "memory_secret", "too_many_proposals", "feature_off", "memory_not_found", "memory_not_allowed", "memory_state",
    "memory_duplicate", "team_role_not_allowed", "rate_limited", "team_agents_paused", "update_required", "unknown_action", "something_new"]) {
    const words = memoryWords({ reason: code });
    assert.ok(words.length > 10 && !/[!—]/.test(words) && !words.includes(code), code);
  }
  assert.equal(memoryWords({ reason: "memory_secret" }), "This looks like it holds a secret. Take it out, then try again.");
  assert.ok(memoryNotOnServer({ reason: "unknown_action" }) && memoryNotOnServer({ reason: "notAllowed" }));
  assert.ok(!memoryNotOnServer({ reason: "feature_off" }));
});

test("the planner gets the saved facts and rules in words, never paths or what waits", () => {
  const { items } = parseTeamMemory(answer([
    row(1, { anchors: { paths: ["src/secret/place.ts"], components: ["LoginForm"], routes: ["/login"] } }),
    row(2, { kind: "rule", topic: null, text: "Keep commits small" }), row(3, { state: "asked" }), row(4, { kind: "work_log", topic: null }), row(5, { text: null }),
  ]));
  assert.deepEqual(planMemoryLines(items), [
    { category: "rule", text: "Keep commits small", components: [], routes: [] },
    { category: "command", text: "Tests run with npm test", components: ["LoginForm"], routes: ["/login"] },
  ]);
  assert.ok(!JSON.stringify(planMemoryLines(items)).includes("src/secret"));
});
