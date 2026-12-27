// The window's tabs (terminals, browser tabs) stand in the strip of every page, whatever is on screen: the whole
// workbench is drawn once per page, without a browser, and its strip read.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import type { Request } from "../src/model/request.ts";
import { createStore, type Ports, type State, type View } from "../src/store.ts";

const hooks = registerHooks({
  resolve: (specifier, context, next) => next(specifier === "./style" ? "./style.ts" : specifier, context),
  load(url, context, next) {
    if (/\.(css|png|svg|jpg|webp|woff2)(\?.*)?$/.test(url)) return { shortCircuit: true, format: "module", source: "export default ''" };
    if (!/\.tsx?$/.test(url) || url.includes("/node_modules/") || url.includes("/tests/")) return next(url, context);
    // Drawn once, without a browser: what a store holds now is all there is.
    const read = readFileSync(new URL(url), "utf8");
    const text = !read.includes("useSyncExternalStore(") ? read
      : `${read.replaceAll("useSyncExternalStore(", "storeNow(")}\nfunction storeNow(on: never, now: never) { return useSyncExternalStore(on, now, now); }`;
    const source = ts.transpileModule(text, {
      fileName: url,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText.replaceAll("import.meta.env", "({})").replaceAll("import.meta.glob", "((..._) => ({}))");
    return { shortCircuit: true, format: "module", source };
  },
});
// The workbench's own stores (windows, terminals) listen for as long as the window lives.
after(() => { hooks.deregister(); setTimeout(() => process.exit(), 100).unref(); });

/** Answers anything asked of it, for what only a real page has. */
const anything = (): object => new Proxy(function () { /* nothing */ }, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => "" : key === "length" ? 0 : key === Symbol.iterator ? function* () { /* none */ } : anything()),
  apply: () => anything(), set: () => true,
});
const page = globalThis as unknown as Record<string, unknown>;
page.window ??= globalThis;
page.document ??= anything();
page.innerWidth = 1440;
page.matchMedia ??= () => ({ matches: false, addEventListener() { /* never */ }, removeEventListener() { /* never */ } });
page.localStorage ??= { getItem: () => null, setItem() { /* kept nowhere */ }, removeItem() { /* kept nowhere */ } };
page.addEventListener ??= () => undefined;
page.removeEventListener ??= () => undefined;

const project = { id: "p1", name: "acme", root: "/work/acme" };
const web = (thread: string, url: string, title: string) => ({
  thread, keep: false, stopped: false, active: 1, agent: { using: false, action: null, at: null },
  tabs: [{ id: 1, url, title, loading: false, canBack: false, canForward: false, width: null, started: false, failed: false, window: false }],
});

/** A window with a terminal, the app of a request and a page the person opened. */
async function made() {
  let ids = 0;
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project], workList: async () => ({ work: [] }),
    browser: {
      support: async () => ({ available: true, pick: true, profiles: true }),
      state: async (thread: string) => ({ ...web(thread, "", ""), tabs: [] }),
      pageOpen: async (thread: string, address: string) => web(thread, address, thread === "app" ? "Stockroom" : "The docs"),
    },
    start: async () => ({}), answer: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => `t${++ids}`, now: () => 1000,
  } as unknown as Ports);
  await store.load();
  await store.browser.load();
  store.engineStatus({ state: "ready", message: null, features: {} } as never);
  const first = await store.startThread(project, "A tracker", "auto");
  const second = await store.startThread(project, "A glossary", "auto");
  store.setTerminalPages([{ id: "term1", project: "p1", title: "acme shell" }]);
  await store.browser.openApp("app", 41030, true);
  store.browser.newPage();
  await store.browser.goPage(store.get().browser.pages[1]!, "example.com");
  return { store, first, second };
}

/** The tabs of the page's top strip, in order; `change`: the state as it would be with it. */
async function strip(store: Awaited<ReturnType<typeof made>>["store"], view: View, change?: (state: State) => Partial<State>) {
  store.show(view);
  const { StoreContext } = await import("../src/ui/useStore.ts");
  const { Workbench } = await import("../src/ui/App.tsx");
  const state = { ...store.get(), ...change?.(store.get()) };
  const html = renderToStaticMarkup(createElement(StoreContext, { value: change ? { ...store, get: () => state } : store }, createElement(Workbench)));
  // A page's own tabs (Tasks') and a pane's (the changes by agent) are lists after it.
  return [...html.split('role="tablist"')[1]!.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/gs)].map((tab) => tab[1]!.replace(/<[^>]+>/g, "").trim());
}
const TABS = ["acme shell", "Stockroom", "The docs"];

test("the terminals and the browser tabs stay in the strip on every page: a browser tab, a request, another one, New request, Tasks", async () => {
  const { store, first, second } = await made();
  const views: View[] = [{ kind: "browser", id: "app" }, { kind: "thread", id: first }, { kind: "thread", id: second }, { kind: "new" }, { kind: "tasks" }, { kind: "asks" }];
  for (const view of views) assert.deepEqual((await strip(store, view)).slice(1), TABS, JSON.stringify(view));
});

test("a panel that has a narrow window to itself has the tabs too, and so has the big terminal; beside the conversation it doesn't repeat them", async () => {
  const { store, first } = await made();
  const { rightPanel } = await import("../src/ui/rightPanel.ts");
  const { laneView } = await import("../src/terminal/laneView.ts");
  const { StoreContext } = await import("../src/ui/useStore.ts");
  const { Workbench } = await import("../src/ui/App.tsx");
  const view: View = { kind: "thread", id: first }, lane = store.get().requests[first]!.lanes[0]!;
  const two = (state: State) => ({ requests: { ...state.requests, [first]: { ...state.requests[first]!, lanes: [lane, { ...lane, id: "other", threadId: "other", name: "Reviewer" }] } } });
  rightPanel.open(lane.threadId);
  assert.deepEqual(await strip(store, view), ["A tracker", ...TABS]);
  const wide = renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(Workbench)));
  assert.equal(wide.split(">Stockroom<").length, 2, "once in the window");
  page.innerWidth = 760;
  try {
    assert.deepEqual(await strip(store, view), ["Work", ...TABS], "one agent's work");
    assert.deepEqual(await strip(store, view, two), [lane.name, ...TABS], "one of several agents");
    rightPanel.close([lane]);
    assert.deepEqual(await strip(store, view), ["A tracker", ...TABS], "closed, the conversation has them");
    rightPanel.show(first);
    assert.deepEqual((await strip(store, view, two)).slice(3), TABS, "the task list, after its own three");
  } finally {
    page.innerWidth = 1440;
    rightPanel.close([lane]);
    rightPanel.hide(first);
  }
  laneView.toggleBig(lane.threadId);
  assert.deepEqual(await strip(store, view), ["Work", ...TABS], "the big terminal");
  laneView.leaveBig();
});

test("a request that works says so in its tab behind a browser tab, as behind a terminal", async () => {
  const { store, first } = await made();
  const { StoreContext } = await import("../src/ui/useStore.ts");
  const { Workbench } = await import("../src/ui/App.tsx");
  const drawn = () => renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(Workbench)));
  const own = (html: string) => /<button[^>]*role="tab"[^>]*>(.*?)<\/button>/s.exec(html)![1]!;
  store.notification("thread.task", { thread: first, task: "k1", state: "executing", status: "applying", title: "A tracker" });
  store.show({ kind: "thread", id: first });
  const still = own(drawn());
  store.show({ kind: "terminal", id: "term1" });
  const behindTerminal = own(drawn());
  store.show({ kind: "browser", id: "app" });
  assert.equal(own(drawn()), behindTerminal);
  assert.notEqual(behindTerminal, still, "on the request itself its page says it");
});

test("Review, a cloud request's Review and Compare have the window's tabs beside their own", async () => {
  const { store, first } = await made();
  const as = (change: (request: Request) => object) => (state: State) => {
    const request = state.requests[first]!;
    return { requests: { ...state.requests, [first]: { ...request, ...change(request) } as Request } };
  };
  const done = (lane: Request["lanes"][number], more: object = {}, task: object = {}) => ({ ...lane, started: true,
    thread: { ...lane.thread!, task: { ...lane.thread!.task, status: "needsReview", state: "needsReview", files: 1, added: 2, removed: 0, ...task }, ...more } });
  const review = { kind: "thread", id: first, review: true } as const;
  assert.deepEqual(await strip(store, review, as((request) => ({ lanes: request.lanes.map((lane) => done(lane)), publication: { status: "ready", files: [], title: "A tracker", body: "" } }))),
    ["Pull request", ...TABS]);
  assert.deepEqual(await strip(store, review, as((request) => ({ lanes: request.lanes.map((lane) => done(lane, { cloud: { run: "c1", work: "w1", ended: false, questions: [] } }, { attention: "readyToPublish" })) }))),
    ["Pull request", ...TABS]);
  assert.deepEqual(await strip(store, review, as((request) => ({ race: { lanes: 2 }, lanes: [done(request.lanes[0]!), { ...done(request.lanes[0]!), id: "other", threadId: "other" }] }))),
    ["Compare 2 agents", "Walkthrough", ...TABS]);
});
