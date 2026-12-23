import assert from "node:assert/strict";
import { test } from "node:test";

import { matchTier, rankGoTo } from "../src/ui/palette/goto.ts";

test("a name that starts with the query beats a word start, which beats contains", () => {
  assert.equal(matchTier("ref", "Refunds"), 0);
  assert.equal(matchTier("dia", "Refund dialog"), 1);
  assert.equal(matchTier("dia", "refundDialog"), 1);
  assert.equal(matchTier("und", "Refunds"), 2);
  assert.equal(matchTier("acme", "Refunds", "acme · Running"), 2);
  assert.equal(matchTier("zz", "Refunds"), null);
});

test("case and width don't matter; non-Latin names match by prefix, word and contains", () => {
  assert.equal(matchTier("REF", "refunds"), 0);
  assert.equal(matchTier("ｒｅｆ", "Refunds"), 0);
  assert.equal(matchTier("Über", "über die Brücke"), 0);
  assert.equal(matchTier("brü", "über die Brücke"), 1);
  assert.equal(matchTier("отч", "Утренний отчёт"), 1);
  assert.equal(matchTier("レビュー", "コードレビュー"), 2);
  assert.equal(matchTier("请求", "新的请求"), 2);
});

test("an empty query finds nothing", () => {
  assert.equal(matchTier("", "Refunds"), null);
  assert.equal(matchTier("   ", "Refunds"), null);
  assert.deepEqual(rankGoTo([{ kind: "request", name: "Refunds" }], " "), []);
});

test("within a tier the most recent comes first, then the given order; at most eight of a kind", () => {
  const entries = [
    { kind: "request", name: "Report old", recent: 1 },
    { kind: "request", name: "The report", recent: 9 },
    { kind: "request", name: "Report new", recent: 5 },
    { kind: "bot", name: "Reporter", recent: 0 },
    { kind: "request", name: "Unrelated" },
  ];
  assert.deepEqual(rankGoTo(entries, "rep").map((entry) => entry.name), ["Report new", "Report old", "Reporter", "The report"]);
  const many = Array.from({ length: 12 }, (_, i) => ({ kind: "lane", name: `Lane ${i}`, recent: i }));
  const ranked = rankGoTo([...many, { kind: "project", name: "Lanes app" }], "lane");
  assert.equal(ranked.filter((entry) => entry.kind === "lane").length, 8);
  assert.equal(ranked[0]!.name, "Lane 11");
  assert.ok(ranked.some((entry) => entry.kind === "project"));
});

test("results never jump: the same query over the same entries gives the same order", () => {
  const entries = [{ kind: "a", name: "Alpha" }, { kind: "a", name: "Alps" }, { kind: "b", name: "alpine" }];
  assert.deepEqual(rankGoTo(entries, "al"), rankGoTo(entries, "al"));
  assert.deepEqual(rankGoTo(entries, "al").map((entry) => entry.name), ["Alpha", "Alps", "alpine"]);
});
