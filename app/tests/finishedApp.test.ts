import assert from "node:assert/strict";
import test from "node:test";

import { createFinishedApps } from "../src/finishedAppStore.ts";
import { fixBrief, parseChecks, parsePage, passSays, replyTo, report, savedFinish, stoppable, together, type FinishPage, type FinishStep } from "../src/model/finish.ts";
import { writers } from "../src/model/publication.ts";
import { needsYouItems, summariseRequest, type Lane, type Request } from "../src/model/request.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { requestTalk } from "../src/model/requestTalk.ts";
import { opening, wrapUp } from "../src/model/wrapUp.ts";

type Answer = { server: boolean; kept: string[] };
const GOOD: FinishPage = { opened: true, blank: false, errors: [] };

/** Three agents that each changed something, two of them side by side after the first. The engine is `run`: what each
 *  try to put their work together answers, the last one again and again. */
function three(options: { run?: (() => Answer | Promise<Answer>)[]; features?: Record<string, string>; page?: (FinishPage | null)[]; mode?: string; tries?: string[] } = {}) {
  const calls: string[] = [], told: string[] = [];
  const lane = (id: string, after: string[] = []): Lane => ({
    id, threadId: id, name: id, responsibility: "implement", writes: true, started: true, brief: `Build ${id}. Whole.`, dependsOn: after, dependsOnLaneIds: after, areas: [],
    thread: { id, createdAt: 1, updatedAt: 1, written: [], items: [{ kind: "you", id: `${id}:1`, text: "Go" }, { kind: "agent", id: `${id}:2`, text: `I built ${id}.\n\nMore.` }],
      task: { status: "needsReview", state: "needsReview", files: 1, added: 3, removed: 0 } },
  } as unknown as Lane);
  const request = {
    id: "r1", projectId: "p1", phase: "active", mode: options.mode ?? "auto", handoffs: [], updatedAt: 1, lanes: [lane("core"), lane("stats", ["core"]), lane("look", ["core"])],
    proposal: { status: "planned", title: "Tracker", summary: "A tracker.", readOnly: false, agents: [], ...(options.tries ? { tries: options.tries } : {}) },
  } as unknown as Request;
  const env = (port: number, state = "running", more = {}) => ({ state, port, configured: true, ...more });
  const page = (id: number, url: string) => ({ id, url, title: "", loading: false, canBack: false, canForward: false, width: null });
  const state = {
    requests: { r1: request } as Record<string, Request>, engine: { state: "ready", message: null, features: options.features ?? { finishedApp: "available", finishedChecks: "available", settles: "available" } },
    environments: { lanes: { look: env(41_020) } as Record<string, ReturnType<typeof env>>, prompts: [] },
    browser: { lanes: { look: { thread: "look", tabs: [page(7, "http://127.0.0.1:41020/"), page(8, "https://example.test/")], active: 8 } } },
  };
  let runs = 0, looks = 0, ids = 0;
  const steps: FinishStep[] = [];
  const now = () => state.requests.r1!;
  const apps = createFinishedApps(
    { newID: () => (ids++ ? `new-${ids}` : "app"), finishedApp: {
      run: async (app: string, _project: string, threads: string[], all: string[], check: boolean) => {
        calls.push(`run ${threads.join(",")} of ${all.length}${check ? " check" : ""}`);
        const answers = options.run ?? [() => ({ server: true, kept: [] })];
        return answers[Math.min(runs++, answers.length - 1)]!();
      },
    } } as never,
    () => state as never,
    {
      save: (next) => { state.requests = { ...state.requests, [next.id]: next }; },
      start: (id) => { calls.push(`start ${state.requests[id]!.lanes.at(-1)!.name}`); },
      tell: async (thread, words) => { calls.push(`tell ${thread}`); told.push(words); return true; },
      stopAgent: (thread) => { calls.push(`stop agent ${thread}`); },
      reviewed: () => false, now: () => 3,
      note: (step) => { steps.push(step); }, reopened: (request) => ({ ...request, publication: undefined }), adopt: () => undefined, stop: async (app) => { calls.push(`stop ${app}`); }, archive: async (app) => { calls.push(`archive ${app}`); },
      openPage: async (app, port, fresh, front) => { calls.push(`${front ? "open" : "refresh"} ${app} ${port}${fresh ? " fresh" : ""}`); }, closePage: async (thread, tab) => { calls.push(`close ${thread} ${tab}`); },
      look: async () => { const pages = options.page ?? [GOOD]; return pages[Math.min(looks++, pages.length - 1)]!; },
    },
    (error) => error as never,
  );
  const server = async (word: string, more = {}) => { const { app } = now().finish!; state.environments.lanes[app] = env(41_030, word, more); await apps.moved(app); await settle(); };
  const checks = async (...list: [string, string, string[]?][]) => {
    apps.checks({ app: now().finish!.app, done: true, checks: list.map(([role, result, lines]) => ({ name: `npm run ${role}`, role, state: result, seconds: 2, ...(lines ? { lines } : {}) })) });
    await settle();
  };
  /** An agent's turn: what it says and what it changed. */
  const turn = async (id: string, words: string, task: object = {}) => {
    const request = now();
    state.requests = { r1: { ...request, lanes: request.lanes.map((each) => each.threadId !== id ? each : { ...each, started: true, thread: { id, createdAt: 2, ...each.thread,
      ...{ items: [...(each.thread?.items ?? [{ kind: "you", id: `${id}:1`, text: each.brief }]), { kind: "agent", id: `${id}:${Math.random()}`, text: words }] },
      task: { status: "needsReview", state: "needsReview", files: 1, added: 9, removed: 1, ...task } } as never }) } };
    await apps.settled("r1");
    await settle();
  };
  const work = (id: string, status: string) => {
    const lane = now().lanes.find((each) => each.threadId === id)!;
    lane.thread = { ...lane.thread!, task: { ...lane.thread!.task!, status } };
  };
  const clear = () => { calls.length = 0; };
  return { steps, state, now, calls, told, apps, server, checks, turn, work, clear, finish: () => now().finish! };
}

const calledRuns = (calls: string[]) => calls.filter((call) => call.startsWith("run ")).length;
const settle = () => new Promise<void>((done) => setTimeout(done, 0));
const conflict = (files = ["src/styles.css"]) => () => { throw { reason: "baseConflict", message: "They conflict.", files }; };
const fine = () => ({ server: true, kept: [] });

test("when the last agent is done, everyone's work is put together, started and checked by itself, and only then is it ready", async () => {
  const { calls, apps, server, checks, work, finish, now, clear } = three();
  work("look", "running");
  await apps.settled("r1");
  assert.equal(calls.length, 0, "one still works");
  assert.equal(stoppable(now()), true);
  work("look", "needsReview");
  await apps.settled("r1");
  assert.deepEqual(calls, ["run core,stats,look of 3 check", "close look 7"], "the page at the agent's own server goes, the other one stays");
  assert.equal(summariseRequest(now()).state.tone, "running", "agents that are done aren't a finished request");
  assert.deepEqual(needsYouItems(now()), []);
  await server("starting");
  await server("running");
  assert.equal(finish().phase, "checking", "the checks still run");
  assert.equal(stoppable(now()), true, "no agent works, but Stop all still has something to stop");
  await checks(["typecheck", "passed"], ["test", "passed"], ["build", "notRun"]);
  assert.equal(finish().phase, "ready");
  assert.equal(stoppable(now()), false);
  assert.equal(needsYouItems(now()).length, 3);
  const said = report(now());
  assert.equal(said.lead, "It’s ready to try.");
  assert.equal(said.words, "All 3 tasks are in one app. The type check and the tests passed. The build wasn’t run.");
  assert.equal(calls.filter((call) => call.startsWith("open")).length, 0, "no page opens unasked");
  clear();
  // The same event again, and a remount: nothing runs twice.
  await apps.settled("r1");
  await apps.settled("r1");
  await checks(["test", "failed"]);
  assert.deepEqual(calls, []);
  assert.equal(finish().phase, "ready", "a late word on checks that ended changes nothing");
});

test("Try it opens what runs, starts nothing twice, and never opens older work", async () => {
  const { calls, apps, server, checks, clear, turn, now } = three();
  await apps.settled("r1");
  await server("starting");
  await Promise.all([apps.tryIt("r1"), apps.tryIt("r1"), apps.tryIt("r1")]);
  await server("running");
  assert.equal(calls.filter((call) => call.startsWith("run")).length, 1);
  assert.deepEqual(calls.filter((call) => call.startsWith("open")), ["open app 41030 fresh"], "it opens once, as soon as it answers");
  await checks(["test", "passed"]);
  clear();
  await apps.tryIt("r1");
  assert.deepEqual(calls, ["open app 41030"]);
  // One agent goes on: the app is made again with its new work.
  now().lanes[1]!.thread!.items.push({ kind: "you", id: "stats:3", text: "Bigger" } as never);
  clear();
  await turn("stats", "Bigger now.");
  assert.deepEqual(calls.filter((call) => !call.startsWith("close")), ["run core,stats,look of 3 check"]);
  await server("stopped");
  assert.equal(now().finish!.phase, "stopped", "stopped while it was checked");
});

test("a page that is open follows the newer app where it is; only Try it brings it to the front, also when the older app stops in between", async () => {
  let made!: () => void;
  const { apps, state, now, calls, clear, server, checks, turn } = three({ run: [fine, () => new Promise((done) => { made = () => done(fine()); })] });
  await apps.settled("r1");
  await server("running");
  await checks(["test", "passed"]);
  (state.browser.lanes as Record<string, unknown>).app = { ...state.browser.lanes.look, thread: "app", tabs: [{ ...state.browser.lanes.look.tabs[0]!, id: 1, url: "http://127.0.0.1:41030/" }], active: 1 };
  clear();
  const making = turn("look", "Done again.", { added: 12 });
  await settle();
  assert.equal(now().finish!.phase, "joining");
  await server("stopped");
  assert.equal(now().finish!.phase, "joining", "the older app's stop");
  made();
  await making;
  await server("running");
  assert.deepEqual(calls.filter((call) => /open|refresh/.test(call)), ["refresh app 41030 fresh"]);
});

test("agents that changed the same lines: one more agent gets everyone's work and settles it, then all of it is checked", async () => {
  const { calls, apps, server, checks, turn, finish, now } = three({ run: [conflict(), fine] });
  await apps.settled("r1");
  await settle();
  assert.equal(finish().phase, "settling");
  const pass = now().lanes.at(-1)!;
  assert.equal(pass.name, "Final pass");
  assert.deepEqual(pass.dependsOnLaneIds, ["core", "stats", "look"]);
  assert.match(pass.brief, /src\/styles\.css/);
  assert.match(pass.brief, /both sides work together/);
  assert.match(pass.brief, /don’t choose: leave that place marked/);
  assert.ok(calls.includes("start Final pass"));
  assert.equal(summariseRequest(now()).detail, "Settling what overlaps");
  await turn(pass.threadId, "Both are kept.");
  assert.equal(calls.filter((call) => call.startsWith("run")).at(-1), `run core,stats,look,${pass.threadId} of 4 check`);
  await server("running");
  await checks(["build", "passed"]);
  assert.equal(finish().phase, "ready");
  assert.deepEqual(finish().overlaps, ["src/styles.css"], "what was settled stays told");
  assert.equal(requestProgress(now(), undefined, true)!.summary, "Built 3 tasks · put together · app starts · 1 check passed");
});

test("changes that can't both hold go to the person, with what the agent asks", async () => {
  const { apps, turn, finish, now, calls } = three({ run: [conflict()] });
  await apps.settled("r1");
  await settle();
  const pass = now().lanes.at(-1)!;
  await turn(pass.threadId, "Should a deleted goal keep its money, or return it?");
  assert.equal(finish().phase, "needsYou");
  assert.match(finish().why!, /^Changes in src\/styles\.css don’t fit together\.$/);
  assert.equal(report(now()).passWords, true);
  assert.equal(wrapUp(now())!.at(-1)!.text, "Should a deleted goal keep its money, or return it?");
  assert.equal(calls.filter((call) => call.startsWith("start")).length, 1, "it isn't asked the same twice by itself");
  assert.equal(summariseRequest(now()).section, "needs-you");
  now().publication = { status: "publishing" } as never;
  await apps.again("r1");
  assert.equal(finish().phase, "needsYou", "nothing joins a pull request on its way");
  now().publication = { status: "blocked" } as never;
  await apps.again("r1");
  await settle();
  assert.equal(now().publication, undefined, "what Review checked is of the older work");
  assert.equal(now().lanes.filter((lane) => lane.replaced).length, 1, "Try again asks another one, and the older one's work no longer counts");
  assert.equal(finish().phase, "settling");
});

test("a check that fails is fixed by one agent at most twice, then the person is told what still fails", async () => {
  const { steps, apps, server, checks, turn, finish, now, calls, told } = three();
  await apps.settled("r1");
  await server("running");
  await checks(["typecheck", "passed"], ["test", "failed", ["1 failing", "expected 3, got 2"]]);
  assert.equal(finish().phase, "fixing");
  const pass = now().lanes.at(-1)!;
  assert.match(pass.brief, /^Fix what the checks found\./);
  assert.match(pass.brief, /expected 3, got 2/);
  await turn(pass.threadId, "Fixed one of them.");
  await server("running");
  await checks(["typecheck", "passed"], ["test", "failed", ["1 failing"]]);
  assert.deepEqual(calls.filter((call) => /^(start|tell)/.test(call)), ["start Final pass", `tell ${pass.threadId}`], "the agent that has the work goes on");
  assert.match(told[0]!, /1 failing/);
  await turn(pass.threadId, "Fixed the other.", { added: 12 });
  await server("running");
  await checks(["typecheck", "passed"], ["test", "failed", ["1 failing"]]);
  assert.equal(finish().phase, "needsYou");
  assert.equal(finish().why, "The tests failed, after 2 tries to fix it.");
  assert.equal(calls.filter((call) => call.startsWith("run")).length, 3, "bounded");
  await apps.again("r1");
  assert.equal(finish().rounds, 0, "Try again gives it two more");
  assert.deepEqual(steps.map(({ phase, rounds, failed }) => [phase, rounds, failed]).filter(([phase]) => phase !== "joining").slice(0, 6), [
    ["checking", 0, 0], ["fixing", 1, 1], ["checking", 1, 0], ["fixing", 2, 1], ["checking", 2, 0], ["needsYou", 2, 1],
  ], "Diagnostics keeps each step once, in counts");
  assert.ok(steps.every((step) => Object.entries(step).every(([key, value]) => key === "app" || key === "phase" || typeof value !== "string")));
});

test("a repair that changes nothing, fails or is stopped ends with the person, and the others' work can still be reviewed", async () => {
  for (const [task, why] of [[{ files: 0, added: 0, removed: 0 }, /The build failed, and the final pass changed nothing\./], [{ status: "failed" }, /The final pass failed before it was done\./],
    [{ status: "stopped", state: "cancelled" }, /The final pass stopped before it was done\./]] as const) {
    const { apps, server, checks, turn, finish, now } = three();
    await apps.settled("r1");
    await server("running");
    await checks(["build", "failed"]);
    await turn(now().lanes.at(-1)!.threadId, "I couldn’t.", task);
    assert.equal(finish().phase, "needsYou");
    assert.match(finish().why!, why);
    assert.ok(needsYouItems(now()).filter((item) => item.kind === "review").length >= 3);
  }
});

test("a server that doesn't start, a blank page and an error on it are found; packages that can't be installed aren't an agent's to fix", async () => {
  const broken = three();
  await broken.apps.settled("r1");
  await broken.checks(["test", "passed"]);
  await broken.server("failed", { lines: ["Error: Cannot find module './goals'"] });
  assert.equal(broken.finish().phase, "fixing");
  assert.match(broken.now().lanes.at(-1)!.brief, /The app doesn’t start\.\n```\nError: Cannot find module/);
  const blank = three({ page: [{ opened: true, blank: true, errors: [] }] });
  await blank.apps.settled("r1");
  await blank.checks();
  await blank.server("running");
  assert.match(blank.now().lanes.at(-1)!.brief, /page is blank/);
  const offline = three();
  await offline.apps.settled("r1");
  await offline.checks(["test", "notRun"]);
  await offline.server("failed", { step: "installing", lines: ["ENOTFOUND registry.npmjs.org"] });
  assert.equal(offline.finish().phase, "failed");
  assert.match(offline.finish().why!, /packages couldn’t be installed/);
  assert.equal(offline.now().lanes.length, 3, "no agent is sent for it");
  assert.equal(report(offline.now()).lead, "It couldn’t be checked.");
  const wrong = three();
  await wrong.apps.settled("r1");
  await wrong.checks(["test", "notRun"]);
  await wrong.server("failed", { step: "installing", lines: ["npm error code ETARGET", "npm error notarget No matching version found for vite@99.0.0."] });
  assert.equal(wrong.finish().phase, "fixing", "a version that doesn't exist is the work's");
  assert.match(wrong.now().lanes.at(-1)!.brief, /vite@99/);
});

test("packages that don't install count without a dev command too: wrong ones are fixed, the rest is said, and it's never ready", async () => {
  const PACKAGES = "The project's packages couldn't be installed.";
  const at = async (...lines: string[]) => {
    const team = three({ run: [() => ({ server: false, kept: [] })] });
    await team.apps.settled("r1");
    await team.server("failed", { lines });
    assert.equal(team.finish().phase, "checking", "its checks say that they didn't run right after");
    return team;
  };
  const wrong = await at(PACKAGES, "npm error code E404", "npm error 404 'left-padd@*' is not in this registry.");
  await wrong.checks(["test", "notRun"]);
  assert.equal(wrong.finish().phase, "fixing");
  assert.match(wrong.now().lanes.at(-1)!.brief, /The project’s packages don’t install\.\n```\n[^`]*npm error code E404\n/);
  await wrong.turn(wrong.now().lanes.at(-1)!.threadId, "It’s left-pad.", { added: 1 });
  await wrong.server("failed", { lines: [PACKAGES, "npm error code E404"] });
  await wrong.checks();
  await wrong.turn(wrong.now().lanes.at(-1)!.threadId, "I can’t.", { added: 1 });
  assert.deepEqual([wrong.finish().phase, report(wrong.now()).words], ["needsYou", "The project’s packages didn’t install, and the final pass changed nothing."]);

  const offline = await at(PACKAGES, "npm error code ENOTFOUND");
  await offline.checks(["test", "notRun"]);
  assert.deepEqual([offline.finish().phase, offline.now().lanes.length], ["failed", 3]);
  assert.deepEqual([report(offline.now()).lead, report(offline.now()).words], ["It couldn’t be checked.", "The project’s packages couldn’t be installed, so nothing could be checked."]);
  const row = requestProgress(offline.now(), undefined, true)!.checks[0]!;
  assert.deepEqual([row.label, row.state, row.lines?.at(-1)], ["Packages install", "failed", "npm error code ENOTFOUND"]);

  const setup = await at("Setup failed in the copy. Check the setup command and its dependencies.", "make: *** [setup] Error 1");
  await setup.checks();
  assert.equal(setup.finish().phase, "fixing");
  assert.match(setup.now().lanes.at(-1)!.brief, /The project’s setup fails\.\n```/);
});

test("what no change to the code can put right goes to the person in plain words, and Try again checks once more", async () => {
  for (const [kind, why] of [
    ["portTaken", "The app couldn’t start, because another program uses its port."],
    ["refused", "The app didn’t run, because its command was refused."], ["notStarted", "The app couldn’t start: its program is missing, or can’t run on this computer."],
  ]) {
    const team = three();
    await team.apps.settled("r1");
    await team.checks(["test", "passed"]);
    await team.server("failed", { kind, lines: ["It ended."] });
    assert.deepEqual([team.finish().phase, team.finish().why, team.now().lanes.length, team.finish().rounds], ["needsYou", why, 3, 0]);
    // Another go that finds something in the code still gets it repaired.
    await team.apps.again("r1");
    await settle();
    await team.checks(["test", "failed"]);
    await team.server("running");
    assert.deepEqual([team.finish().phase, team.now().lanes.length], ["fixing", 4]);
  }
  // A port written into the code, or tests that never end, look like this too: an agent looks first.
  for (const kind of ["exited", "noAnswer", "timedOut", undefined]) {
    const team = three();
    await team.apps.settled("r1");
    await team.checks(["test", "passed"]);
    await team.server("failed", { kind, lines: ["Error: Cannot find module './goals'"] });
    assert.equal(team.finish().phase, "fixing", "as before");
  }
});

test("a check that couldn't run is the person's, what the code did wrong beside it an agent's, and one nobody ran says why", async () => {
  const at = async (...list: [string, string, string?][]) => {
    const team = three();
    await team.apps.settled("r1");
    await team.server("running");
    team.apps.checks({ app: team.finish().app, done: true, checks: list.map(([role, state, kind]) => ({ name: `npm run ${role}`, role, state, ...(kind ? { kind } : {}) })) });
    await settle();
    return team;
  };
  const missing = await at(["test", "failed", "refused"], ["build", "failed", "notStarted"]);
  assert.deepEqual([missing.finish().phase, missing.finish().why, missing.now().lanes.length],
    ["needsYou", "The tests didn’t run, because their command was refused. The build couldn’t start: its program is missing, or can’t run on this computer.", 3]);
  const both = await at(["test", "failed", "notStarted"], ["build", "failed", "exited"]);
  assert.equal(both.finish().phase, "fixing");
  assert.match(both.now().lanes.at(-1)!.brief, /Build failed/);
  assert.doesNotMatch(both.now().lanes.at(-1)!.brief, /Tests failed/);
  const none = await at(["test", "notRun", "refused"], ["lint", "passed"]);
  assert.equal(none.finish().phase, "ready");
  assert.match(report(none.now()).words, /The lint passed\. The tests didn’t run, because their command was refused\./);
});

test("what a review says is pointed to at the end, whatever it says and however the end is", async () => {
  const { apps, state, now, server, checks } = three();
  const reader = (name: string, responsibility: string, text: string) => ({ ...now().lanes[0]!, id: name, threadId: name, name, responsibility, writes: false, dependsOnLaneIds: ["stats"],
    thread: { ...now().lanes[0]!.thread!, id: name, items: [{ kind: "you", id: "1", text: "Go" }, { kind: "agent", id: "2", text }], task: { ...now().lanes[0]!.thread!.task!, files: 0 } } }) as Lane;
  const plain = now();
  state.requests = { r1: { ...plain, lanes: [...plain.lanes, reader("Security", "review", "Blocking: anyone can read another person's invoices."), reader("Look around", "investigate", "It uses Vite.")] } };
  const notes = /Its review has notes: Security, under “What each agent did”\./;
  assert.match(report(now()).words, notes);
  await apps.settled("r1");
  await checks(["test", "passed"]);
  await server("running");
  assert.equal(now().finish!.phase, "ready");
  assert.match(report(now()).words, notes);
  assert.doesNotMatch(report(now()).words, /Look around/);
  assert.doesNotMatch(report(plain).words, /review/);
});

test("a page nobody could look at, and checks nobody ran, are never said to be fine", async () => {
  const { apps, server, checks, now } = three({ page: [null] });
  await apps.settled("r1");
  await server("running");
  await checks();
  assert.equal(report(now()).words, "All 3 tasks are in one app. I found no checks to run here, so nothing was tested. I didn’t look at its page.");
  const none = three({ run: [() => ({ server: false, kept: ["a.css"] })] });
  await none.apps.settled("r1");
  await none.checks(["test", "passed"]);
  assert.equal(none.finish().phase, "ready");
  assert.equal(report(none.now()).lead, "It’s ready.");
  assert.deepEqual(none.finish().kept, ["a.css"]);
});

test("an app without a page at its address isn't broken; what else is wrong there still is", async () => {
  const at = async (blank: boolean, ...errors: string[]) => {
    const team = three({ page: [{ opened: true, blank, errors }] });
    await team.apps.settled("r1");
    await team.server("running");
    await team.checks(["test", "passed"]);
    return team;
  };
  for (const team of [await at(false, "/ was answered with 404"), await at(true, "/ was answered with 404", "/favicon.ico was answered with 404", "/favicon.ico didn't load")]) {
    assert.equal(team.finish().phase, "ready");
    assert.deepEqual([report(team.now()).lead, report(team.now()).words], ["It’s ready.", "All 3 tasks are in one app. The tests passed. It runs, but has no page at /."]);
    const page = requestProgress(team.now(), undefined, true)!.checks.at(-1)!;
    assert.deepEqual([page.state, page.detail, page.lines], ["notRun", "No page at /", undefined]);
  }
  const other = await at(true, "/ was answered with 404", "/api/goals was answered with 500", "/favicon.ico didn't load");
  assert.equal(other.finish().phase, "fixing");
  assert.match(other.now().lanes.at(-1)!.brief, /The app’s page has errors\.\n```\n\/api\/goals was answered with 500\n```/);
  for (const line of ["/ was answered with 500", "/src/main.js was answered with 404", "/favicon.ico didn't load"]) assert.equal((await at(false, line)).finish().phase, "fixing", line);
});

test("a task that was stopped before it began isn't part of what was done, and nothing waits for it", async () => {
  const { now, state, apps, server, checks } = three();
  const cancel = (...ids: string[]) => { state.requests = { r1: { ...now(), lanes: now().lanes.map((lane) => ({ ...lane, brief: "", ...(ids.includes(lane.id) ? { cancelled: true, thread: null } : {}) })) } }; };
  cancel("look");
  const building = requestProgress(now(), undefined, true)!;
  assert.deepEqual([building.stages[1]!.label, building.stages[1]!.count, building.settled], ["Built", "2 of 3", false]);
  assert.equal(report(now()).lead, "2 of 3 tasks are done.");
  assert.equal(report(now()).words, "look was stopped before it began. It wasn’t checked together yet.");
  await apps.settled("r1");
  await server("running");
  assert.equal(requestProgress(now(), undefined, true)!.stages.at(-1)!.label, "Checking");
  await checks(["test", "passed"]);
  assert.equal(report(now()).words, "2 of 3 tasks are in one app. look was stopped before it began. The tests passed.");
  const progress = requestProgress(now(), undefined, true)!;
  assert.deepEqual([progress.settled, progress.summary], [true, "Built 2 of 3 tasks · put together · app starts · 1 check passed"]);
  assert.deepEqual(progress.stuck.map(({ name }) => name), ["look"], "it's still listed under the build");
  await apps.again("r1");
  await apps.stop("r1");
  assert.equal(report(now()).words, "2 of 3 tasks are done, but not checked together. look was stopped before it began.");

  cancel("stats", "look");
  assert.equal(report(now()).lead, "1 of 3 tasks is done.");
  assert.match(report(now()).words, /^stats and look were stopped before they began\. There was nothing to put together/);
  cancel("core", "stats", "look");
  const none = requestProgress(now(), undefined, true)!;
  assert.deepEqual([none.stages[1]!.label, none.stages[1]!.count, none.stages[1]!.mark, none.settled], ["Stopped", "0 of 3", "paused", false]);
});

test("without anything to put together, nothing is promised", () => {
  const { now, state } = three();
  const files = (...changed: string[]) => { state.requests = { r1: { ...now(), lanes: now().lanes.map((lane) => ({ ...lane, thread: { ...lane.thread!, task: { ...lane.thread!.task!, files: changed.includes(lane.id) ? 1 : 0 } } })) } }; };
  files("core");
  assert.equal(report(now()).words, "There was nothing to put together, and I ran no checks.");
  const one = requestProgress(now(), undefined, true)!;
  assert.deepEqual([one.settled, one.summary, one.stages.map(({ id }) => id)], [true, "Built 3 tasks", ["plan", "build"]]);
  files();
  assert.equal(report(now()).words, "No files were changed.");
  assert.equal(requestProgress(now(), undefined, true)!.settled, true);
  files("core", "stats");
  assert.equal(requestProgress(now(), undefined, true)!.settled, false);
  // Out, or put away: whatever wasn't made won't be.
  for (const over of [{ publication: { status: "published", pullRequest: { number: 1, url: "https://github.com/a/b/pull/1" } } }, { publication: { status: "publishing" } }, { archived: { at: 1, lanes: {} } }]) {
    const request = { ...now(), ...over } as unknown as Request;
    assert.deepEqual([requestProgress(request, undefined, true)!.settled, requestProgress(request, undefined, true)!.stages.length], [true, 2]);
    assert.equal(report(request).words, "It wasn’t checked together.");
  }
});

test("Stop works at every step, and what was under way says nothing afterwards", async () => {
  let answer!: (value: Answer) => void;
  const joining = three({ run: [() => new Promise<Answer>((done) => { answer = done; })] });
  const waiting = joining.apps.settled("r1");
  await joining.apps.stop("r1");
  assert.equal(joining.finish().phase, "stopped");
  assert.ok(joining.calls.includes("stop app"));
  answer({ server: true, kept: [] });
  await waiting;
  assert.equal(joining.finish().phase, "stopped", "the late answer changes nothing");
  assert.equal(report(joining.now()).words, "All 3 tasks are done, but not checked together.");
  const passing = three({ run: [conflict()] });
  await passing.apps.settled("r1");
  await settle();
  await passing.apps.stop("r1");
  assert.equal(passing.calls.at(-1), `stop agent ${passing.now().lanes.at(-1)!.threadId}`);
  // The person tells an agent more while the work is put together: that is dropped.
  const moved = three();
  await moved.apps.settled("r1");
  moved.work("core", "running");
  await moved.apps.settled("r1");
  assert.equal(moved.finish().phase, "stopped");
});

test("earlier work that changes after it was settled is settled again by a new agent", async () => {
  const { apps, turn, server, checks, now, finish, calls } = three({ run: [conflict(), fine, conflict(), fine] });
  await apps.settled("r1");
  await settle();
  const first = now().lanes.at(-1)!.threadId;
  await turn(first, "Settled.");
  await server("running");
  await checks();
  assert.equal(finish().phase, "ready");
  await turn("core", "Changed again.", { added: 40 });
  assert.equal(finish().phase, "settling");
  assert.equal(now().lanes.at(-1)!.name, "Final pass 2");
  assert.deepEqual(now().lanes.at(-1)!.dependsOnLaneIds, ["core", "stats", "look", "final"], "on top of the first one, whose own work isn't dropped");
  await turn(now().lanes.at(-1)!.threadId, "Settled again.");
  assert.match(calls.findLast((call) => call.startsWith("run "))!, new RegExp(`^run core,stats,look,${first},\\S+ of 5`), "and both are in the app");
});

test("Try again after it couldn't be put together never drops what a final pass had finished", async () => {
  const refused = () => { throw { reason: "upstreamUnfinished", message: "An earlier agent hasn't finished." }; };
  const { apps, turn, server, checks, now, finish, calls } = three({ run: [conflict(), fine, refused, fine] });
  await apps.settled("r1");
  await settle();
  const pass = now().lanes.at(-1)!.threadId;
  await turn(pass, "Settled, and pinned notes are yellow.");
  await server("running");
  await checks();
  await turn(pass, "Halfway.", { status: "stopped", state: "cancelled", files: 2 });
  await apps.tryIt("r1");
  assert.equal(finish().phase, "failed");
  await apps.again("r1");
  assert.equal(calls.findLast((call) => call.startsWith("run ")), `run core,stats,look,${pass} of 4 check`, "the same agent's work, and nobody new");
  assert.equal(now().lanes.length, 4);
  assert.equal(now().lanes.at(-1)!.replaced, undefined);
  // One whose work counts and that then leaves an overlap apart is followed by another one, on top of it.
  const again = three({ run: [conflict(), fine, conflict()] });
  await again.apps.settled("r1");
  await settle();
  const first = again.now().lanes.at(-1)!.threadId;
  await again.turn(first, "Settled.");
  await again.server("running");
  await again.checks();
  await again.turn(first, "I can't decide this one.", { added: 50 });
  assert.equal(again.finish().phase, "needsYou");
  await again.apps.again("r1");
  await settle();
  assert.equal(again.finish().phase, "settling");
  assert.deepEqual(again.now().lanes.at(-1)!.dependsOnLaneIds, ["core", "stats", "look", "final"]);
});

test("a reply to finished work goes to one agent with all of it, and what that does is checked like the rest", async () => {
  const { apps, server, checks, turn, now, finish, calls, clear, work } = three();
  work("look", "running");
  assert.equal(replyTo(now(), true), "all", "while they work, every agent");
  work("look", "needsReview");
  await apps.settled("r1");
  assert.equal(replyTo(now(), true), null);
  assert.equal(replyTo(now(), false), "all");
  await server("running");
  await checks(["test", "passed"]);
  clear();
  assert.equal(apps.goOn("r1", "Make the charts blue"), true);
  const pass = now().lanes.at(-1)!;
  assert.deepEqual(calls, ["start Final pass"]);
  assert.match(pass.brief, /Make the charts blue/);
  pass.started = true;
  pass.thread = { id: pass.threadId, createdAt: 5, items: [{ kind: "you", id: "f:1", text: pass.brief }], task: { status: "applying" } } as never;
  assert.deepEqual(requestTalk(now()).map((entry) => entry.kind === "you" ? [entry.text, entry.to] : []), [["Make the charts blue", null]], "it reads as the person's message");
  const progress = requestProgress(now(), undefined, true)!;
  assert.deepEqual([progress.settled, progress.stages.at(-2)!.label], [false, "Working on your reply"]);
  assert.equal(replyTo(now(), true), pass, "the next one goes to it too");
  await turn(pass.threadId, "They’re blue.");
  assert.deepEqual(calls.filter((call) => call.startsWith("run")), [`run core,stats,look,${pass.threadId} of 4 check`]);
  assert.equal(finish().phase, "checking");
  assert.deepEqual(requestTalk(now()).map((entry) => entry.kind), ["you", "answer"]);
  assert.equal(three({ features: {} }).apps.goOn("r1", " "), false);
});

test("what the plan says to try is tried once, after the checks passed", async () => {
  const { apps, server, checks, turn, now, finish, calls } = three({ tries: ["Adding a transaction updates the dashboard"] });
  await apps.settled("r1");
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(finish().phase, "trying");
  const pass = now().lanes.at(-1)!;
  assert.match(pass.brief, /- Adding a transaction updates the dashboard/);
  assert.match(pass.brief, /at a phone’s width and at the width the person has \(vixentio_web_page_size: phone, then person\)/);
  await turn(pass.threadId, "It didn’t; now it does.");
  assert.equal(calls.filter((call) => call.startsWith("run")).length, 2, "its change is checked like any other");
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(finish().phase, "ready");
  assert.equal(calls.filter((call) => /^(start|tell)/.test(call)).length, 1);
});

test("pages too wide for a phone are given to the agent that tries the app, measured again, and said; alone they start nobody", async () => {
  const wide = (...pages: [string, number, string][]): FinishPage => ({ ...GOOD, phone: { pages: 4, wide: pages.map(([page, by, widest]) => ({ page, by, widest })) } });
  const team = three({ tries: ["Add a guest"], page: [wide(["/budget", 193, "table.budget"], ["/guests", 1, ""]), wide(["/guests", 1, ""])] });
  await team.apps.settled("r1");
  await team.checks(["test", "passed"]);
  await team.server("running");
  const brief = team.now().lanes.at(-1)!.brief;
  assert.match(brief, /- \/budget, by 193 points: table\.budget reaches out furthest\n- \/guests, by 1 point\n/);
  await team.turn(team.now().finish!.by!, "Works: Add a guest");
  await team.checks(["test", "passed"]);
  await team.server("running");
  assert.equal(team.now().finish!.phase, "ready");
  assert.match(report(team.now()).words, /The tests passed\. At a phone’s width \/guests scrolls sideways by 1 point\./);
  assert.deepEqual(requestProgress(team.now(), undefined, true)!.checks.at(-1), { id: "phone", label: "Fits a phone", state: "tooWide", detail: "/guests" });

  // Nothing to try: it's ready, and says it. Every page fits: that needs no words.
  const alone = three({ page: [wide(["/budget", 193, ""])] }), fits = three({ page: [wide()] });
  for (const each of [alone, fits]) {
    await each.apps.settled("r1");
    await each.checks(["test", "passed"]);
    await each.server("running");
    assert.deepEqual([each.now().finish!.phase, each.now().lanes.length], ["ready", 3]);
  }
  assert.match(report(alone.now()).words, /\/budget scrolls sideways by 193 points/);
  assert.doesNotMatch(report(fits.now()).words, /phone/);
  assert.deepEqual(requestProgress(fits.now(), undefined, true)!.checks.at(-1), { id: "phone", label: "Fits a phone", state: "passed", detail: "4 pages" });

  // As Rust says it, and as it was saved; anything else in it is left out.
  const said = { opened: true, blank: false, errors: [], phone: { pages: 2, wide: [{ page: "/a", by: 9, widest: "p", more: 1 }, { page: "/b", by: "x" }, null] } };
  assert.deepEqual(parsePage(said), { opened: true, blank: false, errors: [], phone: { pages: 2, wide: [{ page: "/a", by: 9, widest: "p" }] } });
  assert.deepEqual(parsePage({ ...said, phone: null }), GOOD);
});

test("a reply while the checks run ends them: what they say of the older work acts on nothing", async () => {
  const { apps, server, checks, turn, now, finish, calls } = three();
  await apps.settled("r1");
  await server("running");
  assert.equal(finish().phase, "checking");
  assert.equal(apps.goOn("r1", "Make the charts blue"), true);
  assert.ok(calls.includes("stop app"));
  await checks(["test", "failed", ["1 failing"]]);
  assert.equal(finish().phase, "stopped");
  assert.equal(calls.some((call) => call.startsWith("tell")), false, "the reply's agent isn't sent the older work's failures");
  assert.equal(requestProgress(now(), undefined, true)!.stages.at(-2)!.label, "Working on your reply");
  const pass = now().lanes.at(-1)!.threadId;
  await turn(pass, "They’re blue.");
  assert.equal(finish().phase, "checking");
  assert.equal(calls.filter((call) => call.startsWith("run")).at(-1), `run core,stats,look,${pass} of 4 check`);
});

test("a final pass that began with a reply, before anything was checked, fixes what the checks find", async () => {
  const { apps, server, checks, turn, now, finish, calls } = three();
  assert.equal(apps.goOn("r1", "Make the charts blue"), true);
  const pass = now().lanes.at(-1)!.threadId;
  await turn(pass, "They’re blue.");
  await server("running");
  await checks(["test", "failed", ["1 failing"]]);
  assert.deepEqual([finish().phase, finish().by, calls.at(-1)], ["fixing", pass, `tell ${pass}`]);
  await turn(pass, "Fixed.", { added: 20 });
  assert.equal(finish().phase, "checking", "it isn't taken for one that was stopped");
});

const TRIES = ["Adding a transaction updates the dashboard", "Data is there after a reload", "Goals can be deleted"];
/** Up to the end of the pass that tries what the plan says, with its last words, and what it changed. */
async function trying(words: string, task: object = { files: 0, added: 0, removed: 0 }) {
  const team = three({ tries: TRIES });
  await team.apps.settled("r1");
  await team.server("running");
  await team.checks(["test", "passed"]);
  assert.equal(team.finish().phase, "trying");
  assert.match(team.now().lanes.at(-1)!.brief, /\nWorks: .*\nDoesn’t work: .*\nNot tried: /);
  // A late fee can't be seen on the day the bike goes out: that the app takes no later date is no failure.
  assert.match(team.now().lanes.at(-1)!.brief, /\nDoesn’t work: .*only when you saw it fail\nNot tried: .*when the app was right to stop you.*days going by$/);
  const pass = team.now().lanes.at(-1)!.threadId;
  await team.turn(pass, words, task);
  const checkAgain = async () => { await team.server("running"); await team.checks(["test", "passed"]); };
  return { ...team, pass, checkAgain };
}

test("what the final pass tried and doesn't work keeps the request from being ready, whether it changed something or not", async () => {
  const words = "I looked at all three.\n\nWorks: Adding a transaction updates the dashboard\nDoesn’t work: Data is there after a reload.\nNot tried: Goals can be deleted";
  const same = await trying(words);
  assert.equal(same.finish().phase, "needsYou");
  const said = report(same.now());
  assert.deepEqual([said.lead, said.words, said.passWords, passSays(same.now())], ["It needs you.", "This doesn’t work yet: Data is there after a reload. I tried one other thing, and it works. I didn’t try: Goals can be deleted.", undefined, words], "each thing is told once, and its own lines stay with what it did");
  const short = report((await trying("Doesn’t work: Data is there after a reload")).now());
  assert.deepEqual([short.words, short.passWords], ["This doesn’t work yet: Data is there after a reload.", true], "what it leaves out isn't passed over: its own words are there");
  assert.equal(summariseRequest(same.now()).section, "needs-you");
  assert.equal(requestProgress(same.now(), undefined, true)!.settled, false);

  const changed = await trying("- **Doesn't work:** Data is there after a reload\n- **Doesn't work**: Goals can be deleted\n- Works: Adding a transaction updates the dashboard", { files: 2 });
  assert.equal(changed.finish().phase, "checking", "what it changed is checked first");
  await changed.checkAgain();
  assert.equal(changed.finish().phase, "needsYou");
  assert.equal(report(changed.now()).words, "These don’t work yet:\n• Data is there after a reload\n• Goals can be deleted\nI tried one other thing, and it works.");

  // Try again tries again, with the pass that has the work.
  same.clear();
  await same.apps.again("r1");
  assert.equal(same.finish().phase, "checking");
  await same.checkAgain();
  assert.equal(same.finish().phase, "trying");
  assert.equal(same.calls.at(-1), `tell ${same.pass}`);
  const items = () => same.now().lanes.at(-1)!.thread!.items as unknown as object[];
  items().push({ kind: "you", id: "t:2", text: same.told.at(-1)!, from: "app" });
  await same.turn(same.pass, TRIES.map((each) => `Works: ${each}`).join("\n"));
  await same.checkAgain();
  assert.equal(same.finish().phase, "ready");
  assert.equal(report(same.now()).words, "All 3 tasks are in one app. The tests passed. I tried 3 things in it, and they work.");
});

test("a reply to what doesn't work is checked, and then the same is tried again", async () => {
  const team = await trying("Works: a\nDoesn’t work: b\nWorks: c");
  const items = () => team.now().lanes.at(-1)!.thread!.items as unknown as object[];
  items().push({ kind: "you", id: "t:2", text: "Keep it in the browser" });
  assert.equal(passSays(team.now()).startsWith("Works: a"), true);
  await team.turn(team.pass, "Kept.", { added: 30 });
  await team.checkAgain();
  assert.equal(team.finish().phase, "trying");
  items().push({ kind: "you", id: "t:3", text: team.told.at(-1)!, from: "app" }, { kind: "you", id: "t:4", text: "And in Safari" });
  await team.turn(team.pass, "Doesn’t work: b", { added: 31 });
  await team.checkAgain();
  assert.equal(team.finish().phase, "trying", "a word while it tries doesn't leave it at that");
});

test("a final pass that is stopped later keeps what it had finished: Try it and Review have its fixes", async () => {
  const team = await trying("I fixed the table.\nWorks: a\nDoesn’t work: b\nWorks: c", { files: 2, added: 9, removed: 1 });
  await team.checkAgain();
  assert.equal(team.finish().phase, "needsYou");
  assert.equal(team.now().lanes.at(-1)!.counted, true, "everyone's work was put together with its own in it");
  const all = () => writers(team.now()).map(({ name }) => name);
  assert.ok(all().includes("Final pass"));
  // The person asks for more and stops it halfway through.
  (team.now().lanes.at(-1)!.thread!.items as unknown as object[]).push({ kind: "you", id: "s:2", text: "Fix the guests page too" });
  team.state.environments.lanes[team.pass] = { state: "running", port: 41_040 } as never;
  team.clear();
  await team.turn(team.pass, "Looking at it.", { status: "stopped", state: "cancelled", files: 3, added: 13, removed: 1 });
  assert.ok(all().includes("Final pass"), "its fixes aren't taken back without a word");
  assert.equal(together(team.now()), true, "Review and Try it are still there");
  assert.equal(calledRuns(team.calls), 0, "nothing goes on by itself after a stop");
  assert.equal(report(team.now()).words, "The last change was stopped halfway, so it isn’t checked yet. Try it brings the app up to date and checks it.");
  assert.deepEqual(team.calls, [`stop ${team.pass}`], "its own server ends with it");
  await team.apps.settled("r1");
  assert.equal(calledRuns(team.calls), 0);
  await team.apps.tryIt("r1");
  assert.match(team.calls.find((call) => call.startsWith("run "))!, new RegExp(`,${team.pass} of `), "Try it has them");
  await team.apps.settled("r1");
  assert.equal(team.finish().phase, "checking", "another word about the agent doesn't end what Try it began");
  await team.server("running");
  await team.checks(["test", "passed"]);
  assert.equal(team.finish().phase, "ready", "and checks them");
  await team.apps.settled("r1");
  assert.equal(team.finish().phase, "ready");
  // One that is stopped the first time it works has nothing that was ever checked: the others' work stands without it.
  const first = await trying("Looking.", { status: "stopped", state: "cancelled", files: 1, added: 4, removed: 0 });
  assert.ok(!writers(first.now()).some(({ name }) => name === "Final pass"));
});

test("what was tried is said once it's ready: what works, what wasn't tried, and its own words when they can't be read", async () => {
  const some = await trying("Works: Adding a transaction updates the dashboard\nNot tried: Data is there after a reload\n* Not tried: Goals can be deleted.", { files: 1 });
  await some.checkAgain();
  assert.match(report(some.now()).words, /I tried one thing in it, and it works\.\nI didn’t try:\n• Data is there after a reload\n• Goals can be deleted$/);
  const single = await trying("Works: Adding a transaction updates the dashboard\nWorks: Data is there after a reload\nNot tried: Goals can be deleted.", { files: 1 });
  await single.checkAgain();
  assert.match(report(single.now()).words, /and they work\. I didn’t try: Goals can be deleted\.$/, "one thing stays in the sentence");
  const twice = await trying("Works: Adding a transaction updates the dashboard\nWorks: Data is there after a reload\nNot tried: Moving a goal, and the actual print dialog, were not clicked through.", { files: 1 });
  assert.match(report(twice.now()).words, /I didn’t try: Moving a goal, and the actual print dialog\.$/, "it doesn't say so twice");
  // It only says that it didn't look, so nothing is broken: a check it left out never reads as a failure.
  const left = await trying("Works: Adding a transaction updates the dashboard\nDoesn't work: The dashboard figures after a reload were not checked. I did not open the dashboard after reloading.\nWorks: Goals can be deleted", { files: 1 });
  await left.checkAgain();
  assert.equal(left.now().finish!.phase, "ready");
  assert.match(report(left.now()).words, /I tried 2 things in it, and they work\.\nI didn’t try:\n• The dashboard figures after a reload were not checked\. I did not open the dashboard after reloading$/);
  const real = await trying("Works: a\nDoesn’t work: The box is not checked after a reload\nWorks: c", { files: 1 });
  await real.checkAgain();
  assert.equal(real.now().finish!.phase, "needsYou", "a box that isn't checked is a failure it saw");
  // What it saw go wrong is a failure, whatever it left untried because of it.
  for (const line of ["adding a guest: Save shows an error, so the later steps weren't tested", "The email is not verified after clicking the link", "Exporting fails. I did not try importing.",
    "I did not test deleting because the button shows an error", "I didn’t try saving because the Save button is disabled", "I did not open the guests page, I couldn't reach it"]) {
    const saw = await trying(`Works: a\nDoesn't work: ${line}\nWorks: c`, { files: 1 });
    await saw.checkAgain();
    assert.equal(saw.now().finish!.phase, "needsYou", line);
  }
  const plain = await trying("Works: a\nDoesn't work: Exporting was not tested\nWorks: c", { files: 1 });
  await plain.checkAgain();
  assert.equal(plain.now().finish!.phase, "ready");
  assert.equal(report(some.now()).passWords, undefined);
  const free = await trying("Everything looks fine to me.");
  assert.equal(free.finish().phase, "ready");
  assert.match(report(free.now()).words, /I tried the tasks together\. Here’s how that went:$/);
  assert.deepEqual([report(free.now()).passWords, passSays(free.now())], [true, "Everything looks fine to me."]);
  const two = await trying("Works: Adding a transaction updates the dashboard\nWorks: Goals can be deleted");
  assert.equal(report(two.now()).passWords, true, "one it leaves out isn't passed over");
  // A later turn is about something else: the person's reply, or a fix.
  const items = free.now().lanes.at(-1)!.thread!.items as unknown as object[];
  items.push({ kind: "you", id: "t:2", text: "Make it blue" });
  await free.turn(free.pass, "It’s blue.", { added: 30 });
  await free.checkAgain();
  assert.equal(free.finish().phase, "ready", "a reply to work that was ready isn't tried again");
  assert.equal(report(free.now()).words, "All 3 tasks are in one app. The tests passed.");
  assert.deepEqual(requestTalk(free.now()).flatMap((entry) => (entry.kind === "you" ? [entry.to] : [])), [null], "the final pass is Vix Code's own: the person wrote to Vix Code");
  const stopped = await trying("Looking.", { status: "stopped", state: "cancelled" });
  assert.equal(stopped.finish().phase, "ready");
  assert.match(report(stopped.now()).words, /Trying the tasks together stopped before it was done\.$/);
  const long = await trying(Array.from({ length: 12 }, () => `Doesn’t work: ${"x".repeat(500)}`).join("\n"));
  assert.ok(long.finish().why!.length < 1_700);
  assert.ok(report(long.now()).words.includes(`\n• ${"X" + "x".repeat(499)}\n`), "what doesn't work is told in full");
});

test("Always Ask runs nothing by itself, and says so; Try it does", async () => {
  const { apps, calls, now, server } = three({ mode: "alwaysAsk" });
  await apps.settled("r1");
  assert.deepEqual(calls, []);
  assert.match(report(now()).words, /Nothing was checked together: this request asks before every command/);
  await apps.tryIt("r1");
  assert.equal(calls[0], "run core,stats,look of 3", "without the checks");
  await server("running");
  assert.equal(now().finish!.phase, "ready");
  assert.match(report(now()).words, /The project’s checks weren’t run/);
});

test("an engine that can't settle or check says what it always said, and one without the app does nothing", async () => {
  const older = three({ features: { finishedApp: "available" }, run: [conflict(["src/App.tsx"])] });
  await older.apps.settled("r1");
  await settle();
  assert.equal(older.finish().phase, "needsYou");
  assert.match(older.finish().why!, /changed the same lines in src\/App\.tsx\. Settle it in Review/);
  assert.equal(older.now().lanes.length, 3);
  const oldest = three({ features: { finishedApp: "engine" } });
  await oldest.apps.settled("r1");
  await oldest.apps.tryIt("r1");
  assert.deepEqual(oldest.calls, []);
  const one = three();
  one.now().lanes.splice(1);
  await one.apps.settled("r1");
  await one.apps.tryIt("r1");
  assert.deepEqual(one.calls, [], "one agent's own copy is the app");
});

test("what is saved comes back checked; what was under way when Vix Code closed says it stopped", async () => {
  const { apps, server, checks, finish, now, state } = three();
  await apps.settled("r1");
  assert.equal(savedFinish(JSON.parse(JSON.stringify(finish())))!.phase, "stopped");
  await server("running");
  await checks(["test", "passed"]);
  assert.deepEqual(savedFinish(JSON.parse(JSON.stringify(finish()))), JSON.parse(JSON.stringify(finish())));
  assert.equal(savedFinish({ phase: "ready" }), undefined);
  assert.equal(savedFinish("no"), undefined);
  state.requests = { r1: { ...now(), finish: { ...finish(), phase: "checking" } } };
  apps.rest();
  assert.equal(finish().phase, "stopped");
  await apps.forget("r1");
  assert.equal(now().finish, undefined);
});

test("checks are read as the engine's words only, and a long failure is cut for the agent", () => {
  assert.deepEqual(parseChecks([{ name: "npm test", role: "test", state: "passed", seconds: 3 }, { name: "", state: "passed" }, { name: "x", role: "deploy", state: "great" }, { name: "lint", role: "deploy", state: "failed", lines: ["a", 4], kind: "great" }, { name: "b", state: "failed", kind: "timedOut" }]),
    [{ name: "npm test", role: "test", state: "passed", seconds: 3 }, { name: "lint", role: null, state: "failed", lines: ["a"] }, { name: "b", role: null, state: "failed", kind: "timedOut" }]);
  const long = fixBrief([{ id: "check:0", label: "Tests", state: "failed", lines: Array.from({ length: 40 }, () => "x".repeat(400)) }]);
  assert.ok(long.length < 7_500);
});

test("the end says what each agent did, once all of them are done", () => {
  const { now, work } = three();
  assert.deepEqual(wrapUp(now())?.map(({ name, text }) => [name, text]), [["core", "I built core."], ["stats", "I built stats."], ["look", "I built look."]]);
  work("core", "running");
  assert.equal(wrapUp(now()), null);
  work("core", "needsReview");
  now().lanes.splice(1);
  assert.equal(wrapUp(now()), null, "one agent's own last message says it");
});

test("an agent's opening words: the first paragraph with the list it leads to, never a heading", () => {
  assert.equal(opening("# Done\n\nI built the tracker.\n\nMore detail."), "I built the tracker.");
  assert.equal(opening("I added:\n\n- streaks\n- charts\n\nTests pass."), "I added:\n\n- streaks\n- charts");
  assert.ok(opening("word ".repeat(300)).length <= 601);
  assert.equal(opening("  "), "");
});
