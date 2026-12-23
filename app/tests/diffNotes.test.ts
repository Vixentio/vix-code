import assert from "node:assert/strict";
import { test } from "node:test";

import { parseUnifiedDiff } from "../src/model/diff.ts";
import { addNotes, beside, boundNotes, forgetNotes, noteOf, parseNotes, placeNotes, resolveNote, type DiffNote } from "../src/model/diffNotes.ts";
import { rangeAnchor } from "../src/model/diffComment.ts";

const diff = (start: number, ...lines: string[]) => parseUnifiedDiff(`@@ -${start},9 +${start},9 @@\n${lines.join("\n")}\n`);
const first = diff(10, " function refund(order) {", "-  return all(order);", "+  const amount = pick(order);", "+  return pay(amount);", " }");

/** A comment made on lines `from` to `to` of a diff's new side. */
function comment(hunks: ReturnType<typeof diff>, from: number, to = from, side: "old" | "new" = "new"): DiffNote {
  const { lines } = hunks[0]!;
  return noteOf({ anchor: rangeAnchor("a.ts", lines, side, from, to)!, words: " Check this ", beside: beside(lines, side, from, to) }, "n1", "p1", 5);
}
const place = (note: DiffNote, hunks: ReturnType<typeof diff>) => {
  const [found] = placeNotes([note], "a.ts", hunks);
  return found!.at === "line" ? found!.line : found!.at;
};

test("a comment stays on its line, and goes with it when lines come before it", () => {
  const note = comment(first, 12);
  assert.deepEqual([note.text, note.before, note.after, note.words], ["  return pay(amount);", "  const amount = pick(order);", "}", "Check this"]);
  assert.equal(place(note, first), 12);
  assert.equal(place(note, diff(10, "+// Refunds", "+// in part", " function refund(order) {", "+  const amount = pick(order);", "+  return pay(amount);", " }")), 14);
  // Every line beside it changed: its own text is still enough.
  assert.equal(place(note, diff(30, "+x()", "+  return pay(amount);", "+y()")), 31);
  assert.deepEqual(placeNotes([note], "b.ts", first), []);
});

test("a changed line says so, and one the change doesn't show isn't called changed", () => {
  const note = comment(first, 12);
  assert.equal(place(note, diff(10, " function refund(order) {", "+  const amount = pick(order);", "+  return pay(amount, order.currency);", " }")), "changed");
  assert.equal(place(note, diff(80, " other", "+thing", " here")), "away");
  assert.equal(place(note, []), "away");
});

test("among lines with the same text, the one with the same neighbours wins, then the nearest", () => {
  const two = diff(1, "+start();", "+log(order);", "+pay();", "+log(order);", "+end();");
  const note = comment(two, 4);
  assert.equal(place(note, two), 4);
  assert.equal(place(note, diff(1, "+start();", "+log(order);", "+more();", "+pay();", "+log(order);", "+end();")), 5);
  assert.equal(place({ ...note, before: null, after: null }, two), 4);
});

test("a line too common to know by itself needs a neighbour, so a comment never jumps to another brace", () => {
  const note = comment(first, 13);
  assert.equal(note.text, "}");
  assert.equal(place(note, first), 13);
  assert.equal(place(note, diff(10, "+a() {", "+}", "+b() {", "+}")), "changed");
  assert.equal(place(note, diff(20, "+  return pay(amount);", "+}")), 21);
});

test("a range moves whole, under its last line; the old side is looked up on the old side", () => {
  const range = comment(first, 11, 12);
  assert.equal(range.end, 12);
  assert.equal(place(range, first), 12);
  assert.equal(place(range, diff(10, "+  const amount = pick(order);", "+  audit();", "+  return pay(amount);")), "changed");
  const old = comment(first, 11, 11, "old");
  assert.equal(old.text, "  return all(order);");
  assert.equal(place(old, first), 11);
  assert.equal(place(old, diff(11, "+  return all(order);")), "away");
});

test("comments resolve, reopen, are bounded with the resolved going before the open, and go with their project", () => {
  const note = comment(first, 12);
  let notes = addNotes({}, "t", [note, { ...note, id: "n2", at: 6 }]);
  notes = resolveNote(notes, "t", "n2", true);
  assert.deepEqual(notes.t!.map((each) => !!each.resolved), [false, true]);
  assert.equal(resolveNote(notes, "t", "n2", true), notes);
  assert.equal(resolveNote(notes, "x", "n2", true), notes);
  assert.deepEqual(resolveNote(notes, "t", "n2", false).t![1], { ...note, id: "n2", at: 6 });
  assert.deepEqual(boundNotes(notes, 1).t!.map((each) => each.id), ["n1"]);
  assert.deepEqual(boundNotes(addNotes(notes, "u", [{ ...note, id: "n3", at: 1 }]), 1), { t: [note] });
  assert.deepEqual(boundNotes(notes, 10, 1), {});
  assert.deepEqual(forgetNotes({ ...notes, u: [{ ...note, project: "p2" }] }, "p1"), { u: [{ ...note, project: "p2" }] });
  assert.equal(forgetNotes(notes, "p9"), notes);
});

test("what was kept is read back field by field; anything unreadable is left out", () => {
  const note = comment(first, 11, 12);
  assert.deepEqual(parseNotes(JSON.stringify({ t: [note, { ...note, id: "n2", resolved: true }] })), { t: [note, { ...note, id: "n2", resolved: true }] });
  for (const bad of [null, "", "[]", "5", "{", '{"t":5}']) assert.deepEqual(parseNotes(bad), {});
  const broken = [null, 5, { ...note, path: "" }, { ...note, side: "both" }, { ...note, line: -1 }, { ...note, words: "" }, { ...note, words: "x".repeat(4001) }, { ...note, at: "now" }];
  assert.deepEqual(parseNotes(JSON.stringify({ t: broken })), {});
});
