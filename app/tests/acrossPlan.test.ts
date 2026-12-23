import assert from "node:assert/strict";
import test from "node:test";

import { foldPlanActivity, namesOthers, PART_WORDS, parseAcrossPlan, PLAN_STOPPED_WITH_APP, PLAN_STOPPED_WITH_ENGINE } from "../src/model/acrossPlan.ts";
import { acrossBlock, parseAcross } from "../src/model/across.ts";
import { needsYouItems, summariseRequest, type Request } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";
import { pendingPlan } from "../src/ui/palette/items.ts";

const api = { id: "p1", name: "secret-api", root: "/work/private/api" };
const web = { id: "p2", name: "web", root: "/work/web" };
const docs = { id: "p3", name: "docs", root: "/work/docs" };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const flush = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve)); };

async function setup(overrides: Record<string, unknown> = {}, features: Record<string, string> = {}) {
  let ids = 0;
  const calls: unknown[][] = [];
  const store = createStore({
    now: () => 100, newID: () => uuid(++ids),
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    engineStatus: async () => ({ state: "ready", message: null, features: { publish: "available", coordinate: "available", planAcross: "available", ...features } }),
    listProjects: async () => [api, web, docs],
    workList: async () => ({ work: [] }),
    planRequest: async (...args: unknown[]) => { calls.push(["server planner", ...args]); throw { reason: "x", message: "x" }; },
    start: async (_thread: string, project: string, instruction: string, mode: string) => { calls.push(["start", project, instruction, mode]); return { branch: "main" }; },
    confirmMode: async (project: string, mode: string) => { calls.push(["confirm", project, mode]); return true; },
    acrossPlan: {
      start: async (plan: string, projects: string[], words: string, model: string | null) => { calls.push(["plan", plan, projects, words, model]); },
      stop: async (plan: string) => { calls.push(["stop", plan]); },
      check: async (projects: string[]) => { calls.push(["check", projects]); },
    },
    ...overrides,
  } as unknown as Ports);
  await store.load();
  const of = (kind: string) => calls.filter(([each]) => each === kind).map((each) => each.slice(1));
  return { store, calls, of };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const ask = ({ store }: Setup, mode: "auto" | "bypassPermissions" = "auto") =>
  store.startAcrossPlan(api, "Add refunds.", mode, [{ project: web, asked: "Show them.", mode: "alwaysAsk" }, { project: docs, asked: "", mode: "auto" }]);
const planOf = ({ store }: Setup, id: string) => store.get().requests[id]!.acrossPlan!;
const part = (project: string, more: object = {}) => ({ project, title: "Add refunds", words: `Do ${project}.`, files: ["src/a.ts"], ...more });
const end = (run: Setup, id: string, parts: unknown, more: object = {}) =>
  run.store.notification("plan.acrossActivity", { plan: planOf(run, id).id, kind: "end", succeeded: true, summary: "They fit.", parts, ...more });
async function planned(run: Setup, parts: unknown = [part("p1"), part("p2")]) {
  const id = (await ask(run))!;
  end(run, id, parts);
  return id;
}

test("the chosen projects are planned together on this computer, and nothing starts", async () => {
  const run = await setup();
  const id = (await ask(run))!;
  const request = run.store.get().requests[id]!;
  assert.deepEqual([request.phase, request.lanes, request.localTeam], ["planning", [], undefined]);
  assert.deepEqual(run.of("plan"), [[planOf(run, id).id, ["p1", "p2", "p3"], "Add refunds.\n\nIn web: Show them.", null]]);
  run.store.notification("plan.acrossActivity", { plan: planOf(run, id).id, kind: "progress", reads: 4 });
  run.store.notification("plan.acrossActivity", { plan: uuid(99), kind: "progress", reads: 9 });
  assert.equal(planOf(run, id).reads, 4);
  end(run, id, [part("p1"), part("p2")], { costUSD: 0.2 });
  const ready = run.store.get().requests[id]!;
  assert.deepEqual([ready.phase, planOf(run, id).summary, ready.planCosts], ["awaitingApproval", "They fit.", [{ at: 100, costUSD: 0.2 }]]);
  assert.deepEqual(planOf(run, id).parts[0], { project: "p1", title: "Add refunds", words: "Do p1.\n\nFiles: src/a.ts" });
  await flush();
  assert.deepEqual([run.of("start"), run.of("server planner")], [[], []]);
  assert.deepEqual(needsYouItems(ready).map(({ kind }) => kind), ["requestPlanApproval"]);
  assert.match(summariseRequest(ready).detail, /2 parts proposed/);
  assert.equal(pendingPlan(run.store.get())?.kind, "request");
});

test("approved parts are ordinary requests in their own projects, and none is told of another", async () => {
  const run = await setup();
  const id = await planned(run, [part("p1", { words: "Return `refundable`." }), part("p2", { words: "Read `refundable`." })]);
  run.store.acrossPlans.edit(id, "p2", { title: "Show refunds", words: "Read `refundable` and show it." });
  await run.store.approveRequest(id);
  assert.deepEqual(run.of("check"), [["p1", "p2"]].map((each) => [each]));
  assert.deepEqual(run.of("start").map(([project, , mode]) => [project, mode]), [["p1", "auto"], ["p2", "alwaysAsk"]]);
  const [first, second] = run.of("start").map(([, words]) => words as string);
  assert.match(first!, /^Add refunds\n\nReturn `refundable`\./);
  assert.match(second!, /^Show refunds\n\nRead `refundable` and show it\./);
  // No other project's name, folder or part; not the summary either.
  assert.doesNotMatch(first!, /web|docs|\/work|show it|They fit/);
  assert.doesNotMatch(second!, /secret-api|docs|\/work|Return|They fit/);
  const { requests, order, view } = run.store.get();
  assert.equal(order.length, 3);
  // The plan stays, done, and leads to what it started: the words are the ones that were sent.
  const plan = requests[id]!;
  assert.deepEqual([plan.phase, plan.lanes, summariseRequest(plan).state.word, summariseRequest(plan).section, summariseRequest(plan).detail], ["active", [], "Done", "done", "Started 2 requests"]);
  assert.deepEqual(planOf(run, id).parts.map(({ project, title, request }) => [project, title, requests[request!]?.projectId]), [["p1", "Add refunds", "p1"], ["p2", "Show refunds", "p2"]]);
  assert.deepEqual(needsYouItems(plan), []);
  // It comes back as it was, and approving, planning or starting it again does nothing.
  const back = parseSaved(saved(plan), 200)!;
  assert.deepEqual([back.phase, back.acrossPlan], ["active", { ...plan.acrossPlan, reads: 0 }]);
  await run.store.approveRequest(id);
  await run.store.acrossPlans.retry(id);
  await run.store.startOne(id);
  run.store.acrossPlans.edit(id, "p1", { words: "changed" });
  assert.equal(run.of("start").length, 2);
  assert.equal(run.store.get().requests[id], plan);
  assert.deepEqual(Object.values(requests).filter((each) => each.id !== id).map(({ projectId, name, across }) => [projectId, name, across?.planned, across?.parts.length]).sort(),
    [["p1", "Add refunds", true, 2], ["p2", "Show refunds", true, 2]]);
  assert.equal(view.kind === "thread" && requests[view.id]?.projectId, "p1");
  assert.deepEqual(run.of("server planner"), []);
});

test("a part left out doesn't start, and one part alone is a request of its own", async () => {
  const run = await setup();
  const id = await planned(run);
  run.store.acrossPlans.drop(id, "p1");
  run.store.acrossPlans.drop(id, "p2");
  assert.deepEqual(planOf(run, id).parts.map(({ project }) => project), ["p2"]);
  await run.store.approveRequest(id);
  assert.deepEqual(run.of("start").map(([project]) => project), ["p2"]);
  const { requests } = run.store.get();
  assert.deepEqual(Object.values(requests).filter((each) => each.id !== id).map(({ across }) => across), [undefined]);
  assert.equal(summariseRequest(requests[id]!).detail, "Started 1 request");
});

test("approving twice starts each part once", async () => {
  const run = await setup();
  const id = await planned(run);
  await Promise.all([run.store.approveRequest(id), run.store.approveRequest(id)]);
  await run.store.approveRequest(id);
  assert.equal(run.of("start").length, 2);
});

test("a hostile plan is refused whole", async () => {
  for (const parts of [
    [part("p1"), part("p9")], [part("p1"), part("p1")], [part("p1"), part("p2"), part("p3"), part("p1")], [], null, "p1", [null],
    ...["/etc/passwd", "../web/a.ts", "a/../../b", "~/x", ".git/config", "a\\b", "a\nb", "", "a//b"].map((file) => [part("p1", { files: [file] })]),
    [part("p1", { files: "src" })], [part("p1", { files: Array(21).fill("a.ts") })], [part("p1", { title: " " })], [part("p1", { words: "" })],
    [part("p1", { words: "x".repeat(24_001) })], [part("p1", { words: "safe\u202eelif" })], [part("p1", { title: 4 })],
  ]) {
    const run = await setup();
    const id = await planned(run, parts);
    const request = run.store.get().requests[id]!;
    assert.deepEqual([request.phase, request.planError?.reason, planOf(run, id).parts], ["failed", "refusedPlan", []], JSON.stringify(parts)?.slice(0, 80));
    await run.store.approveRequest(id);
    await run.store.startOne(id);
    assert.deepEqual(run.of("start"), []);
  }
});

test("the longest words a part can hold are cut, not refused, and the person sees the cut", async () => {
  const run = await setup();
  const id = await planned(run, [part("p1", { words: "x".repeat(20_000) }), part("p2")]);
  assert.equal(planOf(run, id).parts[0]!.words.length, PART_WORDS);
});

test("only projects in this window, two to four, and only with an engine that says it can", async () => {
  const run = await setup();
  const also = (project: typeof api) => ({ project, asked: "", mode: "auto" as const });
  assert.equal(await run.store.startAcrossPlan(api, "x", "auto", []), null);
  assert.equal(await run.store.startAcrossPlan(api, "x", "auto", [also(api)]), null);
  assert.equal(await run.store.startAcrossPlan(api, "x", "auto", [also({ ...web, id: "gone" })]), null);
  assert.equal(await run.store.startAcrossPlan(api, " ", "auto", [also(web)]), null);
  const older = await setup({}, { planAcross: "engine" });
  assert.equal(await ask(older), null);
  assert.deepEqual([run.calls, older.calls, older.store.get().order], [[], [], []]);
});

test("a folder that was removed or replaced starts none of the parts", async () => {
  const run = await setup({ acrossPlan: { start: async () => undefined, stop: async () => undefined, check: async () => { throw { reason: "projectMissing", message: "web’s folder isn’t where it was." }; } } });
  const id = await planned(run);
  await run.store.approveRequest(id);
  assert.deepEqual([run.of("start"), run.store.get().requests[id]!.phase, planOf(run, id).problem], [[], "awaitingApproval", "web’s folder isn’t where it was."]);
  // Editing takes the message away.
  run.store.acrossPlans.edit(id, "p1", { title: "Refunds" });
  assert.equal(planOf(run, id).problem, undefined);
});

test("a no for one part in Never ask starts none", async () => {
  const run = await setup({ confirmMode: async () => false });
  const id = (await ask(run, "bypassPermissions"))!;
  end(run, id, [part("p1"), part("p2")]);
  await flush();
  assert.equal(run.store.get().requests[id]!.phase, "awaitingApproval", "Never ask doesn't approve the plan");
  await run.store.approveRequest(id);
  assert.deepEqual([run.of("start"), run.store.get().requests[id]!.phase], [[], "awaitingApproval"]);
});

test("a plan cancelled while its folders were checked doesn't start", async () => {
  let go = () => {};
  const waiting = new Promise<void>((resolve) => { go = resolve; });
  const run = await setup({ acrossPlan: { start: async () => undefined, stop: async () => undefined, check: () => waiting } });
  const id = await planned(run);
  const approved = run.store.approveRequest(id);
  run.store.cancelRequest(id);
  go();
  await approved;
  assert.deepEqual([run.of("start"), run.store.get().requests[id]!.phase], [[], "cancelled"]);
});

test("cancelling, removing, a refusal and an engine that stops all end the planning", async () => {
  const run = await setup();
  const first = (await ask(run))!, second = (await ask(run))!, third = (await ask(run))!;
  run.store.cancelRequest(first);
  run.store.askRemove(second);
  await run.store.confirmRemove();
  assert.equal(run.of("stop").length, 2);
  end(run, first, [part("p1"), part("p2")]);
  assert.equal(run.store.get().requests[first]!.phase, "cancelled", "a late plan changes nothing");
  run.store.engineStatus({ state: "stopped", message: null } as never);
  assert.equal(run.store.get().requests[third]!.planError?.message, PLAN_STOPPED_WITH_ENGINE);

  const refused = await setup({ acrossPlan: { start: async () => { throw { reason: "projectsNested", message: "One is inside another." }; }, stop: async () => undefined, check: async () => undefined } });
  const id = (await ask(refused))!;
  assert.deepEqual([refused.store.get().requests[id]!.phase, refused.store.get().requests[id]!.planError?.message], ["failed", "One is inside another."]);
});

test("a plan cancelled before the engine had it is stopped once it has", async () => {
  let go = () => {};
  const stops: string[] = [];
  const waiting = new Promise<void>((resolve) => { go = resolve; });
  const run = await setup({ acrossPlan: { start: () => waiting, stop: async (plan: string) => { stops.push(plan); throw { reason: "planNotFound", message: "" }; }, check: async () => undefined } });
  const asked = ask(run);
  const id = run.store.get().order[0]!;
  const plan = planOf(run, id).id;
  run.store.cancelRequest(id);
  go();
  await asked;
  assert.deepEqual([stops, run.store.get().requests[id]!.phase], [[plan, plan], "cancelled"]);
});

test("Try again is a new plan from the same words", async () => {
  const run = await setup();
  const id = (await ask(run))!;
  const before = planOf(run, id).id;
  end(run, id, undefined, { succeeded: false, reason: "timedOut" });
  assert.match(run.store.get().requests[id]!.planError!.message, /too long/);
  await run.store.acrossPlans.retry(id);
  assert.equal(run.store.get().requests[id]!.phase, "planning");
  assert.notEqual(planOf(run, id).id, before);
  assert.deepEqual(run.of("plan").map(([, projects, words]) => [projects, words])[1], [["p1", "p2", "p3"], "Add refunds.\n\nIn web: Show them."]);
  run.store.notification("plan.acrossActivity", { plan: before, kind: "end", succeeded: true, parts: [part("p1")] });
  assert.equal(run.store.get().requests[id]!.phase, "planning", "the earlier run's end isn't this one's");
});

test("the person is told when a part names another chosen project", () => {
  const projects = [{ id: "p1", name: "api", mode: "auto" as const }, { id: "p2", name: "web", mode: "auto" as const }];
  const named = (words: string, title = "T") => namesOthers({ project: "p1", title, words }, projects);
  assert.deepEqual([named("As Web expects."), named("x", "For web"), named("(web)")], [["web"], ["web"], ["web"]]);
  assert.deepEqual([named("The webhook of our api, cobweb."), named("")], [[], []]);
});

const saved = (request: Request) => JSON.parse(JSON.stringify(request)) as unknown;

test("a waiting plan comes back; one still being made says why it stopped; a broken one is cancelled", async () => {
  const run = await setup();
  const planning = (await ask(run))!;
  const id = await planned(run);
  const { requests } = run.store.get();
  const back = parseSaved(saved(requests[id]!), 200)!;
  assert.deepEqual([back.phase, back.acrossPlan], ["awaitingApproval", { ...requests[id]!.acrossPlan, reads: 0 }]);
  const stopped = parseSaved(saved(requests[planning]!), 200)!;
  assert.deepEqual([stopped.phase, stopped.planError?.message], ["failed", PLAN_STOPPED_WITH_APP]);
  const raw = saved(requests[id]!) as { acrossPlan: { projects: object[]; parts: object[] } };
  for (const acrossPlan of [{ ...raw.acrossPlan, parts: [part("p9")] }, { ...raw.acrossPlan, projects: raw.acrossPlan.projects.slice(0, 1) }, { ...raw.acrossPlan, parts: [raw.acrossPlan.parts[0], raw.acrossPlan.parts[0]] }, 4]) {
    const broken = parseSaved({ ...raw, acrossPlan }, 200)!;
    assert.equal(broken.phase, "cancelled");
  }
  assert.equal(parseAcrossPlan({ ...raw.acrossPlan, id: "" }), null);
});

test("requests saved before this load and save as they were", async () => {
  const run = await setup();
  await run.store.startAcross(api, "Add refunds.", "auto", [{ project: web, asked: "Show them.", mode: "auto" }]);
  for (const request of Object.values(run.store.get().requests)) {
    const back = parseSaved(saved(request), 200)!;
    assert.deepEqual([Object.hasOwn(back, "acrossPlan"), Object.hasOwn(back.across!, "planned")], [false, false]);
    assert.deepEqual(back.across, request.across);
    assert.match(acrossBlock(back), /The other projects:/);
  }
  const across = { parts: [{ request: uuid(1), projectId: "p1", projectName: "a" }, { request: uuid(2), projectId: "p2", projectName: "b" }] };
  assert.deepEqual(parseAcross({ ...across, planned: true }, uuid(1), "p1"), { ...across, planned: true });
  assert.deepEqual(parseAcross({ ...across, planned: "yes" }, uuid(1), "p1"), across);
});

test("activity for a request without a plan changes nothing", async () => {
  const request = { phase: "planning" } as Request;
  assert.equal(foldPlanActivity(request, { plan: uuid(1), kind: "end", succeeded: true }, 1), request);
});

test("a plan's cost is kept once a run: cancelled, tried again, and saved before costs had a list", async () => {
  const run = await setup();
  const id = (await ask(run))!;
  run.store.cancelRequest(id);
  run.store.notification("plan.acrossActivity", { plan: planOf(run, id).id, kind: "end", succeeded: false, reason: "stopped", costUSD: 0.05 });
  assert.deepEqual([run.store.get().requests[id]!.phase, run.store.get().requests[id]!.planCosts], ["cancelled", [{ at: 100, costUSD: 0.05 }]]);

  const again = (await ask(run))!;
  run.store.notification("plan.acrossActivity", { plan: planOf(run, again).id, kind: "end", succeeded: false, reason: "noAnswer", costUSD: 0.1 });
  await run.store.acrossPlans.retry(again);
  end(run, again, [part("p1"), part("p2")], { costUSD: 0.2 });
  end(run, again, [part("p1"), part("p2")], { costUSD: 0.2 });
  assert.deepEqual(run.store.get().requests[again]!.planCosts?.map(({ costUSD }) => costUSD), [0.1, 0.2]);

  const { planCosts: _, ...before } = JSON.parse(JSON.stringify(run.store.get().requests[again]!));
  before.acrossPlan.costUSD = 0.2;
  assert.deepEqual(parseSaved(before, 500)!.planCosts, [{ at: 100, costUSD: 0.2 }]);
});
