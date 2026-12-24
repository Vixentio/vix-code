import assert from "node:assert/strict";
import { test } from "node:test";

import { EMPTY_HISTORY, placeExists, placeKey, recordVisit, type Place, type ViewHistory } from "../src/model/history.ts";
import { afterClosing, besideView, copyTabTitle, shortCopyName, shownFolder, stepTab, stripTabs, terminalProject, type TerminalPage } from "../src/model/terminalTabs.ts";
import { addressesAt, findInRows, patternOf, type Row } from "../src/terminal/find.ts";
import { searchPattern } from "../src/terminal/findPattern.ts";

const page = (id: string, project = "web"): TerminalPage => ({ id, project, title: id });
const terminal = (id: string): Place => ({ kind: "terminal", id });
const web = (id: string): Place => ({ kind: "browser", id });
const thread = (id: string): Place => ({ kind: "thread", id });
const NEW: Place = { kind: "new" };
const places = { requests: { a: {}, b: {} }, terminalPages: [page("t1"), page("t2")] };

test("a project terminal is a place of its own, gone once it's closed", () => {
  assert.notEqual(placeKey(terminal("t1")), placeKey(terminal("t2")));
  assert.equal(placeExists(terminal("t1"), places), true);
  assert.equal(placeExists(terminal("closed"), places), false);
});

test("terminal tabs stand beside the page that was on screen before them", () => {
  let history: ViewHistory = EMPTY_HISTORY;
  const visits = [NEW, thread("a"), terminal("t1"), terminal("t2")];
  for (let index = 1; index < visits.length; index += 1) history = recordVisit(history, visits[index - 1]!, visits[index]!, places);
  assert.deepEqual(besideView(terminal("t2"), history, places, NEW), thread("a"));
  assert.deepEqual(besideView(thread("b"), history, places, NEW), thread("b"), "any other page is its own");
  assert.deepEqual(besideView(terminal("t2"), history, { ...places, requests: {} }, NEW), NEW, "the request was removed");
  assert.deepEqual(besideView(terminal("t1"), EMPTY_HISTORY, places, NEW), NEW);
});

test("a browser tab is a tab of the strip like a terminal: a place of its own, after the terminals, gone once it's closed", () => {
  const open = { ...places, browser: { pages: ["b1", "b2"] } };
  assert.notEqual(placeKey(web("b1")), placeKey(web("b2")));
  assert.notEqual(placeKey(web("t1")), placeKey(terminal("t1")));
  assert.equal(placeExists(web("b1"), open), true);
  assert.equal(placeExists(web("b1"), places), false);
  assert.deepEqual(stripTabs(open), [terminal("t1"), terminal("t2"), web("b1"), web("b2")]);
  assert.deepEqual(stripTabs({}), []);
  let history: ViewHistory = EMPTY_HISTORY;
  const visits = [thread("a"), terminal("t1"), web("b1")];
  for (let index = 1; index < visits.length; index += 1) history = recordVisit(history, visits[index - 1]!, visits[index]!, open);
  assert.deepEqual(besideView(web("b1"), history, open, NEW), thread("a"), "a terminal isn't a page to stand beside");
});

test("next and previous tab walk the page and the tabs, round again", () => {
  const tabs = [terminal("t1"), terminal("t2"), web("b1")];
  const step = (view: Place, delta: 1 | -1) => stepTab(view, thread("a"), tabs, delta);
  assert.deepEqual(step(thread("a"), 1), terminal("t1"));
  assert.deepEqual(step(terminal("t1"), 1), terminal("t2"));
  assert.deepEqual(step(terminal("t2"), 1), web("b1"));
  assert.deepEqual(step(web("b1"), 1), thread("a"));
  assert.deepEqual(step(thread("a"), -1), web("b1"));
  assert.equal(stepTab(thread("a"), thread("a"), [], 1), null, "one tab: nowhere to go");
});

test("closing the tab on screen goes to the next one, else the one before, else the page beside", () => {
  const all = [terminal("t1"), terminal("t2"), web("b1")];
  const without = (...ids: string[]) => all.filter((item) => !ids.includes(item.id!));
  assert.deepEqual(afterClosing(terminal("t2"), all, without("t2"), NEW), web("b1"));
  assert.deepEqual(afterClosing(web("b1"), all, without("b1"), NEW), terminal("t2"));
  assert.deepEqual(afterClosing(terminal("t2"), all, without("t2", "b1"), NEW), terminal("t1"));
  assert.deepEqual(afterClosing(terminal("t1"), all, [], thread("a")), thread("a"));
});

test("a new terminal opens in the project that's in front of the person", () => {
  const choice = {
    projects: [{ id: "web" }, { id: "api" }, { id: "docs" }], requests: { a: { projectId: "api" }, cloud: { projectId: "elsewhere" } },
    terminalPages: [page("t1", "docs")], composing: null as string | null,
  };
  assert.equal(terminalProject(thread("a"), thread("a"), choice), "api", "the open request's");
  assert.equal(terminalProject(terminal("t1"), thread("a"), choice), "docs", "the terminal's own");
  assert.equal(terminalProject(NEW, NEW, { ...choice, composing: "docs" }), "docs", "New request's");
  assert.equal(terminalProject(NEW, NEW, choice), "web", "else the first");
  assert.equal(terminalProject(thread("cloud"), thread("cloud"), choice), "web", "never a project that isn't on this computer");
  assert.equal(terminalProject(NEW, NEW, { ...choice, projects: [], composing: "docs" }), null);
});

test("a shell in a lane's copy is called after the lane, not after its folder's long id", () => {
  const copy = shortCopyName("Refund dialog shows the new total before confirmation");
  assert.ok(copy.length <= 23 && copy.startsWith("Refund dialog"), copy);
  assert.equal(shortCopyName(undefined), "Copy");
  assert.equal(copyTabTitle("Shell", "Refund dialog"), "Refund dialog");
  assert.equal(copyTabTitle("Shell 2", "Refund dialog"), "Refund dialog 2");
  for (const own of ["dev server", "Claude Code", "Shell game", "Setup"]) assert.equal(copyTabTitle(own, "Refund dialog"), own);
  assert.equal(shownFolder("/Users/ada/code/acme-web"), "~/code/acme-web");
  assert.equal(shownFolder("/Volumes/Work/acme"), "/Volumes/Work/acme");
});

const rows = (...lines: (string | [string])[]): Row[] => lines.map((line) => (typeof line === "string" ? { text: line, wrapped: false } : { text: line[0], wrapped: true }));

test("find reads a wrapped line as one, ignores letter case and goes top to bottom", () => {
  const text = rows("npm ERROR one", "a long err", ["or line    "], "no", "Error");
  assert.deepEqual(findInRows(text, "error", 10), [
    { row: 0, column: 4, length: 5 }, { row: 1, column: 7, length: 5 }, { row: 4, column: 0, length: 5 },
  ]);
  assert.deepEqual(findInRows(text, "", 10), []);
  // Wide characters take two cells: the row says where each letter is.
  const wide: Row[] = [{ text: "日本 ok", wrapped: false, columns: [0, 2, 4, 5, 6] }];
  assert.deepEqual(findInRows(wide, "ok", 10), [{ row: 0, column: 5, length: 2 }]);
});

test("a web address is found whole across rows and without the sentence around it", () => {
  const text = rows("Local: http://localhost:51", ["73/app?x=1#top."], "(see https://acme.test/a_(b)) and ftp://no.test file:///etc", "https:// x");
  for (const index of [0, 1]) {
    assert.deepEqual(addressesAt(text, index, 26), [{ url: "http://localhost:5173/app?x=1#top", row: 0, column: 7, length: 33 }]);
  }
  assert.deepEqual(addressesAt(text, 2, 60).map((found) => found.url), ["https://acme.test/a_(b)"]);
  assert.deepEqual(addressesAt(text, 3, 60), []);
  assert.deepEqual(addressesAt(text, 99, 60), []);
});

test("find in a terminal takes case and a regular expression, across a wrapped line", () => {
  const rows: Row[] = [{ text: "Error: err", wrapped: false }, { text: "or 42     ", wrapped: true }];
  const at = (query: string, matchCase: boolean, pattern: boolean) => findInRows(rows, query, 10, { matchCase, pattern });
  assert.equal(at("error", false, false).length, 2);
  assert.deepEqual(at("error", true, false), [{ row: 0, column: 7, length: 5 }]);
  assert.deepEqual(at("err.r \\d+$", false, true), [{ row: 0, column: 7, length: 8 }]);
  assert.equal(at("^Error", true, true).length, 1);
  assert.deepEqual(at("x*", false, true), [], "nothing is found by a pattern that matches nothing");
  assert.equal(patternOf("(", false), null);
  assert.deepEqual(at("(", false, true), []);
});

test("a pattern that takes too long is stopped, and a newer search takes its place", async () => {
  const ended: string[] = [];
  const worker = (name: string, answer: boolean) => () => {
    const made = { onmessage: null as Worker["onmessage"], onerror: null as Worker["onerror"], terminate: () => { ended.push(name); },
      postMessage: () => { if (answer) setTimeout(() => made.onmessage?.call(made as never, { data: [] } as MessageEvent), 1); } };
    return made;
  };
  const options = { matchCase: false, pattern: true };
  assert.equal(await searchPattern([], "a", 80, options, worker("slow", false), 10), null);
  const first = searchPattern([], "a", 80, options, worker("first", false), 5_000);
  const second = searchPattern([], "ab", 80, options, worker("second", true), 5_000);
  assert.equal(await first, null);
  assert.deepEqual(await second, []);
  assert.deepEqual(ended, ["slow", "first", "second"]);
});
