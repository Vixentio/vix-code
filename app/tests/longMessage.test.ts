// A long message of the person's folds to its first lines: when it does, which ones are unfolded, and that the page keeps every word.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { foldedHeight, unfolded } from "../src/ui/messageFold.ts";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

test("a message folds to five lines, and only when that hides more than one", () => {
  const lines = (count: number, line = 22) => foldedHeight(count * line, line);
  assert.deepEqual([1, 5, 6].map((count) => lines(count)), [null, null, null]);
  assert.deepEqual([lines(7), lines(400)], [110, 110]);
  // The conversation's larger words, in a wide window.
  assert.deepEqual([lines(6, 24), lines(7, 24)], [null, 120]);
  // A code block isn't made of the text's lines: what counts is the height drawn. Part of a pixel over isn't a line.
  assert.equal(foldedHeight(22 + 300, 22), 110);
  assert.equal(foldedHeight(6 * 22 + 0.6, 22), null);
});

test("a message that can't be measured yet shows whole", () => {
  assert.equal(foldedHeight(0, 22), null);
  assert.equal(foldedHeight(900, Number.NaN), null);
  assert.equal(foldedHeight(900, 0), null);
});

test("each message is unfolded on its own, and stays so while Vix Code runs", () => {
  let heard = 0;
  const leave = unfolded.subscribe(() => { heard += 1; });
  unfolded.set("thread-a:1", true);
  unfolded.set("thread-b:1", true);
  assert.deepEqual(["thread-a:1", "thread-a:2", "thread-b:1"].map(unfolded.has), [true, false, true]);
  unfolded.set("thread-a:1", false);
  assert.deepEqual(["thread-a:1", "thread-b:1"].map(unfolded.has), [false, true]);
  assert.equal(heard, 3);
  leave();
  unfolded.set("thread-b:1", false);
  assert.equal(heard, 3);
});

test("the whole message is in the page, however it is drawn, and a short one has no control", async () => {
  const { LongMessage } = await import("../src/ui/LongMessage.tsx");
  const words = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join("\n");
  const html = renderToStaticMarkup(createElement(LongMessage, { id: "m", children: createElement("p", null, words) }));
  assert.ok(html.includes(words));
  assert.doesNotMatch(html, /<button/);
});
