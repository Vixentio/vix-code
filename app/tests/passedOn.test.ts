// One message, and what several agents made of it: said once under it and changed in place, with each agent's part and
// answer one press away, and what the person has to know in the open (model/requestTalk.ts, ui/RequestTalk.tsx).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { asidesOf } from "../src/model/asides.ts";
import { exchangeAt, exchangeNow } from "../src/model/exchange.ts";
import { requestTalk } from "../src/model/requestTalk.ts";
import type { Request } from "../src/model/request.ts";
import { agent, conversation, one, several, tick } from "./conversation.ts";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    let text = readFileSync(new URL(url), "utf8");
    if (url.endsWith("/CopyMessage.tsx")) text = text.replace("onClick={copy}", "$& data-copies={text}");
    const source = ts.transpileModule(text, { fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

const WORDS = "Before finishing, check your pages on a phone. Also have Orders and Guests checked.";
const part = (name: string) => `Check the ${name.toLowerCase()} page at a phone's width.`;
const route = (names: string[], more: object = {}) => ({ answered: false, route: { to: names.map((name) => ({ agent: name, message: part(name) })), together: [], said: "I’m having those pages checked.", ...more } });

/** Orders and Guests are done, Kitchen is at work, Reports waits for Kitchen. */
async function restaurant(answers: object[]) {
  const plan = { ...several("Restaurant app", "Orders"), agents: [...["Orders", "Guests", "Kitchen"].map((name) => agent(name)), agent("Reports", ["Kitchen"])] };
  const talk = await conversation({ first: "Build a restaurant app", plans: [plan, ...answers], features: { collab1: "available", messageRoutes: "available" } });
  for (const name of ["Orders", "Guests"]) await talk.works(name);
  await talk.state("Kitchen", { status: "applying" });
  const write = async (words = WORDS) => { await talk.store.write(talk.id, words); await tick(); };
  /** What the conversation says between the person's messages and the progress. */
  const drawn = async (request: Request = talk.now()) => {
    const { RequestTalk } = await import("../src/ui/RequestTalk.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
    const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(RequestTalk, { request, asides: asidesOf(request, 0, false) })));
    return { html, words: html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim() };
  };
  return { ...talk, write, drawn };
}
const narration = (text: string) => ({ kind: "narration", text });

test("one line says what became of a message that went to several, and each agent's part is one press away", async () => {
  const talk = await restaurant([route(["Orders", "Guests", "Kitchen", "Reports"])]);
  await talk.write();
  const lines = async () => /those pages checked\. (.*?) What each agent was asked$/.exec((await talk.drawn()).words)?.[1];
  assert.equal(await lines(), "Orders, Guests, and Kitchen are on it. Reports reads it when it starts.");
  const { words, html } = await talk.drawn();
  assert.equal(words.split(WORDS).length, 2, "the person's words stand once");
  assert.doesNotMatch(words, /page at a phone's width/, "nobody's part passes for something they wrote");
  assert.match(html, /aria-expanded="false"[^>]*>.*?What each agent was asked<\/button>/s);

  await talk.does("Orders", { kind: "tool", id: "o1", text: "Open a page in the browser" }, narration("The orders page fits a phone."));
  await talk.works("Orders", "The orders page fits a phone.", { files: 0 });
  assert.equal(await lines(), "Guests and Kitchen are on it. Reports reads it when it starts. Orders is done and changed no files.");
  await talk.does("Guests", { kind: "tool", id: "g1", text: "Edit src/guests.css" });
  await talk.works("Guests", "The table was cut off, and scrolls now.");
  await talk.works("Kitchen", "Fine at both widths.");
  assert.equal(await lines(), "Reports is on it. Orders and Kitchen are done and changed no files. Guests is done.");
  assert.doesNotMatch((await talk.drawn()).words, /fits a phone|was cut off|both widths/, "their answers are in the fold");
});

test("what the person has to know of it stands in the open", async () => {
  const talk = await restaurant([route(["Orders", "Guests", "Kitchen"])]);
  await talk.write();
  await talk.works("Orders", "The page fits.\n\nI couldn’t check the print view: there is no printer here.", { files: 0 });
  await talk.works("Guests", "It fits.\n\nShould the guest list scroll sideways?", { files: 0 });
  await talk.state("Kitchen", { status: "failed", failure: { code: "x", message: "The model is overloaded." } });
  const { words } = await talk.drawn();
  assert.match(words, /Orders I couldn’t check the print view: there is no printer here\./);
  assert.match(words, /Guests Should the guest list scroll sideways\?/);
  assert.match(words, /Kitchen Failed before it was done with this\./);
  assert.doesNotMatch(words, /The page fits|It fits/);
  // One it didn't reach.
  const now = talk.now(), aside = now.asides![0]!;
  const missed = { ...now, asides: [{ ...aside, to: aside.to!.map((each) => (each.words === part("Orders") ? { ...each, state: "missed" as const } : each)) }] };
  assert.match((await talk.drawn(missed)).words, /Orders Didn’t get this\. Write to it again\./);
});

test("a message only one agent has to do with has its answer under it", async () => {
  const talk = await restaurant([route(["Kitchen"], { said: "" })]);
  await talk.write("The kitchen page is too wide");
  assert.match((await talk.drawn()).words, /I’m on it\. Kitchen is on it\.$/);
  await talk.does("Kitchen", { kind: "tool", id: "k1", text: "Edit src/kitchen.css" });
  await talk.works("Kitchen", "The kitchen page fits now.");
  const { words } = await talk.drawn();
  assert.match(words, /I’m on it\. Kitchen The kitchen page fits now\.$/, words);
  assert.doesNotMatch(words, /What each agent/);
});

test("a message sent to every agent reads the same way, and a question keeps its answers open", async () => {
  const talk = await restaurant([]);
  const all = ["Orders", "Guests", "Kitchen"].map((name) => talk.lane(name).threadId);
  await talk.store.tellAll(talk.id, "Use euros everywhere", all);
  await tick();
  assert.match((await talk.drawn()).words, /Use euros everywhere Vix Code .{0,24}Orders, Guests, and Kitchen are on it\.$/);
  for (const name of ["Orders", "Guests", "Kitchen"]) await talk.works(name, `${name} shows euros.`);
  const { words } = await talk.drawn();
  assert.match(words, /What each agent answered$/);
  assert.doesNotMatch(words, /shows euros/);
  assert.equal(requestTalk(talk.now()).filter(({ kind }) => kind === "heard").length, 1);

  const asks = await restaurant([]);
  await asks.store.tellAll(asks.id, "Which package do you use for dates?", ["Orders", "Guests"].map((name) => asks.lane(name).threadId));
  await tick();
  for (const name of ["Orders", "Guests"]) await asks.works(name, `${name} uses none.`, { files: 0 });
  assert.match((await asks.drawn()).words, /Orders Orders uses none\. Guests Guests uses none\.$/);
});

test("a message that also puts agents of an earlier message to work names all who got it", async () => {
  const later = { ...several("Menu", "Menu"), agents: ["Menu", "Staff"].map((name) => agent(name)) };
  const talk = await conversation({ first: "Build a restaurant app", plans: [several("Restaurant app", "Orders", "Guests"), later] });
  for (const name of ["Orders", "Guests"]) await talk.works(name);
  await talk.checked();
  await talk.reply("Add a menu and the staff");
  await tick();
  for (const name of ["Menu", "Staff"]) await talk.state(name, { status: "applying" });
  await talk.store.tellAll(talk.id, "Use euros everywhere", ["Orders", "Menu", "Staff"].map((name) => talk.lane(name).threadId));
  await tick();
  const view = exchangeAt(talk.now(), exchangeNow(talk.now())), entries = requestTalk(view);
  assert.deepEqual(entries.filter(({ kind }) => kind === "you").map((entry) => entry.kind === "you" && [entry.text, entry.to && [...entry.to].sort()]), [["Use euros everywhere", null]]);
  assert.deepEqual(entries.flatMap((entry) => (entry.kind === "heard" ? [entry.heard.map(({ name }) => name).sort()] : [])), [["Menu", "Orders", "Staff"]]);
});

test("beside one agent's change stands what its own steps show, and nothing that can't be told from them", async () => {
  const talk = await conversation({ first: "Make the header sticky", plans: [one()] });
  const { ChangeActions } = await import("../src/ui/ChangeLine.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const drawn = (request: Request) => renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(ChangeActions, { request, onReview: () => undefined })))
    .replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const name = talk.now().lanes[0]!.name;
  const ran = async (id: string, text: string, succeeded = true) => talk.does(name, { kind: "tool", id, text }, { kind: "toolFinished", id, succeeded });
  await ran("e", "Edit src/header.css");
  await ran("t", "Run npm test");
  await talk.works(name, "The header stays at the top.");
  const now = talk.now(), app = { ...now, app: true } as unknown as Request;
  assert.equal(drawn(now), "Review Tests passed", "there is no app to open");
  assert.equal(drawn(app), "Try it Review Tests passed · Not opened in the browser");
  const lane = app.lanes[0]!, with_ = (more: object) => ({ ...app, lanes: [{ ...lane, thread: { ...lane.thread!, ...more } }] }) as Request;
  assert.equal(drawn(with_({ earlier: 40 })), "Try it Review Tests passed", "what isn't here any more may say otherwise");
  const items = lane.thread!.items, at = items.findIndex((item) => item.kind === "tool" && item.summary === "Run npm test");
  const looked = { ...items[at]!, id: "p", summary: "Open a page in the browser" };
  assert.equal(drawn(with_({ items: [...items.slice(0, at + 1), looked, ...items.slice(at + 1)] })), "Try it Review Tests passed");
  assert.equal(drawn(with_({ items: items.map((item, index) => (index === at ? { ...item, succeeded: false } : item)) })), "Try it Review Tests failed Not opened in the browser");
});
