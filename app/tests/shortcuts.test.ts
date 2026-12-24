import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { COMMAND_IDS, isCommandId } from "../src/ui/palette/items.ts";
import {
  ALWAYS_ON, chordOf, isSingleKey, isTypingTarget, leavesField, matchesShortcut, SCOPE_LABELS, sends, sequenceStart, SHORTCUT_ORDER, SHORTCUTS,
  shortcutFor, shortcutsOf, shortcutText, type ShortcutId, type ShortcutScope,
} from "../src/ui/shortcuts.ts";

test("primary shortcuts take ⌘ or Ctrl, but not both, and no other modifier", () => {
  assert.equal(matchesShortcut({ key: "k", metaKey: true }, "palette"), true);
  assert.equal(matchesShortcut({ key: "K", ctrlKey: true }, "palette"), true);
  assert.equal(matchesShortcut({ key: "k", metaKey: true, ctrlKey: true }, "palette"), false);
  assert.equal(matchesShortcut({ key: "k", metaKey: true, shiftKey: true }, "palette"), false);
  assert.equal(matchesShortcut({ key: "k", metaKey: true, altKey: true }, "palette"), false);
  assert.equal(matchesShortcut({ key: "k" }, "palette"), false);
  assert.equal(matchesShortcut({ key: ",", metaKey: true }, "settings"), true);
});

test("Return sends and ⇧Return doesn't; ⌘Return still sends, and a word being composed is never sent", () => {
  assert.equal(sends({ key: "Enter" }), true);
  assert.equal(sends({ key: "Enter", shiftKey: true }), false);
  assert.equal(sends({ key: "Enter", metaKey: true }), true);
  assert.equal(sends({ key: "Enter", metaKey: true, shiftKey: true }), false); // the big terminal's
  assert.equal(sends({ key: "Enter", altKey: true }), false); // Queue
  assert.equal(sends({ key: "Enter", keyCode: 229 }), false);
  assert.equal(shortcutText("send"), "↩");
});

test("⌃⌘S needs both keys", () => {
  assert.equal(matchesShortcut({ key: "s", metaKey: true, ctrlKey: true }, "toggleSidebar"), true);
  assert.equal(matchesShortcut({ key: "s", metaKey: true }, "toggleSidebar"), false);
  assert.equal(matchesShortcut({ key: "s", ctrlKey: true }, "toggleSidebar"), false);
});

test("⌃` shows the terminal, as editors have it: ⌃ and never ⌘ (the system's window switch), on any layout's key", () => {
  assert.equal(matchesShortcut({ key: "`", ctrlKey: true }, "terminal"), true);
  assert.equal(matchesShortcut({ key: "Dead", code: "Backquote", ctrlKey: true }, "terminal"), true, "where ` is a dead key");
  assert.equal(matchesShortcut({ key: "`", metaKey: true }, "terminal"), false);
  assert.equal(matchesShortcut({ key: "`" }, "terminal"), false, "a plain ` is typed");
  assert.equal(matchesShortcut({ key: "~", code: "Backquote", ctrlKey: true, shiftKey: true }, "newTerminal"), true);
  // It works from inside a terminal; ⌃W and ⌃F there stay the shell's own, ⌘W and ⌘F are the tab's and find's.
  assert.equal(shortcutFor({ key: "`", ctrlKey: true }, ["palette", "terminal"], true), "terminal");
  assert.equal(matchesShortcut({ key: "B", metaKey: true, shiftKey: true }, "newBrowserTab"), true);
  assert.equal(matchesShortcut({ key: "b", metaKey: true }, "newBrowserTab"), false);
  assert.equal(matchesShortcut({ key: "w", metaKey: true }, "closeTerminal"), true);
  assert.equal(matchesShortcut({ key: "w", ctrlKey: true }, "closeTerminal"), false);
  assert.equal(matchesShortcut({ key: "f", ctrlKey: true }, "findInTerminal"), false);
  // ⇧⌘] walks tabs, ⌘] goes forward.
  assert.equal(matchesShortcut({ key: "}", code: "BracketRight", metaKey: true, shiftKey: true }, "nextTab"), true);
  assert.equal(matchesShortcut({ key: "}", code: "BracketRight", metaKey: true, shiftKey: true }, "goForward"), false);
  assert.equal(matchesShortcut({ key: "]", code: "BracketRight", metaKey: true }, "nextTab"), false);
});

test("single keys fire only without modifiers and never while typing", () => {
  assert.equal(matchesShortcut({ key: "k" }, "previousLane"), true);
  assert.equal(matchesShortcut({ key: "k", metaKey: true }, "previousLane"), false);
  assert.equal(matchesShortcut({ key: "J", shiftKey: true }, "nextLane"), false);
  const ids: ShortcutId[] = ["palette", "nextLane", "previousLane"];
  assert.equal(shortcutFor({ key: "j" }, ids, false), "nextLane");
  assert.equal(shortcutFor({ key: "j" }, ids, true), null);
  assert.equal(shortcutFor({ key: "k", metaKey: true }, ids, true), "palette");
  assert.equal(shortcutFor({ key: "k" }, ids, false), "previousLane");
  assert.equal(shortcutFor({ key: "j", defaultPrevented: true }, ids, false), null);
  assert.equal(shortcutFor({ key: "j", isComposing: true }, ids, false), null);
  assert.equal(isSingleKey("answerFirst"), true);
  assert.equal(isSingleKey("newRequest"), false);
});

test("every shortcut reads as one chip, has a label and is listed once", () => {
  assert.equal(matchesShortcut({ key: "E", metaKey: true, shiftKey: true }, "openEditor"), true);
  assert.equal(matchesShortcut({ key: "e", metaKey: true }, "openEditor"), false);
  assert.equal(shortcutText("openEditor"), "⇧⌘E");
  assert.equal(shortcutText("palette"), "⌘K");
  assert.equal(shortcutText("toggleSidebar"), "⌃⌘S");
  assert.equal(shortcutText("nextLane"), "J");
  assert.equal(shortcutText("goNeedsYou"), "G I");
  assert.equal(shortcutText("queue"), "⌥↩");
  assert.deepEqual([...SHORTCUT_ORDER].sort(), Object.keys(SHORTCUTS).sort());
  assert.equal(new Set(SHORTCUT_ORDER).size, SHORTCUT_ORDER.length);
  for (const id of SHORTCUT_ORDER) {
    const { label, keys, scope } = SHORTCUTS[id];
    assert.ok(label.trim() && /^[A-Z]/.test(label), id);
    assert.ok(!/[—!]/.test(label), id);
    assert.ok(keys.length > 0, id);
    assert.ok(SCOPE_LABELS[scope], id);
  }
});

test("no two shortcuts of one scope, or of the scopes always listening, share keys", () => {
  for (const scope of Object.keys(SCOPE_LABELS) as ShortcutScope[]) {
    const chords = shortcutsOf(scope).map(chordOf);
    assert.equal(new Set(chords).size, chords.length, scope);
  }
  const always = ALWAYS_ON.flatMap(shortcutsOf).map(chordOf);
  assert.equal(new Set(always).size, always.length);
  // The design's keys, each where it says.
  const keysOf = (scope: ShortcutScope) => shortcutsOf(scope).map((id) => shortcutText(id));
  assert.deepEqual(keysOf("needsYou"), ["J", "K", "A", "D", "R", "O", "E"]);
  assert.ok(["J", "K", ".", "⇧.", "A", "D"].every((key) => keysOf("lanes").includes(key)));
  assert.ok(["⌘K", "⌘N", "⌘\\", "⌘,", "⌘[", "⌘]", "?", "G I", "G T", "G B", "Esc"].every((key) => keysOf("app").includes(key)));
});

test("⌥↩, ?, ⇧. and the arrows need exactly their modifiers", () => {
  assert.equal(matchesShortcut({ key: "Enter", altKey: true }, "queue"), true);
  assert.equal(matchesShortcut({ key: "Enter", altKey: true, metaKey: true }, "queue"), false);
  assert.equal(matchesShortcut({ key: "Enter", metaKey: true }, "queue"), false);
  assert.equal(matchesShortcut({ key: "Enter", altKey: true }, "send"), false);
  assert.equal(matchesShortcut({ key: "?", shiftKey: true }, "shortcuts"), true);
  assert.equal(matchesShortcut({ key: "?" }, "shortcuts"), false);
  assert.equal(matchesShortcut({ key: ".", code: "Period" }, "stopLane"), true);
  assert.equal(matchesShortcut({ key: ".", code: "Period" }, "resumeLane"), false);
  assert.equal(matchesShortcut({ key: ">", code: "Period", shiftKey: true }, "resumeLane"), true);
  assert.equal(matchesShortcut({ key: ":", code: "Period", shiftKey: true }, "resumeLane"), true, "a layout where ⇧. is another sign");
  assert.equal(matchesShortcut({ key: ">", code: "Period", shiftKey: true }, "stopLane"), false);
  assert.equal(matchesShortcut({ key: "ArrowDown" }, "lineNext"), true);
  assert.equal(matchesShortcut({ key: "ArrowDown", shiftKey: true }, "lineNext"), false, "⇧↓ selects text");
  assert.equal(isSingleKey("lineNext"), true);
  assert.equal(isSingleKey("queue"), false);
});

test("⌘[ and ⌘] go back and forward, on any layout's bracket keys, and never while typing in a field", () => {
  assert.equal(matchesShortcut({ key: "[", metaKey: true }, "goBack"), true);
  assert.equal(matchesShortcut({ key: "]", ctrlKey: true }, "goForward"), true);
  assert.equal(matchesShortcut({ key: "ü", code: "BracketLeft", metaKey: true }, "goBack"), true, "a layout with another letter there");
  assert.equal(matchesShortcut({ key: "[" }, "goBack"), false);
  assert.equal(matchesShortcut({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }, "goBack"), false);
  assert.equal(matchesShortcut({ key: "]", metaKey: true }, "goBack"), false);
  assert.equal(shortcutText("goBack"), "⌘[");
  assert.equal(shortcutText("goForward"), "⌘]");
  const ids: ShortcutId[] = ["palette", "goBack", "goForward"];
  assert.equal(shortcutFor({ key: "[", metaKey: true }, ids, false), "goBack");
  assert.equal(shortcutFor({ key: "[", metaKey: true }, ids, true), null, "in a field ⌘[ stays the field's");
  assert.equal(shortcutFor({ key: "]", metaKey: true }, ids, true), null);
  assert.equal(shortcutFor({ key: "k", metaKey: true }, ids, true), "palette", "other ⌘ keys still work from a field");
  assert.equal(isSingleKey("goBack"), false);
});

test("G then a letter: the letter counts only right after G, and G itself never starts while typing", () => {
  const go: ShortcutId[] = ["goNeedsYou", "goTeamWork", "goBots", "inboxDone"];
  assert.equal(sequenceStart({ key: "g" }, false), "g");
  assert.equal(sequenceStart({ key: "G", shiftKey: true }, false), null);
  assert.equal(sequenceStart({ key: "g", metaKey: true }, false), null, "⌘G is Grid");
  assert.equal(sequenceStart({ key: "g" }, true), null);
  assert.equal(sequenceStart({ key: "g", isComposing: true }, false), null);
  assert.equal(sequenceStart({ key: "x" }, false), null);
  assert.equal(shortcutFor({ key: "i" }, go, false, "g"), "goNeedsYou");
  assert.equal(shortcutFor({ key: "b" }, go, false, "g"), "goBots");
  assert.equal(shortcutFor({ key: "i" }, go, false, null), null);
  assert.equal(shortcutFor({ key: "i" }, go, true, "g"), null);
  assert.equal(shortcutFor({ key: "e" }, go, false, null), "inboxDone");
});

test("the typing guard: fields, selects, editable text and the terminal take letters; Escape leaves only plain fields", () => {
  const at = (matches: string[]) => ({ closest: (selector: string) => selector.split(",").some((part) => matches.includes(part.trim())) ? {} : null });
  assert.equal(isTypingTarget(at(["textarea"]) as unknown as EventTarget), true);
  assert.equal(isTypingTarget(at(["input"]) as unknown as EventTarget), true);
  assert.equal(isTypingTarget(at(["select"]) as unknown as EventTarget), true);
  assert.equal(isTypingTarget(at([".xterm"]) as unknown as EventTarget), true);
  assert.equal(isTypingTarget(at(["[role=combobox]"]) as unknown as EventTarget), true, "the app's select takes letters for type-ahead");
  assert.equal(isTypingTarget(at([]) as unknown as EventTarget), false);
  assert.equal(isTypingTarget(null), false);
  assert.equal(leavesField(at(["textarea"]) as unknown as EventTarget), true);
  assert.equal(leavesField(at(["textarea", ".xterm"]) as unknown as EventTarget), false, "Escape belongs to the terminal's program");
  assert.equal(leavesField(at(["select"]) as unknown as EventTarget), false);
  assert.equal(leavesField(at([]) as unknown as EventTarget), false);
  // A button in a modal sheet: a letter there never acts on what is behind the sheet, and Escape is the sheet's.
  assert.equal(isTypingTarget(at(["[aria-modal='true']"]) as unknown as EventTarget), true);
  assert.equal(leavesField(at(["[aria-modal='true']"]) as unknown as EventTarget), false);
  assert.equal(leavesField(at(["[aria-modal='true']", "input"]) as unknown as EventTarget), true, "a field in a sheet is still a field");
});

// The native menu (src-tauri/src/menu.rs) shows the same keys and uses the palette's command ids.
const menuSource = readFileSync(new URL("../../src-tauri/src/menu.rs", import.meta.url), "utf8");
const table = menuSource.slice(menuSource.indexOf("pub const COMMANDS"), menuSource.indexOf("];", menuSource.indexOf("pub const COMMANDS")));
const menu = [...table.matchAll(/item\(\s*"([a-z-]+)",\s*"[^"]+",\s*(None|Some\("([^"]+)"\))/g)]
  .map((match) => ({ id: match[1]!, accelerator: match[3] ?? null }));
const SHORTCUT_OF_COMMAND: Record<string, ShortcutId> = {
  palette: "palette", "new-request": "newRequest", settings: "settings", "toggle-sidebar": "toggleSidebar",
  "raw-view": "rawView", terminal: "terminal", "new-terminal": "newTerminal", "new-browser-tab": "newBrowserTab",
  "zoom-in": "zoomIn", "zoom-out": "zoomOut", "zoom-reset": "zoomReset", "open-window": "openWindow",
};

test("the native menu uses the palette's command ids", () => {
  assert.ok(menu.length >= 10, "menu.rs's command table was read");
  for (const { id } of menu) assert.ok(isCommandId(id), id);
  assert.ok(COMMAND_IDS.length > menu.length);
});

test("the native menu's accelerators are the registry's", () => {
  for (const { id, accelerator } of menu) {
    const shortcut = SHORTCUT_OF_COMMAND[id];
    assert.equal(accelerator, shortcut ? SHORTCUTS[shortcut].accelerator : null, id);
  }
  const shown = Object.entries(SHORTCUTS).filter(([, shortcut]) => shortcut.accelerator).map(([id]) => id).sort();
  assert.deepEqual(shown, Object.values(SHORTCUT_OF_COMMAND).sort());
});
