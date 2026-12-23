import assert from "node:assert/strict";
import { test } from "node:test";

import { createStore, type Ports } from "../src/store.ts";
import { paletteItems } from "../src/ui/palette/items.ts";
import { runTarget, type CommandContext } from "../src/ui/palette/run.ts";

function ports(): Ports {
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("unused"); },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => "id", now: () => 1000,
  };
}

test("the palette opens Usage, signed out too: local agents need no account", async () => {
  const store = createStore(ports());
  await store.load();
  store.useLocally();
  const context: CommandContext = {
    state: store.get(), store, sidebarHidden: false,
    ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
  };
  const item = paletteItems(context).find((entry) => entry.label === "Open Usage");
  assert.ok(item);
  assert.equal(runTarget(item.target, context), true);
  assert.equal(store.get().view.kind, "usage");
});
