import assert from "node:assert/strict";
import { test } from "node:test";

import { blockQuote, quoteInto, quotedWords, QUOTE_LIMIT } from "../src/model/quote.ts";

test("a selection is quoted as Markdown, tidied and bounded", () => {
  assert.equal(quotedWords("\n\n  The card  \r\nshows the price.\n\n\n\nThen tax.  \n\n"), "  The card\nshows the price.\n\nThen tax.");
  assert.equal(quotedWords(" \n\t "), null);
  const long = quotedWords("a".repeat(QUOTE_LIMIT + 100))!;
  assert.equal(long.length, QUOTE_LIMIT);
  assert.ok(long.endsWith("…"));
  assert.equal(blockQuote("one\n\ntwo"), "> one\n>\n> two");
});

test("the quote goes after what's written, with room to write under it", () => {
  assert.deepEqual(quoteInto("", "Use the tax table.", 4000), { text: "> Use the tax table.\n\n" });
  assert.deepEqual(quoteInto("Why this?  \n", "Use it.", 4000), { text: "Why this?\n\n> Use it.\n\n" });
  assert.deepEqual(quoteInto("x", "   ", 4000), { error: "Select some words in a message first." });
});

test("a quote that doesn't fit is cut to fit, and refused when nothing fits", () => {
  const made = quoteInto("b".repeat(3800), "c".repeat(1500), 4000);
  assert.ok("text" in made && made.text.length <= 4000 && made.text.includes("…"));
  assert.ok("error" in quoteInto("b".repeat(3990), "c".repeat(100), 4000));
});
