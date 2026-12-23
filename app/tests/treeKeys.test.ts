import assert from "node:assert/strict";
import { test } from "node:test";

import { treeKey } from "../src/ui/treeKeys.ts";

test("the tree moves between rows on screen and opens or closes a group", () => {
  const row = { index: 1, count: 3, group: false, open: false };
  assert.deepEqual(treeKey("ArrowDown", row), { focus: 2 });
  assert.deepEqual(treeKey("ArrowUp", row), { focus: 0 });
  assert.equal(treeKey("ArrowDown", { ...row, index: 2 }), null, "the last row stays");
  assert.equal(treeKey("ArrowUp", { ...row, index: 0 }), null);
  assert.deepEqual(treeKey("Home", row), { focus: 0 });
  assert.deepEqual(treeKey("End", row), { focus: 2 });
  assert.equal(treeKey("ArrowRight", row), null, "a request row isn't a group");
  const group = { ...row, group: true };
  assert.deepEqual(treeKey("ArrowRight", group), { open: true });
  assert.equal(treeKey("ArrowLeft", group), null);
  assert.deepEqual(treeKey("ArrowLeft", { ...group, open: true }), { open: false });
  assert.equal(treeKey("ArrowRight", { ...group, open: true }), null);
  assert.equal(treeKey("ArrowDown", { ...row, index: -1 }), null, "focus outside the tree's rows");
  assert.equal(treeKey("a", row), null);
});

import { CLAIMED_KEYS } from "../src/ui/shortcuts.ts";
import { isTypedKey, rowName, treeNavKey, typeAhead, type TreeRow } from "../src/ui/treeKeys.ts";

// Bots ▾ / Morning brief / This Mac ▾ / acme-web ▾ / Refund API / Published ▸ / Team work
const rows: TreeRow[] = [
  { level: 1, expanded: true, name: "Bots" },
  { level: 2, expanded: null, name: "Morning brief" },
  { level: 1, expanded: true, name: "This Mac, 2 active" },
  { level: 2, expanded: true, name: "acme-web" },
  { level: 3, expanded: null, name: "Refund API, Making changes" },
  { level: 3, expanded: false, name: "Published, 3" },
  { level: 1, expanded: null, name: "Team work, 6" },
];

test("Up and Down move between the rows on screen, Home and End to the ends", () => {
  assert.deepEqual(treeNavKey("ArrowDown", rows, 0), { focus: 1 });
  assert.deepEqual(treeNavKey("ArrowUp", rows, 1), { focus: 0 });
  assert.equal(treeNavKey("ArrowUp", rows, 0), null, "the first row stays");
  assert.equal(treeNavKey("ArrowDown", rows, 6), null, "the last row stays");
  assert.deepEqual(treeNavKey("Home", rows, 4), { focus: 0 });
  assert.deepEqual(treeNavKey("End", rows, 4), { focus: 6 });
  assert.equal(treeNavKey("Home", rows, 0), null);
  assert.equal(treeNavKey("ArrowDown", rows, -1), null, "focus outside the tree's rows");
  assert.equal(treeNavKey("ArrowDown", [], 0), null);
});

test("Right opens a closed row or enters an open one; Left closes an open row or goes to its parent", () => {
  assert.deepEqual(treeNavKey("ArrowRight", rows, 5), { expand: 5, open: true }, "a closed group opens");
  assert.deepEqual(treeNavKey("ArrowRight", rows, 3), { focus: 4 }, "an open group's first child");
  assert.equal(treeNavKey("ArrowRight", rows, 4), null, "a row that doesn't fold");
  assert.equal(treeNavKey("ArrowRight", [{ level: 1, expanded: true, name: "Empty" }], 0), null, "an open group with nothing in it");
  assert.deepEqual(treeNavKey("ArrowLeft", rows, 3), { expand: 3, open: false }, "an open group closes");
  assert.deepEqual(treeNavKey("ArrowLeft", rows, 4), { focus: 3 }, "a child goes to its parent");
  assert.deepEqual(treeNavKey("ArrowLeft", rows, 5), { focus: 3 }, "a closed group goes to its parent");
  assert.deepEqual(treeNavKey("ArrowLeft", rows, 1), { focus: 0 });
  assert.equal(treeNavKey("ArrowLeft", rows, 6), null, "a top row has no parent");
});

test("Enter and Space activate the row; other keys are left alone", () => {
  assert.deepEqual(treeNavKey("Enter", rows, 4), { activate: 4 });
  assert.deepEqual(treeNavKey(" ", rows, 2), { activate: 2 });
  assert.equal(treeNavKey("Tab", rows, 2), null);
  assert.equal(treeNavKey("Escape", rows, 2), null);
});

test("type-ahead finds the next row whose name starts with what was typed, and lets unmatched letters through", () => {
  assert.equal(typeAhead(rows, 0, "t"), 2, "from the row after the focused one");
  assert.equal(typeAhead(rows, 2, "t"), 6, "the next match on a second press");
  assert.equal(typeAhead(rows, 6, "t"), 2, "it wraps around");
  assert.equal(typeAhead(rows, 2, "TH"), 2, "a longer search keeps a row that still matches, without case");
  assert.equal(typeAhead(rows, 2, "te"), 6);
  assert.equal(typeAhead(rows, 0, "ref"), 4);
  assert.equal(typeAhead(rows, 0, "j"), null, "no row starts with J, so J stays the next-lane shortcut");
  assert.equal(typeAhead(rows, 0, " "), null);
  assert.equal(typeAhead([], 0, "a"), null);
  assert.equal(typeAhead(rows, -1, "b"), 0, "from outside the rows it starts at the top");
});

test("a typed key is a character without ⌘, Ctrl or ⌥; Space only inside a search", () => {
  assert.equal(isTypedKey({ key: "a" }, false), true);
  assert.equal(isTypedKey({ key: "?" }, false), true);
  assert.equal(isTypedKey({ key: "k", metaKey: true }, false), false);
  assert.equal(isTypedKey({ key: "ArrowDown" }, false), false);
  assert.equal(isTypedKey({ key: " " }, false), false, "Space activates");
  // A key a shortcut claims never starts a search (A must still allow, J and K still follow lanes, G I still goes),
  // whatever the rows are called; it still continues one under way.
  for (const key of ["a", "A", "d", "j", "k", ".", "g", "?"]) assert.equal(isTypedKey({ key }, false, CLAIMED_KEYS), false, key);
  // I, T and B are shortcuts only right after G: alone they start a search ("b" finds Bots, "t" Team work).
  for (const key of ["i", "t", "b"]) assert.equal(isTypedKey({ key }, false, CLAIMED_KEYS), true, key);
  assert.equal(isTypedKey({ key: "a" }, true, CLAIMED_KEYS), true, "\"da\" keeps searching");
  assert.equal(isTypedKey({ key: "m" }, false, CLAIMED_KEYS), true, "an unclaimed letter starts a search");
  assert.equal(isTypedKey({ key: " " }, true), true, "Space inside a search is part of the name");
});

test("a row's name is its words in reading order, the empty ones left out", () => {
  assert.equal(rowName("Refund dialog", "Gemini CLI", "Asks you"), "Refund dialog, Gemini CLI, Asks you");
  assert.equal(rowName("Needs you", 0 > 0 && 0, null, "", undefined), "Needs you");
  assert.equal(rowName("Published", 3), "Published, 3");
  assert.equal(rowName(" Team work ", "6"), "Team work, 6");
});

test("type-ahead looks on screen first, then among the rows a project's fold keeps behind n more", async () => {
  const { typeAheadReach } = await import("../src/ui/treeKeys.ts");
  // northwind ▾ / Fix rounding / 2 more ▸ (Rename customer_ref, Fix the footer: folded, but reachable by name)
  const reach = [
    { level: 2, expanded: true, name: "northwind, 11 requests", shown: true },
    { level: 3, expanded: null, name: "Fix rounding", shown: true },
    { level: 3, expanded: false, name: "2 more requests", shown: true },
    { level: 4, expanded: null, name: "Rename customer_ref", shown: false },
    { level: 4, expanded: null, name: "Fix the footer", shown: false },
  ];
  assert.equal(typeAheadReach(reach, 0, "f"), 1, "a row on screen comes first");
  assert.equal(typeAheadReach(reach, 1, "r"), 3, "none on screen: a folded one, which the tree then opens and shows");
  assert.equal(typeAheadReach(reach, 1, "fix t"), 4, "a longer search reaches past the row on screen that stops matching");
  assert.equal(typeAheadReach(reach, 1, "fix r"), 1, "the current row keeps a longer search it still matches");
  assert.equal(typeAheadReach(reach, 0, "z"), null);
  assert.equal(typeAheadReach([], 0, "f"), null);
});

test("the tree scrolls to the open row only after the person acts, and only when it is out of view", async () => {
  const { revealScrolls } = await import("../src/ui/treeKeys.ts");
  const view = { top: 100, bottom: 900 };
  assert.equal(revealScrolls({ acted: false, row: { top: 1200, bottom: 1232 }, view }), false, "launch: the top stays in view");
  assert.equal(revealScrolls({ acted: true, row: { top: 1200, bottom: 1232 }, view }), true, "below the view");
  assert.equal(revealScrolls({ acted: true, row: { top: 60, bottom: 92 }, view }), true, "above the view");
  assert.equal(revealScrolls({ acted: true, row: { top: 300, bottom: 332 }, view }), false, "in view: nothing moves");
  assert.equal(revealScrolls({ acted: true, row: { top: 880, bottom: 912 }, view }), true, "cut at the bottom edge");
});
