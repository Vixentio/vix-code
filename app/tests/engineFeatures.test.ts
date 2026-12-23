import assert from "node:assert/strict";
import { test } from "node:test";

import type { EngineStatus } from "../src/ipc.ts";
import {
  commandBlocked, followUpsHere, HOSTING_ON_WINDOWS, NOT_ON_WINDOWS, publishOnWindows, unavailable, withheldHere,
} from "../src/model/engineFeatures.ts";
import { hostError } from "../src/model/host.ts";
import { moveError } from "../src/model/move.ts";
import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, menuState } from "../src/ui/palette/items.ts";
import type { CommandContext } from "../src/ui/palette/run.ts";

type Word = "available" | "platform" | "engine";
const status = (hosting: Word, publish: Word = hosting, move: Word = hosting): EngineStatus =>
  ({ state: "ready", message: null, reaper: "running", restart: null, features: { hosting, publish, move } });
const windows = status("platform");
const project = { id: "p1", name: "acme", root: "/work/acme" };
const planned = {
  status: "planned", title: "Refunds", summary: "Two agents.",
  agents: [
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Dialog", responsibility: "implement", brief: "Add the dialog.", depends_on: [], areas: ["ui"] },
  ],
};

function ports(engine: EngineStatus, preflights: string[]): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => engine,
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: planned }),
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
    publishing: {
      preflight: async (threads) => { preflights.push(threads.join(",")); return { gitHubStatus: "ready", branch: "vixentio/x" }; },
      recover: async () => {},
      publish: async () => ({ number: 1, url: "https://github.com/example/app/pull/1", branch: "vixentio/x" }),
      fileDiff: async (_, path) => ({ path, diff: "+x", added: 1, removed: 0 }),
      open: async () => {},
    },
  };
}

function context(store: ReturnType<typeof createStore>): CommandContext {
  return {
    state: store.get(), store, sidebarHidden: false,
    ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false },
  };
}

async function readyForReview(engine: EngineStatus) {
  const preflights: string[] = [];
  const store = createStore(ports(engine, preflights));
  await store.load();
  const id = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(id);
  for (const thread of ["t2", "t3"]) store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  return { store, id, preflights };
}

test("Rust's word decides: platform, engine, or nothing to say", () => {
  assert.equal(unavailable(windows, "hosting"), "platform");
  assert.equal(unavailable(status("engine"), "publish"), "engine");
  assert.equal(unavailable(status("available"), "move"), null);
  assert.equal(unavailable(status("available", "platform"), "publish"), "platform");
  // Before the engine's first hello, or an older Vix Code core: nothing is withheld by the window.
  for (const engine of [{ state: "starting", message: null }, { state: "ready", message: null, features: null }, undefined, null]) {
    assert.equal(unavailable(engine, "publish"), null);
    assert.equal(withheldHere(engine, "hosting"), false);
    assert.equal(commandBlocked(engine, "publish"), undefined);
  }
  assert.equal(unavailable({ features: { hosting: "sideways", publish: "available", move: "available" } }, "hosting"), null);
  assert.equal(withheldHere(windows, "move"), true);
  assert.equal(withheldHere(status("engine"), "move"), false);
  assert.equal(commandBlocked(windows, "publish"), "Not available on Windows yet");
  assert.equal(commandBlocked(status("engine"), "publish"), "Update the engine first");
});

test("the words are calm, fixed and say Windows only where Rust does", () => {
  assert.equal(NOT_ON_WINDOWS.publish, "Publish isn’t available on Windows yet.");
  assert.equal(publishOnWindows(false), NOT_ON_WINDOWS.publish);
  assert.equal(publishOnWindows(true), "Publish isn’t available on Windows yet. Open Terminal to push from this copy yourself.");
  assert.equal(HOSTING_ON_WINDOWS, "Hosting isn’t available on Windows yet. You can run your own requests here, and teammates can still host on a Mac.");
  for (const words of [...Object.values(NOT_ON_WINDOWS), HOSTING_ON_WINDOWS, publishOnWindows(true)]) {
    assert.ok(!/[—!]/.test(words), words);
  }
  // An engine refusal that still reaches the window reads the same.
  assert.equal(hostError("notOnWindows"), NOT_ON_WINDOWS.hosting);
  assert.equal(moveError({ reason: "notOnWindows", message: "raw engine words" }), NOT_ON_WINDOWS.move);
});

test("on Windows the review opens without asking the engine, and Publish says why", async () => {
  const { store, id, preflights } = await readyForReview(windows);
  assert.equal(commandSpecs(context(store))["open-review"].disabled, undefined, "the diff still works");
  await store.review(id);
  assert.deepEqual(preflights, [], "Publish's preflight is never asked");
  const publication = store.get().requests[id]?.publication;
  assert.equal(publication?.status, "unavailable");
  assert.equal(publication?.title, "Refunds");
  assert.equal(publication?.error, undefined, "no error styling");
  await store.publish(id);
  assert.equal(store.get().requests[id]?.publication?.status, "unavailable");
  const specs = commandSpecs(context(store));
  assert.equal(specs.publish.disabled, "Not available on Windows yet");
  assert.ok(!menuState(context(store)).enabled.includes("publish"), "the native menu follows the registry");
  assert.ok(menuState(context(store)).enabled.includes("open-review"));
});

test("macOS and Linux engines with Publish are unchanged; an older one says to update", async () => {
  const current = await readyForReview(status("available"));
  await current.store.review(current.id);
  assert.equal(current.preflights.length, 1);
  assert.equal(current.store.get().requests[current.id]?.publication?.status, "ready");
  assert.equal(commandSpecs(context(current.store)).publish.disabled, undefined);

  const older = await readyForReview(status("engine"));
  await older.store.review(older.id);
  assert.equal(older.preflights.length, 1, "Rust answers an older engine with its update words");
  assert.equal(commandSpecs(context(older.store)).publish.disabled, "Update the engine first");
});

test("a published lane takes follow-ups only from an engine that says publishFollowUpV1", () => {
  const status = (word?: string) => ({ state: "ready", message: null, features: word ? { publishFollowUp: word } : {} }) as EngineStatus;
  assert.equal(followUpsHere(status("available")), true);
  for (const word of ["platform", "engine", undefined]) assert.equal(followUpsHere(status(word)), false);
  assert.equal(followUpsHere(null), false);
  assert.equal(unavailable(status("platform"), "publishFollowUp"), "platform");
});
