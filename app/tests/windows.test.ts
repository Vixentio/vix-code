// More than one window: one owner, whatever is open.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { AppWindow } from "@vixentio/ui/window";
import { linkAttention } from "../src/attentionLink.ts";
import type { Snapshot } from "../src/model/restore.ts";
import { createStore, type Ports, type View } from "../src/store.ts";
import { comments, keepTyped, restoreTyped } from "../src/typedWords.ts";
import { createWindows, MOST_WINDOWS, pageOf, type OwnWindow } from "../src/windowStore.ts";
import { commandSpecs, paletteItems } from "../src/ui/palette/items.ts";
import { drags } from "../src/windowDrag.ts";
import { HEAD, page } from "./pullFixtures.ts";
import { windowTitle } from "../src/ui/useWindows.ts";

const project = { id: "p1", name: "web", root: "/work/web" };
const flush = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The one store, with every call to the core counted, and windows that are only names. */
async function desk(options: { prepare?: () => Promise<void>; draw?: () => Promise<() => void>; ports?: Partial<Ports> } = {}) {
  const calls: string[] = [];
  const saves: Snapshot[] = [];
  const core: string[] = [];
  let ids = 0;
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`,
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    engineStatus: async () => ({ state: "ready", message: null }),
    signOut: async () => undefined,
    stop: async () => ({}),
    listProjects: async () => [project],
    restoreRequests: async () => ({ saved: undefined, lanes: {} }),
    saveRequests: async (snapshot: Snapshot) => { saves.push(JSON.parse(JSON.stringify(snapshot))); },
    start: async () => ({}),
    answer: async (question: string, answer: string) => { calls.push(`answer ${question} ${answer}`); return {}; },
    steer: async (thread: string, text: string) => { calls.push(`steer ${thread} ${text}`); return {}; },
    workList: async () => ({ work: [] }),
    ...options.ports,
  } as unknown as Ports);
  await store.load();
  store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available", updateBranch: "available" } } as never);
  let front: AppWindow | null = null;
  const undrawn: string[] = [];
  let names = 0;
  const windows = createWindows(store, {
    support: async () => true,
    prepare: options.prepare ?? (async () => undefined),
    show: async (id) => { core.push(`show ${id}`); },
    close: async (id) => { core.push(`close ${id}`); },
    focus: async (id) => { core.push(`focus ${id}`); },
    focusMain: async () => { core.push("focus main"); },
  }, {
    open: (id) => ({ name: id }) as unknown as AppWindow,
    draw: options.draw ?? (async (_win, own) => () => undrawn.push(own.id)),
    front: () => front,
  }, () => `w${++names}`);
  await windows.load();
  const first = await store.startThread(project, "Refund", "auto");
  const second = await store.startThread(project, "Filters", "auto");
  for (const thread of [first, second]) store.notification("thread.task", { thread, status: "working", files: 0, state: "working" });
  return {
    store, windows, calls, saves, core, undrawn, first, second,
    use(own: OwnWindow | null) { front = own?.win ?? null; windows.used(own?.id ?? ""); },
    async open(view: View) {
      await windows.open(view);
      const own = windows.holder(view);
      assert.ok(own, `${pageOf(view)} has a window`);
      return own;
    },
  };
}

test("an extra window has its own page, and the main window's page and history stay", async () => {
  const { store, windows, first, second, core } = await desk();
  store.show({ kind: "thread", id: second });
  const { history } = store.get();
  const own = await windows.open({ kind: "thread", id: first }).then(() => windows.holder({ kind: "thread", id: first })!);
  assert.deepEqual(own.store.get().view, { kind: "thread", id: first });
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  assert.equal(own.store.get().requests, store.get().requests, "the same objects, not copies");
  assert.equal(own.store.get(), own.store.get(), "one answer while nothing changes");

  // Review and back are the window's own; the main window's Back still knows only its own places.
  own.store.show({ kind: "thread", id: first, review: true });
  assert.deepEqual(own.store.get().view, { kind: "thread", id: first, review: true });
  own.store.closeReview();
  assert.deepEqual(own.store.get().view, { kind: "thread", id: first });
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  assert.equal(store.get().history, history);
  assert.deepEqual(core, ["show w1"]);
  store.dispose();
});

test("asking for what is true now changes nothing and tells no one", async () => {
  const { store, first, open } = await desk();
  const own = await open({ kind: "thread", id: first });
  let told = 0;
  store.subscribe(() => { told += 1; });
  const before = store.get();
  own.store.canGoBack();
  own.store.besideTerminal();
  own.store.setLayout("nothing", "grid");
  assert.equal(store.get(), before);
  assert.equal(told, 0);
  store.dispose();
});

test("with an extra window open there is one save, one answer and one steer", async () => {
  const { store, calls, saves, first, second, open } = await desk();
  const own = await open({ kind: "thread", id: first });
  await open({ kind: "thread", id: second });
  await flush(300);
  saves.length = 0;
  store.notification("thread.question", { thread: first, question: "q1", summary: "Run npm install?" });
  await own.store.answer("q1", "allowOnce");
  await own.store.steer(first, "Keep the old test too");
  await flush(300);
  assert.deepEqual(calls, ["answer q1 allowOnce", `steer ${first} Keep the old test too`]);
  assert.equal(saves.length, 1);
  const item = saves[0]!.requests.find((each) => each.id === first)!;
  assert.match(JSON.stringify(item), /Keep the old test too/);
  store.dispose();
});

test("with an extra window open there is one notification, and none for the window being read", async () => {
  const { store, windows, first, second, open, use } = await desk();
  const own = await open({ kind: "thread", id: first });
  store.show({ kind: "thread", id: second });
  const notices: string[] = [];
  const link = linkAttention({ ...store, show: windows.show }, {
    report: async (report) => { notices.push(...report.notices.map((notice) => notice.id)); },
    focused: () => false,
    extra: () => (reading ? own.view : null),
  });
  let reading = false;
  store.notificationsAvailable(true);
  store.notification("thread.question", { thread: second, question: "q2", summary: "Push?" });
  await flush();
  assert.deepEqual(notices, [second]);

  reading = true;
  use(own);
  store.notification("thread.question", { thread: first, question: "q1", summary: "Run npm install?" });
  await flush();
  assert.deepEqual(notices, [second], "the person is looking at it");
  link.unsubscribe();
  store.dispose();
});

test("a notification for a request in its own window brings that window forward", async () => {
  const { store, windows, first, second, open, core } = await desk();
  const own = await open({ kind: "thread", id: first });
  store.show({ kind: "thread", id: second });
  const link = linkAttention({ ...store, show: windows.show }, { report: async () => undefined, focused: () => false });
  link.open("request", first);
  assert.equal(core.at(-1), `focus ${own.id}`);
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  link.unsubscribe();
  store.dispose();
});

test("Keep it moving started in an extra window works one round", async () => {
  const steered: string[] = [];
  const url = page().url;
  const pull = { number: 128, url, branch: page().head!, head: HEAD };
  let now = page();
  const { store, first, open } = await desk({ ports: {
    steer: async (_thread: string, text: string) => { steered.push(text); return {}; },
    publishing: {
      preflight: async () => ({ gitHubStatus: "ready", branch: pull.branch, requiredChecks: ["unit"], pullRequest: undefined, files: [{ path: "x.ts", change: "modified", added: 1, removed: 0 }] }),
      publish: async () => pull,
    },
    github: { writers: async () => [], page: async () => now, log: async () => ({ text: "FAIL refund", truncated: false }) },
  } as unknown as Partial<Ports> });
  try {
    store.notification("thread.task", { thread: first, status: "needsReview", files: 1, state: "readyForReview" });
    const own = await open({ kind: "thread", id: first });
    await own.store.review(first);
    await own.store.publish(first);
    store.notification("thread.task", { thread: first, status: "complete", files: 1, state: "accepted" });
    now = page({ checks: [{ name: "unit", result: "failing", url: null, job: 9 }] });
    own.store.ships.start(url, first, { mergeWhenReady: false, method: "squash", publishRounds: true }, HEAD);
    for (let turn = 0; turn < 6; turn++) await flush();
    assert.equal(store.get().ships[url]?.rounds, 1, store.get().ships[url]?.words);
    assert.equal(steered.length, 1);
    assert.deepEqual(own.store.get().view, { kind: "thread", id: first, review: true });
  } finally { store.dispose(); }
});

test("what an action opens elsewhere opens in the main window, which comes forward", async () => {
  const { store, first, second, open, core } = await desk();
  const own = await open({ kind: "thread", id: first });
  own.store.show({ kind: "thread", id: second });
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  assert.deepEqual(own.store.get().view, { kind: "thread", id: first });
  assert.equal(core.at(-1), "focus main");

  // A page that has a window of its own is shown there.
  const other = await open({ kind: "tasks" });
  own.store.show({ kind: "tasks" });
  assert.equal(core.at(-1), `focus ${other.id}`);
  assert.deepEqual(store.get().view, { kind: "thread", id: second });
  store.dispose();
});

test("something that finishes later opens in the main window and brings it forward", async () => {
  const { store, windows, first, open, use, core } = await desk();
  const own = await open({ kind: "thread", id: first });
  use(own);
  // As a fork or a new terminal does, after the core answered.
  await flush();
  store.show({ kind: "new" });
  assert.equal(core.at(-1), "focus main");
  use(null);
  core.length = 0;
  store.show({ kind: "usage" });
  assert.deepEqual(core, [], "the main window's own page changes ask for nothing");
  assert.equal(windows.list().length, 1);
  store.dispose();
});

test("a page is in one window: asking again shows it, and closing it gives it back", async () => {
  const { store, windows, first, open, core, undrawn } = await desk();
  const view: View = { kind: "thread", id: first };
  const own = await open(view);
  await Promise.all([windows.open(view), windows.open({ ...view, review: true } as View)]);
  assert.equal(windows.list().length, 1);
  assert.equal(core.at(-1), `focus ${own.id}`);
  windows.closed(own.id);
  windows.closed(own.id);
  assert.equal(windows.holder(view), undefined);
  assert.deepEqual(undrawn, [own.id]);
  assert.ok(store.get().requests[first], "the request goes on");
  assert.equal(store.get().requests[first]!.lanes[0]!.thread!.task!.state, "working");
  // An action that was still on its way when the window closed isn't lost.
  await own.store.steer(first, "One more thing");
  assert.match(JSON.stringify(store.get().threads[first]!.items), /One more thing/);

  const again = await open(view);
  windows.bringBack(again.id);
  assert.deepEqual(store.get().view, view);
  assert.deepEqual(core.slice(-2), [`close ${again.id}`, "focus main"]);
  store.dispose();
});

test("a window whose request is gone closes, and signing out closes them all", async () => {
  const { store, windows, first, second, open, core } = await desk();
  await open({ kind: "thread", id: first });
  await open({ kind: "thread", id: second });
  await open({ kind: "tasks" });
  store.askRemove(first);
  await store.stopAll(first);
  store.notification("thread.task", { thread: first, status: "stopped", files: 0, state: "cancelled" });
  await store.confirmRemove();
  assert.equal(store.get().requests[first], undefined, store.get().removing?.error ?? "");
  assert.deepEqual(windows.list().map((each) => each.page), [`thread:${second}`, "tasks"]);
  assert.ok(core.includes("close w1"));
  await store.signOut();
  assert.equal(windows.list().length, 0);
  store.dispose();
});

test("a draft is the request's: it goes with it to its window and back, and two windows type two drafts", async () => {
  const { store, windows, first, second, open } = await desk();
  store.show({ kind: "thread", id: first });
  store.editDraft(first, first, "Half a sen");
  const own = await open({ kind: "thread", id: first });
  assert.equal(own.store.get().drafts[first]?.[first], "Half a sen");
  // Both windows type, turn by turn: each request keeps its own words.
  store.show({ kind: "thread", id: second });
  own.store.editDraft(first, first, "Half a sentence");
  store.editDraft(second, second, "Another");
  own.store.editDraft(first, first, "Half a sentence, done");
  assert.deepEqual(store.get().drafts, { [first]: { [first]: "Half a sentence, done" }, [second]: { [second]: "Another" } });
  // The main window has no second field for it: the page is in the other window.
  assert.equal(windows.holder({ kind: "thread", id: first }), own);
  windows.closed(own.id);
  assert.equal(store.get().drafts[first]?.[first], "Half a sentence, done");
  store.dispose();
});

test("what is typed survives the main window's page going away", async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, value); },
    removeItem: (key: string) => { kept.delete(key); },
  };
  const before = await desk();
  const own = await before.open({ kind: "thread", id: before.first });
  own.store.editDraft(before.first, before.first, "Not sent yet");
  before.store.keepNewRequest("An idea");
  comments.set("https://github.com/acme/web/pull/1", "Half a comment");
  keepTyped(before.store.get(), storage);

  // The page is back with the same requests; one of them was typed in again meanwhile.
  comments.clear();
  const after = await desk();
  restoreTyped(after.store, storage);
  assert.equal(after.store.get().drafts[after.first]?.[after.first], "Not sent yet");
  assert.equal(after.store.get().newRequestDraft, "An idea");
  assert.equal(comments.get("https://github.com/acme/web/pull/1"), "Half a comment");
  comments.clear();
  assert.equal(kept.size, 0, "taken out once");

  storage.setItem("vix.typed", JSON.stringify({ drafts: { gone: { t9: "x" }, [after.second]: { [after.second]: 7 } }, newRequestDraft: "Old" }));
  restoreTyped(after.store, storage);
  assert.equal(after.store.get().newRequestDraft, "An idea");
  assert.equal(after.store.get().drafts.gone, undefined);
  assert.equal(after.store.get().drafts[after.second], undefined);
  storage.setItem("vix.typed", "{broken");
  restoreTyped(after.store, storage);
  before.store.dispose();
  after.store.dispose();
});

test("a sheet and a sentence show in the window they came from, and in the main one when it closes", async () => {
  const { store, windows, first, second, open, use } = await desk();
  const own = await open({ kind: "thread", id: first });
  use(own);
  own.store.askRemove(first);
  assert.equal(windows.over("removing", own.id), true);
  assert.equal(windows.over("removing", ""), false);
  own.store.cancelRemove();
  use(null);
  store.askRemove(second);
  assert.equal(windows.over("removing", ""), true);
  // Main has the keyboard, and the extra window's own button asks.
  store.cancelRemove();
  own.store.askRemove(first);
  assert.equal(windows.over("removing", own.id), true);
  own.store.cancelRemove();

  use(own);
  store.tell("It couldn’t be opened.");
  assert.equal(windows.over("banner", own.id), true);
  use(null);
  assert.equal(windows.over("banner", own.id), true, "it stays where it was said");
  store.tell("Another thing.");
  assert.equal(windows.over("banner", ""), true);
  use(own);
  own.store.askRemove(first);
  windows.closed(own.id);
  assert.equal(windows.over("removing", ""), true, "nothing asked is lost");
  store.dispose();
});

test("a window that can't be opened leaves the page where it was and says so", async () => {
  const refused = await desk({ prepare: async () => { throw { reason: "tooMany", message: "8 windows are open. Close one to open another." }; } });
  await refused.windows.open({ kind: "thread", id: refused.first });
  assert.equal(refused.windows.list().length, 0);
  assert.equal(refused.store.get().banner, "8 windows are open. Close one to open another.");
  const blank = await desk({ draw: async () => { throw new Error("The window's page didn't load."); } });
  await blank.windows.open({ kind: "thread", id: blank.first });
  assert.equal(blank.windows.list().length, 0);
  assert.ok(blank.core.includes("close w1"));
  assert.equal(blank.store.get().banner, "The window couldn’t be opened. The page is still here.");
  refused.store.dispose();
  blank.store.dispose();
});

test("only a request, a terminal, a pull request and Tasks have windows, eight at most", async () => {
  const { store, windows, first } = await desk();
  for (const view of [{ kind: "new" }, { kind: "settings", section: "general" }, { kind: "terminal", id: "" }, { kind: "thread", id: "gone" }, { kind: "terminal", id: "gone" }] as View[]) await windows.open(view);
  assert.equal(windows.list().length, 0);
  for (let n = 0; n < MOST_WINDOWS; n++) await windows.open({ kind: "pull", url: `https://github.com/acme/web/pull/${n + 1}`, request: null });
  await windows.open({ kind: "thread", id: first });
  assert.equal(windows.list().length, MOST_WINDOWS);
  assert.equal(store.get().banner, "8 windows are open. Close one to open another.");
  store.dispose();
});

test("the main window keeps what is its own out of an extra window's commands", async () => {
  const { store, first } = await desk();
  store.show({ kind: "thread", id: first });
  const specs = commandSpecs({ state: store.get(), sidebarHidden: true, extra: true, window: { words: "Already in its own window", held: false } });
  for (const id of ["go-back", "go-forward", "toggle-sidebar", "next-tab", "previous-tab"] as const) assert.equal(specs[id].disabled, "In the main window", id);
  assert.equal(specs["open-window"].disabled, "Already in its own window");
  assert.ok(specs["next-lane"].disabled, "J never leaves the request");
  const words = (held: boolean) => paletteItems({ state: store.get(), sidebarHidden: false, window: { words: null, held } }).map((item) => item.label);
  assert.ok(words(false).includes("Open in new window"));
  assert.ok(words(true).includes("Show its window"));
  assert.equal(commandSpecs({ state: store.get(), sidebarHidden: false })["open-window"].disabled, "Only on a Mac for now");
  store.dispose();
});

test("the empty top row moves the window, its buttons and tabs don't", () => {
  const element = (tagName: string, attributes: Record<string, string> = {}) => ({
    tagName,
    getAttribute: (name: string) => attributes[name] ?? null,
    hasAttribute: (name: string) => name in attributes,
  });
  const strip = element("DIV", { "data-tauri-drag-region": "deep" });
  assert.equal(drags([element("SPAN"), strip]), true);
  assert.equal(drags([element("svg"), element("BUTTON"), strip]), false);
  assert.equal(drags([element("DIV", { role: "tab" }), strip]), false);
  assert.equal(drags([element("DIV", { "data-tauri-drag-region": "false" }), strip]), false);
  const bare = element("DIV", { "data-tauri-drag-region": "" });
  assert.equal(drags([bare]), true);
  assert.equal(drags([element("P"), bare]), false);
  assert.equal(drags([element("DIV")]), false);
});

test("a pull request's window is called what the pull request is, once it's read", () => {
  const state = { requests: {}, terminalPages: [] };
  const pull = { kind: "pull", url: "https://github.com/acme/web/pull/7", request: null } as const;
  assert.equal(windowTitle(pull, state, () => ""), "Pull request");
  assert.equal(windowTitle(pull, state, () => "", { number: 7, title: "Add a spending limit" }), "#7 Add a spending limit");
  assert.equal(windowTitle({ kind: "tasks" }, state, () => ""), "Tasks");
});
