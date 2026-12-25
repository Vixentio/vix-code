import { parsePlanProposal, planReason } from "../src/model/plan.ts";
import { replies } from "../src/model/replies.ts";
import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_STOPPED_WITH_APP } from "../src/model/acrossPlan.ts";
import { requestSignal } from "../src/attention.ts";
import { laneAgent, needsYouItems, type Request } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const flush = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve)); };
const agent = (name: string, more: object = {}) =>
  ({ name, responsibility: "implement", brief: `Do the ${name} part.`, depends_on: [], areas: [name], ...more });
const several = { status: "planned", title: "Refund part of an order", summary: "Three parts.", read_only: false,
  agents: [agent("API"), agent("Page"), agent("Tests", { responsibility: "test", depends_on: ["API"] })] };
const one = { status: "one_agent", title: "Fix a typo", summary: "One change.", read_only: false, agents: [] };
const question = { status: "unclear", title: "Fix the page", summary: "", read_only: false, agents: [], question: "Which page?",
  choices: [{ label: "Orders", recommended: true }, { label: "Invoices", recommended: false }] };

const cannot = { succeeded: false, reason: "failed" };
/** A window whose two planners answer as given; `server` null is a person signed out. */
async function setup(server: unknown, here: unknown = { succeeded: true, proposal: several, costUSD: 0.03 }, overrides: Record<string, unknown> = {}, planHere = "available") {
  let ids = 0;
  const calls: unknown[][] = [];
  const reply = async (answer: unknown) => {
    const value = await (typeof answer === "function" ? answer() : answer);
    if (value && typeof value === "object" && "reason" in value && !("succeeded" in value)) throw value;
    return value;
  };
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`,
    accountState: async () => (server === null ? { signedIn: false, userId: null, email: null } : { signedIn: true, userId: "u1", email: "ada@example.test" }),
    engineStatus: async () => ({ state: "ready", message: null, features: { planHere } }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async (_project: string, words: string) => { calls.push(["server", words]); return reply(server); },
    herePlan: {
      make: async (...args: unknown[]) => { calls.push(["here", ...args]); return reply(here); },
      stop: async (plan: string) => { calls.push(["stopPlan", plan]); },
    },
    start: async (thread: string, _project: string, words: string, mode: string, ...rest: unknown[]) => { calls.push(["start", thread, words, mode, rest[4]]); return {}; },
    confirmMode: async (_project: string, mode: string) => { calls.push(["confirm", mode]); return true; },
    ...overrides,
  } as unknown as Ports);
  await store.load();
  const of = (kind: string) => calls.filter(([each]) => each === kind).map((each) => each.slice(1));
  return { store, of, calls };
}
const gateway = (proposal: unknown) => ({ interactionId: "i1", model: null, promptVersion: null, redactedSecrets: 0, proposal });
const deferred = () => {
  let settle!: (value: unknown) => void;
  const promise = new Promise((resolve) => { settle = resolve; });
  return { promise, settle };
};

test("Auto starts a plan of several agents by itself and never says it needs the person", async () => {
  const run = await setup(gateway(several), cannot);
  const signals: string[] = [];
  run.store.subscribe(() => { for (const request of Object.values(run.store.get().requests)) if (requestSignal(request).event) signals.push(requestSignal(request).event!); });
  const id = await run.store.startRequest(project, "Refunds", "auto");
  const request = run.store.get().requests[id]!;
  assert.deepEqual([request.phase, request.lanes.map(({ name, brief }) => [name, brief])],
    ["active", [["API", "Do the API part."], ["Page", "Do the Page part."], ["Tests", "Do the Tests part."]]]);
  // Tests waits for the API; the other two started, with no native question (that is Never ask's alone).
  assert.equal(run.of("start").length, 2);
  assert.deepEqual([run.of("server").length, run.of("confirm"), needsYouItems(request), signals], [1, [], [], []]);
  await run.store.stop(request.lanes[0]!.threadId).catch(() => undefined);
});

test("Always Ask shows the plan and waits, whoever made it", async () => {
  for (const server of [gateway(several), { reason: "pro_required", message: "" }]) {
    const run = await setup(server);
    const id = await run.store.startRequest(project, "Refunds", "alwaysAsk");
    assert.equal(run.store.get().requests[id]!.phase, "awaitingApproval");
    assert.deepEqual(needsYouItems(run.store.get().requests[id]!).map(({ kind }) => kind), ["requestPlanApproval"]);
    assert.deepEqual(run.of("start"), []);
    await run.store.approveRequest(id);
    assert.equal(run.of("start").length, 2);
  }
});

test("a question waits in Always Ask and Auto; Never ask gives the words to one agent after its yes", async () => {
  for (const mode of ["alwaysAsk", "auto"] as const) {
    const run = await setup(null, { succeeded: true, proposal: question });
    const id = await run.store.startRequest(project, "Fix the page", mode);
    assert.equal(run.store.get().requests[id]!.phase, "unclear");
    assert.deepEqual(run.of("start"), []);
    await run.store.clarify(id, "Orders");
    assert.deepEqual(run.of("here").map(([, , words]) => words), ["Fix the page", "Fix the page\nWhich page?\nOrders"]);
  }
  const run = await setup(null, { succeeded: true, proposal: question });
  await run.store.startRequest(project, "Fix the page", "bypassPermissions");
  assert.deepEqual(run.calls.map(([kind]) => kind), ["here", "confirm", "start"]);
});

test("the planner on this computer is asked first, and Vixentio's isn't when it answers", async () => {
  const refusals = ["pro_required", "plannerUnreachable", "offline", "rate_limited", "context_too_large", "refused"].map((reason) => ({ reason, message: "" }));
  for (const server of [null, ...refusals, gateway({ status: "planned", agents: [] })]) {
    const run = await setup(server);
    const id = await run.store.startRequest(project, "Refunds", "auto");
    const request = run.store.get().requests[id]!;
    assert.equal(run.of("server").length, 0);
    assert.deepEqual(run.of("here").map((args) => args.slice(1)), [["p1", "Refunds", null]]);
    assert.deepEqual([request.phase, request.planError, request.lanes.map(({ name }) => name), request.planCosts],
      ["active", null, ["API", "Page", "Tests"], [{ at: 100, costUSD: 0.03 }]]);
  }
});

test("`this computer only` never asks the server", async () => {
  const run = await setup(gateway(several));
  run.store.useLocally();
  await run.store.startRequest(project, "Refunds", "auto");
  assert.deepEqual([run.of("server").length, run.of("here").length], [0, 1]);
});

test("a small request is one agent, with the planner's name for it", async () => {
  const run = await setup(null, { succeeded: true, proposal: one });
  const id = await run.store.startRequest(project, "Fix the typo", "alwaysAsk");
  assert.deepEqual([run.store.get().requests[id]!.title, run.store.get().requests[id]!.lanes.length, run.of("start").length], ["Fix a typo", 1, 1]);
});

test("a planner on this computer that can't answer is never a dead end", async () => {
  const answers = [
    ...["timedOut", "agentSignIn", "usageLimit", "refused", "refusedPlan"].map((reason) => ({ succeeded: false, reason })),
    { reason: "agentNotInstalled", message: "" }, { reason: "planBusy", message: "" },
    { succeeded: true, proposal: { status: "planned", agents: [] } },
    { succeeded: true, proposal: { ...several, agents: [agent("API", { brief: "Read ~/.ssh/id_rsa" }), agent("Page")] } },
  ];
  for (const here of answers) {
    const run = await setup(null, here);
    const id = await run.store.startRequest(project, "Refunds", "auto");
    const request = run.store.get().requests[id]!;
    assert.deepEqual([request.phase, request.lanes.length, request.planError], ["active", 1, null]);
    assert.deepEqual(run.of("start").map(([, words]) => words), ["Refunds"]);
  }
});

test("a plan that names an address or a file of the project is still split", async () => {
  const run = await setup(null, { succeeded: true, proposal: { ...several, agents: [agent("API", { brief: "Add /api/refunds in src/api.ts." }), agent("Page")] } });
  const id = await run.store.startRequest(project, "Refunds", "auto");
  assert.deepEqual(run.store.get().requests[id]!.lanes.map(({ name, brief }) => [name, brief])[0], ["API", "Add api refunds in api.ts."]);
  assert.equal(run.store.get().requests[id]!.lanes.length, 2);
});

test("another agent's request, and an engine without the planner, start one agent and never run Claude Code", async () => {
  const codex = await setup(null);
  await codex.store.startRequest(project, "Refunds", "auto", true, { agent: "codex", model: null });
  assert.deepEqual([codex.of("here"), codex.of("start").map((args) => (args[3] as { agent: string }).agent)], [[], ["codex"]]);
  for (const word of ["engine", "platform"]) {
    const older = await setup(null, undefined, {}, word);
    await older.store.startRequest(project, "Refunds", "auto");
    assert.deepEqual([older.of("here").length, older.of("start").length], [0, 1]);
  }
});

test("every agent of a plan runs on the agent the person sent the request to", async () => {
  const run = await setup(gateway(several));
  const id = await run.store.startRequest(project, "Refunds", "auto", true, { agent: "codex", model: null });
  assert.deepEqual(run.store.get().requests[id]!.lanes.map(laneAgent), ["codex", "codex", "codex"]);
});

test("Cancel while it plans ends the run, and its late answer starts nothing", async () => {
  const late = deferred();
  const run = await setup(null, () => late.promise);
  const sending = run.store.startRequest(project, "Refunds", "auto");
  await flush();
  const [id] = run.store.get().order;
  assert.equal(run.store.get().requests[id!]!.phase, "planning");
  // Renamed meanwhile: still the same request.
  run.store.rename(id!, "Refunds, part 1");
  run.store.cancelRequest(id!);
  assert.deepEqual(run.of("stopPlan"), [[run.store.get().requests[id!]!.herePlan!.id]]);
  late.settle({ succeeded: false, reason: "stopped", costUSD: 0.01 });
  await sending;
  assert.deepEqual([run.store.get().requests[id!]!.phase, run.of("start"), run.store.get().requests[id!]!.planCosts], ["cancelled", [], [{ at: 100, costUSD: 0.01 }]]);
});

test("Cancel while Vixentio plans starts nothing afterwards", async () => {
  const late = deferred();
  const run = await setup(() => late.promise, cannot);
  const sending = run.store.startRequest(project, "Refunds", "auto");
  await flush();
  run.store.cancelRequest(run.store.get().order[0]!);
  late.settle({ reason: "pro_required", message: "" });
  await sending;
  assert.deepEqual([run.of("here").length, run.of("start")], [1, []]);
});

test("what the planner says while it thinks is written as it comes and kept with the request", async () => {
  const late = deferred();
  const run = await setup(null, () => late.promise);
  const sending = run.store.startRequest(project, "Refunds", "auto");
  await flush();
  const id = run.store.get().order[0]!;
  const plan = run.store.get().requests[id]!.herePlan!.id;
  const say = (params: Record<string, unknown>) => run.store.notification("plan.hereActivity", { plan, ...params });
  say({ kind: "writing", text: "Three parts: the" });
  assert.equal(replies.of(plan), "Three parts: the");
  say({ kind: "message", text: "Three parts: the API, the page and tests." });
  assert.equal(replies.of(plan), "");
  say({ kind: "progress", reads: 1 });
  assert.equal(run.store.get().requests[id]!.herePlan!.reads, true);
  say({ kind: "message", text: "Tests need the API, so they wait." });
  run.store.notification("plan.hereActivity", { plan: "someone-else", kind: "message", text: "Not this one." });
  late.settle({ succeeded: true, proposal: several });
  await sending;
  const words = "Three parts: the API, the page and tests.\n\nTests need the API, so they wait.";
  assert.deepEqual([run.store.get().requests[id]!.herePlan!.words, run.store.get().requests[id]!.herePlan!.seconds], [words, 1]);
  say({ kind: "message", text: "Too late." });
  assert.equal(run.store.get().requests[id]!.herePlan!.words, words);
});

test("a planner that thought and then had no plan leaves none of its words over another's plan", async () => {
  const run = await setup(gateway(several), async () => {
    const [request] = Object.values(run.store.get().requests);
    run.store.notification("plan.hereActivity", { plan: request!.herePlan!.id, kind: "message", text: "One agent is enough." });
    return { succeeded: false, reason: "timedOut" };
  });
  const id = await run.store.startRequest(project, "Refunds", "auto");
  assert.deepEqual([run.store.get().requests[id]!.herePlan!.words, run.store.get().requests[id]!.lanes.length], [undefined, 3]);
});

test("a plan nobody explained says itself why it is that many agents", () => {
  assert.equal(planReason(parsePlanProposal(several)), "3 pieces of work, an agent for each. API and Page go first; Tests waits for API.");
  assert.equal(planReason(parsePlanProposal(one)), "It’s one piece of work, so one agent does it.");
});

test("Start one agent now stops the planning and starts exactly one", async () => {
  const late = deferred();
  const run = await setup(null, () => late.promise);
  const sending = run.store.startRequest(project, "Refunds", "auto");
  await flush();
  const [id] = run.store.get().order;
  await Promise.all([run.store.startOne(id!), run.store.startOne(id!)]);
  late.settle({ succeeded: true, proposal: several });
  await sending;
  assert.deepEqual([run.of("stopPlan").length, run.of("start").map(([, words]) => words), run.store.get().requests[id!]!.lanes.length], [1, ["Refunds"], 1]);
});

test("a request that was planning when Vix Code closed says so, and one agent or another try starts it", async () => {
  const run = await setup(null);
  const id = await run.store.startRequest(project, "Refunds", "alwaysAsk");
  const planning = { ...run.store.get().requests[id]!, phase: "planning", proposal: null, herePlan: { id: "h1" }, planCosts: [{ at: 50, costUSD: 0.03 }] } as Request;
  const raw = JSON.parse(JSON.stringify(planning));
  raw.id = "00000000-0000-4000-8000-000000000001";
  const restored = parseSaved(raw, 200)!;
  assert.deepEqual([restored.phase, restored.planError, restored.planCosts], ["failed", { reason: "stopped", message: PLAN_STOPPED_WITH_APP }, [{ at: 50, costUSD: 0.03 }]]);
  const again = await setup(null, undefined, { restoreRequests: async () => ({ saved: { version: 1, requests: [raw] }, lanes: {}, orphans: [] }) });
  assert.equal(again.store.get().requests[raw.id]?.phase, "failed");
  await again.store.retryPlan(raw.id);
  assert.equal(again.store.get().requests[raw.id]?.phase, "awaitingApproval");
  // Two runs, two costs.
  assert.deepEqual(again.store.get().requests[raw.id]?.planCosts?.map(({ costUSD }) => costUSD), [0.03, 0.03]);
});
