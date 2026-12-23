import assert from "node:assert/strict";
import { test } from "node:test";

import { conversationItems, currentAfter, findCount, findInLane, findQuery, keepCurrent, laneRows, plainWords, rowKey } from "../src/model/findInLane.ts";
import type { ChatItem } from "../src/model/thread.ts";

const you = (id: string, text: string): ChatItem => ({ kind: "you", id, text });
const agent = (id: string, text: string): ChatItem => ({ kind: "agent", id, text });
const tool = (id: string, summary: string, reason?: string): ChatItem => ({ kind: "tool", id, summary, ...(reason ? { reason } : {}) });

test("a lane's rows: the request left out, reads folded, waiting questions left out", () => {
  const items: ChatItem[] = [
    you("0", "Fix refunds"), tool("t1", "Read src/refunds.ts"), tool("t2", "Read src/vat.ts"), tool("t3", "Run npm test"),
    { kind: "question", id: "q1", summary: "Run rm", reason: "", offersAlwaysAllow: false, resolved: false },
    { kind: "question", id: "q2", summary: "Edit refunds.ts", reason: "", offersAlwaysAllow: false, resolved: true },
  ];
  const lane = laneRows(items, true);
  assert.deepEqual(lane.map(rowKey), ["readst1", "toolt3", "questionq2"]);
  // In a thread the tools are the lane's, and the first item is kept (the caller slices it).
  assert.deepEqual(laneRows(items, false).map(rowKey), ["you0", "questionq2"]);
});

test("finds in every field a row shows, in reading order", () => {
  const rows = laneRows([
    you("0", "request"), agent("a1", "I'll look at **refunds.ts** first."), tool("t1", "Read src/refunds.ts"),
    tool("t2", "Run grep refunds", "refunds matched twice"), you("y2", "Check refunds again"),
  ], true);
  const matches = findInLane(rows, "refunds");
  assert.deepEqual(matches.map((m) => [m.key, m.field]), [
    ["agenta1", "text"], ["readst1", "tool:t1"], ["toolt2", "summary"], ["toolt2", "reason"], ["youy2", "text"],
  ]);
  // Offsets are in the field's plain words: the bold marks are gone.
  const words = "I'll look at refunds.ts first.";
  assert.equal(words.slice(matches[0]!.start, matches[0]!.end), "refunds");
});

test("an agent's Markdown is searched as its words, code blocks' text included", () => {
  const text = "# Plan\n\n- Fix [the bug](https://example.test)\n\n```ts\nconst refund = 1;\n```\n> quoted `code`";
  assert.equal(plainWords(text), "Plan\nFix the bug\nconst refund = 1;\nquoted code");
  const rows = laneRows([you("0", ""), agent("a", text)], true);
  assert.equal(findInLane(rows, "const refund").length, 1);
  assert.equal(findInLane(rows, "example.test").length, 0, "a link's address isn't shown, so it isn't found");
});

test("case folds unless Match case is on", () => {
  const rows = laneRows([you("0", ""), you("1", "Error: Refund failed. error again")], true);
  assert.equal(findInLane(rows, "error").length, 2);
  assert.equal(findInLane(rows, "error", { matchCase: true }).length, 1);
  assert.equal(findInLane(rows, "ERROR").length, 2);
  assert.equal(findInLane(rows, "İstanbul").length, 0);
  assert.equal(findInLane(laneRows([you("0", ""), you("1", "İSTANBUL")], true), "i̇stanbul").length, 1, "toLocaleLowerCase on both sides");
});

test("pattern characters are taken literally, and several words are one phrase", () => {
  const rows = laneRows([you("0", ""), you("1", "a.b a*b (x) [y] a+b refunds  ts"), you("2", "refunds.ts")], true);
  assert.equal(findInLane(rows, "a.b").length, 1);
  assert.equal(findInLane(rows, "a*b").length, 1);
  assert.equal(findInLane(rows, "(x)").length, 1);
  assert.equal(findInLane(rows, "[y]").length, 1);
  assert.equal(findInLane(rows, ".").length, 2);
  assert.equal(findInLane(rows, "a+b").length, 1);
  assert.equal(findInLane(rows, "x) [y").length, 1, "a phrase across a space");
  assert.equal(findInLane(rows, "refunds ts").length, 0, "two spaces in the text aren't the phrase's one");
  assert.equal(findQuery("  refunds    ts "), "refunds ts");
});

test("an empty or blank query finds nothing and says nothing", () => {
  const rows = laneRows([you("0", ""), you("1", "   ")], true);
  assert.deepEqual(findInLane(rows, ""), []);
  assert.deepEqual(findInLane(rows, "   "), []);
  assert.equal(findCount("  ", 0, 0), "");
  assert.equal(findCount("x", 0, 0), "No matches");
  assert.equal(findCount("x", 17, 2), "3 of 17");
});

test("matches don't overlap", () => {
  assert.equal(findInLane(laneRows([you("0", ""), you("1", "aaaa")], true), "aa").length, 2);
});

test("finds in rows far outside the drawn window of 150", () => {
  const items: ChatItem[] = [you("0", "request")];
  for (let i = 0; i < 3000; i += 1) items.push(agent(`a${i}`, i === 12 || i === 2990 ? "touched refunds.ts here" : `step ${i}`));
  const matches = findInLane(laneRows(items, true), "refunds.ts");
  assert.deepEqual(matches.map((m) => m.key), ["agenta12", "agenta2990"]);
});

test("the current match stays where the reader is when matches change", () => {
  const rows = laneRows([you("0", ""), you("1", "refund"), you("2", "x"), you("3", "refund")], true);
  const order = new Map(rows.map((row, index) => [rowKey(row), index]));
  const before = findInLane(rows, "refund");
  const grown = findInLane([...rows, ...laneRows([you("_", ""), you("0b", "refund")], true)], "refund");
  assert.equal(keepCurrent(before[1], grown, order), 1, "a new event doesn't move the reader");
  const narrowed = findInLane(laneRows([you("0", ""), you("1", "refunded"), you("3", "refund")], true), "refund");
  assert.equal(keepCurrent(before[1], narrowed, order), 1);
  assert.equal(keepCurrent(undefined, narrowed, order), 0);
  assert.equal(keepCurrent(before[0], [], order), 0);
});

test("a new search starts at its first match; the same search over new events keeps the reader's match", () => {
  const rows = laneRows([you("0", ""), you("1", "refund"), you("2", "refunds"), you("3", "refund")], true);
  const order = new Map(rows.map((row, index) => [rowKey(row), index]));
  const before = { matches: findInLane(rows, "refund"), current: 2, query: "refund", matchCase: false };
  // The reader was on the third match; a new query has matches after it, and still starts at "1 of N".
  const typed = findInLane(rows, "refunds");
  assert.equal(currentAfter(before, { matches: typed, query: "refunds", matchCase: false }, order), 0);
  const fresh = findInLane(rows, "ref");
  assert.equal(currentAfter({ ...before, current: 1 }, { matches: fresh, query: "ref", matchCase: false }, order), 0);
  assert.equal(currentAfter(before, { matches: findInLane(rows, "refund", { matchCase: true }), query: "refund", matchCase: true }, order), 0);
  // The same search (spaces aside) over a new event stays where the reader is.
  const grown = findInLane([...rows, ...laneRows([you("_", ""), you("4", "refund")], true)], "refund");
  assert.equal(currentAfter(before, { matches: grown, query: " refund ", matchCase: false }, order), 2);
});

test("a 10,000-item lane is searched well within 50 ms", () => {
  const items: ChatItem[] = [you("0", "request")];
  for (let i = 0; i < 10_000; i += 1) {
    items.push(i % 3 === 0 ? tool(`t${i}`, i % 2 ? `Read src/file${i}.ts` : `Run npm test -- ${i}`)
      : agent(`a${i}`, `I changed **refunds** in \`src/refunds${i}.ts\` and ran the tests.\n\n- one\n- two ${i}`));
  }
  const rows = laneRows(items, true);
  findInLane(rows, "warm"); // the agent's words are worked out once per message
  let best = Infinity;
  for (let run = 0; run < 3; run += 1) {
    const started = performance.now();
    const matches = findInLane(rows, "refunds");
    best = Math.min(best, performance.now() - started);
    assert.ok(matches.length > 6000);
  }
  assert.ok(best < 50, `searched in ${best.toFixed(1)} ms`);
});

test("a single agent's conversation keeps the agent's first words under the request", () => {
  const thread = { task: null, items: [you("0", "Fix refunds"), agent("a1", "I'll start with the VAT table."), tool("t1", "Run npm test")] };
  assert.deepEqual(laneRows(conversationItems(thread), true).map(rowKey), ["agenta1", "toolt1"]);
  const failed: ChatItem = { kind: "notice", id: "n1", tone: "failed", text: "Claude Code couldn't start." };
  assert.deepEqual(laneRows(conversationItems({ task: null, items: [you("0", "Fix refunds"), failed] }), true).map(rowKey), []);
  assert.deepEqual(laneRows(conversationItems({ task: {}, items: [you("0", "Fix refunds"), failed] }), true).map(rowKey), ["noticen1"]);
});
