import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addressPlaceholder, agentBanner, devServerTab, BROWSER_WORDS, CONSOLE_KEEP, levelTone, MAX_TABS, mergeConsole, parseConsole, parseLane, parseSupport, namedWidth, pageWait, shownTab, tabName, typedWidth,
  type ConsoleEntry,
} from "../src/model/browser.ts";
import { createStore, type Ports } from "../src/store.ts";

const THREAD = "6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f";
const tab = (id: number, url = "http://127.0.0.1:41000/", title = "") => ({ id, url, title, loading: false, canBack: false, canForward: false, width: null, started: false, failed: false, window: false });
const lane = (change: Record<string, unknown> = {}) => ({
  thread: THREAD, tabs: [tab(1)], active: 1, keep: false, agent: { using: false, action: null, at: null }, stopped: false, ...change,
});

test("Rust's view of a lane's browser is read field by field, wrong fields dropped", () => {
  assert.equal(parseLane(null), null);
  assert.equal(parseLane({ tabs: [] }), null);
  const read = parseLane({
    thread: THREAD,
    tabs: [tab(1, "https://example.com/", "Example"), { id: -1 }, { id: "2" }, "x", { ...tab(3), title: "t".repeat(500), loading: "yes" }],
    active: 42, keep: "true", agent: { using: true, action: "Clicked e3", at: 1766250000000 }, stopped: 1,
  })!;
  assert.deepEqual(read.tabs.map((item) => item.id), [1, 3]);
  assert.equal(read.tabs[1]!.title.length, 200);
  assert.equal(read.tabs[1]!.loading, false);
  assert.equal(read.active, 3, "an active tab that isn't open falls back to the last");
  assert.equal(read.keep, false);
  assert.equal(read.stopped, false);
  assert.deepEqual(read.agent, { using: true, action: "Clicked e3", at: 1766250000000 });
  const many = parseLane({ thread: THREAD, tabs: Array.from({ length: 12 }, (_, i) => tab(i + 1)) })!;
  assert.equal(many.tabs.length, MAX_TABS);
  assert.equal(parseLane({ thread: THREAD })!.active, null);
  assert.deepEqual(parseSupport({ available: true, pick: "yes" }), { available: true, pick: false, profiles: false });
  assert.deepEqual(parseSupport(null), { available: false, pick: false, profiles: false });
});

test("a tab says whether its page is there, opened and has a window, and only a plain yes counts", () => {
  const read = parseLane({ thread: THREAD, tabs: [{ ...tab(1), started: true, failed: true, window: true }, { ...tab(2), started: 1, failed: "yes", window: 1 }] })!;
  assert.deepEqual(read.tabs.map(({ started, failed, window }) => [started, failed, window]), [[true, true, true], [false, false, false]]);
});

test("while there is no page to show, the view says why, and offers Reload only when that could help", () => {
  const at = (state: string) => ({ state, port: 41000 });
  const page = (change: object) => ({ ...tab(1), ...change });
  const line = (...asked: Parameters<typeof pageWait>) => pageWait(...asked)?.line ?? null;
  assert.equal(line(null, at("starting")), "Starting the app");
  assert.equal(line(page({ failed: true }), at("starting")), "Starting the app");
  assert.equal(line(page({ loading: true }), at("running")), "Waiting for the app to answer");
  assert.equal(line({ ...tab(1, "https://example.com/"), loading: true }, at("starting")), "Loading the page", "not the app's");
  assert.deepEqual(pageWait(page({ failed: true }), at("running")), { line: "The page didn't open", reload: true });
  assert.equal(line(page({ failed: true })), "The page didn't open");
  // A page that is there stays while it goes on to the next one, and while the server starts again.
  assert.equal(line(page({ loading: true, title: "Shop" }), at("running")), null);
  assert.equal(line(page({ title: "Shop" }), at("starting")), null);
  // So does one without a title that never stops asking for something.
  for (const state of ["running", "starting"]) assert.equal(line(page({ loading: true, started: true }), at(state)), null, state);
  assert.equal(line({ ...tab(1, "https://example.com/"), loading: true, started: true }), null);
  assert.equal(line(null, at("stopped")), null);
});

test("console lines are kept once each, newest last, within the bound", () => {
  const read = parseConsole({ entries: [
    { seq: 1, level: "log", text: "booted", at: 5 }, { seq: 2, level: "evil", text: "x" }, { seq: 3, level: "error", text: "" },
    { seq: "4", level: "log", text: "x" }, { seq: 5, level: "dialog", text: "alert: hi" },
  ], next: 5 });
  assert.deepEqual(read.entries.map((entry) => entry.seq), [1, 5]);
  assert.equal(read.next, 5);
  const shown: ConsoleEntry[] = read.entries;
  assert.deepEqual(mergeConsole(shown, [{ seq: 5, level: "log", text: "again", at: 0 }, { seq: 6, level: "warn", text: "w", at: 0 }]).map((e) => e.seq), [1, 5, 6]);
  const lots = Array.from({ length: CONSOLE_KEEP + 30 }, (_, i): ConsoleEntry => ({ seq: i + 1, level: "log", text: `${i}`, at: 0 }));
  const merged = mergeConsole([], lots);
  assert.equal(merged.length, CONSOLE_KEEP);
  assert.equal(merged.at(-1)!.seq, CONSOLE_KEEP + 30);
  assert.equal(levelTone("error"), "danger");
  assert.equal(levelTone("dialog"), "warning");
  assert.equal(levelTone("log"), "quiet");
});

test("tabs are named by their page, and the banner says what the agent is doing or that it was stopped", () => {
  assert.equal(tabName(tab(1, "https://example.com/", "Example")), "Example");
  assert.equal(tabName(tab(1, "http://localhost:5173/")), "localhost:5173");
  assert.equal(tabName(tab(1, "")), "New tab");
  assert.equal(shownTab(undefined), null);
  assert.equal(shownTab(parseLane(lane({ tabs: [tab(1), tab(2)], active: 1 }))!)!.id, 1);
  assert.equal(agentBanner(parseLane(lane())!, "Claude Code", true), null);
  assert.deepEqual(agentBanner(parseLane(lane({ agent: { using: true, action: "Clicked e3", at: 1 } }))!, "Claude Code", true),
    { kind: "using", line: "Claude Code is using this browser", detail: "Clicked e3" });
  assert.deepEqual(agentBanner(parseLane(lane({ stopped: true, agent: { using: true, action: "x", at: 1 } }))!, "Claude Code", false),
    { kind: "stopped", line: BROWSER_WORDS.stopped });
  assert.equal(agentBanner(parseLane(lane({ agent: { using: true, action: "Took proof", at: 1 } }))!, "Claude Code", false), null, "its turn is over");
  // UI words: plain, sentence case, no exclamation marks or em dashes.
  for (const words of Object.values(BROWSER_WORDS)) assert.doesNotMatch(words, /[!—]|Orchestrator/);
});

function ports(browser: Ports["browser"], calls: string[], previewWindows?: Ports["previewWindows"]): Ports {
  return {
    browser,
    previewWindows,
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({}),
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async (thread: string, text: string) => { calls.push(`steer ${thread} ${text}`); return {}; },
    stop: async () => ({}),
    newID: () => "t1",
    now: () => 1000,
  } as unknown as Ports;
}

test("the store keeps Rust's view, says failures in the view, and Stop and Allow reach Rust with only the lane", async () => {
  const calls: unknown[][] = [];
  let current = lane();
  const answer = (change: Record<string, unknown> = {}) => { current = { ...current, ...change }; return current; };
  const api = {
    support: async () => ({ available: true, pick: true, profiles: true }),
    state: async () => current,
    open: async (thread: string, address: string | null) => {
      calls.push(["open", thread, address]);
      if (address === "file:///etc/passwd") throw { reason: "browserAddressRefused", message: "Vix Code's browser opens web addresses (http or https) only." };
      return answer({ tabs: [...current.tabs, tab(2, address ?? "http://127.0.0.1:41000/")], active: 2 });
    },
    navigate: async (...args: unknown[]) => { calls.push(["navigate", ...args]); return current; },
    back: async (...args: unknown[]) => { calls.push(["back", ...args]); return current; },
    forward: async (...args: unknown[]) => { calls.push(["forward", ...args]); return current; },
    reload: async (...args: unknown[]) => { calls.push(["reload", ...args]); return current; },
    show: async (...args: unknown[]) => { calls.push(["show", ...args]); return current; },
    width: async (...args: unknown[]) => { calls.push(["width", ...args]); return answer({ tabs: [{ ...tab(2), width: args[2] }], active: 2 }); },
    close: async (...args: unknown[]) => { calls.push(["close", ...args]); return answer({ tabs: [tab(1)], active: 1 }); },
    pick: async () => ({ outcome: "picked", element: { tag: "button", classes: [], path: [], attributes: [], styles: [], name: "Save" } }),
    console: async (_thread: string, _tab: number, after: number) => {
      calls.push(["console", after]);
      return { entries: [{ seq: after + 1, level: "error", text: `line ${after + 1}`, at: 1 }], next: after + 1, dropped: 0 };
    },
    setProfile: async (thread: string, keep: boolean) => { calls.push(["keep", thread, keep]); return answer({ keep }); },
    forgetProfile: async (thread: string) => { calls.push(["forget", thread]); return answer({ keep: false, tabs: [], active: null }); },
    stopAgent: async (thread: string) => { calls.push(["stop", thread]); return answer({ stopped: true, agent: { using: false, action: null, at: 1 } }); },
    allowAgent: async (thread: string) => { calls.push(["allow", thread]); return answer({ stopped: false }); },
    onState: async () => () => undefined,
  } as unknown as Ports["browser"];
  const store = createStore(ports(api, []));
  await store.browser.load();
  assert.deepEqual(store.get().browser.support, { available: true, pick: true, profiles: true });
  await store.browser.refresh(THREAD);
  assert.equal(store.get().browser.lanes[THREAD]!.tabs.length, 1);

  await store.browser.open(THREAD, null);
  assert.deepEqual(calls.at(-1), ["open", THREAD, null]);
  assert.equal(store.get().browser.lanes[THREAD]!.active, 2);
  await store.browser.open(THREAD, "file:///etc/passwd");
  assert.equal(store.get().browser.ui[THREAD]!.error, "Vix Code's browser opens web addresses (http or https) only.");
  assert.equal(store.get().browser.ui[THREAD]!.busy, false);
  await store.browser.navigate(THREAD, 2, "localhost:5173");
  assert.equal(store.get().browser.ui[THREAD]!.error, null, "the next command clears the last failure");
  assert.deepEqual(calls.at(-1), ["navigate", THREAD, 2, "localhost:5173"]);

  await store.browser.width(THREAD, 2, 390);
  assert.deepEqual(calls.at(-1), ["width", THREAD, 2, 390]);
  assert.equal(store.get().browser.lanes[THREAD]!.tabs[0]!.width, 390);

  // Open in browser on the Dev server row: the tab at the dev server comes forward; with none, one opens there.
  await store.browser.openDevServer(THREAD, 41000);
  assert.deepEqual(calls.at(-1), ["show", THREAD, 2], "the shown tab is at the dev server");
  const opened = calls.length;
  await store.browser.openDevServer(THREAD, 41020);
  assert.deepEqual(calls.at(-1), ["open", THREAD, null]);
  assert.equal(calls.length, opened + 1);

  // Pressed twice while the server started: one page.
  await Promise.all([store.browser.openDevServer(THREAD, 41020), store.browser.openDevServer(THREAD, 41020)]);
  assert.equal(calls.length, opened + 2);

  // Rust's event replaces the view (an agent's action, a page load).
  store.browser.changed({ ...current, agent: { using: true, action: "Clicked e3", at: 5 } });
  assert.equal(store.get().browser.lanes[THREAD]!.agent.action, "Clicked e3");
  store.browser.changed({ nonsense: true });
  assert.equal(store.get().browser.lanes[THREAD]!.agent.action, "Clicked e3", "an unreadable event changes nothing");

  await store.browser.stopAgent(THREAD);
  assert.equal(store.get().browser.lanes[THREAD]!.stopped, true);
  await store.browser.allowAgent(THREAD);
  assert.equal(store.get().browser.lanes[THREAD]!.stopped, false);
  await store.browser.setKeep(THREAD, true);
  assert.equal(store.get().browser.lanes[THREAD]!.keep, true);
  await store.browser.forget(THREAD);
  assert.equal(store.get().browser.lanes[THREAD]!.keep, false);
  assert.deepEqual(calls.filter((call) => ["stop", "allow", "keep", "forget"].includes(call[0] as string)),
    [["stop", THREAD], ["allow", THREAD], ["keep", THREAD, true], ["forget", THREAD]]);
});

test("the console reads only what's new for the shown tab, and a new tab starts its own list", async () => {
  const calls: unknown[][] = [];
  const api = {
    console: async (_thread: string, shown: number, after: number) => {
      calls.push([shown, after]);
      return { entries: [{ seq: after + 1, level: "log", text: `tab ${shown}`, at: 1 }], next: after + 1, dropped: 0 };
    },
  } as unknown as Ports["browser"];
  const store = createStore(ports(api, []));
  await store.browser.readConsole(THREAD, 1);
  await store.browser.readConsole(THREAD, 1);
  assert.deepEqual(store.get().browser.ui[THREAD]!.console!.entries.map((entry) => entry.seq), [1, 2]);
  await store.browser.readConsole(THREAD, 2);
  assert.deepEqual(calls, [[1, 0], [1, 1], [2, 0]]);
  assert.deepEqual(store.get().browser.ui[THREAD]!.console, { tab: 2, entries: [{ seq: 1, level: "log", text: "tab 2", at: 1 }], next: 1 });
  store.browser.clearConsole(THREAD);
  assert.deepEqual(store.get().browser.ui[THREAD]!.console!.entries, []);
});

test("an element picked in the browser joins the lane's picked elements, at most four", async () => {
  const picked = { outcome: "picked", element: { tag: "button", classes: [], path: [], attributes: [], styles: [], name: "Save" } };
  let answer: unknown = picked;
  const api = { pick: async () => answer } as unknown as Ports["browser"];
  const store = createStore(ports(api, []));
  for (let n = 0; n < 4; n++) await store.browser.pick(THREAD, 1);
  assert.equal(store.get().previewWindows.picked[THREAD]!.length, 4);
  await store.browser.pick(THREAD, 1);
  assert.equal(store.get().previewWindows.picked[THREAD]!.length, 4);
  assert.match(store.get().browser.ui[THREAD]!.notice ?? "", /Up to 4 elements/);
  store.preview.removePick(THREAD, store.get().previewWindows.picked[THREAD]![0]!.key);
  answer = { outcome: "navigated" };
  await store.browser.pick(THREAD, 1);
  assert.equal(store.get().browser.ui[THREAD]!.notice, "The page changed while picking. Pick again.");
  assert.equal(store.get().browser.ui[THREAD]!.picking, false);
  assert.equal(store.get().previewWindows.picked[THREAD]!.length, 3);
});

test("the address field hints at the lane's own dev server, or at nothing in particular", () => {
  assert.equal(addressPlaceholder(41020), "127.0.0.1:41020 or another address");
  assert.equal(addressPlaceholder(undefined), "Type an address");
  assert.equal(addressPlaceholder(null), "Type an address");
});

test("a lane's tab at its dev server is found by its exact origin, the shown one first", () => {
  const view = lane({ tabs: [tab(1, "https://example.com/"), tab(2, "http://localhost:41020/pricing"), tab(3, "http://127.0.0.1:41020/")], active: 3 });
  assert.equal(devServerTab(view as never, 41020), 3);
  assert.equal(devServerTab({ ...view, active: 1 } as never, 41020), 2);
  assert.equal(devServerTab(view as never, 4102), null, "another port isn't the dev server");
  assert.equal(devServerTab(lane({ tabs: [tab(1, "http://127.0.0.1:410200/")] }) as never, 41020), null);
  assert.equal(devServerTab(undefined, 41020), null);
});

test("a page's width is read, named when it's one of the agents' sizes, and typed within the limits", async () => {
  assert.deepEqual(parseLane(lane({ tabs: [{ ...tab(1), width: 390 }, tab(2), { ...tab(3), width: "820" }] }))!.tabs.map((item) => item.width), [390, null, null]);
  assert.deepEqual([390, 820, 1280, 1200, null].map(namedWidth), ["phone", "tablet", "full", null, null]);
  assert.deepEqual(["600", " 600 px", "599.6", "12", "99999", "", "wide", "-600"].map(typedWidth), [600, 600, 599, 360, 2560, null, null, null]);
});
