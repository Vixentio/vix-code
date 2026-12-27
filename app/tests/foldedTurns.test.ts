// What an agent's closed turn may never hide in the conversation: its answer, a step that was refused, and an answered
// question nothing came after (model/turnWork.ts, ui/Events.tsx).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import type { ChatItem } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    let text = readFileSync(new URL(url), "utf8");
    // Which Copy always shows, readable on the page.
    if (url.endsWith("/CopyMessage.tsx")) text = text.replace("onClick={copy}", "$& data-copies={text} data-always={always}");
    const source = ts.transpileModule(text, {
      fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

const store = createStore({} as unknown as Ports);
type How = { active?: boolean; earlier?: boolean; folds?: boolean };
/** A lane's events as the conversation draws them: `running`, ended, or of an `earlier` message. */
async function drawn(items: ChatItem[], { active = false, earlier = false, folds = true }: How = {}) {
  const { Events } = await import("../src/ui/Events.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const html = renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(Events, { items, active, earlier, folds, lane: true, numbered: !folds })));
  const words = (part: string) => part.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
  const line = /<li data-key="work[^"]*"[^>]*>(.*?)<\/li>/s.exec(html)?.[1] ?? "";
  return { words: words(html), line: words(line), always: [...html.matchAll(/data-copies="([^"]*)" data-always="true"/g)].map(([, text]) => text) };
}
const moments: [string, How][] = [["running", { active: true }], ["ended", {}], ["earlier", { earlier: true }]];

const you: ChatItem = { kind: "you", id: "0", text: "do it" };
const says = (id: string, text: string): ChatItem => ({ kind: "agent", id, text });
const step = (id: string, summary: string, more: object = {}): ChatItem => ({ kind: "tool", id, summary, succeeded: true, durationMs: 1, ...more }) as ChatItem;
const refused = (id: string, summary: string) => step(id, summary, { succeeded: undefined, durationMs: undefined, allowed: false });
const answer = "Stock is kept per warehouse. " + "An archived warehouse still counts, so the total is too high. ".repeat(4).trim();

test("an ended turn keeps its answer when the agent only signs off after it, with all it said in between", async () => {
  const items = [you, says("a", "I’ll look at the stock first."), step("r", "Read src/stock.ts"), says("b", answer), step("l", "Update its plan"), says("c", "The list is up to date."), step("m", "Read src/list.ts"), says("d", "All set.")];
  for (const how of [{}, { earlier: true }]) {
    const { words, always } = await drawn(items, how);
    assert.match(words, /Stock is kept per warehouse.*The list is up to date\..*All set\./, words);
    assert.doesNotMatch(words, /look at the stock first|stock\.ts|list\.ts/, "the way there stays under the line");
    assert.deepEqual(always, "earlier" in how ? [] : [answer], "and the answer is what its Copy always offers");
  }
  const running = (await drawn(items, { active: true })).words;
  assert.match(running, /All set\./);
  assert.doesNotMatch(running, /Stock is kept|up to date/, "while it runs, only the newest words");
});

test("a short answer in lines, or before a mere “All set.”, counts as one, and a long last message needs nothing before it", async () => {
  const listed = "Three things:\n\n- archived warehouses\n- missing ids\n- the default one";
  assert.match((await drawn([you, says("a", listed), step("l", "Update its plan"), says("b", "All set.")])).words, /archived warehouses.*All set\./);
  const line = "Stock is kept per warehouse. Six problems: 1 archived warehouses, 2 undefined ids, 3 default warehouse.";
  assert.match((await drawn([you, says("a", line), step("l", "Update its plan"), says("b", "All set.")])).words, /Six problems.*All set\./);
  assert.doesNotMatch((await drawn([you, says("a", line), step("e", "Edit a.ts"), says("b", "The total leaves archived warehouses out now.")])).words, /Six problems/, "what it said on the way to a short answer");
  assert.doesNotMatch((await drawn([you, says("a", "Before: " + answer), step("e", "Edit a.ts"), says("b", answer)])).words, /Before:/);
  assert.doesNotMatch((await drawn([you, says("a", "I’ll look first."), step("e", "Edit a.ts"), says("b", "Done.")])).words, /look first/, "nothing long was said: the newest words are the answer");
  // An answer of the turn before is that turn's own.
  const two = await drawn([you, says("a", answer), step("r", "Read a.ts"), { kind: "you", id: "1", text: "and now?" }, step("e", "Edit a.ts"), says("b", "Done.")]);
  assert.equal(two.words.split("Stock is kept").length - 1, 1);
});

test("a closed turn's line says that a step was refused, in every moment", async () => {
  const items = [you, says("a", "I’ll clean up."), refused("d", "Run git push --force"), step("e", "Edit a.ts"), says("b", "Done.")];
  for (const [moment, how] of moments) {
    const { line, words } = await drawn(items, how);
    assert.match(line, /\b1 denied\b/, `${moment}: ${line}`);
    assert.doesNotMatch(words, /git push/, "what it was is one press away");
  }
  assert.match((await drawn([you, refused("d", "Run git push --force")], { active: true })).line, /\b1 denied\b/, "at once, before anything comes after it");
  assert.match((await drawn([you, refused("d", "Run a"), refused("f", "Run b"), says("b", "Done.")])).line, /\b2 denied\b/);
  const fine = await drawn([you, step("e", "Edit a.ts"), step("t", "Run npm test", { succeeded: false }), says("b", "Done.")]);
  assert.doesNotMatch(fine.line, /denied|failed/, "a command that failed on the way is the agent's to deal with");
  // The agent's own page shows the step itself.
  assert.doesNotMatch((await drawn(items, { folds: false })).line, /denied/);
});

test("an answered question that is all that happened in a turn stays", async () => {
  const asked = { kind: "question", id: "q", summary: "Which place?", resolved: true } as ChatItem, turn = { kind: "turn", id: "t", thread: "x", number: 1 } as ChatItem;
  for (const [moment, how] of moments) {
    assert.match((await drawn([you, asked, turn], how)).words, /Answered Which place\?/, moment);
    assert.match((await drawn([you, asked], how)).words, /Answered Which place\?/, moment);
  }
  assert.doesNotMatch((await drawn([you, asked, step("e", "Edit a.ts"), says("b", "Done."), turn])).words, /Which place/, "with work after it, it is a part of that");
});
