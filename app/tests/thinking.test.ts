// The thinking line: it says what is known of the run and nothing else, has Cancel beside it, and is gone once the plan is there.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { replies } from "../src/model/replies.ts";
import { createStore, type Ports } from "../src/store.ts";
import { thinkingOf } from "../src/ui/thinkingKind.ts";

const hooks = registerHooks({
  resolve: (specifier, context, next) => next(specifier === "./style" ? "./style.ts" : specifier, context),
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!/\.tsx?$/.test(url) || url.includes("/node_modules/")) return next(url, context);
    // Drawn once, without a browser: what a store holds now is all there is.
    const read = readFileSync(new URL(url), "utf8");
    const text = !read.includes("useSyncExternalStore(") ? read
      : `${read.replaceAll("useSyncExternalStore(", "storeNow(")}\nfunction storeNow(on: never, now: never) { return useSyncExternalStore(on, now, now); }`;
    const source = ts.transpileModule(text, {
      fileName: url,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** What a screen reader hears of the line. */
const spoken = (html: string) => text((/<span role="status".*?<\/span><\/span>/.exec(html)?.[0] ?? "").replace(/<span aria-hidden="true".*?<\/span>/g, ""));

test("the label follows what the run did, and never guesses", () => {
  const says = (herePlan: Parameters<typeof thinkingOf>[0]["herePlan"], writing = false) => thinkingOf({ herePlan }, writing).label;
  // Vixentio's planner reports nothing before its plan; neither does a run that only started.
  assert.equal(says(undefined), "Thinking");
  assert.equal(says({ id: "r" }), "Thinking");
  assert.equal(says({ id: "r", reads: true }), "Exploring the codebase");
  assert.equal(says({ id: "r", reads: true }, true), "Planning");
  assert.equal(says({ id: "r", words: "I'll start with the refund." }), "Planning");
  assert.equal(thinkingOf({ cloud: {} as never, herePlan: undefined }, false).label, "Reading the repository in the cloud");
});

/** A request whose planner on this computer waits until it is told what to answer. */
async function planning() {
  let answer: (plan: unknown) => void = () => {};
  const stopped: string[] = [];
  let ids = 0;
  const store = createStore({
    accountState: async () => ({ signedIn: false }), signOut: async () => undefined, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [], workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "network", message: "Vixentio could not be reached." }; },
    herePlan: { make: () => new Promise((done) => { answer = done as typeof answer; }), stop: async (id: string) => { stopped.push(id); } },
    newID: () => `t${++ids}`, now: () => 1000,
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { planHere: "available" } } as never);
  void store.startRequest({ id: "p1", name: "acme", root: "/work/acme" }, "A tracker", "alwaysAsk");
  for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  const request = () => Object.values(store.get().requests)[0]!;
  const { RequestPlan } = await import("../src/ui/RequestPlan.tsx");
  const { StoreContext } = await import("../src/ui/useStore.ts");
  const drawn = () => renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(RequestPlan, { request: request() } as never)));
  return { store, request, drawn, stopped, answer: async (plan: unknown) => { answer(plan); for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setTimeout(resolve, 1)); } };
}

test("while it plans: one line with the figure, the label and Cancel, and only the label is read out", async () => {
  const { store, request, drawn } = await planning();
  assert.equal(request().phase, "planning");
  const run = request().herePlan!.id;
  let html = drawn();
  assert.equal(spoken(html), "Thinking");
  assert.match(html, /<canvas aria-hidden="true"/);
  assert.equal(html.match(/>Cancel</g)?.length, 1);
  // Cancel is on the label's own line, after it.
  assert.match(html, /<div class="talk-words flex[^"]*">(?:(?!<\/div>).)*role="status"(?:(?!<\/div>).)*>Cancel<\/button><\/div>/);
  store.notification("plan.hereActivity", { plan: run, kind: "progress", reads: 2 });
  assert.equal(spoken(drawn()), "Exploring the codebase");
  store.notification("plan.hereActivity", { plan: run, kind: "message", text: "I'll start with the list." });
  html = drawn();
  assert.equal(spoken(html), "Planning");
  assert.match(text(html), /start with the list\./);
});

test("nothing moves once the plan is there, cancelled or failed", async () => {
  const done = await planning();
  done.store.notification("plan.hereActivity", { plan: done.request().herePlan!.id, kind: "message", text: "One agent is enough." });
  await done.answer({ succeeded: true, proposal: { status: "unclear", agents: [], question: "Which currency?" } });
  assert.doesNotMatch(done.drawn(), /<canvas|Thinking|Planning/);
  assert.match(text(done.drawn()), /One agent is enough\. Thought for 1s/);

  const cancelled = await planning();
  const run = cancelled.request().herePlan!.id;
  cancelled.store.cancelRequest(cancelled.request().id);
  assert.deepEqual(cancelled.stopped, [run]);
  assert.doesNotMatch(cancelled.drawn(), /<canvas/);

  const failed = await planning();
  await failed.answer({ succeeded: false, reason: "failed" });
  assert.notEqual(failed.request().phase, "planning");
  assert.doesNotMatch(failed.drawn(), /<canvas/);
  assert.equal(replies.of(run), "");
});
