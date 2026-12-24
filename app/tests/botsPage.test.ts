import assert from "node:assert/strict";
import { test } from "node:test";

import { createStore, type Ports } from "../src/store.ts";
import { paletteItems } from "../src/ui/palette/items.ts";
import { runTarget, type CommandContext } from "../src/ui/palette/run.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const ROUTINE = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";

function ports(signedIn: boolean, actions: string[]): Ports {
  return {
    accountState: async () => signedIn ? { signedIn: true, userId: "u1", email: "ada@example.test" } : { signedIn: false, userId: null, email: null },
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("unused"); },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    sharing: async (action) => {
      actions.push(action);
      switch (action) {
        case "teamProjects": return { projects: [{ share: SHARE, project: PROJECT, name: "web", teamTitle: "Acme", role: "editor" }] };
        case "triggerList": return { triggers: [{ id: ROUTINE, kind: "schedule", enabled: true, config: { cadence: "daily", hour: 9, title: "Sweep" } }], events: [], canEdit: true };
        case "teamAgents": return { agents: [] };
        case "budgetsRead": return { budgets: { canPause: true, canResume: false, paused: null } };
        default: return {};
      }
    },
    newID: () => "id", now: () => 1000,
  };
}

const context = (store: ReturnType<typeof createStore>): CommandContext => ({
  state: store.get(), store, sidebarHidden: false,
  ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
});

test("signing in reads the teams' bots after their projects; signing out forgets them", async () => {
  const actions: string[] = [];
  const store = createStore(ports(true, actions));
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The person's held agent messages, handovers (teamInboxStore.ts) and invitations are read beside them, on their own.
  const bots = actions.filter((action) => !["agentMessagesHeld", "handoffInbox", "invitations"].includes(action));
  assert.deepEqual(bots.slice(0, 4), ["teamProjects", "triggerList", "teamAgents", "budgetsRead"]);
  assert.equal(store.get().bots.teams[0]?.routines[0]?.title, "Sweep");
  await store.signOut();
  assert.deepEqual(store.get().bots.teams, []);
});

test("the palette opens Bots for a signed-in person only", async () => {
  const store = createStore(ports(true, []));
  await store.load();
  const item = paletteItems(context(store)).find((entry) => entry.label === "Open Bots");
  assert.ok(item);
  assert.equal(runTarget(item.target, context(store)), true);
  assert.equal(store.get().view.kind, "bots");

  const signedOut = createStore(ports(false, []));
  await signedOut.load();
  assert.equal(paletteItems(context(signedOut)).some((entry) => entry.label === "Open Bots"), false);
});
