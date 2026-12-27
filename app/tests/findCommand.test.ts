import assert from "node:assert/strict";
import { test } from "node:test";

import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, paletteItems } from "../src/ui/palette/items.ts";
import { runCommand, type CommandContext } from "../src/ui/palette/run.ts";
import { laneFind, openers } from "../src/ui/laneFind.ts";
import { isSingleKey, matchesShortcut, shortcutFor, SHORTCUTS } from "../src/ui/shortcuts.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };

function ports(): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    start: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
  } as unknown as Ports;
}

const context = (store: ReturnType<typeof createStore>): CommandContext => ({
  state: store.get(), store, sidebarHidden: false,
  ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
});

test("⌘F (Ctrl+F elsewhere) is Find in this lane, and it doesn't take ⌘G, Split and Grid", () => {
  assert.equal(SHORTCUTS.findInLane.scope, "lanes");
  assert.ok(matchesShortcut({ key: "f", metaKey: true }, "findInLane"));
  assert.ok(matchesShortcut({ key: "F", ctrlKey: true }, "findInLane"));
  assert.ok(!matchesShortcut({ key: "f" }, "findInLane"), "a plain F is a letter");
  assert.ok(!matchesShortcut({ key: "g", metaKey: true }, "findInLane"));
  assert.equal(isSingleKey("findInLane"), false);
  // It works from a field too (the composer), as ⌘K does.
  assert.equal(shortcutFor({ key: "f", metaKey: true }, ["findInLane"], true), "findInLane");
});

test("the palette offers Find in this lane only with a lane on screen; ⌘F is left alone without a find bar", async () => {
  const store = createStore(ports());
  await store.load();
  assert.equal(commandSpecs({ state: store.get(), sidebarHidden: false })["find-in-lane"].disabled, "Open a request first");
  // No find bar mounted: the command doesn't run, so the key isn't taken from the page.
  assert.equal(runCommand("find-in-lane", context(store)), false);

  const id = await store.startThread(project, "Refund part of an order", "auto");
  store.show({ kind: "thread", id });
  store.follow(id, id);
  const spec = commandSpecs({ state: store.get(), sidebarHidden: false })["find-in-lane"];
  assert.equal(spec.disabled, undefined);
  assert.equal(spec.label, "Find in the conversation");
  assert.ok(paletteItems({ state: store.get(), sidebarHidden: false }).some((item) => item.label === "Find in the conversation"));

  let opened = "";
  const thread = { open: () => { opened = "thread"; }, scope: () => null, lane: false };
  const lane = { open: () => { opened = "lane"; }, scope: () => null, lane: true };
  openers.add(thread);
  openers.add(lane);
  try {
    // With no focus inside either pane, the lane's output answers (Split shows both for a single-agent request).
    assert.equal(runCommand("find-in-lane", context(store)), true);
    assert.equal(opened, "lane");
    openers.delete(lane);
    assert.equal(laneFind.open(), true);
    assert.equal(opened, "thread");
  } finally {
    openers.delete(thread);
    openers.delete(lane);
  }
});
