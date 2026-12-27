import assert from "node:assert/strict";
import { test } from "node:test";

import { devServers, parseOpened, type PageArea } from "../src/model/browser.ts";
import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, menuState, paletteItems } from "../src/ui/palette/items.ts";
import { runCommand } from "../src/ui/palette/run.ts";
import { covered, pagePlacer, shareOf, type PlacePorts } from "../src/ui/pagePlace.ts";

const lane = (thread: string, url: string, title = "", more: object = {}) => ({
  thread, keep: false, stopped: false, active: 1, agent: { using: false, action: null, at: null },
  tabs: [{ id: 1, url, title, loading: false, canBack: false, canForward: false, width: null, started: false, failed: false, window: false, ...more }],
});

/** The window over a Rust that opens every page, with the calls it got. */
async function made(more: Record<string, unknown> = {}, available = true, ports: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  let id = 0;
  const store = createStore({
    browser: {
      support: async () => ({ available, pick: true, profiles: true }),
      pageOpen: async (thread: string, address: string) => { calls.push(["open", thread, address]); return lane(thread, address, "Checkout"); },
      navigate: async (thread: string, tab: number, address: string) => { calls.push(["navigate", thread, tab, address]); return lane(thread, address); },
      pageClose: async (thread: string) => { calls.push(["close", thread]); },
      pagePopOut: async (thread: string) => { calls.push(["pop out", thread]); },
      ...more,
    },
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "acme", root: "/work/acme" }],
    workList: async () => ({ work: [] }),
    newID: () => `b${id += 1}`,
    now: () => 1000,
    ...ports,
  } as unknown as Ports);
  await store.load();
  await store.browser.load();
  const context = (extra = false) => ({
    state: { ...store.get(), localOnly: true }, store, sidebarHidden: false, extra,
    ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
  });
  return { store, calls, context, run: (command: Parameters<typeof runCommand>[0], extra = false) => runCommand(command, context(extra)) };
}
const web = (id: string) => ({ kind: "browser" as const, id });

test("New browser tab opens an empty tab in front, stepped through and closed with the terminals' keys, and in Back", async () => {
  const { store, calls, run } = await made();
  assert.equal(run("new-browser-tab"), true);
  assert.deepEqual([store.get().view, store.get().browser.pages, calls], [web("b1"), ["b1"], []], "nothing loads before an address");
  store.setTerminalPages([{ id: "t1", project: "p1", title: "acme" }]);
  run("new-browser-tab");
  assert.deepEqual(store.besideTabs(), { kind: "new" });
  for (const view of [{ kind: "new" }, { kind: "terminal", id: "t1" }, web("b1"), web("b2")]) {
    run("next-tab");
    assert.deepEqual(store.get().view, view);
  }
  assert.equal(run("close-terminal"), true);
  assert.deepEqual([store.get().view, store.get().browser.pages], [web("b1"), ["b1"]]);
  store.show({ kind: "tasks" });
  assert.equal(store.canGoBack(), true);
  store.goBack();
  assert.deepEqual(store.get().view, web("b1"));
  store.setTerminalPages([]);
  run("close-terminal");
  assert.notEqual(store.get().view.kind, "browser");
  store.goBack();
  assert.notEqual(store.get().view.kind, "browser", "Back never reaches a closed one");
  assert.deepEqual(calls, [["close", "b2"], ["close", "b1"]]);
});

test("the first address opens the tab's page, the next goes there in it, and one closed meanwhile keeps no page", async () => {
  const { store, calls } = await made();
  store.browser.newPage();
  await store.browser.goPage("b1", "127.0.0.1:41000");
  await store.browser.goPage("b1", "example.com");
  assert.deepEqual(calls, [["open", "b1", "127.0.0.1:41000"], ["navigate", "b1", 1, "example.com"]]);
  store.browser.newPage();
  const going = store.browser.goPage("b2", "example.com");
  await store.browser.closePage("b2");
  await going;
  assert.deepEqual(calls.slice(2), [["open", "b2", "example.com"], ["close", "b2"], ["close", "b2"]]);
  assert.deepEqual([store.get().browser.pages, Object.keys(store.get().browser.lanes)], [["b1"], ["b1"]]);
});

test("an address Rust refuses is said in the tab, which stays empty", async () => {
  const { store } = await made({ pageOpen: async () => { throw { reason: "browserAddressRefused", message: "Web addresses only." }; } });
  store.browser.newPage();
  await store.browser.goPage("b1", "file:///etc/passwd");
  assert.equal(store.get().browser.ui.b1?.error, "Web addresses only.");
  assert.deepEqual(store.get().browser.lanes, {});
});

test("a link that asks for a window opens a tab after its page's, in front only while that page is", async () => {
  const { store } = await made();
  store.browser.newPage();
  store.browser.newPage();
  store.show(web("b1"));
  store.browser.pageOpened({ thread: "linked", from: "b1" });
  assert.deepEqual([store.get().browser.pages, store.get().view], [["b1", "linked", "b2"], web("linked")]);
  store.show({ kind: "new" });
  store.browser.pageOpened({ thread: "later", from: "linked" });
  assert.deepEqual([store.get().browser.pages, store.get().view], [["b1", "linked", "later", "b2"], { kind: "new" }]);
  for (const wrong of [null, {}, { thread: "x" }, { thread: "", from: "b1" }, { thread: "linked", from: "b1" }]) store.browser.pageOpened(wrong);
  assert.equal(store.get().browser.pages.length, 4);
  assert.equal(parseOpened({ thread: 1, from: "b1" }), null);
});

test("a page in a window of its own leaves the strip, unless it couldn't get one", async () => {
  const { store } = await made();
  store.browser.newPage();
  await store.browser.popOutPage("b1");
  assert.deepEqual([store.get().browser.pages, store.get().view], [[], { kind: "new" }]);
  const other = await made({ pagePopOut: async () => { throw { reason: "browserFailed", message: "Try again." }; } });
  other.store.browser.newPage();
  await other.store.browser.popOutPage("b1");
  assert.deepEqual([other.store.get().browser.pages, other.store.get().browser.ui.b1?.error], [["b1"], "Try again."]);
});

test("a newer app brings its open page up to date without coming to the front, and opens none that is closed", async () => {
  const calls: unknown[][] = [];
  const did = (word: string) => async (thread: string, tab: number) => { calls.push([word, thread, tab]); return null; };
  const { store, calls: opened } = await made({ state: async (thread: string) => ({ ...lane(thread, ""), tabs: [] }), reload: did("reload"), show: did("show") });
  await store.browser.openApp("app", 41030, true, false);
  assert.deepEqual([opened, store.get().browser.pages], [[], []]);
  await store.browser.openApp("app", 41030, true);
  store.show({ kind: "new" });
  await store.browser.openApp("app", 41030, true, false);
  assert.deepEqual([calls, store.get().view], [[["reload", "app", 1]], { kind: "new" }]);
});

test("Try it opens the finished app as a tab of the strip, and the next time goes to that tab", async () => {
  const calls: unknown[][] = [];
  const did = (word: string) => async (thread: string, tab: number) => { calls.push([word, thread, tab]); return null; };
  const { store, calls: opened } = await made({ state: async (thread: string) => ({ ...lane(thread, ""), tabs: [] }), reload: did("reload"), show: did("show") });
  await store.browser.openApp("app", 41030, true);
  assert.deepEqual([store.get().browser.pages, store.get().view], [["app"], web("app")]);
  assert.deepEqual(opened, [["open", "app", "http://127.0.0.1:41030/"]]);
  store.show({ kind: "new" });
  await store.browser.openApp("app", 41030, false);
  assert.deepEqual([store.get().browser.pages, store.get().view, opened.length, calls], [["app"], web("app"), 1, []], "there already");
  await store.browser.openApp("app", 41030, true);
  assert.deepEqual(calls, [["reload", "app", 1]], "the server is a new one");
  await store.browser.openApp("app", 41050, true);
  assert.deepEqual(opened.at(-1), ["navigate", "app", 1, "http://127.0.0.1:41050/"], "another port since");
  await store.browser.closePage("app");
  await store.browser.openApp("app", 41050, false);
  assert.deepEqual([opened.at(-1), store.get().browser.pages], [["open", "app", "http://127.0.0.1:41050/"], ["app"]], "a closed one opens again");
});

test("Try it for one agent's work is a tab of the strip too, never the agent's own; its page is loaded again only for a new server or changed work", async () => {
  const calls: unknown[][] = [];
  const did = (word: string) => async (thread: string, tab: number) => { calls.push([word, thread, tab]); return null; };
  const { store, calls: opened } = await made({ state: async (thread: string) => ({ ...lane(thread, ""), tabs: [] }), reload: did("reload"), show: did("show") },
    true, { start: async () => ({}) });
  const agent = await store.startThread(store.get().projects[0]!, "A shop", "auto");
  store.environment.known(agent);
  const server = (state: string) => store.notification("environment.state", { thread: agent, state, port: 41030 });
  server("running");
  await Promise.all([store.browser.openAgentApp(agent, 41030), store.browser.openAgentApp(agent, 41030)]);
  const [app, ...more] = store.get().browser.pages;
  assert.ok(app && app !== agent && !more.length);
  assert.deepEqual([store.get().view, opened], [web(app), [["open", app, "http://127.0.0.1:41030/"]]]);
  store.show({ kind: "new" });
  await store.browser.openAgentApp(agent, 41030);
  assert.deepEqual([calls, store.get().browser.pages, store.get().view], [[], [app], web(app)], "what was typed into it stays");
  store.notification("thread.task", { thread: agent, status: "needsReview", files: 2, added: 9 });
  await store.browser.openAgentApp(agent, 41030);
  assert.deepEqual(calls.splice(0), [["reload", app, 1]], "the agent changed something");
  server("stopped");
  server("running");
  await store.browser.openAgentApp(agent, 41030);
  assert.deepEqual(calls.splice(0), [["reload", app, 1]], "the server is a new one");
  await store.browser.openAgentApp(agent, 41030);
  assert.deepEqual([calls, opened.length], [[], 1]);
});

test("looking at anything else keeps the tabs and their pages as they are; Back and Forward land on the one that was in front", async () => {
  const calls: unknown[][] = [];
  const did = (word: string) => async (...args: unknown[]) => { calls.push([word, ...args]); return null; };
  const { store, calls: opened } = await made({ state: async (thread: string) => ({ ...lane(thread, ""), tabs: [] }), reload: did("reload"), show: did("show"), close: did("close tab") },
    true, { start: async () => ({}) });
  const request = await store.startThread(store.get().projects[0]!, "A shop", "auto");
  await store.browser.openApp("shop", 41030, true);
  await store.browser.openApp("docs", 41050, true);
  const loads = opened.length;
  const kept = (what: string) => assert.deepEqual([store.get().browser.pages, opened.length, calls], [["shop", "docs"], loads, []], what);
  store.goBack();
  assert.deepEqual(store.get().view, web("shop"));
  store.goForward();
  assert.deepEqual(store.get().view, web("docs"));
  kept("Back and Forward between them");
  for (const view of [{ kind: "thread", id: request }, { kind: "thread", id: request, review: true }, { kind: "settings", section: "general" }, { kind: "tasks" }, { kind: "new" }] as const) {
    store.show(view);
    kept(JSON.stringify(view));
    store.goBack();
    assert.deepEqual(store.get().view, web("docs"), `Back from ${JSON.stringify(view)}`);
    store.goForward();
    store.goBack();
    kept(`and back from ${JSON.stringify(view)}`);
  }
});

test("a finished app whose page didn't open is tried again, and pressing twice opens one page", async () => {
  const calls: unknown[][] = [];
  let answer = (_: unknown) => {};
  const { store } = await made({
    state: async () => null,
    pageOpen: (thread: string) => { calls.push(["open", thread]); return new Promise((resolve) => { answer = resolve; }); },
    reload: async (thread: string, tab: number) => { calls.push(["reload", thread, tab]); return null; },
  });
  const first = store.browser.openApp("app", 41030, true);
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await store.browser.openApp("app", 41030, false);
  answer(lane("app", "http://127.0.0.1:41030/", "", { failed: true }));
  await first;
  await store.browser.openApp("app", 41030, false);
  assert.deepEqual(calls, [["open", "app"], ["reload", "app", 1]]);
});

test("a finished app the person gave a window comes forward there", async () => {
  const calls: unknown[][] = [];
  const there = lane("app", "http://127.0.0.1:41030/", "Shop", { window: true });
  const did = (word: string) => async (...args: unknown[]) => { calls.push([word, ...args]); return there; };
  const { store } = await made({ state: async () => there, show: did("show"), reload: did("reload") });
  const before = store.get().view;
  await store.browser.openApp("app", 41030, true);
  assert.deepEqual([calls, store.get().browser.pages, store.get().view], [[["show", "app", 1], ["reload", "app", 1]], [], before]);
});

test("a lane's page is placed, pictured and given a window by its tab, a strip's by its id alone", async () => {
  const calls: unknown[][] = [];
  const did = (word: string) => async (...args: unknown[]) => { calls.push([word, ...args]); return null; };
  const { store } = await made({ pagePlace: did("place"), pagePicture: did("picture"), pagePopOut: did("pop out") });
  void store.browser.placePage("t1", here, 3);
  await store.browser.placePage("t1", null, 3);
  await store.browser.placePage("b1", here);
  await store.browser.pagePicture("t1", 3);
  await store.browser.popOut("t1", 3);
  assert.deepEqual(calls, [["place", "t1", here, 3], ["place", "t1", null, 3], ["place", "b1", here, undefined], ["picture", "t1", 3], ["pop out", "t1", 3]]);
});

test("the palette and the menu offer a browser tab only where there's a browser, and never in an extra window", async () => {
  const mac = await made();
  const spec = commandSpecs(mac.context())["new-browser-tab"];
  assert.deepEqual([spec.label, spec.shortcut, spec.disabled], ["New browser tab", "newBrowserTab", undefined]);
  assert.ok(menuState(mac.context()).enabled.includes("new-browser-tab"));
  assert.ok(paletteItems(mac.context()).some((item) => item.label === "New browser tab"));
  assert.ok(commandSpecs(mac.context(true))["new-browser-tab"].disabled);
  assert.equal(mac.run("new-browser-tab", true), false);
  const elsewhere = await made({}, false);
  assert.ok(commandSpecs(elsewhere.context())["new-browser-tab"].disabled);
  assert.ok(!paletteItems(elsewhere.context()).some((item) => item.label === "New browser tab"));
  assert.equal(elsewhere.run("new-browser-tab"), false);
  elsewhere.store.browser.newPage();
  assert.deepEqual(elsewhere.store.get().browser.pages, []);
});

test("an empty tab lists the dev servers running now, each with its request", () => {
  const requests = [{ name: "refunds", lanes: [{ threadId: "a" }, { threadId: "b" }] }, { name: "search", lanes: [{ threadId: "c" }] }];
  const servers = devServers({
    a: { state: "running", port: 41002 }, b: { state: "stopped", port: 41001 }, c: { state: "running", port: 41000 }, gone: { state: "running", port: 41005 },
  }, requests);
  assert.deepEqual(servers.map(({ thread, request, port }) => [thread, request.name, port]), [["c", "search", 41000], ["a", "refunds", 41002]]);
});

test("anything over the page's area is found, wherever it is, and nothing beside it", () => {
  const area = { left: 300, top: 80, width: 900, height: 700 };
  const over = (box: { left: number; top: number; width: number; height: number } | null) => covered(area, (x, y) =>
    (box && x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height ? "menu" : "page"), (found) => found === "page");
  assert.equal(over(null), false);
  assert.equal(over({ left: 0, top: 0, width: 1400, height: 900 }), true, "a sheet over everything");
  assert.equal(over({ left: 500, top: 40, width: 200, height: 60 }), true, "a menu that reaches a little way in");
  assert.equal(over({ left: 700, top: 400, width: 40, height: 40 }), true, "something small in the middle");
  assert.equal(over({ left: 1190, top: 760, width: 300, height: 60 }), true, "a corner");
  assert.equal(over({ left: 0, top: 0, width: 300, height: 900 }), false, "the sidebar beside it");
  assert.equal(over({ left: 300, top: 0, width: 900, height: 80 }), false, "the strips above it");
  assert.equal(covered({ ...area, height: 0 }, () => "menu", () => false), false, "no area");
  assert.equal(covered(area, () => null, () => false), false, "outside the window");
});

test("the area is told in shares of the window's page", () => {
  assert.deepEqual(shareOf({ left: 300, top: 80, width: 900, height: 720 }, { left: 0, top: 0, width: 1200, height: 800 }), { x: 0.25, y: 0.1, width: 0.75, height: 0.9 });
});

const here: PageArea = { x: 0.25, y: 0.1, width: 0.75, height: 0.9 };
const wider: PageArea = { ...here, x: 0, width: 1 };
const settled = () => new Promise((resolve) => { setTimeout(resolve, 20); });
function placed(more: Partial<PlacePorts> = {}) {
  const steps: string[] = [];
  const placer = pagePlacer({
    place: async (area) => { steps.push(area ? `place ${area.x}` : "aside"); },
    picture: async () => "data:image/jpeg;base64,AA==",
    still: async (picture) => { steps.push(picture ? "picture" : "no picture"); },
    ...more,
  });
  return { steps, placer };
}

test("the page steps aside only once its picture shows, and is back before the picture goes", async () => {
  const { steps, placer } = placed();
  placer.set(here);
  await settled();
  placer.set({ ...here });
  await settled();
  assert.deepEqual(steps, ["place 0.25"], "the same place again is nothing to do");
  placer.set(null);
  await settled();
  placer.set(wider);
  await settled();
  assert.deepEqual(steps, ["place 0.25", "picture", "aside", "place 0", "no picture"]);
});

test("a page that gives no picture still steps aside, and one uncovered meanwhile stays", async () => {
  const none = placed({ picture: async () => { throw new Error("gone"); } });
  none.placer.set(here);
  await settled();
  none.placer.set(null);
  await settled();
  assert.deepEqual(none.steps, ["place 0.25", "aside"]);
  let give = (_: string) => {};
  const slow = placed({ picture: () => new Promise((resolve) => { give = resolve; }) });
  slow.placer.set(here);
  await settled();
  slow.placer.set(null);
  slow.placer.set(here);
  give("data:,");
  await settled();
  assert.deepEqual(slow.steps, ["place 0.25"]);
});

test("a tab that leaves the screen puts its page away at once, with no picture, and nothing brings it back", async () => {
  const { steps, placer } = placed();
  placer.set(here);
  placer.end();
  placer.set(here);
  await settled();
  assert.deepEqual(steps, ["place 0.25", "aside"]);
});
