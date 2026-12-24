import assert from "node:assert/strict";
import { test } from "node:test";

import {
  captureBinding,
  defaultBinding,
  findShortcutClash,
  matchesShortcut,
  menuAccelerators,
  reservedKeyReason,
  setShortcutOverrides,
  SHORTCUT_ORDER,
  shortcutBinding,
  shortcutText,
  validateShortcutChange,
  type ShortcutBinding,
} from "../src/ui/shortcuts.ts";
import {
  clampCodeSize,
  clampZoom,
  CODE_SIZES,
  codeFontFamily,
  codeFontOptions,
  COMFORT_VERSION,
  DEFAULT_COMFORT,
  parseComfort,
  serializeComfort,
  stepZoom,
  THEMES,
  ZOOM_LEVELS,
} from "../src/model/comfort.ts";

test("captureBinding formats macOS chords and Tauri accelerators, ignoring bare modifiers", () => {
  assert.equal(captureBinding({ key: "Meta", metaKey: true }), null);
  assert.equal(captureBinding({ key: "Shift", shiftKey: true }), null);

  const cmdShiftP = captureBinding({ key: "P", code: "KeyP", metaKey: true, shiftKey: true });
  assert.ok(cmdShiftP);
  assert.deepEqual(cmdShiftP.keys, ["⇧", "⌘", "P"]);
  assert.equal(cmdShiftP.accelerator, "CmdOrCtrl+Shift+P");
  assert.equal(cmdShiftP.mod, true);
  assert.equal(cmdShiftP.shift, true);

  const ctrlJ = captureBinding({ key: "j", code: "KeyJ", ctrlKey: true });
  assert.ok(ctrlJ);
  assert.deepEqual(ctrlJ.keys, ["⌃", "J"]);
  assert.equal(ctrlJ.only, "ctrl");
  assert.equal(ctrlJ.accelerator, "Ctrl+J");
});

test("macOS and typing keys cannot be taken", () => {
  const reservedCases: [string, ShortcutBinding, "palette" | "send" | "terminal" | "nextLane"][] = [
    ["⌘C", captureBinding({ key: "c", code: "KeyC", metaKey: true })!, "palette"],
    ["⌘V", captureBinding({ key: "v", code: "KeyV", metaKey: true })!, "palette"],
    ["⌘X", captureBinding({ key: "x", code: "KeyX", metaKey: true })!, "palette"],
    ["⌘A", captureBinding({ key: "a", code: "KeyA", metaKey: true })!, "palette"],
    ["⌘Z", captureBinding({ key: "z", code: "KeyZ", metaKey: true })!, "palette"],
    ["⇧⌘Z", captureBinding({ key: "z", code: "KeyZ", metaKey: true, shiftKey: true })!, "palette"],
    ["⌘Q", captureBinding({ key: "q", code: "KeyQ", metaKey: true })!, "palette"],
    ["⌘W", captureBinding({ key: "w", code: "KeyW", metaKey: true })!, "palette"],
    ["⌘H", captureBinding({ key: "h", code: "KeyH", metaKey: true })!, "palette"],
    ["⌘M", captureBinding({ key: "m", code: "KeyM", metaKey: true })!, "palette"],
    ["⌘`", captureBinding({ key: "`", code: "Backquote", metaKey: true })!, "terminal"],
    ["plain letter in app scope", captureBinding({ key: "x", code: "KeyX" })!, "palette"],
    ["plain letter in composer", captureBinding({ key: "a", code: "KeyA" })!, "send"],
    ["plain letter in terminal", captureBinding({ key: "f", code: "KeyF" })!, "terminal"],
    ["Shift+letter in composer", captureBinding({ key: "A", code: "KeyA", shiftKey: true })!, "send"],
    ["bare Space", captureBinding({ key: " ", code: "Space" })!, "nextLane"],
    ["bare Escape", captureBinding({ key: "Escape", code: "Escape" })!, "palette"],
  ];

  for (const [name, binding, target] of reservedCases) {
    const reason = reservedKeyReason(binding, target);
    assert.ok(reason, `${name} should be refused`);
    const result = validateShortcutChange(target, binding, {});
    assert.equal(result.ok, false, `${name} must fail validation`);
    if (!result.ok) assert.equal(result.reason, "reserved");
  }
});

test("clashes name the other command and are refused until resolved", () => {
  // Rebinding palette to ⌘N clashes with New request.
  const cmdN = captureBinding({ key: "n", code: "KeyN", metaKey: true })!;
  assert.equal(findShortcutClash("palette", cmdN, {}), "newRequest");
  const refused = validateShortcutChange("palette", cmdN, {});
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.reason, "clash");
    assert.equal(refused.clashWith, "newRequest");
    assert.match(refused.message, /New request/);
  }

  // Once New request is moved to ⇧⌘N, ⌘N is free for palette.
  const cmdShiftN = captureBinding({ key: "N", code: "KeyN", metaKey: true, shiftKey: true })!;
  assert.equal(validateShortcutChange("newRequest", cmdShiftN, {}).ok, true);
  assert.equal(validateShortcutChange("palette", cmdN, { newRequest: cmdShiftN }).ok, true);

  // Rebinding a lane key to an existing lane key clashes too.
  const plainK = captureBinding({ key: "k", code: "KeyK" })!;
  const laneClash = validateShortcutChange("nextLane", plainK, {});
  assert.equal(laneClash.ok, false);
  if (!laneClash.ok) {
    assert.equal(laneClash.clashWith, "previousLane");
    assert.match(laneClash.message, /Previous request/);
  }

  // Binding a lane key to `g` clashes with the G-prefixed sequence (Go to Needs you).
  const plainG = captureBinding({ key: "g", code: "KeyG" })!;
  const seqClash = validateShortcutChange("nextLane", plainG, {});
  assert.equal(seqClash.ok, false);
  if (!seqClash.ok) assert.equal(seqClash.reason, "clash");

  // Rebinding a command to its own current key is allowed (no self-clash).
  const cmdK = captureBinding({ key: "k", code: "KeyK", metaKey: true })!;
  assert.equal(validateShortcutChange("palette", cmdK, {}).ok, true);
});

test("changing shortcuts updates matching, display text and menu accelerators, and reset restores defaults", () => {
  try {
    const cmdShiftP = captureBinding({ key: "P", code: "KeyP", metaKey: true, shiftKey: true })!;
    const ctrlJ = captureBinding({ key: "j", code: "KeyJ", ctrlKey: true })!;
    setShortcutOverrides({ palette: cmdShiftP, terminal: ctrlJ });

    assert.equal(shortcutText("palette"), "⇧⌘P");
    assert.equal(matchesShortcut({ key: "p", code: "KeyP", metaKey: true, shiftKey: true }, "palette"), true);
    assert.equal(matchesShortcut({ key: "k", code: "KeyK", metaKey: true }, "palette"), false);

    assert.equal(shortcutText("terminal"), "⌃J");
    assert.equal(matchesShortcut({ key: "j", code: "KeyJ", ctrlKey: true }, "terminal"), true);
    assert.equal(matchesShortcut({ key: "`", code: "Backquote", ctrlKey: true }, "terminal"), false);

    const acc = menuAccelerators({ palette: cmdShiftP, terminal: ctrlJ });
    assert.equal(acc.palette, "CmdOrCtrl+Shift+P");
    assert.equal(acc.terminal, "Ctrl+J");

    // Reset one: keep terminal changed, restore palette.
    setShortcutOverrides({ terminal: ctrlJ });
    assert.equal(shortcutText("palette"), "⌘K");
    assert.equal(shortcutText("terminal"), "⌃J");

    // Reset all: everything matches defaults.
    setShortcutOverrides({});
    for (const id of SHORTCUT_ORDER) {
      assert.deepEqual(shortcutBinding(id).keys, defaultBinding(id).keys, id);
    }
  } finally {
    setShortcutOverrides({});
  }
});

test("comfort file is versioned, validates fields, and falls back to defaults on damaged input", () => {
  const damaged = [
    "",
    "not json at all {{{",
    "null",
    "[]",
    "42",
    JSON.stringify({ version: 99, theme: "graphite", zoom: 130 }),
    JSON.stringify({ version: "1", theme: "graphite" }),
    JSON.stringify({ version: 1, theme: "neon-slop", zoom: 999, codeSize: -5, sounds: "loud", shortcuts: "bad", presets: "bad" }),
  ];

  for (const raw of damaged) {
    const parsed = parseComfort(raw);
    assert.equal(parsed.version, COMFORT_VERSION);
    assert.equal(parsed.theme, DEFAULT_COMFORT.theme);
    assert.equal(parsed.zoom, DEFAULT_COMFORT.zoom);
    assert.equal(parsed.codeSize, DEFAULT_COMFORT.codeSize);
    assert.deepEqual(parsed.sounds, DEFAULT_COMFORT.sounds);
    assert.deepEqual(parsed.shortcuts, {});
    assert.deepEqual(parsed.presets, []);
  }

  // Damaged / clashing / reserved shortcut overrides inside an otherwise valid file are dropped safely.
  const cmdC = captureBinding({ key: "c", code: "KeyC", metaKey: true })!;
  const cmdShiftP = captureBinding({ key: "P", code: "KeyP", metaKey: true, shiftKey: true })!;
  const cmdN = captureBinding({ key: "n", code: "KeyN", metaKey: true })!;
  const mixed = parseComfort(JSON.stringify({
    version: 1,
    theme: "warm-dark",
    zoom: 120,
    codeSize: 15,
    sounds: { enabled: true, needsYou: "Ping", finished: "Pop" },
    shortcuts: {
      palette: cmdC, // reserved -> dropped
      newRequest: cmdShiftP, // valid -> kept
      settings: cmdShiftP, // clashes with newRequest -> dropped
      toggleSidebar: cmdN, // valid once newRequest moved off ⌘N -> kept
      madeUpCommand: cmdShiftP, // unknown id -> dropped
    },
  }));
  assert.equal(mixed.theme, "warm-dark");
  assert.equal(mixed.zoom, 120);
  assert.equal(mixed.codeSize, 15);
  assert.deepEqual(mixed.sounds, { enabled: true, needsYou: "Ping", finished: "Pop" });
  assert.equal(mixed.shortcuts.palette, undefined);
  assert.equal(mixed.shortcuts.settings, undefined);
  assert.deepEqual(mixed.shortcuts.newRequest?.keys, ["⇧", "⌘", "P"]);
  assert.deepEqual(mixed.shortcuts.toggleSidebar?.keys, ["⌘", "N"]);

  // Round-trip serialization preserves valid comfort settings.
  const roundTripped = parseComfort(serializeComfort(mixed));
  assert.deepEqual(roundTripped, mixed);
});

test("zoom and code size stay within bounds and step cleanly", () => {
  assert.equal(ZOOM_LEVELS[0], 80);
  assert.equal(ZOOM_LEVELS.at(-1), 150);
  assert.equal(clampZoom(10), 80);
  assert.equal(clampZoom(300), 150);
  assert.equal(clampZoom(100), 100);
  assert.equal(stepZoom(100, 1), 110);
  assert.equal(stepZoom(100, -1), 90);
  assert.equal(stepZoom(150, 1), 150);
  assert.equal(stepZoom(80, -1), 80);

  assert.equal(clampCodeSize(4), CODE_SIZES[0]);
  assert.equal(clampCodeSize(99), CODE_SIZES.at(-1));
  assert.equal(clampCodeSize(14), 14);

  // Themes list covers system, 2 light (light + paper) and 3 dark (dark + graphite + warm-dark).
  assert.deepEqual(THEMES.map((t) => t.id), ["system", "light", "paper", "dark", "graphite", "warm-dark"]);
});

test("a code font is one of this computer's by name, goes first in the font list, and says when it's gone", () => {
  const read = (codeFont: unknown) => parseComfort(JSON.stringify({ version: COMFORT_VERSION, codeFont })).codeFont;
  assert.equal(read("JetBrains Mono"), "JetBrains Mono");
  // A name goes into a CSS font list: nothing that could end the string or start another rule.
  for (const bad of ['a", url(x)', "a\\b", "a;b", "a{b", "", 3, "x".repeat(81), undefined]) assert.equal(read(bad), null, String(bad));
  assert.match(codeFontFamily("Menlo"), /^"Menlo", "Geist Mono Variable"/);
  assert.match(codeFontFamily(null), /^"Geist Mono Variable"/);
  assert.deepEqual(codeFontOptions(["Monaco", "Menlo", "Menlo", 'x"'], "Fira Code").map((one) => one.label),
    ["Geist Mono", "Menlo", "Monaco", "Fira Code (not on this computer)"]);
  assert.equal(parseComfort(serializeComfort({ ...DEFAULT_COMFORT, codeFont: "Menlo" })).codeFont, "Menlo");
});

test("whether limits read as used or left is remembered, and anything else reads as used", () => {
  assert.equal(parseComfort(null).limitView, "used");
  assert.equal(parseComfort(null).defaultAgent, "claudeCode");
  assert.equal(parseComfort(serializeComfort({ ...DEFAULT_COMFORT, defaultAgent: "codex" })).defaultAgent, "codex");
  assert.equal(parseComfort(JSON.stringify({ version: COMFORT_VERSION, defaultAgent: "../x" })).defaultAgent, "claudeCode");
  assert.equal(parseComfort(serializeComfort({ ...DEFAULT_COMFORT, limitView: "left" })).limitView, "left");
  assert.equal(parseComfort(JSON.stringify({ version: COMFORT_VERSION, limitView: "both" })).limitView, "used");
});
