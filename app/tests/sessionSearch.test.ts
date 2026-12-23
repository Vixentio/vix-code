import assert from "node:assert/strict";
import { test } from "node:test";

import { placeKey } from "../src/model/history.ts";
import type { Request } from "../src/model/request.ts";
import {
  firstReading, indexCounts, indexState, indexWords, joinPages, laneHits, markedParts, messageWords, outsideHits, outsidePage, rankHits, requestFromSession,
  requestsIn, sinceTime, threadsIn, type SearchFilter,
} from "../src/model/sessionSearch.ts";
import { newThread, type Thread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";
import { SHORTCUTS, shortcutFor } from "../src/ui/shortcuts.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const S = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";
const ANY: SearchFilter = { scope: "all", agent: "any", since: "any" };
const request = (id: string, title: string, lanes: { threadId: string; agent?: string; name?: string }[], more: Partial<Request> = {}): Request =>
  ({ id, projectId: "p1", projectName: "acme", instruction: title, title, createdAt: 1, updatedAt: 1, lanes: lanes.map((lane) => ({ id: `l-${lane.threadId}`, name: "Lane", ...lane })), ...more }) as unknown as Request;
const thread = (id: string, updatedAt: number, items: Thread["items"]): Thread => ({ ...newThread(id, "p1", "acme", "start", 0), updatedAt, items });
const outside = (more: Record<string, unknown> = {}) => ({ agent: "claudeCode", session: S, title: "Refund rounding", project: PROJECT, place: "acme", messages: 12, updated: 50, whole: true,
  lines: [{ n: 3, you: true, at: 40, snippet: "why does a refund round down" }], ...more });

test("the scopes and filters choose what is read", () => {
  const requests = [request("r1", "One", [{ threadId: A, agent: "codex" }, { threadId: B }]), request("r2", "Two", [], { projectId: "p2" })];
  assert.deepEqual(requestsIn(requests, ANY).map((each) => each.id), ["r1", "r2"]);
  assert.deepEqual(requestsIn(requests, { ...ANY, scope: "project", project: "p2" }).map((each) => each.id), ["r2"]);
  assert.deepEqual(requestsIn(requests, { ...ANY, scope: "request", request: "r1" }).map((each) => each.id), ["r1"]);
  assert.deepEqual([...threadsIn(requests, "any")], [A, B]);
  assert.deepEqual([...threadsIn(requests, "codex")], [A]);
  assert.equal(sinceTime("any", 10), undefined);
  assert.equal(sinceTime("week", 8 * 86_400_000), 86_400_000);
});

test("a request still being planned is found by what was asked for", () => {
  const planning = request("r1", "Refunds", [], { instruction: "Plan the refund rounding change", updatedAt: 5 });
  const [hit] = laneHits([], [planning], {}, "refund rounding", ANY);
  assert.deepEqual([hit?.id, hit?.lines[0]?.snippet, hit?.whole, hit && messageWords(hit)], ["request:r1", "Plan the refund rounding change", true, ""]);
  assert.deepEqual(laneHits([], [planning], {}, "invoice", ANY), []);
  assert.deepEqual(laneHits([], [planning], {}, "refund", { agent: "codex" }), [], "the agent filter holds for it too");
  assert.deepEqual(laneHits([], [planning], {}, "refund", ANY, 6), [], "and the date");
  // Only its title says the words: listed without a line.
  assert.deepEqual(laneHits([], [request("r2", "Tax", [], { instruction: "Do it" })], {}, "tax", ANY)[0]?.lines, []);
});

test("sessions with the phrase come first, newest first in each half, and equal ones keep one order", () => {
  const at = (id: string, updated: number, whole: boolean) => ({ ...outsideHits({ sessions: [outside({ updated, whole })] }).hits[0]!, id });
  assert.deepEqual(rankHits([at("old", 1, true), at("apart", 9, false), at("b", 5, true), at("a", 5, true)], 10).map((hit) => hit.id), ["a", "b", "old", "apart"]);
  assert.equal(rankHits([at("x", 1, true), at("y", 2, true)], 1).length, 1);
});

test("the core's answers are checked before anything of them is shown", () => {
  const { hits, truncated } = outsideHits({ truncated: true, sessions: [
    outside(), outside({ session: "../../etc" }), outside({ agent: "nope!" }), outside({ title: 7, project: "../x", lines: [{ snippet: "no number" }, { n: 1, snippet: { a: 1 } }, null] }), null, 3,
  ] });
  assert.equal(truncated, true);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0]!.lines, [{ key: "3", who: "you", snippet: "why does a refund round down", at: 40 }]);
  assert.deepEqual([hits[1]!.title, hits[1]!.project, hits[1]!.lines], ["Untitled session", null, [{ key: "1", who: "agent", snippet: "" }]]);
  assert.deepEqual(outsideHits(null), { hits: [], truncated: false });
  assert.equal(outsidePage({ ...outside(), items: [] }), null, "a page says where it starts and ends");
  const page = outsidePage({ ...outside(), first: 0, last: 9, items: [{ n: 0, you: true, text: "hi" }, { you: true, text: "no number" }, { n: 1, text: "yo", cut: true }] });
  assert.deepEqual(page?.items, [{ n: 0, you: true, text: "hi", cut: false }, { n: 1, you: false, text: "yo", cut: true }]);
  assert.deepEqual(joinPages(page!.items, [{ n: 1, you: false, text: "yo", cut: true }, { n: 2, you: true, text: "more", cut: false }]).map((item) => item.n), [0, 1, 2]);
});

test("the words are marked where they stand: the phrase, or each word", () => {
  assert.deepEqual(markedParts("The Tax table", "tax table"), [{ text: "The ", hit: false }, { text: "Tax table", hit: true }]);
  assert.deepEqual(markedParts("table of tax", "tax table"), [{ text: "table", hit: true }, { text: " of ", hit: false }, { text: "tax", hit: true }]);
  assert.deepEqual(markedParts("a <b>tax</b>", "tax").map((part) => part.text).join(""), "a <b>tax</b>");
  assert.deepEqual(markedParts("İİ tax", "tax"), [{ text: "İİ tax", hit: false }], "where lowercasing moves the letters, none is marked");
  assert.deepEqual(markedParts("", "tax"), []);
});

test("the index says what it does in few words", () => {
  const state = indexState({ outside: true, agents: false, found: ["codex", "??"], sessions: 1, messages: 1_204, bytes: 5, readAt: 1_000, reading: null, unreadable: 2, failed: false })!;
  assert.deepEqual(state.found, ["codex"]);
  assert.equal(indexWords(state), null);
  assert.deepEqual(indexCounts(state, "5 KB", 121_000), ["1 session", "1,204 messages", "5 KB", "read 2 min ago", "2 files couldn’t be read"]);
  assert.deepEqual(indexWords({ ...state, reading: { done: 5, of: 1_200 } }), { tone: "running", word: "Reading 5 of 1,200" });
  assert.deepEqual(indexWords({ ...state, failed: true }), { tone: "failed", word: "Couldn’t be read" });
  assert.equal(indexWords({ ...state, outside: false }), null);
  assert.equal(firstReading({ ...state, readAt: null }), true);
  assert.equal(firstReading(state), false);
  assert.equal(indexState({}), null, "an older core");
  assert.equal(indexState(null), null);
});

test("a new request from a session quotes how it began and ended, shortly", () => {
  const text = requestFromSession({ title: "Refunds" }, "Codex", "Why?\nSecond line", "x".repeat(5_000));
  assert.ok(text.startsWith("Continue from an earlier Codex session, “Refunds”.\n\n> Why?\n> Second line\n\n> x"));
  assert.ok(text.length < 1_800);
  assert.equal(requestFromSession({ title: "T" }, "Codex", null, null), "Continue from an earlier Codex session, “T”.\n\n");
});

function ports(overrides: Partial<Ports>): Ports {
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [{ id: PROJECT, name: "acme", root: "/w" }],
    workList: async () => ({ work: [] }), planRequest: async () => { throw { reason: "x", message: "x" }; },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => A, now: () => 5_000, restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
    ...overrides,
  } as Ports;
}

test("one search asks the lanes and the outside sessions, each within the scope, and one failing keeps the other", async () => {
  const asked: unknown[] = [];
  const store = createStore(ports({
    searchHistory: async (_words, scope) => { asked.push(scope); return { results: [] }; },
    sessions: { search: async (_words, scope) => { asked.push(scope); return { sessions: [outside()], truncated: false }; }, read: async () => null },
  }));
  await store.load();
  const id = await store.startThread({ id: PROJECT, name: "acme", root: "/w" }, "Fix the refund", "auto");
  const all = await store.searchSessions("refund", ANY);
  assert.deepEqual(all.hits.map((hit) => hit.source).sort(), ["lane", "outside"]);
  assert.deepEqual(asked.splice(0), [{}, { limit: 100 }]);
  await store.searchSessions("refund", { ...ANY, scope: "project", project: PROJECT, agent: "claudeCode" });
  assert.deepEqual(asked.splice(0), [{ threads: [id] }, { limit: 100, agent: "claudeCode", project: PROJECT }]);
  const [owner] = Object.keys(store.get().requests);
  const own = await store.searchSessions("refund", { ...ANY, scope: "request", request: owner! });
  assert.deepEqual(own.hits.map((hit) => hit.source), ["lane"]);
  assert.equal(asked.splice(0).length, 1, "a request has no outside sessions of its own");

  const failing = createStore(ports({ sessions: { search: async () => { throw new Error("raw"); }, read: async () => ({}) } }));
  await failing.load();
  await failing.startThread({ id: PROJECT, name: "acme", root: "/w" }, "Fix the refund", "auto");
  const back = await failing.searchSessions("refund", ANY);
  assert.deepEqual([back.hits.length, back.failed, back.outsideFailed], [1, false, true]);
  await assert.rejects(failing.readSession("codex", S), { reason: "sessionNotFound" });
});

test("a new request from an outside session keeps to its project, and to no project when it has none here", async () => {
  const page = { ...outside(), first: 0, last: 1, items: [{ n: 0, you: true, text: "Why a refund?" }, { n: 1, you: false, text: "It rounds." }] };
  const store = createStore(ports({ sessions: { search: async () => null, read: async () => page } }));
  await store.load();
  const session = outsidePage(page)!.session;
  await store.requestFromSession(session);
  assert.equal(store.get().view.kind, "new");
  assert.equal(store.get().requestPrefill?.project, PROJECT);
  assert.match(store.get().requestPrefill!.text, /> Why a refund\?\n\n> It rounds\./);
  await store.requestFromSession({ ...session, project: B });
  assert.equal(store.get().requestPrefill?.project, null);
});

test("each session is a place of its own for Back, the search page one", () => {
  assert.notEqual(placeKey({ kind: "session", session: A }), placeKey({ kind: "session", session: B }));
  assert.equal(placeKey({ kind: "search" }), "search");
});

test("⇧⌘F searches sessions and ⌘F still finds in the lane", () => {
  assert.equal(shortcutFor({ key: "F", metaKey: true, shiftKey: true }, ["findInLane", "searchSessions"], true), "searchSessions");
  assert.equal(shortcutFor({ key: "f", metaKey: true }, ["findInLane", "searchSessions"], true), "findInLane");
  assert.deepEqual(SHORTCUTS.searchSessions.keys, ["⇧", "⌘", "F"]);
});
