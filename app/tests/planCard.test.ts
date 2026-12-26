// An agent's own plan over the message box: its buttons never scroll away, a long one starts short, and what was typed into
// its questions goes with Approve. And what the window offers once an agent failed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { createStore, type Ports } from "../src/store.ts";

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
const project = { id: "p1", name: "acme", root: "/work/acme" };
const steps = (count: number) => Array.from({ length: count }, (_, index) => ({ description: `Step number ${index + 1}.`, files: [`src/part${index + 1}.ts`] }));
const LONG = {
  id: "plan-1", goals: ["Track every order from the cart to the door.", "Keep the old order numbers."], changes: steps(30),
  questions: ["Which currency? Without an answer: US dollars.", "Is there a sign-in? Without an answer: no."],
  checks: ["npm test"], notes: ["Everything works from the keyboard."],
};

async function harness(agents: { name: string; depends_on?: string[] }[] = [], features: Record<string, string> = { plans2: "available", retryFailed: "available" }) {
  const calls: unknown[][] = [];
  let ids = 0;
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project], workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "i1", model: null, promptVersion: null, redactedSecrets: 0, proposal: {
      status: "planned", title: "Tracker", summary: "A tracker.",
      agents: agents.map(({ name, depends_on = [] }) => ({ name, responsibility: "implement", brief: `Build ${name}.`, depends_on, areas: [] })),
    } }),
    start: async () => ({}), answer: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    approvePlan: async (...args: unknown[]) => { calls.push(["approvePlan", ...args]); return {}; },
    newID: () => `t${++ids}`, now: () => 1000,
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features } as never);
  const id = agents.length ? await store.startRequest(project, "A tracker", "auto") : await store.startThread(project, "A tracker", "auto");
  if (agents.length && store.get().requests[id]?.phase === "awaitingApproval") await store.approveRequest(id);
  const request = () => store.get().requests[id]!;
  const lane = (name: string) => request().lanes.find((each) => each.name === name)!;
  const task = (thread: string, more: object) => store.notification("thread.task", { thread, title: "Tracker", ...more });
  const plans = (thread: string, plan: object) => task(thread, { status: "draft", state: "awaitingPlanApproval", isDraft: true, attention: "planApproval", plan });
  return { store, calls, id, request, lane, task, plans };
}

async function drawn<P extends object>(store: ReturnType<typeof createStore>, view: Promise<ComponentType<P>>, props: P) {
  const { StoreContext } = await import("../src/ui/useStore.ts");
  return renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(await view, props)));
}
const asks = () => import("../src/ui/Asks.tsx").then(({ Asks }) => Asks);
const progress = () => import("../src/ui/RunProgress.tsx").then(({ RunProgress }) => RunProgress);
const requestPlan = () => import("../src/ui/RequestPlan.tsx").then(({ RequestPlan }) => RequestPlan);

/** What is inside the element whose tag has `mark`. */
function inside(html: string, mark: string): string {
  const at = html.indexOf(mark);
  if (at < 0) return "";
  const start = html.lastIndexOf("<", at), tag = /^<(\w+)/.exec(html.slice(start))![1]!;
  let depth = 0;
  for (const found of html.slice(start).matchAll(new RegExp(`<(/?)${tag}\\b[^>]*>`, "g"))) {
    depth += found[1] ? -1 : 1;
    if (!depth) return html.slice(start, start + found.index + found[0].length);
  }
  return html.slice(start);
}

test("a plan of 30 steps keeps Cancel and Approve outside what scrolls, once each", async () => {
  const { store, request, plans } = await harness();
  plans(request().followed!, LONG);
  const html = await drawn(store, asks(), { request: request(), attached: true });
  assert.match(html, /id="pending-question"/);
  const scrolls = inside(html, "overflow-y-auto");
  assert.ok(scrolls.includes("Step number 1."), "the steps scroll");
  assert.doesNotMatch(scrolls, /data-key="a"|>Cancel</);
  assert.equal(html.match(/data-key="a"/g)?.length, 1);
  assert.equal(html.match(/Approve plan/g)?.length, 1);
  assert.match(html, />Cancel</);
});

test("a long plan starts with its first goal, five steps and its questions; the rest is one press away", async () => {
  const { store, request, plans } = await harness();
  plans(request().followed!, LONG);
  const words = text(await drawn(store, asks(), { request: request(), attached: true }));
  assert.match(words, /30 steps, 30 files/);
  assert.match(words, /Track every order/);
  assert.match(words, /Step number 5\./);
  assert.doesNotMatch(words, /Step number 6\.|src\/part1\.ts|Keep the old order numbers|npm test|from the keyboard/);
  assert.match(words, /25 more steps/);
  assert.match(words, /Show the whole plan/);
  assert.match(words, /Which currency\? Without an answer: US dollars\./);

  const { PlanWords } = await import("../src/ui/PlanCard.tsx");
  const whole = text(renderToStaticMarkup(createElement(PlanWords, { plan: LONG, whole: true })));
  for (const said of ["Step number 30.", "src/part30.ts", "Keep the old order numbers.", "npm test", "Everything works from the keyboard."]) assert.ok(whole.includes(said), said);
});

test("a small plan is all there at once, with nothing to unfold", async () => {
  const { store, request, plans } = await harness();
  plans(request().followed!, { goals: ["Fix the typo."], changes: steps(2) });
  const words = text(await drawn(store, asks(), { request: request(), attached: true }));
  assert.match(words, /Step number 2\. src\/part2\.ts/);
  assert.doesNotMatch(words, /Show the whole plan|question/);
});

test("a typed answer goes with Approve; an empty one doesn't", async () => {
  const { answered } = await import("../src/ui/PlanCard.tsx");
  assert.deepEqual(answered(LONG.questions, ["  Euros ", ""]), [{ question: LONG.questions[0], answer: "Euros" }]);
  assert.deepEqual(answered(LONG.questions, [undefined, "   "]), []);
});

test("an engine that takes no answers gets no fields, and a plan it can't go on with says why", async () => {
  const { store, request, plans } = await harness([], {});
  plans(request().followed!, { ...LONG, blocker: "It changes more files than one request usually does." });
  const html = await drawn(store, asks(), { request: request(), attached: true });
  assert.doesNotMatch(html, /<input/);
  assert.match(text(html), /Which currency\?/);
  assert.match(text(html), /It changes more files than one request usually does\./);
});

test("two agents' plans are shown one at a time, each named", async () => {
  const { store, request, plans, lane } = await harness([{ name: "Core" }, { name: "Page" }]);
  for (const name of ["Core", "Page"]) plans(lane(name).threadId, LONG);
  // The same plan beside its agent's own conversation: A is the other card's.
  const { LanePlan } = await import("../src/ui/PlanCard.tsx");
  const beside = await drawn(store, Promise.resolve(LanePlan), { request: request(), lane: lane("Page"), keys: false });
  assert.match(beside, /data-key="a"/);
  assert.doesNotMatch(beside, /<kbd/);
  const words = text(await drawn(store, asks(), { request: request(), attached: true }));
  assert.match(words, /Core’s plan/);
  assert.match(words, /1 of 2/);
  assert.doesNotMatch(words, /Page/);
});

test("the message box takes a change to the plan from an engine that can, and says the plan's state once", async () => {
  const composer = import("../src/ui/ThreadView.tsx").then(({ LaneComposer }) => LaneComposer);
  const { store, request, plans } = await harness();
  plans(request().followed!, LONG);
  const box = async () => inside(await drawn(store, composer, { request: request(), followed: request().lanes[0]! }), "<textarea");
  assert.match(await box(), /placeholder="Ask for a change to the plan"/);
  assert.doesNotMatch(await box(), /disabled=""/);
  store.engineStatus({ state: "ready", message: null, features: {} } as never);
  assert.match(await box(), /disabled=""/);
});

test("a box that takes nothing doesn't offer Queue", async () => {
  const { Composer } = await import("../src/ui/Composer.tsx");
  const { store } = await harness();
  const box = (disabled: boolean) => drawn(store, Promise.resolve(Composer as ComponentType<object>), { placeholder: "", disabled, runOn: null, onSend: () => {}, onQueue: async () => null, queueHint: "Queue" });
  assert.match(text(await box(false)), /Queue/);
  assert.doesNotMatch(text(await box(true)), /Queue/);
});

test("a failed agent says who waits for it, with Try again and Go on without it", async () => {
  const { store, id, request, lane, task } = await harness([{ name: "Core" }, { name: "Page", depends_on: ["Core"] }, { name: "Mail", depends_on: ["Page"] }, { name: "Docs" }]);
  task(lane("Core").threadId, { status: "failed", state: "failed", failure: { code: "agentExited", message: "The agent stopped." } });
  const words = async () => text(await drawn(store, progress(), { request: request() }));
  assert.match(await words(), /Core The agent stopped\. Page and Mail wait for it\. Go on without it Try again/);
  // One the engine can't try again is still left out.
  store.engineStatus({ state: "ready", message: null, features: {} } as never);
  assert.doesNotMatch(await words(), /Try again/);
  assert.match(await words(), /Go on without it/);
  store.goOnWithout(id, lane("Core").id);
  assert.match(text(await drawn(store, progress(), { request: request() })), /Core Left out/);
});

test("the agent's own box offers the same, and one agent alone only another try", async () => {
  const composer = import("../src/ui/ThreadView.tsx").then(({ LaneComposer }) => LaneComposer);
  const failed = { status: "failed", state: "failed", failure: { code: "agentExited", message: "The agent stopped." } };
  const several = await harness([{ name: "Core" }, { name: "Page", depends_on: ["Core"] }]);
  several.task(several.lane("Core").threadId, failed);
  const box = () => drawn(several.store, composer, { request: several.request(), followed: several.lane("Core") });
  assert.match(text(await box()), /Failed Page waits for it\. Go on without it Try again/);
  assert.match(await box(), /placeholder="Try again, then write here"/);
  // Nobody waits for one that was left out, and it can still be taken back.
  several.store.goOnWithout(several.id, several.lane("Core").id);
  assert.match(text(await box()), /Left out Try again/);
  assert.doesNotMatch(text(await box()), /waits for it|Go on without it/);
  const one = await harness();
  one.task(one.request().followed!, failed);
  const words = text(await drawn(one.store, composer, { request: one.request(), followed: one.request().lanes[0]! }));
  assert.match(words, /Failed Try again/);
  assert.doesNotMatch(words, /Go on without it/);
});

test("an agent whose copy is gone is marked as failed while somebody waits for it", async () => {
  const { store, request, lane, task } = await harness([{ name: "Core" }, { name: "Page", depends_on: ["Core"] }]);
  task(lane("Core").threadId, { status: "applying" });
  const gone = { ...request(), lanes: request().lanes.map((each) => (each.name === "Core" ? { ...each, gone: "copy" as const } : each)) };
  const row = inside(await drawn(store, progress(), { request: gone }), 'title="Open this agent’s work"');
  assert.match(row, /data-state="failed"/);
});

test("an agent that only reads isn't said to have changed nothing", async () => {
  const { agentRow } = await import("../src/ui/agentRow.ts");
  const { request, lane, task } = await harness([{ name: "Core" }, { name: "Page" }]);
  task(lane("Core").threadId, { status: "needsReview", files: 0 });
  const says = (writes: boolean) => agentRow(request(), { ...lane("Core"), writes }).doing;
  assert.equal(says(true), "Finished without changing a file");
  assert.doesNotMatch(says(false), /without changing/);
});

test("a request's plan says what goes first and what then runs together, and a cancelled one can be made again", async () => {
  const { wavesOf } = await import("../src/ui/RequestPlan.tsx");
  const agent = (name: string, ...dependsOn: string[]) => ({ name, dependsOn });
  const said = (...agents: ReturnType<typeof agent>[]) => wavesOf(agents).map(({ label, agents: these }) => `${label}: ${these.map(({ name }) => name).join(", ")}`);
  assert.deepEqual(said(agent("Core"), agent("Guests", "Core"), agent("Budget", "Core"), agent("Review", "Guests", "Budget")),
    ["First: Core", "Then, at the same time: Guests, Budget", "Then: Review"]);
  assert.deepEqual(said(agent("API"), agent("Docs")), ["All at the same time: API, Docs"]);
  // A plan that waits for itself still shows every agent.
  assert.deepEqual(said(agent("A", "B"), agent("B", "A")), ["All at the same time: A, B"]);

  const { store } = await harness([{ name: "Core" }, { name: "Page", depends_on: ["Core"] }]);
  const planning = await store.startRequest(project, "Another tracker", "alwaysAsk");
  assert.match(text(await drawn(store, requestPlan(), { request: store.get().requests[planning]! })), /First Core .*Then Page/);
  store.cancelRequest(planning);
  assert.match(text(await drawn(store, requestPlan(), { request: store.get().requests[planning]! })), /Plan cancelled\. .*Try again/);
});
