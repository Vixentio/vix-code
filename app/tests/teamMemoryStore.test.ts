import assert from "node:assert/strict";
import { test } from "node:test";

import type { TeamProject } from "../src/model/cloud.ts";
import { EMPTY_DRAFT } from "../src/model/teamMemory.ts";
import { createTeamMemory, emptyTeamMemory, MEMORY_FRESH, memoryKey, type TeamMemoryState } from "../src/teamMemoryStore.ts";
import { createTeamSetup, emptyTeamSetup, envKey, type TeamSetupState } from "../src/teamSetupStore.ts";

const me = "11111111-1111-4111-8111-111111111111";
const olive = "22222222-2222-4222-8222-222222222222";
const share = "33333333-3333-4333-8333-333333333333";
const project = "44444444-4444-4444-8444-444444444444";
const other = "55555555-5555-4555-8555-555555555555";
const I = (n: number) => `6c1d2e3f-4a5b-4c6d-8e7f-${String(n).padStart(12, "0")}`;
const key = memoryKey(share, project);
const words = ["workV1", "memoryBrainV1", "teamMemoryWriteV1"];
const item = (n: number, extra: Record<string, unknown> = {}) => ({ id: I(n), kind: "fact", topic: "command", text: `Fact ${n}`, state: "saved",
  createdAt: "2026-12-19T10:00:00Z", ...extra });

type Answer = (action: string, body: Record<string, unknown>) => unknown;

function harness(answer: Answer, memoryFeature?: () => Promise<unknown>) {
  let now = 1_000_000, ids = 0;
  const calls: [string, Record<string, unknown>][] = [];
  let state: { account: { signedIn: boolean; userId: string | null; email: string | null } | null; teamMemory: TeamMemoryState;
    teamSetup: TeamSetupState; teamProjects: TeamProject[] } =
    { account: { signedIn: true, userId: me, email: null }, teamMemory: emptyTeamMemory, teamSetup: emptyTeamSetup, teamProjects: [] };
  const ports = {
    now: () => now,
    newID: () => `99999999-9999-4999-8999-${String(++ids).padStart(12, "0")}`,
    async sharing(action: string, body: Record<string, unknown>) {
      calls.push([action, body]);
      const result = answer(action, body);
      if (result instanceof Error || (result && typeof result === "object" && "reason" in result)) throw result;
      return result;
    },
    ...(memoryFeature ? { memoryFeature } : {}),
  };
  const memory = createTeamMemory(ports, () => state, (change) => { state = { ...state, teamMemory: { ...state.teamMemory, ...change } }; });
  const setup = createTeamSetup(ports, () => state, (change) => { state = { ...state, teamSetup: { ...state.teamSetup, ...change } }; });
  return { memory, setup, calls, get: () => state, set: (next: Partial<typeof state>) => { state = { ...state, ...next }; }, tick: (ms: number) => { now += ms; } };
}

const memoryAnswer = (items: unknown[]) => ({ memory: { full: true, items, counts: { saved: items.length, asked: 1 } }, protocol: { version: 1, capabilities: words } });

test("a project's memory is read with the team's names, kept fresh a while, and never for a signed-out person", async () => {
  const h = harness((action) => action === "memoryRead" ? memoryAnswer([item(1), item(2, { state: "asked", author: "person", proposedBy: olive })])
    : { members: [{ user: olive, name: "Olive Park", role: "editor" }] });
  await h.memory.load(share, project);
  assert.deepEqual(h.calls, [["memoryRead", { share, project, limit: 500 }], ["teamMembers", { share }]]);
  const page = h.get().teamMemory.pages[key]!;
  assert.equal(page.memory?.items.length, 2);
  assert.deepEqual(page.names, { [olive]: "Olive Park" });
  assert.deepEqual(h.get().teamMemory.counts[key], { saved: 2, asked: 1 });
  assert.equal(h.get().teamMemory.available, true);
  await h.memory.load(share, project);
  assert.equal(h.calls.length, 2, "a fresh page isn't read again");
  h.tick(MEMORY_FRESH);
  await h.memory.load(share, project);
  assert.equal(h.calls.length, 4);
  h.set({ account: { signedIn: false, userId: null, email: null } });
  await h.memory.load(share, project, true);
  assert.equal(h.calls.length, 4);
});

test("whether team memory is on is read with the page, and a feature_off refusal turns it off", async () => {
  let on: unknown = { on: false };
  let reads = 0;
  const h = harness((action) => action === "memoryRead" ? memoryAnswer([]) : action === "memoryPropose" ? { reason: "feature_off" } : { members: [] },
    async () => { reads += 1; if (on instanceof Error) throw on; return on; });
  assert.equal(h.get().teamMemory.feature, null);
  await h.memory.load(share, project);
  assert.equal(h.get().teamMemory.feature, false);
  assert.equal(reads, 1);
  // Another page doesn't ask again; Refresh does.
  await h.memory.load(share, other);
  assert.equal(reads, 1);
  on = { on: true };
  await h.memory.load(share, project, true);
  assert.equal(h.get().teamMemory.feature, true);
  // A failed read keeps what was known.
  on = new Error("offline");
  await h.memory.load(share, project, true);
  assert.equal(h.get().teamMemory.feature, true);
  // The server still refuses at Save (it turned off meanwhile): the page shows it off from then on.
  assert.equal(await h.memory.propose(share, project, { ...EMPTY_DRAFT, text: "Tests run with npm test" }), false);
  assert.equal(h.get().teamMemory.feature, false);
  assert.equal(h.get().teamMemory.pages[key]!.problem?.words, "Team memory isn’t on for your account yet.");
  // Without the port (an older Vix Code core), nothing is known and nothing is asked.
  const plain = harness((action) => action === "memoryRead" ? memoryAnswer([]) : { members: [] });
  await plain.memory.load(share, project);
  assert.equal(plain.get().teamMemory.feature, null);
});

test("an older server leaves team memory out, and a refusal reads in words", async () => {
  const h = harness(() => ({ reason: "unknown_action" }));
  await h.memory.probe([{ share, project, name: "web", teamTitle: "Northwind", role: "editor", localProjectIds: ["x"] }]);
  assert.equal(h.get().teamMemory.available, false);
  await h.memory.load(share, project);
  assert.equal(h.get().teamMemory.pages[key]!.failure, "Team memory needs a newer Vixentio server.");
  const off = harness((action) => action === "memoryRead" ? { reason: "memory_not_found" } : { members: [] });
  await off.memory.load(share, project);
  assert.equal(off.get().teamMemory.pages[key]!.failure, "This item is gone. Refresh to see the team’s memory.");
  assert.equal(off.get().teamMemory.available, null);
});

test("the sidebar's counts read only linked team projects this computer has, briefly", async () => {
  const h = harness(() => ({ memory: { items: [], counts: { saved: 7, asked: 3 } }, protocol: { capabilities: words } }));
  await h.memory.probe([
    { share, project, name: "web", teamTitle: "Northwind", role: "editor", localProjectIds: ["local"] },
    { share, project: other, name: "api", teamTitle: "Northwind", role: "editor" },
  ]);
  assert.deepEqual(h.calls, [["memoryRead", { share, project, limit: 1 }]]);
  assert.deepEqual(h.get().teamMemory.counts[key], { saved: 7, asked: 3 });
});

test("a decision shows its answer at once, reads the page again, and a refusal stays on its item", async () => {
  let refuse = false;
  const h = harness((action, body) => {
    if (action === "memoryDecide") return refuse ? { reason: "memory_not_allowed" } : { item: item(2, { state: body.decision === "save" ? "saved" : "dismissed", text: body.text ?? "Fact 2" }) };
    return action === "memoryRead" ? memoryAnswer([item(1), item(2, { state: "asked" })]) : { members: [] };
  });
  await h.memory.load(share, project);
  h.calls.length = 0;
  assert.equal(await h.memory.decide(share, project, I(2), "save", "  Tests run\n with npm test "), true);
  assert.deepEqual(h.calls[0], ["memoryDecide", { item: I(2), decision: "save", text: "Tests run with npm test" }]);
  assert.equal(h.calls[1]![0], "memoryRead", "the page is read again for what the decision moved");
  await h.memory.decide(share, project, I(2), "dismiss");
  assert.deepEqual(h.calls.find(([action, body]) => action === "memoryDecide" && body.decision === "dismiss")![1], { item: I(2), decision: "dismiss" });
  refuse = true;
  assert.equal(await h.memory.decide(share, project, I(2), "save"), false);
  assert.deepEqual(h.get().teamMemory.pages[key]!.problem, { id: I(2), words: "Only an approver decides this, and never on their own item." });
});

test("a person's own fact or rule goes with its own id, and an empty one never leaves", async () => {
  const h = harness((action, body) => action === "memoryPropose"
    ? { item: item(9, { id: body.item, state: "asked", author: "person", proposedBy: me, mayWithdraw: true }) }
    : action === "memoryRead" ? memoryAnswer([item(1)]) : { members: [] });
  await h.memory.load(share, project);
  h.calls.length = 0;
  assert.equal(await h.memory.propose(share, project, EMPTY_DRAFT), false);
  assert.equal(h.calls.length, 0);
  assert.equal(h.get().teamMemory.pages[key]!.problem?.words, "Write the fact.");
  assert.equal(await h.memory.propose(share, project, { kind: "rule", topic: null, text: "Keep commits small", rationale: "", supersedes: I(1) }), true);
  const sent = h.calls[0]!;
  assert.equal(sent[0], "memoryPropose");
  assert.deepEqual({ ...sent[1], item: "id" }, { item: "id", share, project, kind: "rule", text: "Keep commits small", supersedes: I(1) });
  assert.ok(h.get().teamMemory.pages[key]!.memory!.items.some((each) => each.id === sent[1].item && each.state === "asked"));
});

test("team prompts read once in a while, save for an approver, propose for an editor, and an older server hides them", async () => {
  const prompts = { prompts: [{ id: I(1), kind: "prompt", name: "Review", body: "Review it", latest: 3 }], proposals: [], canPropose: true, canSave: true };
  const h = harness((action) => (action === "teamPrompts" ? prompts : { prompt: prompts.prompts[0], proposal: { id: I(5) } }));
  await h.setup.loadPrompts(share);
  await h.setup.loadPrompts(share);
  assert.equal(h.calls.length, 1);
  assert.equal(h.get().teamSetup.prompts[share]!.prompts?.prompts[0]!.name, "Review");
  assert.equal(await h.setup.savePrompt(share, { prompt: I(1), base: 3, kind: "prompt", name: " Review ", body: "Review it\r\nslowly" }, true), true);
  assert.deepEqual(h.calls[1], ["teamPromptSave", { share, prompt: I(1), base: 3, kind: "prompt", name: "Review", body: "Review it\nslowly" }]);
  assert.equal(h.calls[2]![0], "teamPrompts");
  await h.setup.savePrompt(share, { prompt: null, base: 0, kind: "instruction", name: "Style", body: "Plain words" }, false);
  const proposed = h.calls.find(([action]) => action === "teamPromptPropose")![1];
  assert.equal(proposed.base, 0);
  assert.ok(typeof proposed.prompt === "string" && typeof proposed.proposal === "string" && proposed.prompt !== proposed.proposal);
  const count = h.calls.length;
  assert.equal(await h.setup.savePrompt(share, { prompt: null, base: 0, kind: "prompt", name: "", body: "x" }, true), false);
  assert.equal(h.calls.length, count);
  assert.equal(h.get().teamSetup.prompts[share]!.problem?.words, "Give the prompt a name.");
  await h.setup.decide(share, I(5), false);
  assert.deepEqual(h.calls.find(([action]) => action === "teamPromptDecide")![1], { proposal: I(5), decision: "decline" });
  await h.setup.withdraw(share, I(5));
  await h.setup.archive(share, I(1));
  assert.ok(h.calls.some(([action]) => action === "teamPromptWithdraw") && h.calls.some(([action]) => action === "teamPromptArchive"));

  const old = harness(() => ({ reason: "unknown_action" }));
  await old.setup.loadPrompts(share);
  assert.equal(old.get().teamSetup.prompts[share]!.unavailable, true);
  await old.setup.loadPrompts(share, true);
  assert.equal(old.calls.length, 1, "an older server isn't asked again");
});

test("variables are checked before they're sent, and the server's refusal reads in words", async () => {
  let refuse: string | null = null;
  const h = harness((action) => (refuse && action === "teamEnvSet" ? { reason: refuse } : action === "teamEnv"
    ? { variables: [{ name: "NODE_ENV", value: "development" }], canEdit: true, revision: "r" } : {}));
  const ekey = envKey(share, project);
  await h.setup.loadEnv(share, project);
  assert.equal(h.get().teamSetup.env[ekey]!.env?.canEdit, true);
  assert.equal(await h.setup.setVariable(share, project, "DATABASE_URL", "postgres://localhost/dev"), false);
  assert.match(h.get().teamSetup.env[ekey]!.problem!.words, /Only app settings can be shared/);
  assert.equal(await h.setup.setVariable(share, project, "VITE_API_URL", "postgres://app:hunter2@db/prod"), false);
  assert.equal(h.get().teamSetup.env[ekey]!.problem!.words, "This looks like a secret. Use project secrets for secret values.");
  assert.equal(h.calls.length, 1, "neither left this computer");
  assert.equal(await h.setup.setVariable(share, project, "VITE_API_URL", "https://api.example.test"), true);
  assert.deepEqual(h.calls[1], ["teamEnvSet", { share, project, name: "VITE_API_URL", value: "https://api.example.test" }]);
  refuse = "team_env_secret_name";
  assert.equal(await h.setup.setVariable(share, project, "APP_URL", "x"), false);
  assert.equal(h.get().teamSetup.env[ekey]!.problem!.words, "The project already has a secret with that name, and the secret always wins. Choose another name.");
  await h.setup.deleteVariable(share, project, "DATABASE_URL");
  assert.deepEqual(h.calls.find(([action]) => action === "teamEnvDelete")![1], { share, project, name: "DATABASE_URL" });
});
