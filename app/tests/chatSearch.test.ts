import assert from "node:assert/strict";
import { test } from "node:test";

import { diskResults, finder, mergeResults, searchLoaded, searchWords, type ChatResult } from "../src/model/chatSearch.ts";
import type { Request } from "../src/model/request.ts";
import { newThread, type Thread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const request = (id: string, thread: string, title: string, updatedAt = 1): Request =>
  ({ id, projectId: "p", projectName: "acme", instruction: title, title, createdAt: 1, updatedAt, lanes: [{ id: `l-${id}`, threadId: thread, name: "Claude" }] }) as unknown as Request;
const thread = (id: string, updatedAt: number, items: Thread["items"]): Thread => ({ ...newThread(id, "p", "acme", "start", 0), updatedAt, items });

test("search words are two to two hundred characters, spaces folded", () => {
  assert.equal(searchWords("  tax   table "), "tax table");
  assert.equal(searchWords("x"), null);
  assert.equal(searchWords("x".repeat(201)), null);
});

test("a snippet shows the words where they first appear, cut with an ellipsis", () => {
  const snippetOf = (text: string, words: string) => finder(words)(text)?.snippet ?? null;
  assert.equal(snippetOf("Use the TAX table", "tax"), "Use the TAX table");
  const long = `${"a ".repeat(200)}needle${" b".repeat(200)}`;
  const snippet = snippetOf(long, "needle")!;
  assert.ok(snippet.startsWith("…") && snippet.endsWith("…") && snippet.includes("needle"));
  assert.ok(snippet.length <= 162);
  assert.equal(snippetOf("nothing here", "needle"), null);
  // The phrase across a line break is one phrase; the words apart from each other count too, second to it.
  assert.deepEqual(finder("tax table")("the tax\n  table"), { snippet: "the tax table", whole: true });
  assert.deepEqual(finder("tax table")("a table for the tax"), { snippet: "a table for the tax", whole: false });
  assert.equal(finder("tax table")("only tax"), null);
});

test("the window's lanes are searched newest first, and an agent's Markdown as plain words", () => {
  const requests = [request("r1", A, "Fix tax"), request("r2", B, "Docs")];
  const threads = {
    [A]: thread(A, 10, [
      { kind: "you", id: `${A}:you:0`, text: "Fix the tax table" },
      { kind: "agent", id: `${A}:agent:1`, text: "I changed the **tax** rate", at: 5 },
      { kind: "tool", id: "t1", summary: "Edit src/tax.ts" },
      { kind: "turn", id: `${A}:turn:1`, thread: A, number: 1 },
    ]),
    [B]: thread(B, 20, [{ kind: "notice", id: `${B}:notice:0`, tone: "info", text: "Tax docs updated" }]),
  };
  const found = searchLoaded(requests, threads, "tax");
  assert.deepEqual(found.map((hit) => [hit.threadId === A ? "A" : "B", hit.kind, hit.snippet]), [
    ["B", "notice", "Tax docs updated"],
    // What was said comes before a tool's line in the same lane.
    ["A", "agent", "I changed the tax rate"],
    ["A", "you", "Fix the tax table"],
    ["A", "tool", "Edit src/tax.ts"],
  ]);
  assert.equal(found[1]!.at, 5);
  assert.equal(found[1]!.key, `agent${A}:agent:1`);
  assert.equal(found[0]!.requestTitle, "Docs");
  assert.equal(searchLoaded(requests, threads, "tax", 2).length, 2);
  // Newer tool lines never push out what was said earlier.
  const tools = Array.from({ length: 5 }, (_, n) => ({ kind: "tool" as const, id: `x${n}`, summary: `Edit tax${n}.ts` }));
  const long = { [A]: thread(A, 10, [{ kind: "agent", id: "a", text: "the tax rate" }, ...tools]) };
  assert.deepEqual(searchLoaded([requests[0]!], long, "tax").map((hit) => hit.kind), ["agent", "tool", "tool"]);
  assert.deepEqual(searchLoaded(requests, threads, "t"), []);
});

test("disk results are checked, kept only for the window's lanes, and merged without repeats", () => {
  const requests = [request("r1", A, "Fix tax")];
  const disk = diskResults({ truncated: true, results: [
    { thread: A.toUpperCase(), position: 3, kind: "agent", id: "old", snippet: "the old tax", at: 9 },
    { thread: B, position: 1, kind: "agent", id: "x", snippet: "gone lane" },
    { thread: A, kind: "agent", snippet: "no id" },
    { thread: A, position: -1, kind: "you", id: "y", snippet: "bad position" },
  ] }, requests);
  assert.equal(disk.truncated, true);
  assert.deepEqual(disk.results.map((hit) => [hit.key, hit.position, hit.at]), [["agentold", 3, 9], ["youy", undefined, undefined]]);
  const loaded: ChatResult[] = [{ ...disk.results[1]!, snippet: "loaded" }];
  assert.deepEqual(mergeResults(loaded, disk.results).map((hit) => hit.snippet), ["loaded", "the old tax"]);
  assert.deepEqual(diskResults(null, requests), { results: [], truncated: false });
});

const wait = () => new Promise((resolve) => setTimeout(resolve, 0));
function ports(overrides: Partial<Ports>): Ports {
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [{ id: "p1", name: "acme", root: "/w" }],
    workList: async () => ({ work: [] }), planRequest: async () => { throw { reason: "x", message: "x" }; },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => A, now: () => 5000, restoreRequests: async () => ({ saved: { version: 1, requests: [] }, lanes: {}, orphans: [] }),
    ...overrides,
  } as Ports;
}

test("the store searches the window and disk, keeps the window's when disk fails, and opens a disk result", async () => {
  let pages = 0;
  const store = createStore(ports({
    searchHistory: async () => ({ results: [{ thread: A, position: 0, kind: "agent", id: "far", snippet: "an early tax note" }] }),
    laneHistory: async () => { pages += 1; return { items: [{ kind: "agent", id: "far", text: "an early tax note" }], from: 0 }; },
  }));
  await store.load();
  const id = await store.startThread({ id: "p1", name: "acme", root: "/w" }, "Fix the tax table", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  // Pretend its first items went to disk, as a long lane's do.
  const lanes = store.get();
  (lanes.threads[id] as Thread).earlier = 1;
  const all = { scope: "all", agent: "any", since: "any" } as const;
  const { hits, failed } = await store.searchSessions("tax", all);
  assert.equal(failed, false);
  const [hit] = hits;
  assert.ok(hit?.source === "lane" && hits.length === 1, "one session, its lines together");
  assert.deepEqual(hit.lines.map((line) => line.snippet), ["Fix the tax table", "an early tax note"]);
  assert.equal(await store.openChatResult(hit.results[1]!), true);
  assert.equal(pages, 1);
  assert.equal(store.get().view.kind, "thread");

  const failing = createStore(ports({ searchHistory: async () => { throw new Error("no"); } }));
  await failing.load();
  await failing.startThread({ id: "p1", name: "acme", root: "/w" }, "Fix the tax table", "auto");
  await wait();
  const back = await failing.searchSessions("tax", all);
  assert.equal(back.failed, true);
  assert.equal(back.hits.length, 1);
});
