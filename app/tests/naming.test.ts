import assert from "node:assert/strict";
import { test } from "node:test";

import { branchFor } from "../src/model/issues.ts";
import { isScratch } from "../src/model/projectGroups.ts";
import { cleanName, laneInstruction, namedInstruction, newRequest, teamStart, withPlanProposal, wordsOf, type Lane } from "../src/model/request.ts";
import type { PlanProposal } from "../src/model/plan.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const named = (name: string, words: string) => ({ ...newRequest("a", "p1", "Shop", namedInstruction(name, words), 1), name, title: name });

test("a name is one short line", () => {
  assert.equal(cleanName("  Checkout\n total\t fix "), "Checkout total fix");
  assert.equal(cleanName(" \n "), "");
  assert.equal(Array.from(cleanName("é".repeat(90))).length, 60);
});

test("a named request leads its words with the name, which the engine names the branch from", () => {
  const request = named("Checkout total", "The total is wrong when a coupon applies.");
  assert.equal(request.instruction, "Checkout total\n\nThe total is wrong when a coupon applies.");
  assert.equal(laneInstruction(request, {} as Lane), request.instruction);
  assert.equal(wordsOf(request), "The total is wrong when a coupon applies.");
  assert.equal(wordsOf(newRequest("a", "p1", "Shop", "Fix it", 1)), "Fix it");
  assert.equal(namedInstruction("", " Fix it "), "Fix it");
  // As the engine's PublishText.branchName does, before the lane's short id.
  assert.equal(branchFor("Checkout total"), "vixentio/checkout-total");
  assert.equal(branchFor("Fix: the *very* long checkout total on mobile"), "vixentio/fix-the-very-long-checkout-total");
  assert.equal(branchFor("Sepet düzeltmesi"), "vixentio/sepet-d-zeltmesi");
  assert.equal(branchFor("修正"), "vixentio/task");
});

test("a plan's title doesn't replace the person's name", () => {
  const proposal = { status: "one_agent", title: "Correct Coupon Math" } as PlanProposal;
  assert.equal(withPlanProposal(named("Checkout total", "x"), proposal, null, 2).title, "Checkout total");
  assert.equal(withPlanProposal(newRequest("a", "p1", "Shop", "x", 1), proposal, null, 2).title, "Correct Coupon Math");
});

test("a name is kept with its request, checked", () => {
  const request = { ...named("Checkout total", "x"), id: "00000000-0000-4000-8000-000000000001" };
  assert.equal(parseSaved(JSON.parse(JSON.stringify(request)), 5)?.name, "Checkout total");
  assert.equal(parseSaved({ ...request, name: 3 }, 5)?.name, undefined);
});

test("the team sees the name", () => {
  const request = { ...named("Checkout total", "x"), localTeam: { share: "s", project: "p", teamTitle: "Acme", name: "shop", status: "pending" as const } };
  assert.equal(teamStart(request, { responsibility: "implement" } as Lane)?.title, "Checkout total");
});

test("the scratch project is the one in the app's own data", () => {
  assert.equal(isScratch({ name: "Scratch", root: "/Users/ada/Library/Application Support/ai.vixentio.code/Scratch/production/Scratch" }), true);
  assert.equal(isScratch({ name: "Scratch", root: "C:\\Users\\ada\\AppData\\Roaming\\ai.vixentio.code\\Scratch\\production\\Scratch" }), true);
  assert.equal(isScratch({ name: "Scratch", root: "/Users/ada/Code/Scratch" }), false);
});

const scratch = { id: "s1", name: "Scratch", root: "/data/Scratch/production/Scratch" };
function ports(started: unknown[][], fail = false): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => {}, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "Shop", root: "/shop" }], workList: async () => ({ work: [] }),
    scratchProject: async () => { if (fail) throw { reason: "scratchUnavailable", message: "Couldn’t make the scratch folder." }; return scratch; },
    planRequest: async () => { throw { reason: "x", message: "" }; }, start: async (...args: unknown[]) => { started.push(args); return {}; },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`, now: () => ++id,
  } as unknown as Ports;
}

test("a race's lanes all start with the name first, and it's the request's title", async () => {
  const started: unknown[][] = [];
  const store = createStore(ports(started));
  await store.load();
  const id = await store.startRace(store.get().projects[0]!, "The total is wrong.", "auto", [{ agent: "claudeCode", model: null }, { agent: "claudeCode", model: null }], undefined, undefined, undefined, "Checkout total");
  assert.equal(store.get().requests[id!]!.title, "Checkout total");
  assert.deepEqual(started.map((args) => args[2]), Array(2).fill("Checkout total\n\nThe total is wrong."));
});

test("a request with no project picks the scratch project, added once", async () => {
  const store = createStore(ports([]));
  await store.load();
  await store.pickScratch();
  await store.pickScratch();
  assert.deepEqual(store.get().projects.map((project) => project.id), ["p1", "s1"]);
  assert.equal(store.get().composerProject?.id, "s1");
  const broken = createStore(ports([], true));
  await broken.load();
  await broken.pickScratch();
  assert.equal(broken.get().projects.length, 1);
  assert.equal(broken.get().banner, "Couldn’t make the scratch folder.");
});
