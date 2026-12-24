import assert from "node:assert/strict";
import { test } from "node:test";

import { parseUnifiedDiff } from "../src/model/diff.ts";
import { codeLang, colourCost, hunkColours, lineColours } from "../src/ui/codeColour.ts";
import * as highlighter from "../src/ui/highlight.ts";

const text = (pieces: highlighter.Highlighted[]): string =>
  pieces.map((piece) => (typeof piece === "string" ? piece : text(piece.children))).join("");
const classes = (pieces: highlighter.Highlighted[]): string[] =>
  pieces.flatMap((piece) => (typeof piece === "string" ? [] : [...piece.classes, ...classes(piece.children)]));

const [hunk] = parseUnifiedDiff([
  "--- a/src/refund.ts", "+++ b/src/refund.ts", "@@ -7,5 +7,6 @@",
  " export function refund() {",
  "-  /* one",
  "-  old comment */",
  "+  const vat = `a",
  "+  b ${rate} c`;",
  "+  return vat;",
  " }",
  " // end",
].join("\n"));

test("a hunk's sides are coloured apart, and each line takes its pieces by its own number", () => {
  const colours = hunkColours(hunk!.lines, "ts", highlighter)!;
  for (const line of hunk!.lines) assert.equal(text(lineColours(colours, line)!), line.text);
  const of = (at: number) => classes(lineColours(colours, hunk!.lines[at]!)!);
  // A comment over two removed lines colours both, and doesn't run on into the added ones.
  assert.deepEqual(of(1), ["hljs-comment"]);
  assert.deepEqual(of(2), ["hljs-comment"]);
  assert.ok(of(3).includes("hljs-keyword") && !of(3).includes("hljs-comment"));
  // A string over two added lines goes on in the second.
  assert.equal(of(4)[0], "hljs-string");
  assert.ok(of(5).includes("hljs-keyword"));
  // Line 8 is on both sides: removed on the old one, added on the new.
  assert.notDeepEqual(colours.old.get(8), colours.new.get(8));
});

test("an unknown language, or a side past the highlighter's limit, stays plain", () => {
  assert.equal(hunkColours(hunk!.lines, "nope", highlighter), null);
  assert.equal(hunkColours(hunk!.lines, null, highlighter), null);
  const long = parseUnifiedDiff(`@@ -1,1 +1,2 @@\n-const a = 1;\n+${"x".repeat(highlighter.MAX_HIGHLIGHT_LENGTH)}\n+b`)[0]!;
  const colours = hunkColours(long.lines, "ts", highlighter)!;
  assert.ok(lineColours(colours, long.lines[0]!));
  assert.equal(lineColours(colours, long.lines[1]!), undefined);
  assert.equal(lineColours(null, long.lines[0]!), undefined);
});

test("a JSX value in braces is code, not a string", () => {
  const found = classes(highlighter.highlight('return <Dialog title="Refund" onConfirm={submit} />', "tsx")!);
  assert.equal(found.filter((name) => name === "hljs-string").length, 1);
  assert.ok(found.includes("hljs-name") && found.includes("hljs-attr"));
});

test("the cost counts an unchanged line on both sides", () => {
  assert.equal(colourCost([{ kind: "context", text: "ab", old: 1, new: 1 }, { kind: "added", text: "ab", old: null, new: 2 }]), 9);
});

test("a file's language is its extension, or its whole name", () => {
  assert.equal(codeLang("src/a.b/Chart.TSX"), "tsx");
  assert.equal(codeLang("docker/Dockerfile"), "dockerfile");
  assert.equal(codeLang("a.d/.zshrc"), "zshrc");
  assert.equal(codeLang(""), null);
});
