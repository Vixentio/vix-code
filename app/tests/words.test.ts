// How a message is drawn (ui/stream/Words.tsx): the exact words, from their beginning only when they came while the page was open and
// nobody read them yet, and all at once for whoever wants no motion.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, afterEach, beforeEach, test } from "node:test";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { replies } from "../src/model/replies.ts";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

const { Words } = await import("../src/ui/stream/Words.tsx"), { Markdown } = await import("../src/ui/Markdown.tsx"), { LiveAnswer } = await import("../src/ui/Answer.tsx");

/** A window that draws, as far as a first drawing asks. */
const page = globalThis as unknown as Record<string, unknown>;
let calm = false;
beforeEach(() => {
  calm = false;
  page.requestAnimationFrame = () => 0;
  page.matchMedia = () => ({ matches: calm });
});
afterEach(() => { for (const each of ["requestAnimationFrame", "matchMedia", "document"]) delete page[each]; });

const words = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
const draw = (props: ComponentProps<typeof Words>) => renderToStaticMarkup(createElement(Words, props));
const whole = (text: string) => renderToStaticMarkup(createElement(Markdown, { className: "selectable md-talk", text }));
const LONG = "The refund goes through **three services**, and each one rounds. ".repeat(8).trim();

test("a message that came now begins at its beginning, and one that was there is there", () => {
  const fresh = draw({ id: "a", text: LONG, fresh: true });
  assert.ok(words(fresh).length > 20 && words(fresh).length < 60, words(fresh));
  assert.match(fresh, /aria-busy="true"/);
  assert.match(fresh, /animate-vx-fade/);
  assert.equal(draw({ id: "a", text: LONG }), whole(LONG), "history is drawn as Markdown and nothing else");
});

test("a short one is there whole", () => {
  const html = draw({ id: "b", text: "Done. The total is **right** now.", fresh: true });
  assert.equal(words(html), "Done. The total is right now.");
  assert.doesNotMatch(html, /aria-busy/);
});

test("words read on their turn's line stand as the message at once, however long it got", () => {
  replies.read("line", "lane-1");
  assert.equal(draw({ id: "line", text: "The total is right now.", fresh: true }), whole("The total is right now."));
  assert.equal(draw({ id: "line", text: LONG, fresh: true }), whole(LONG), "neither from its beginning nor faded in once more");
});

test("nothing is drawn bit by bit under Reduce Motion or where nobody can see it", () => {
  calm = true;
  assert.equal(draw({ id: "c", text: LONG, fresh: true }), whole(LONG));
  calm = false;
  page.document = { visibilityState: "hidden" };
  assert.equal(draw({ id: "c", text: LONG, fresh: true }), whole(LONG));
});

test("while an answer is written, the heading of its details is never seen", () => {
  after(() => replies.clear());
  calm = true; // all that may be seen of each piece
  const over = "The refund takes a part of an order now, and the customer gets the right amount back. ".repeat(3).trim();
  const text = `${over}\n\n## Implementation details\n\n- \`src/partial.ts\` has the path`;
  for (let to = 1; to <= text.length; to += 1) {
    replies.write("lane-2", text.slice(0, to));
    const html = renderToStaticMarkup(createElement(LiveAnswer, { of: "lane-2", folds: "marked" }));
    const said = words(/<div class="md [^]*?<\/div>/.exec(html)?.[0] ?? "");
    assert.ok(over.startsWith(said.trim()), `${to}: ${said.slice(-40)}`);
  }
});
