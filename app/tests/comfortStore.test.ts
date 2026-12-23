import assert from "node:assert/strict";
import { test } from "node:test";

import { createComfortStore } from "../src/comfortStore.ts";
import { captureBinding } from "../src/ui/shortcuts.ts";

function fakeStore(initial: string | null = null) {
  let stored = initial;
  const sounds: string[] = [];
  const menus: Record<string, string | null>[] = [];
  const domCalls: { theme: string; zoom: number; codeSize: number }[] = [];
  let seq = 0;

  const store = createComfortStore({
    load: async () => stored,
    save: async (raw) => { stored = raw; },
    playSound: async (sound) => { sounds.push(sound); },
    setMenuAccelerators: async (bindings) => { menus.push(bindings); },
    systemDark: () => true,
    highContrast: () => false,
    applyDom: (settings) => { domCalls.push({ theme: settings.theme, zoom: settings.zoom, codeSize: settings.codeSize }); },
    newId: () => `preset-${++seq}`,
  }, false);

  return { store, getStored: () => stored, sounds, menus, domCalls };
}

test("comfortStore loads, falls back on damaged JSON, and saves changes", async () => {
  const { store, getStored, domCalls } = fakeStore("{broken json");
  const loaded = await store.load();
  assert.equal(loaded.theme, "system");
  assert.equal(loaded.zoom, 100);
  assert.equal(loaded.codeSize, 12);

  store.setTheme("graphite");
  store.zoomIn();
  store.setCodeSize(15);
  assert.equal(store.get().settings.theme, "graphite");
  assert.equal(store.get().settings.zoom, 110);
  assert.equal(store.get().settings.codeSize, 15);
  assert.ok(getStored()?.includes('"graphite"'));
  assert.equal(domCalls.at(-1)?.zoom, 110);

  store.zoomReset();
  assert.equal(store.get().settings.zoom, 100);
});

test("comfortStore refuses clashing and reserved shortcuts, syncs menu accelerators, and resets safely", async () => {
  const { store, menus } = fakeStore();
  await store.load();

  // Reserved key refused.
  const cmdQ = captureBinding({ key: "q", code: "KeyQ", metaKey: true })!;
  const reserved = store.setShortcut("palette", cmdQ);
  assert.equal(reserved.ok, false);

  // Clash refused.
  const cmdN = captureBinding({ key: "n", code: "KeyN", metaKey: true })!;
  const clash = store.setShortcut("palette", cmdN);
  assert.equal(clash.ok, false);
  if (!clash.ok) assert.equal(clash.clashWith, "newRequest");

  // Move newRequest out of the way, then take ⌘N for palette.
  const cmdShiftN = captureBinding({ key: "N", code: "KeyN", metaKey: true, shiftKey: true })!;
  assert.equal(store.setShortcut("newRequest", cmdShiftN).ok, true);
  assert.equal(store.setShortcut("palette", cmdN).ok, true);
  assert.equal(menus.at(-1)?.palette, "CmdOrCtrl+N");
  assert.equal(menus.at(-1)?.["new-request"], "CmdOrCtrl+Shift+N");

  // Resetting newRequest alone while palette holds ⌘N is refused because it would clash!
  const resetClash = store.resetShortcut("newRequest");
  assert.equal(resetClash.ok, false);
  if (!resetClash.ok) assert.equal(resetClash.clashWith, "palette");

  // Resetting palette first frees ⌘N, then resetting newRequest succeeds.
  assert.equal(store.resetShortcut("palette").ok, true);
  assert.equal(store.resetShortcut("newRequest").ok, true);
  assert.deepEqual(store.get().settings.shortcuts, {});

  // Reset all clears multiple overrides at once.
  assert.equal(store.setShortcut("newRequest", cmdShiftN).ok, true);
  assert.equal(store.setShortcut("palette", cmdN).ok, true);
  store.resetAllShortcuts();
  assert.deepEqual(store.get().settings.shortcuts, {});
});

test("comfortStore saves, deletes and sets default agent presets per project", async () => {
  const { store } = fakeStore();
  await store.load();

  const saved = store.savePreset({
    name: "Fast Claude",
    agent: "claudeCode",
    model: "claude-sonnet-5-5",
    effort: "medium",
    mode: "auto",
  });
  assert.ok(saved);
  assert.equal(store.get().settings.presets.length, 1);

  store.setProjectPreset("proj-1", saved.id);
  assert.equal(store.get().settings.projectPresets["proj-1"], saved.id);

  // Deleting a preset also clears any project default pointing to it.
  store.deletePreset(saved.id);
  assert.equal(store.get().settings.presets.length, 0);
  assert.equal(store.get().settings.projectPresets["proj-1"], undefined);
});
