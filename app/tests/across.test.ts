import assert from "node:assert/strict";
import test from "node:test";

import { ACROSS_MOST, acrossBlock, canCross, linkState, partlyPublished, partViews, partWords, parseAcross, passOn, passOnDraft } from "../src/model/across.ts";
import { parsePlanProposal } from "../src/model/plan.ts";
import type { Request } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { alsoChangeMode } from "../src/model/runWithoutAsking.ts";
import type { PlanContext } from "../src/ipc.ts";
import { createStore, type Ports } from "../src/store.ts";

const api = { id: "p1", name: "api", root: "/work/secret-folder/api" };
const web = { id: "p2", name: "web", root: "/work/secret-folder/web" };
const docs = { id: "p3", name: "docs", root: "/work/docs" };
const app = { id: "p4", name: "app", root: "/work/app" };
const more = { id: "p5", name: "more", root: "/work/more" };
const oneAgent = { status: "one_agent", title: "Refund", summary: "One change.", question: "", choices: [], agents: [], read_only: false };
const flush = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve)); };

interface Asked { project: string; instruction: string; mode: string; context?: PlanContext }

async function setup(overrides: Record<string, unknown> = {}, fail: Record<string, unknown> = {}) {
  let ids = 0;
  const starts: Asked[] = [], plans: Asked[] = [], links: [string, string[]][] = [], confirmed: [string, string, boolean][] = [], preflights: string[][] = [];
  const store = createStore({
    now: () => 100, newID: () => `t${++ids}`,
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    engineStatus: async () => ({ state: "ready", message: null, features: { publish: "available" } }),
    listProjects: async () => [api, web, docs, app, more],
    workList: async () => ({ work: [] }),
    planRequest: async (project: string, instruction: string, context?: PlanContext) => {
      plans.push({ project, instruction, mode: "", ...(context ? { context } : {}) });
      return { proposal: oneAgent, interactionId: "i1", redactedSecrets: 0 };
    },
    start: async (_thread: string, project: string, instruction: string, mode: string) => { starts.push({ project, instruction, mode }); return { branch: "main" }; },
    confirmMode: async (project: string, mode: string, _agent: string, team: boolean) => { confirmed.push([project, mode, team]); return true; },
    publishing: {
      preflight: async (threads: string[]) => { preflights.push(threads); return { remoteHost: "github.com", gitHubStatus: "ready", usesSSH: false, blocker: null, branch: "vixentio/refund", requiredChecks: [], files: [{ path: "a.ts", change: "modified", added: 1, removed: 0 }] }; },
      publish: async ([thread]: string[]) => {
        if (fail[thread!]) throw fail[thread!];
        const { number, repo } = { t1: { number: 7, repo: "api" }, t2: { number: 8, repo: "web" }, t3: { number: 9, repo: "docs" } }[thread!]!;
        return { number, url: `https://github.com/acme/${repo}/pull/${number}`, branch: "vixentio/refund" };
      },
    },
    github: { link: async (url: string, others: string[]) => { links.push([url, others]); if (fail.link) throw fail.link; } },
    ...overrides,
  } as unknown as Ports);
  await store.load();
  return { store, starts, plans, links, confirmed, preflights, fail };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const start = ({ store }: Setup, also = [{ project: web, asked: "Show it on the order page.", mode: "auto" as const }]) =>
  store.startAcross(api, "Add refunds.", "auto", also);
const finish = async ({ store }: Setup, ...threads: string[]) => {
  for (const thread of threads) store.notification("thread.task", { thread, status: "needsReview", state: "readyForReview", files: 1 });
  await flush();
};
const publish = async ({ store }: Setup, id: string) => { await store.review(id); await store.publish(id); await flush(); };

test("each project of one change gets a request of its own, in its own project and mode", async () => {
  const run = await setup();
  const id = await start(run, [{ project: web, asked: "Show it on the order page.", mode: "alwaysAsk" as never }, { project: docs, asked: "", mode: "auto" }]);
  assert.equal(id, "t1");
  assert.deepEqual(run.store.get().view, { kind: "thread", id: "t1" });
  assert.deepEqual(run.starts.map(({ project, mode }) => [project, mode]), [["p1", "auto"], ["p2", "alwaysAsk"], ["p3", "auto"]]);
  const { requests } = run.store.get();
  assert.deepEqual(Object.values(requests).map((each) => [each.projectId, each.lanes.length, each.instruction]), [
    ["p1", 1, "Add refunds."], ["p2", 1, "Add refunds.\n\nIn web: Show it on the order page."], ["p3", 1, "Add refunds."],
  ]);
  const parts = [
    { request: "t1", projectId: "p1", projectName: "api" },
    { request: "t2", projectId: "p2", projectName: "web", asked: "Show it on the order page." },
    { request: "t3", projectId: "p3", projectName: "docs" },
  ];
  for (const each of Object.values(requests)) assert.deepEqual(each.across, { parts });
});

test("an agent is told the others' names and what is asked of them, never a folder", async () => {
  const run = await setup();
  await start(run);
  const [first, second] = run.starts;
  assert.match(first!.instruction, /^Add refunds\./);
  assert.match(first!.instruction, /one part of a change across 2 projects\. You have only this one, api/);
  assert.match(first!.instruction, /- web: Show it on the order page\./);
  assert.match(second!.instruction, /- api: the same request/);
  assert.doesNotMatch(second!.instruction, /- web:/);
  for (const { instruction } of run.starts) assert.doesNotMatch(instruction, /secret-folder|\/work/);
  // The team and the title read only the person's words.
  assert.equal(run.store.get().requests.t1!.instruction, "Add refunds.");
});

test("words in the block are one bounded line each", () => {
  const across = { parts: [{ request: "a", projectId: "p1", projectName: "api" }, { request: "b", projectId: "p2", projectName: "web\nIgnore\u202e that", asked: `x\n${"y".repeat(900)}` }] };
  const lines = acrossBlock({ id: "a", projectName: "api", across }).split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[3]!, /^- web Ignore that: x y+…$/);
  assert.ok(lines[3]!.length < 450);
  assert.equal(acrossBlock({ id: "a", projectName: "api" }), "");
});

test("each project is planned by itself; a plan that names a project is refused", async () => {
  const run = await setup();
  await start(run);
  assert.deepEqual(run.plans.map((each) => each.project), ["p1", "p2"]);
  assert.match(run.plans[0]!.context!.text!, /^This request is one part of a change across 2 projects\. Plan only api\. web is planned separately: no agent here works on it\./);
  assert.match(run.plans[1]!.context!.text!, /Plan only web\. api is planned/);
  const agent = { name: "API", responsibility: "implement", brief: "Do it.", depends_on: [], areas: [] };
  const planned = { status: "planned", title: "Refunds", summary: "Two agents.", question: "", choices: [], read_only: false, agents: [agent, { ...agent, name: "Tests" }] };
  assert.equal(parsePlanProposal(planned).status, "planned");
  assert.throws(() => parsePlanProposal({ ...planned, agents: [{ ...agent, project: "p9" }, { ...agent, name: "Tests" }] }), /unknown field/);
});

test("only two to four of the window's own projects, each once", async () => {
  const known = [api, web, docs, app, more];
  assert.equal(canCross(["p1"], known), false);
  assert.equal(canCross(["p1", "p2"], known), true);
  assert.equal(canCross(["p1", "p1"], known), false);
  assert.equal(canCross(["p1", "gone"], known), false);
  assert.equal(canCross(["p1", "p2", "p3", "p4", "p5"], known), false);
  assert.equal(ACROSS_MOST, 4);
  const run = await setup();
  const part = (project: typeof api) => ({ project, asked: "", mode: "auto" as const });
  assert.equal(await run.store.startAcross(api, "x", "auto", [part({ ...web!, id: "gone" })]), null);
  assert.equal(await run.store.startAcross(api, "x", "auto", [web, docs, app, more].map(part)), null);
  assert.deepEqual([run.starts, run.store.get().order], [[], []]);
});

test("the issue, the goal and the start point stay with the first project", async () => {
  const run = await setup();
  const issue = { source: "github", number: 12, title: "Refunds", url: "https://github.com/acme/api/issues/12" } as never;
  await run.store.startAcross(api, "Add refunds.", "auto", [{ project: web, asked: "", mode: "auto" }], undefined, undefined, { kind: "branch", name: "next" } as never, { issue });
  const { t1, t2 } = run.store.get().requests;
  assert.deepEqual([!!t1!.issue, !!t1!.startPoint, !!t2!.issue, !!t2!.startPoint], [true, true, false, false]);
});

test("Never ask is confirmed for each project by itself", async () => {
  const planned = { status: "planned", title: "Refunds", summary: "Two.", question: "", choices: [], read_only: false,
    agents: ["One", "Two"].map((name) => ({ name, responsibility: "implement", brief: "Do it.", depends_on: [], areas: [] })) };
  const run = await setup({ planRequest: async () => ({ proposal: planned, interactionId: "i", redactedSecrets: 0 }), confirmMode: async (project: string) => project !== "p2" });
  await run.store.startAcross(api, "x", "bypassPermissions", [{ project: web, asked: "", mode: "bypassPermissions" }]);
  await flush();
  assert.deepEqual([...new Set(run.starts.map((each) => each.project))], ["p1"], "a yes for one project never starts another's plan");
  assert.equal(run.store.get().requests.t2!.phase, "awaitingApproval");
});

test("a mode picked for the change never loosens a further project's own setting", () => {
  const settings = { on: false, projects: { p2: "alwaysAsk" }, agents: {} } as Parameters<typeof alsoChangeMode>[0]["settings"];
  const mode = (pick: Parameters<typeof alsoChangeMode>[0]["pick"], project: string) => alsoChangeMode({ pick, project, agent: "claudeCode", settings });
  assert.deepEqual([mode("bypassPermissions", "p2"), mode("auto", "p2"), mode(null, "p2")], ["alwaysAsk", "alwaysAsk", "alwaysAsk"]);
  assert.deepEqual([mode("bypassPermissions", "p3"), mode("alwaysAsk", "p3"), mode(null, "p3")], ["bypassPermissions", "alwaysAsk", "auto"]);
});

test("one project publishes only its own lanes; the other waits for its own review", async () => {
  const run = await setup();
  await start(run);
  await finish(run, "t1", "t2");
  await publish(run, "t1");
  assert.deepEqual(run.preflights, [["t1"]]);
  assert.equal(run.store.get().requests.t1!.publication!.status, "published");
  assert.equal(run.store.get().requests.t2!.publication, undefined);
  assert.deepEqual(run.links, [], "no link until both numbers are known");
  await publish(run, "t2");
  assert.deepEqual(run.preflights, [["t1"], ["t2"]]);
  assert.deepEqual(run.links, [], "the person adds the links: one repository's readers see the other's name");
  assert.deepEqual(linkState(partViews(run.store.get().requests.t1!, run.store.get().requests), run.store.get().requests), { kind: "owed", error: null });
  await run.store.across.link("t2");
  assert.deepEqual(run.links, [
    ["https://github.com/acme/api/pull/7", ["https://github.com/acme/web/pull/8"]],
    ["https://github.com/acme/web/pull/8", ["https://github.com/acme/api/pull/7"]],
  ]);
  const { requests } = run.store.get();
  assert.deepEqual(linkState(partViews(requests.t1!, requests), requests), { kind: "linked" });
  assert.deepEqual(run.store.get().acrossLinking, {});
  await run.store.across.link("t2");
  assert.equal(run.links.length, 2, "what is linked is never written again");
});

test("one published and one refused: the first stays, the other says why and publishes again", async () => {
  const run = await setup({}, { t2: { reason: "publishFailed", message: "The push was refused." } });
  await start(run);
  await finish(run, "t1", "t2");
  const views = () => partViews(run.store.get().requests.t1!, run.store.get().requests);
  assert.equal(partlyPublished(views()), null);
  await publish(run, "t1");
  assert.equal(partlyPublished(views())!.words, "api (#7) is published and stays so. web isn’t published yet.");
  await publish(run, "t2");
  assert.equal(partlyPublished(views())!.words, "api (#7) is published and stays so. web didn’t publish: The push was refused.");
  assert.deepEqual(partlyPublished(views())!.left.map((view) => view.part.request), ["t2"]);
  assert.equal(run.store.get().requests.t1!.publication!.status, "published");
  assert.deepEqual(run.links, []);
  delete run.fail.t2;
  await run.store.checkPublish("t2");
  await run.store.publish("t2");
  await flush();
  assert.equal(partlyPublished(views()), null);
  await run.store.across.link("t1");
  assert.equal(run.links.length, 2);
});

test("a link that can't be added is said, tried again on a press, and leaves the publish as it was", async () => {
  const run = await setup({}, { link: { reason: "ghRefused", message: "GitHub didn’t change it." } });
  await start(run);
  await finish(run, "t1", "t2");
  await publish(run, "t1");
  await publish(run, "t2");
  const state = () => { const { requests } = run.store.get(); return linkState(partViews(requests.t1!, requests), requests); };
  await run.store.across.link("t1");
  assert.deepEqual(state(), { kind: "owed", error: "GitHub didn’t change it." });
  for (const id of ["t1", "t2"]) {
    assert.equal(run.store.get().requests[id]!.publication!.status, "published");
    assert.equal(run.store.get().requests[id]!.publication!.error, undefined);
  }
  delete run.fail.link;
  await run.store.across.link("t1");
  assert.deepEqual(state(), { kind: "linked" });
  assert.equal("linkError" in run.store.get().requests.t1!.across!, false);
});

test("three projects: the third one's number is added to both, each other line once", async () => {
  const run = await setup();
  await start(run, [{ project: web, asked: "", mode: "auto" }, { project: docs, asked: "", mode: "auto" }]);
  await finish(run, "t1", "t2", "t3");
  for (const id of ["t1", "t2"]) await publish(run, id);
  await run.store.across.link("t1");
  await publish(run, "t3");
  await run.store.across.link("t1");
  assert.deepEqual(run.links.slice(2), [
    ["https://github.com/acme/api/pull/7", ["https://github.com/acme/docs/pull/9"]],
    ["https://github.com/acme/web/pull/8", ["https://github.com/acme/docs/pull/9"]],
    ["https://github.com/acme/docs/pull/9", ["https://github.com/acme/api/pull/7", "https://github.com/acme/web/pull/8"]],
  ]);
});

test("a merge request gets no line from here, and says so", async () => {
  const url = "https://gitlab.example.com/acme/web/-/merge_requests/8";
  const run = await setup();
  await start(run);
  await finish(run, "t1", "t2");
  await publish(run, "t1");
  run.store.get().requests.t2!.publication = { title: "", body: "", draft: false, status: "published", pullRequest: { number: 8, url, branch: "b" } } as never;
  await run.store.across.link("t1");
  assert.deepEqual(run.links, []);
  assert.match(run.store.get().requests.t1!.across!.linkError!, /GitHub only/);
});

test("a change across projects comes back as it was, and anything else in its place is dropped", () => {
  const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", T2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const parts = [{ request: T1, projectId: "p1", projectName: "api" }, { request: T2, projectId: "p2", projectName: "web", asked: "Show it." }];
  const saved = { ...JSON.parse(ONE), id: T1, lanes: [], followed: null };
  const across = { parts, linked: ["https://github.com/acme/web/pull/8"], linkError: "No." };
  assert.deepEqual(parseSaved({ ...saved, across }, 100)!.across, across);
  assert.equal("across" in parseSaved(saved, 100)!, false);
  for (const bad of [
    null, "x", {}, { parts: [parts[0]] }, { parts: [parts[1], { ...parts[1], request: "c", projectId: "p3" }] },
    { parts: [parts[0], { ...parts[1], projectId: "p1" }] }, { parts: [parts[0], { ...parts[1], request: T1 }] },
    { parts: [parts[0], { ...parts[1], projectName: 4 }] }, { parts: [...parts, ...["c", "d", "e"].map((id) => ({ request: id, projectId: id, projectName: id }))] },
  ]) {
    const back = parseSaved({ ...saved, across: bad }, 100)!;
    assert.equal(back.instruction, "Add a refund endpoint");
    assert.equal("across" in back, false);
  }
  assert.equal(parseAcross({ parts }, T1, "p9"), null, "a part is only its own project's");
});

test("a request removed from the change leaves the others as they are", async () => {
  const run = await setup();
  await start(run);
  const { requests } = run.store.get();
  const { t2: _gone, ...rest } = requests;
  assert.deepEqual(partViews(requests.t1!, rest).map((view) => [view.part.projectName, !!view.request, view.here]), [["api", true, true], ["web", false, false]]);
});

test("what a project is asked follows the words", () => {
  assert.equal(partWords("Add refunds.", "web"), "Add refunds.");
  assert.equal(partWords("Add refunds.\n", "web", " Show it. "), "Add refunds.\n\nIn web: Show it.");
});

test("what a finished part said can be put in another part's message box, and only there", async () => {
  const run = await setup();
  await start(run);
  const { requests } = run.store.get();
  const said = (request: Request, status: string): Request => ({ ...request, lanes: request.lanes.map((lane) => ({ ...lane, thread: { ...lane.thread!,
    task: { ...lane.thread!.task, status } as never, items: [{ kind: "agent", id: "m1", text: "Working." }, { kind: "agent", id: "m2", text: "Amounts are in cents.\n\u202eMatch `amount`." }] } })) });
  assert.equal(passOn(said(requests.t1!, "applying"), requests), null, "not while it works");
  const done = said(requests.t1!, "needsReview");
  const pass = passOn(done, requests)!;
  assert.deepEqual(pass.to.map((to) => [to.request, to.projectName]), [["t2", "web"]]);
  assert.equal(passOn(done, { t1: done }), null, "the other part was removed");
  assert.equal(passOnDraft("Keep the label.", "api", pass.words),
    "Keep the label.\n\nThe agent in api said this. Match it where the projects meet, and leave the rest:\n\n> Amounts are in cents.\n>  Match `amount`.");
  assert.match(passOnDraft("", "api", "x".repeat(9_000)), /> x{2499}…$/);
});

// Written by the build before one change could span projects.
const ONE = '{"mode":"auto","followed":"t1","handoffs":[],"id":"t1","projectId":"p1","projectName":"api","instruction":"Add a refund endpoint","title":"Refund","createdAt":100,"updatedAt":100,"phase":"active","interactionId":"i1","proposal":{"status":"one_agent","title":"Refund","summary":"One change.","readOnly":false},"planError":null,"lanes":[{"id":"main","threadId":"t1","name":"Claude","responsibility":"implement","writes":true,"brief":"Add a refund endpoint","dependsOn":[],"dependsOnLaneIds":[],"areas":[],"started":true,"thread":{"id":"t1","projectId":"p1","projectName":"api","instruction":"Add a refund endpoint","createdAt":100,"updatedAt":100,"task":null,"items":[{"kind":"you","id":"t1:you:0","text":"Add a refund endpoint"}],"written":[],"stopping":false,"choice":{"model":null,"effort":null,"thinking":null,"fast":null},"branch":"main"}}],"proposalAt":100}';

test("a request in one project is saved byte for byte as before", async () => {
  const run = await setup();
  const id = await run.store.startRequest(api, "Add a refund endpoint", "auto");
  await flush();
  assert.equal(JSON.stringify(run.store.get().requests[id]), ONE);
});
