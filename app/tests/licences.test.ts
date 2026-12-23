import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { indexLicences, matchingPackages } from "../src/model/licences.ts";

const sample = [
  "Vix Code 0.1.0 (app)\n  AGPL-3.0-only · Text 3",
  "@example/react 1 (npm)\n  MIT · Text 1",
  "react 2 (npm)\n  MIT · Text 1, Text 2",
  "react-dom 2 (crate) · aarch64-apple-darwin\n  Apache-2.0 · taken under Apache-2.0 · Text 2",
  "Vendor marks (asset)\n  Trademarks · Text 1",
  "Licence texts", "Text 1", "reactive 3 (npm)\n  MIT · Text 1", "Text 2", "Another notice", "Text 3", "AGPL",
].join("\n\n");

test("index only package headings, retaining character offsets and references", () => {
  const { entries, texts, count } = indexLicences(sample);
  assert.equal(count, 3, "Vix Code itself and the assets aren't packages");
  assert.equal(entries.length, 5);
  assert.deepEqual(entries[0], { name: "Vix Code", offset: 0, refs: ["Text 3"] });
  assert.deepEqual(entries[2], { name: "react", offset: sample.indexOf("\nreact 2") + 1, refs: ["Text 1", "Text 2"] });
  assert.equal(texts.get("Text 2"), sample.lastIndexOf("Text 2"));
  assert.equal(entries[4]?.name, "Vendor marks");
});

test("match names literally, preferring exact names then prefixes, independent of case", () => {
  const { entries } = indexLicences(sample);
  const names = (query: string) => matchingPackages(entries, query).map(entry => entry.name);
  assert.deepEqual(names("  REACT "), ["react", "react-dom", "@example/react"]);
  assert.deepEqual(names("@example/"), ["@example/react"]);
  assert.deepEqual(names("MIT"), []);
  assert.deepEqual(names(".*"), []);
  assert.deepEqual(names(" "), []);
});

test("the shipped file's index reaches every numbered text", () => {
  const file = readFileSync(new URL("../src/generated/licences.txt", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const { entries, texts, count } = indexLicences(file);
  assert.ok(count > 0);
  // Vix Code's own AGPL-3.0 licence is the first entry and the first text.
  assert.deepEqual(entries[0] && { name: entries[0].name, offset: entries[0].offset, refs: entries[0].refs }, { name: "Vix Code", offset: 0, refs: ["Text 1"] });
  assert.match(file.slice(texts.get("Text 1")), /^Text 1\n\n[^\n]*\n\n\s*GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.equal(count, file.split("\n\nLicence texts\n\n")[0]!.match(/\((crate|npm)\)/g)?.length);
  assert.deepEqual(new Set(entries.flatMap(entry => entry.refs)), new Set(texts.keys()));
  for (const entry of entries) assert.ok(file.startsWith(entry.name, entry.offset) && entry.refs.length);
});
