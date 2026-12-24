import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { parseProof } from "../src/model/proof.ts";

// Node strips types but not JSX: the actual components are compiled for this file, as diffView.test.ts does.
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

const target = { thread: "lane", scope: "agent", turn: null, project: "p", agent: "Claude Code" } as const;
const nothing = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("the closed proof line shows a failed check in the danger tone and stale proof in ink beside the Cube", async () => {
  const { ProofLine } = await import("../src/ui/ProofSection.tsx");
  const line = (state: string, checks: string[], checksState = state) => renderToStaticMarkup(createElement(ProofLine, {
    proof: parseProof({
      supported: true, automatic: true, checksState, checks: checks.map((each, n) => ({ name: `check ${n}`, state: each })),
      pictures: [{ id: "0f1e2d3c-0000-4000-8000-000000000001", shows: "Home", width: 10, height: 10, page: "/", at: 1, state }],
    })!,
  }));
  const toned = (html: string, tone: string, words: string) => new RegExp(`class="[^"]*text-${tone}[^"]*"[^>]*>${words}<`).test(html);

  assert.equal(text(line("current", ["passed"])), "1 picture checks passed");
  const failed = line("current", ["passed", "failed"]);
  assert.ok(toned(failed, "danger", "1 check failed"), failed);
  assert.doesNotMatch(failed, /passed|bg-success/);
  const stale = line("earlier", ["passed"]);
  assert.ok(stale.includes("Pictures and checks out of date") && stale.includes('data-state="needs-you"'), stale);
  assert.doesNotMatch(stale, /passed|bg-success/);
  const both = line("earlier", ["failed"]);
  assert.ok(both.includes("All out of date") && both.includes('data-state="needs-you"') && toned(both, "danger", "1 check failed"), both);
  const unknown = line("unknown", ["passed"]);
  assert.ok(unknown.includes("Version unknown") && unknown.includes('data-state="needs-you"'), unknown);
  assert.doesNotMatch(unknown, /passed|bg-success/);
});

test("every tool that can leave the toolbar is in its menu at the same width, and the reading goes last", async () => {
  const { ReviewTools } = await import("../src/ui/ReviewTools.tsx");
  for (const [room, hasReading] of [["panel", false], ["three", true], ["four", true]] as const) {
    const html = renderToStaticMarkup(createElement(ReviewTools, {
      room,
      reading: hasReading ? { value: "files", choose: nothing } : undefined,
      review: { target, blocked: null, start: nothing },
      preferences: { on: true, editing: false, edit: nothing },
    }));
    const [row, menu] = [html.slice(0, html.indexOf("<details")), html.slice(html.indexOf("<details"))];
    const widths = (part: string, pattern: RegExp) => [...part.matchAll(pattern)].map((match) => Number(match[1]));
    // In the row: the reading, Review with AI, Preferences. The menu itself appears with the first to fold.
    const hidden = widths(row, /@max-\[(\d+)px\]:hidden/g);
    const [appears, ...shown] = widths(menu, /@max-\[(\d+)px\]:block/g);
    assert.equal(hidden.length, hasReading ? 3 : 2);
    assert.deepEqual(shown, hidden, room);
    assert.deepEqual(hidden, [...hidden].sort((a, b) => a - b), room);
    assert.equal(appears, Math.max(...hidden), room);
    for (const words of ["Review with AI", "references", ...(hasReading ? ["Files", "Walkthrough"] : [])]) {
      assert.ok(text(row).includes(words) && text(menu).includes(words), `${room}: ${words}`);
    }
    assert.match(menu, /<summary aria-label="More for this change"/);
  }
});

test("what Review with AI is can be read before it runs, and so can why it can't", async () => {
  const { ReviewTools } = await import("../src/ui/ReviewTools.tsx");
  const { reviewNote } = await import("../src/ui/AiReview.tsx");
  assert.equal(reviewNote(target), "Claude Code reads this agent’s change: a judgement, not a check, on your own usage.");
  for (const blocked of [null, "Claude Code is writing a walkthrough in this lane"]) {
    const html = renderToStaticMarkup(createElement(ReviewTools, { room: "three", review: { target, blocked, start: nothing } }));
    const words = blocked ?? reviewNote(target);
    const described = /aria-describedby="([^"]+)"/.exec(html)![1]!;
    assert.ok(html.includes(`<span id="${described}" class="sr-only">${words}</span>`), "the button's description");
    assert.ok(html.includes(`title="${words}"`), "the button's title");
    assert.ok(text(html.slice(html.indexOf("<details"))).includes(`Review with AI ${words}`), "beside it in the menu");
    assert.equal((html.match(/<button[^>]* disabled=""/g) ?? []).length, blocked ? 2 : 0);
  }
  // With nothing to offer (a cloud change), there is no empty menu.
  assert.equal(renderToStaticMarkup(createElement(ReviewTools, { room: "three" })), "");
});
