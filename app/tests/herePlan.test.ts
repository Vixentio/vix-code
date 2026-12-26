import { parsePlanProposal, planReason } from "../src/model/plan.ts";
import { replies } from "../src/model/replies.ts";
import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_STOPPED_WITH_APP } from "../src/model/acrossPlan.ts";
import { requestSignal } from "../src/attention.ts";
import { laneAgent, needsYouItems, planSoFar, serverPlan, type Request } from "../src/model/request.ts";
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
  /** What each start said about its plan: asked for first, approved. */
  const plans: unknown[][] = [];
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
    planRequest: async (_project: string, words: string, context?: unknown) => { calls.push(["server", words, context]); return reply(server); },
    herePlan: {
      make: async (...args: unknown[]) => { calls.push(["here", ...args]); return reply(here); },
      stop: async (plan: string) => { calls.push(["stopPlan", plan]); },
    },
    start: async (thread: string, _project: string, words: string, mode: string, ...rest: unknown[]) => { calls.push(["start", thread, words, mode, rest[4]]); plans.push(rest.slice(10, 12)); return {}; },
    confirmMode: async (_project: string, mode: string) => { calls.push(["confirm", mode]); return true; },
    ...overrides,
  } as unknown as Ports);
  await store.load();
  const of = (kind: string) => calls.filter(([each]) => each === kind).map((each) => each.slice(1));
  return { store, of, calls, plans };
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

const shown = { ...several, plan_first: true };
test("a change to a plan of several makes a new plan, which waits even when the planner forgets that it should", async () => {
  let asked = 0;
  const run = await setup(null, () => ({ succeeded: true, proposal: asked++ ? { ...several, agents: several.agents.slice(0, 2) } : shown }));
  const id = await run.store.startRequest(project, "Refunds. Show me the plan first.", "auto");
  const now = () => run.store.get().requests[id]!;
  assert.equal(now().phase, "awaitingApproval");
  const change = run.store.revisePlan(id, " No tests, please. ");
  // The old plan is gone the moment a change is asked for: approving it now starts nothing.
  assert.deepEqual([now().phase, now().proposal], ["planning", null]);
  await run.store.approveRequest(id);
  await change;
  const words = run.of("here")[1]![2] as string;
  assert.ok(words.startsWith("Refunds. Show me the plan first.\n\nNo tests, please.\n"), words);
  for (const line of ["- API: Do the API part.", "- Tests, after API: Do the Tests part."]) assert.ok(words.includes(line), words);
  assert.deepEqual([now().phase, now().instruction, run.of("start")], ["awaitingApproval", "Refunds. Show me the plan first.\n\nNo tests, please.", []]);
  await run.store.approveRequest(id);
  assert.deepEqual([now().phase, now().lanes.map(({ name }) => name), run.of("start").length], ["active", ["API", "Page"], 2]);
  assert.ok(run.of("start").every(([, text]) => !(text as string).includes("The plan so far")), "the agents get the words, not the old plan");
});

test("a changed plan that is one agent's shows its plan first; without a planner nothing starts", async () => {
  for (const next of [{ succeeded: true, proposal: one }, cannot]) {
    let asked = 0;
    const run = await setup(null, () => (asked++ ? next : { succeeded: true, proposal: shown }));
    const id = await run.store.startRequest(project, "Refunds", "auto");
    await run.store.revisePlan(id, "One agent is enough.");
    const request = () => run.store.get().requests[id]!;
    if (next !== cannot) { assert.deepEqual([request().phase, run.plans], ["active", [[true, undefined]]]); continue; }
    assert.deepEqual([request().phase, run.of("start")], ["failed", []]);
    // Quit and opened again, it is still a plan the person wants to see: trying again waits as well.
    assert.ok(parseSaved(JSON.parse(JSON.stringify(request())), 100)?.planBefore?.includes("- API"));
    asked = 0;
    await run.store.retryPlan(id);
    assert.deepEqual([request().phase, run.of("start")], ["awaitingApproval", []]);
  }
});

test("a question about the change is asked in every mode, and starts nobody", async () => {
  let asked = 0;
  const run = await setup(null, () => ({ succeeded: true, proposal: asked++ ? question : shown }));
  const id = await run.store.startRequest(project, "Refunds. Show me the plan first.", "bypassPermissions");
  await run.store.revisePlan(id, "Only the page.");
  assert.deepEqual([run.store.get().requests[id]!.phase, run.of("start"), run.of("confirm")], ["unclear", [], []]);
});

test("Vixentio's planner gets the rest of a long request and the plan to change in its context", () => {
  const agents = ["API", "Page", "Tests"].map((name) => ({ slug: name.toLowerCase(), name, brief: `Do the ${name} part. `.repeat(40).trim(), dependsOn: [] }));
  const planBefore = planSoFar(agents as never), known = { title: "acme", description: "d", text: "Project: acme." };
  assert.deepEqual(serverPlan({ projectName: "acme", instruction: "Refunds" }, known), { words: "Refunds", context: known });
  const short = serverPlan({ projectName: "acme", instruction: "Refunds\nNo tests.", planBefore }, known);
  assert.ok(short.words.startsWith("Refunds\nNo tests.\n\n(") && short.context!.text!.includes(planBefore) && short.context!.text!.endsWith("Project: acme."), short.words);
  // Every word of a long request is there, once, and both parts are within the server's limits.
  const instruction = Array.from({ length: 1_500 }, (_, index) => `w${index}`).join(" ");
  const long = serverPlan({ projectName: "acme", instruction, planBefore });
  assert.ok(long.words.length <= 4_000 && long.context!.text!.length <= 24_000 && long.context!.title === "acme", String(long.words.length));
  const all = [...long.words.matchAll(/w\d+/g), ...long.context!.text!.matchAll(/w\d+/g)].map(([word]) => word);
  assert.deepEqual(all, instruction.split(" "));
  // The person's words come before the plan and what is known, whatever has to go.
  assert.ok(serverPlan({ projectName: "acme", instruction: "x ".repeat(9_900), planBefore }, { text: "y".repeat(20_000) }).context!.text!.length <= 24_000);
});

test("a long request to another agent can have its plan changed, and changed again", async () => {
  const run = await setup(gateway(shown), cannot);
  const id = await run.store.startRequest(project, "Refunds. ".repeat(600).trim(), "auto", true, { agent: "codex", model: null });
  for (const change of ["No tests.", "Only the page."]) {
    await run.store.revisePlan(id, change);
    const [words, context] = run.of("server").at(-1) as [string, { text: string }];
    assert.ok(words.length <= 4_000 && context.text.includes(change) && context.text.includes("- API: Do the API part."), `${words.length}`);
    assert.deepEqual([run.store.get().requests[id]!.phase, run.of("start")], ["awaitingApproval", []]);
  }
});

test("a plan the person asked to see first is shown whoever plans, and when nobody does", async () => {
  const words = "Refunds. Show me the plan first.";
  // Vixentio's planner doesn't know the wish yet: its plan waits, and its one agent shows its own plan.
  let run = await setup(gateway(several), cannot);
  let id = await run.store.startRequest(project, words, "auto");
  assert.deepEqual([run.store.get().requests[id]!.phase, run.of("start")], ["awaitingApproval", []]);
  run = await setup(gateway(one), cannot);
  await run.store.startRequest(project, words, "auto");
  assert.deepEqual(run.plans, [[true, undefined]]);
  // One that does know it is believed.
  run = await setup(gateway({ ...one, plan_first: false }), cannot);
  await run.store.startRequest(project, words, "auto");
  assert.deepEqual(run.plans, [[undefined, undefined]]);
  // No planner at all, in Auto and in Never ask.
  for (const mode of ["auto", "bypassPermissions"] as const) {
    run = await setup(null, cannot);
    await run.store.startRequest(project, words, mode);
    assert.deepEqual(run.plans, [[true, undefined]], mode);
  }
  run = await setup(null, cannot);
  await run.store.startRequest(project, "Refunds", "auto");
  assert.deepEqual(run.plans, [[undefined, undefined]]);
  // Starts that never ask a planner: one agent chosen at once, and a race.
  run = await setup(null, cannot);
  await run.store.startThread(project, words, "auto");
  assert.deepEqual(run.plans, [[true, undefined]]);
  // A change that was asked for and couldn't be planned, then "one agent" pressed.
  let asked = 0;
  run = await setup(null, () => (asked++ ? cannot : { succeeded: true, proposal: shown }));
  id = await run.store.startRequest(project, "Refunds", "auto");
  await run.store.revisePlan(id, "Only the page.");
  await run.store.startOne(id);
  assert.deepEqual(run.plans, [[true, undefined]]);
});

test("only a plan of several agents that waits here can be changed", async () => {
  const run = await setup(null);
  const id = await run.store.startRequest(project, "Refunds", "alwaysAsk");
  await run.store.revisePlan(id, "  ");
  assert.equal(run.of("here").length, 1);
  run.store.cancelRequest(id);
  await run.store.revisePlan(id, "Only the page.");
  assert.deepEqual([run.of("here").length, run.store.get().requests[id]!.phase], [1, "cancelled"]);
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

test("a cancelled request plans again when asked, and what the cancelled plan still answers is nobody's", async () => {
  const answers = [deferred(), deferred()];
  let asked = 0;
  const run = await setup(null, () => answers[asked++]!.promise);
  const sending = run.store.startRequest(project, "Refunds", "auto");
  await flush();
  const [id] = run.store.get().order;
  const now = () => run.store.get().requests[id!]!;
  run.store.cancelRequest(id!);
  const again = run.store.retryPlan(id!);
  await flush();
  assert.deepEqual([now().phase, run.of("here").length], ["planning", 2]);
  answers[0]!.settle({ succeeded: true, proposal: one });
  await sending;
  assert.deepEqual([now().phase, run.of("start")], ["planning", []], "the plan that is asked for now is still on its way");
  answers[1]!.settle({ succeeded: true, proposal: several });
  await again;
  assert.deepEqual([now().phase, now().lanes.length], ["active", 3]);

  // One that was cancelled when it was there to approve is made anew too.
  const shown = await setup(null);
  const second = await shown.store.startRequest(project, "Refunds", "alwaysAsk");
  shown.store.cancelRequest(second);
  await shown.store.retryPlan(second);
  assert.deepEqual([shown.store.get().requests[second]!.phase, shown.of("here").length, shown.of("start")], ["awaitingApproval", 2, []]);
});

test("the person asked to see the plan first: several agents wait for Approve in every mode, and one shows its own", async () => {
  for (const mode of ["auto", "bypassPermissions", "alwaysAsk"] as const) {
    const run = await setup(null, { succeeded: true, proposal: { ...several, plan_first: true } });
    const id = await run.store.startRequest(project, "Refunds, show me the plan first", mode);
    assert.deepEqual([run.store.get().requests[id]!.phase, run.of("start")], ["awaitingApproval", []], mode);
    await run.store.approveRequest(id);
    assert.deepEqual(run.plans, [[undefined, true], [undefined, true]], "no agent of an approved plan shows one of its own");
  }
  const single = await setup(null, { succeeded: true, proposal: { ...one, plan_first: true } });
  await single.store.startRequest(project, "Fix a typo, show me the plan first", "auto");
  assert.deepEqual(single.plans, [[true, undefined]]);
});

test("the agents of a plan that started by itself show none of their own, and a request without a plan says nothing", async () => {
  const split = await setup(null);
  await split.store.startRequest(project, "Refunds", "auto");
  assert.deepEqual(split.plans, [[undefined, true], [undefined, true]]);
  const single = await setup(null, { succeeded: true, proposal: one });
  await single.store.startRequest(project, "Fix a typo", "alwaysAsk");
  assert.deepEqual(single.plans, [[undefined, undefined]]);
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

test("a plan whose planner said nothing says what comes first, and never how many agents there are or why", () => {
  assert.equal(planReason(parsePlanProposal(several)), "API and Page come first, then Tests.");
  assert.equal(planReason(parsePlanProposal({ ...several, agents: several.agents.map((agent) => ({ ...agent, depends_on: [] })) })), "Everything starts at the same time.");
  assert.equal(planReason(parsePlanProposal(one)), "");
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

test("how a request was planned is noted: who answered, why an answer wasn't used, and never a word of it", async () => {
  const noted = async (server: unknown, here: unknown) => {
    const notes: Record<string, unknown>[] = [];
    let now = 0;
    const run = await setup(server, here, { now: () => (now += 1_000), diagnostics: { note: async (note: Record<string, unknown>) => { notes.push(note); throw new Error("an older app"); } } });
    const id = await run.store.startRequest(project, "Refunds", "auto");
    assert.ok(notes.every(({ request }) => request === id));
    return notes.filter(({ step }) => step === "plan").map(({ step: _step, request: _request, seconds, ...note }): Record<string, unknown> => ({ ...note, ...(seconds ? { seconds: typeof seconds } : {}) }));
  };
  const cycle = { ...several, agents: [agent("API", { depends_on: ["Page"] }), agent("Page", { depends_on: ["API"] })] };
  assert.deepEqual(await noted(null, { succeeded: true, proposal: several }), [{ source: "here", outcome: "several", agents: 3, waits: 1, seconds: "number" }]);
  assert.deepEqual(await noted(gateway({ ...one, plan_first: true }), { succeeded: true, proposal: cycle }),
    [{ source: "here", outcome: "refused", code: "cycle", seconds: "number" }, { source: "server", outcome: "one", planFirst: true, seconds: "number" }]);
  assert.deepEqual(await noted({ reason: "pro_required", message: "" }, { succeeded: false, reason: "noAnswer" }),
    [{ source: "here", outcome: "failed", code: "noAnswer", seconds: "number" }, { source: "server", outcome: "failed", code: "pro_required", seconds: "number" }, { source: "none", outcome: "one" }]);
  assert.deepEqual((await noted(null, { succeeded: true, proposal: question })).map(({ outcome }) => outcome), ["unclear"]);
  // A code is one plain word, or it isn't there.
  assert.deepEqual((await noted(null, () => { throw { reason: "Could not read /Users/ada", message: "" }; })).map((note) => "code" in note), [false, false]);
});
