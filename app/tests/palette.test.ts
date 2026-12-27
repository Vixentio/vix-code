import assert from "node:assert/strict";
import { test } from "node:test";

import { requestSignal } from "../src/attention.ts";
import { TOOLKITS } from "../src/model/connectedAccounts.ts";
import { ACCOUNT_TEMPLATES, TEMPLATES, WAITING_TEMPLATES } from "../src/model/localBots.ts";
import { summariseRequest, visiblePublication } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";
import { HOST, INBOX_GROUPS, inboxItems } from "../src/ui/selectors.ts";
import { rightPanel } from "../src/ui/rightPanel.ts";
import { fuzzyMatch, rankText } from "../src/ui/palette/fuzzy.ts";
import {
  COMMAND_IDS, commandSpecs, menuState, paletteItems, rankPalette, type CommandEnv, type PaletteItem,
} from "../src/ui/palette/items.ts";
import { runCommand, runTarget, type CommandContext } from "../src/ui/palette/run.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const planned = {
  status: "planned", title: "Refunds", summary: "Split the work across three agents.",
  agents: [
    { name: "Dialog", responsibility: "implement", brief: "Add a refund dialog.", depends_on: ["API"], areas: ["checkout"] },
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Review", responsibility: "review", brief: "Check the existing rules.", depends_on: [], areas: ["tax rules"] },
  ],
};

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[] } {
  const calls: string[] = [];
  let id = 0;
  return {
    calls,
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => { calls.push("signOut"); },
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: planned }),
    start: async (thread) => { calls.push(`start ${thread}`); return {}; },
    answer: async (question, answer) => { calls.push(`answer ${question} ${answer}`); return {}; },
    approvePlan: async (thread) => { calls.push(`approve ${thread}`); return {}; },
    steer: async () => ({}),
    stop: async (thread) => { calls.push(`stop ${thread}`); return {}; },
    newID: () => `t${++id}`,
    now: () => 1000,
    ...overrides,
  };
}

function context(store: ReturnType<typeof createStore>, ui: Partial<CommandContext["ui"]> = {}, sidebarHidden = false): CommandContext {
  return {
    state: store.get(), store, sidebarHidden,
    ui: { toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false, ...ui },
  };
}

async function runningPlan() {
  const fake = ports();
  const store = createStore(fake);
  await store.load();
  const id = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(id);
  // API (t3) and Review (t4) run; Dialog (t2) waits for API.
  store.notification("thread.task", { thread: "t3", status: "applying", title: "Partial refunds API" });
  store.notification("thread.task", { thread: "t4", status: "applying" });
  store.notification("thread.question", { thread: "t4", question: "q1", summary: "Run `pnpm test`", reason: "Always Ask" });
  return { fake, store, id };
}

const labels = (items: PaletteItem[]) => items.map((item) => item.label);

test("Show Getting started appears only while hidden and restores the list from the palette", async () => {
  const store = createStore(ports());
  await store.load();
  const find = () => paletteItems(context(store)).find(item => item.label === "Show Getting started");
  assert.equal(find(), undefined);
  store.setChecklistShown(false);
  const item = find();
  assert.ok(item);
  assert.equal(item.group, "commands");
  assert.equal(item.disabled, undefined);
  let revealed = false;
  assert.equal(runTarget(item.target, context(store, { revealChecklist: () => { revealed = true; } }, true)), true);
  assert.ok(revealed);
  assert.equal(find(), undefined);
  assert.equal(runTarget(item.target, context(store)), false);
  const thread = await store.startThread(project, "Update the label", "auto");
  store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  await store.review(thread);
  assert.ok(find());
  assert.equal(runTarget(item.target, context(store)), true);
  assert.equal(find(), undefined);
});

test("Review the change only lists a finished lane with a change", async () => {
  const store = createStore(ports());
  await store.load();
  const thread = await store.startThread(project, "Check the filters", "auto");
  for (const files of [0, 1]) {
    store.notification("thread.task", { thread, status: "needsReview", files });
    assert.equal(labels(paletteItems(context(store))).includes("Review the change"), files > 0);
    assert.equal(commandSpecs(context(store))["open-review"].disabled, files ? undefined : "Nothing to review yet");
  }
});

test("rewinding the last file hides an existing review and its blocker without losing the draft", async () => {
  const store = createStore(ports());
  await store.load();
  const thread = await store.startThread(project, "Check the filters", "auto");
  store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  await store.review(thread);
  store.editPublication(thread, { title: "Filter changes" });
  store.closeReview();
  store.notification("thread.task", { thread, status: "needsReview", files: 0 });
  const request = store.get().requests[thread]!;
  assert.equal(visiblePublication(request), undefined);
  assert.equal(summariseRequest(request).state.word, "Finished");
  assert.equal(commandSpecs(context(store))["open-review"].disabled, "Nothing to review yet");
  assert.equal(requestSignal({ ...request, publication: { ...request.publication!, status: "blocked" } }).event, null);
  store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  assert.equal(visiblePublication(store.get().requests[thread]!)?.title, "Filter changes");
});

test("fuzzy matching prefers substrings, word starts and early matches", () => {
  assert.equal(fuzzyMatch("xyz", "VAT tests"), null);
  assert.deepEqual(fuzzyMatch("", "anything"), { score: 0, indices: [] });
  assert.deepEqual(fuzzyMatch("tes", "VAT tests")?.indices, [4, 5, 6]);
  assert.deepEqual(fuzzyMatch("vt", "VAT tests")?.indices, [0, 2]);
  assert.ok(fuzzyMatch("test", "VAT tests")!.score > fuzzyMatch("test", "attestation")!.score);
  assert.ok(fuzzyMatch("ref", "Refund API")!.score > fuzzyMatch("ref", "Partial refunds")!.score);
  assert.ok(fuzzyMatch("rapi", "Refund API")!.score < fuzzyMatch("api", "Refund API")!.score);
  assert.equal(fuzzyMatch("refund api", "API for refunds")?.indices.length, 9);
  assert.equal(fuzzyMatch("refund xyz", "Refund API"), null);
});

test("ranking counts the label first; other words only as whole substrings", () => {
  assert.ok(rankText("pin", "Pin to top")! > rankText("pin", "Settings", "pin")!);
  assert.equal(rankText("vat", "Go back", "history previous place"), null);
  assert.notEqual(rankText("acme", "Refund API", "acme"), null);
  assert.equal(rankText("", "anything"), 0);
});

test("the palette lists needs you, requests, lanes, this lane, bots and the app's commands from state, in that order", async () => {
  const { store } = await runningPlan();
  const items = paletteItems(context(store));
  // With no query: what was opened most recently first (Jump to), then what waits on you, this lane and the app; every
  // request and lane, projects, Settings' pages and routines are found by name.
  assert.deepEqual(rankPalette(items, "").map((section) => [section.group, section.label]), [
    ["recent", "Recent requests"], ["projects", "Recent projects"], ["needs-you", "Needs you"], ["lane", "This agent"], ["commands", "App"],
  ]);
  const needs = items.filter((item) => item.group === "needs-you");
  assert.deepEqual(labels(needs), ["Run `pnpm test`"]);
  assert.deepEqual(needs[0]?.target, { kind: "lane", requestId: store.get().order[0], threadId: "t4" });
  assert.deepEqual(labels(items.filter((item) => item.group === "requests")), ["Refunds"]);
  assert.deepEqual(labels(items.filter((item) => item.group === "lanes")), ["Dialog", "API", "Review"]);
  // Only the open request's lanes are listed: its title is on screen, so the detail is the state word and the agent.
  assert.equal(items.find((item) => item.label === "Dialog")!.detail, "Waiting · Claude Code");
  // Seen from elsewhere, a lane names its request.
  const elsewhere = paletteItems({ ...context(store), state: { ...store.get(), view: { kind: "usage" } } });
  assert.equal(elsewhere.find((item) => item.label === "Dialog")!.detail, "Waiting · Claude Code · Refunds");
});

test("signed out, there is nothing to find, and only help runs", () => {
  const store = createStore(ports());
  const env: CommandEnv = { state: store.get(), sidebarHidden: false };
  assert.deepEqual(paletteItems(env), []);
  assert.deepEqual(menuState(env), { enabled: ["send-feedback", "export-diagnostics"] });
});

test("commands say why they can't run without a request", async () => {
  const store = createStore(ports());
  await store.load();
  const specs = commandSpecs(context(store));
  assert.equal(specs["new-request"].disabled, undefined);
  assert.equal(specs["stop-all"].disabled, "Open a request first");
  assert.equal(specs["answer-first"].disabled, "Open a request first");
  assert.equal(specs.publish.disabled, "Open a request first");
  assert.equal(specs["next-lane"].disabled, "This is the last one");
  assert.equal(specs["sign-out"].disabled, undefined);
});

test("the open question is answered with its own answers, A first and D the no", async () => {
  const { store, fake } = await runningPlan();
  const specs = commandSpecs(context(store));
  assert.equal(specs["answer-first"].label, "Answer: Allow once");
  assert.equal(specs["answer-second"].label, "Answer: Deny");
  assert.equal(specs["answer-first"].detail, "Review · Run `pnpm test`");
  assert.equal(runCommand("answer-second", context(store)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("answer")), ["answer q1 deny"]);
});

test("Stop lane stops the followed lane; Stop all stops every running lane", async () => {
  const { store, fake } = await runningPlan();
  assert.equal(store.get().requests[store.get().order[0]!]!.followed, "t3");
  assert.equal(commandSpecs(context(store))["stop-lane"].label, "Stop API");
  assert.equal(runCommand("stop-lane", context(store)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("stop")), ["stop t3"]);
  assert.equal(commandSpecs(context(store))["stop-lane"].disabled, "Stopping");
  assert.equal(runCommand("stop-lane", context(store)), false);
  assert.equal(runCommand("stop-all", context(store)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("stop")), ["stop t3", "stop t4"]);
});

test("j / k go from request to request, and from agent to agent while one is open on the right", async () => {
  const { store } = await runningPlan();
  const open = () => store.get().requests[store.get().order[0]!]!;
  assert.equal(commandSpecs(context(store))["next-lane"].disabled, "This is the last one", "the only request");
  rightPanel.open(open().followed!);
  try {
  const specs = commandSpecs(context(store));
  assert.equal(specs["next-lane"].disabled, undefined);
  assert.equal(runCommand("next-lane", context(store)), true);
  const request = store.get().requests[store.get().order[0]!]!;
  assert.equal(request.followed, "t4");
  } finally { rightPanel.close(open().lanes); }
});

test("plans: each is approved through its own Approve button, and one that isn't on screen is only opened", async () => {
  const fake = ports();
  const store = createStore(fake);
  await store.load();
  const id = await store.startRequest(project, "Refund part of an order", "alwaysAsk");
  let pressed = 0, seen = true;
  const threads: unknown[] = [];
  const env = () => context(store, { pressApprove: (thread) => { if (seen) { pressed += 1; threads.push(thread); } return seen; } });
  assert.equal(commandSpecs(env())["approve-plan"].detail, "3 agents");
  assert.equal(runCommand("approve-plan", env()), true);
  assert.equal(pressed, 1);
  await store.approveRequest(id);
  assert.equal(commandSpecs(env())["approve-plan"].disabled, "No plan waits for approval");
  store.notification("thread.task", {
    thread: "t3", status: "draft", attention: "planApproval", title: "API plan",
    plan: { goals: ["Partial refunds"], changes: [{ description: "Add an amount", files: ["api.ts"] }] },
  });
  const spec = commandSpecs(env())["approve-plan"];
  assert.equal(spec.disabled, undefined, JSON.stringify(store.get().threads.t3?.task));
  // Another agent's plan stands there: this one comes up with its conversation, and nothing is approved unseen.
  seen = false;
  try {
    assert.equal(runCommand("approve-plan", env()), true);
    assert.equal(store.get().requests[id]!.followed, "t3");
    assert.ok(rightPanel.isOpen([{ threadId: "t3" }]));
    seen = true;
    assert.equal(runCommand("approve-plan", env()), true);
    assert.deepEqual([pressed, threads], [2, [undefined, "t3"]]);
    assert.ok(!fake.calls.includes("approve t3"), "the button approves, with what was typed beside it");
  } finally { rightPanel.close(store.get().requests[id]!.lanes); }
});

test("publish waits for a ready review; review needs something to look at", async () => {
  const { store } = await runningPlan();
  const specs = commandSpecs(context(store));
  assert.equal(specs["open-review"].disabled, "Nothing to review yet");
  assert.equal(specs.publish.disabled, "Nothing to publish yet");
  assert.equal(runCommand("publish", context(store)), false);
});

test("a query keeps the group order and drops what doesn't match", async () => {
  const { store } = await runningPlan();
  const sections = rankPalette(paletteItems(context(store)), "review");
  assert.deepEqual(sections.map((section) => section.group), ["needs-you", "lanes", "lane", "commands"]);
  assert.equal(sections.find((section) => section.group === "lanes")?.items[0]?.label, "Review");
  const commands = sections.find((section) => section.group === "lane")!.items;
  // "Open review" can't run now, so it comes after what can.
  assert.ok(commands.some((item) => item.label === "Open review" && item.disabled));
  assert.deepEqual(rankPalette(paletteItems(context(store)), "zzzz"), []);
  // The first row is the one Enter runs: a command named by the words comes before rows that only mention them.
  assert.equal(rankPalette(paletteItems(context(store)), "new request")[0]?.items[0]?.label, "New request");
  assert.equal(rankPalette(paletteItems(context(store)), "settings")[0]?.items[0]?.label, "Settings");
});

test("choosing a lane follows it; settings open on their section", async () => {
  const { store, id } = await runningPlan();
  runTarget({ kind: "lane", requestId: id, threadId: "t4" }, context(store));
  assert.equal(store.get().requests[id]!.followed, "t4");
  runCommand("hosting-settings", context(store));
  assert.deepEqual(store.get().view, { kind: "settings", section: "hosting" });
  runCommand("shortcuts", context(store));
  assert.deepEqual(store.get().view, { kind: "settings", section: "general" });
  let toggled = 0;
  assert.equal(commandSpecs(context(store, {}, true))["toggle-sidebar"].label, "Show sidebar");
  runCommand("toggle-sidebar", context(store, { toggleSidebar: () => { toggled += 1; } }));
  assert.equal(toggled, 1);
});

test("removing a project reads the list again; a failure is said in the question, and the project stays", async () => {
  let list = [project, { id: "p2", name: "api", root: "/work/api" }];
  const store = createStore(ports({
    listProjects: async () => list,
    removeProject: async (id) => {
      if (id === "p1") throw { reason: "invalid", message: "No such project." };
      list = list.filter((item) => item.id !== id);
    },
  }));
  await store.load();
  store.askRemoveProject("p2");
  assert.equal(await store.confirmRemoveProject(), true);
  assert.deepEqual(store.get().projects.map((item) => item.id), ["p1"]);
  store.askRemoveProject("p1");
  assert.equal(await store.confirmRemoveProject(), false);
  assert.deepEqual(store.get().removingProject, { id: "p1", busy: false, error: "No such project." });
  assert.deepEqual(store.get().projects.map((item) => item.id), ["p1"]);
});

test("the palette's needs-you entries and the count of this computer's requests are the inbox's", async () => {
  const { store, id } = await runningPlan();
  const base = store.get();
  const state = {
    ...base,
    // A project file waiting for trust and two asks of this computer: the inbox lists all three.
    environments: { ...base.environments, prompts: [{ request: id, thread: "t3" }] },
    host: { ...base.host, live: { ...base.host.live, incoming: [
      { id: "h1", title: "Rate limit the CSV export", project: "acme-api", asker: "Mira Patel", mode: "Auto" },
    ], tasks: [{ id: "x1", title: "Webhook backoff", project: "acme-web", publishHoldup: "signed_out", status: null }] } },
  } as unknown as typeof base;
  const inbox = inboxItems(state);
  const needs = paletteItems({ state, sidebarHidden: false }).filter((item) => item.group === "needs-you");
  const host = needs.find((item) => item.id === "needs:host");
  const hostCount = inbox.filter((item) => item.group === "host").length;
  assert.equal(hostCount, 2);
  assert.equal(host?.detail, String(hostCount));
  assert.equal(host?.label, "Requests for this Mac");
  assert.equal(host?.label, INBOX_GROUPS.find((group) => group.id === "host")?.label, "the palette and the inbox name the host alike");
  assert.deepEqual(needs.filter((item) => item !== host).map((item) => item.id),
    inbox.filter((item) => item.group !== "host").map((item) => "needs:" + item.id));
  assert.deepEqual(labels(needs), ["Run `pnpm test`", "Trust this project file?", "Requests for this Mac"]);
  assert.deepEqual(needs[1]?.target, { kind: "lane", requestId: id, threadId: "t3" });
});

test("the keys' commands: . stops and ⇧. resumes the followed lane, G-letters go to their pages, ? opens the sheet", async () => {
  const fake = ports({ resume: async (thread, text) => { fake.calls.push(`resume ${thread} ${text ?? "-"}`); return {}; } });
  const store = createStore(fake);
  await store.load();
  const thread = await store.startThread(project, "Check the filters", "auto");
  store.notification("thread.task", { thread, status: "applying" });
  const specs = commandSpecs(context(store));
  assert.equal(specs["stop-lane"].shortcut, "stopLane");
  assert.equal(specs["resume-lane"].shortcut, "resumeLane");
  assert.equal(specs["resume-lane"].disabled, "This agent isn't stopped");
  assert.equal(runCommand("stop-lane", context(store)), true);
  assert.ok(fake.calls.includes(`stop ${thread}`));
  store.notification("thread.task", { thread, status: "needsReview", state: "cancelled" });
  assert.equal(commandSpecs(context(store))["resume-lane"].disabled, undefined);
  assert.equal(runCommand("resume-lane", context(store)), true);
  assert.ok(fake.calls.includes(`resume ${thread} -`));

  runCommand("go-needs-you", context(store));
  assert.deepEqual(store.get().view, { kind: "asks" });
  runCommand("go-team-work", context(store));
  assert.deepEqual(store.get().view, { kind: "work" });
  runCommand("go-bots", context(store));
  assert.deepEqual(store.get().view, { kind: "bots" });
  let sheets = 0;
  runCommand("shortcuts", context(store, { openShortcuts: () => { sheets += 1; } }));
  assert.equal(sheets, 1);
  store.useLocally();
  assert.equal(commandSpecs(context(store))["go-team-work"].disabled, "Sign in to see team work");
  assert.equal(commandSpecs(context(store))["go-bots"].disabled, "Sign in to see bots");
  // Every command, new ones included, has a label.
  for (const [id, spec] of Object.entries(commandSpecs(context(store)))) assert.ok(spec.label.trim(), id);
});

test("an item marked done leaves Needs you and its count for the session", async () => {
  const { store } = await runningPlan();
  const before = inboxItems(store.get());
  assert.ok(before.length > 0);
  store.markDone(before[0]!.id);
  assert.equal(inboxItems(store.get()).length, before.length - 1);
  assert.ok(!inboxItems(store.get()).some((item) => item.id === before[0]!.id));
});

test("goals: New goal and each goal open from the palette; a file this version can't read offers neither", async () => {
  const goal = { id: "11111111-1111-4111-8111-111111111111", name: "Move billing", outcome: "", due: null, project: null, at: 1, tasks: [], notes: [], skipped: [] };
  const goals = (locked: boolean) => ({ goals: { load: async () => ({ goals: locked ? [] : [goal], locked }), save: async () => {} } as never });
  const store = createStore(ports(goals(false)));
  await store.load();
  const items = paletteItems(context(store));
  assert.equal(runTarget(items.find((item) => item.label === "Move billing" && item.group === "goto")!.target, context(store)), true);
  assert.deepEqual(store.get().view, { kind: "goal", id: goal.id });
  assert.equal(runTarget(items.find((item) => item.id === "goal:new")!.target, context(store)), true);
  assert.equal(store.get().goals.sheet?.kind, "new");
  const locked = createStore(ports(goals(true)));
  await locked.load();
  assert.deepEqual(paletteItems(context(locked)).filter((item) => item.id.startsWith("goal")), []);
});

test("bots on this computer: New bot, Open and Run now in the palette, said plainly on an older engine", async () => {
  const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
  const runs: string[] = [];
  const older = createStore(ports());
  await older.load();
  const refused = paletteItems(context(older)).find((item) => item.id === "bot:new");
  assert.equal(refused?.disabled, "Update the engine first");

  const store = createStore(ports({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available" } }),
    bots: {
      list: async () => ({ bots: [
        { id: BOT, name: "CI watch", state: "idle", unread: 1, runsToday: 0, dailyCap: 2, lastLine: "One check failed on #42" },
        { id: "7a2d3f0b-3c58-4d9f-8d2e-1b4c5d6e7f80", name: "Nightly", state: "idle", unread: 0, runsToday: 0, dailyCap: 2, lastLine: "Three flaky tests in the tax suite timed out again" },
      ] }),
      run: async (bot: string) => { runs.push(bot); return { run: "r" }; },
    } as never,
  }));
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const items = paletteItems(context(store)).filter((item) => item.id.startsWith("bot"));
  assert.deepEqual(items.map((item) => [item.label, item.detail ?? null, item.disabled ?? null]), [
    ["CI watch", "One check failed on #42", null], ["Run CI watch now", null, null],
    // A long line is cut where a word ends, never inside one.
    ["Nightly", "Three flaky tests in the tax suite…", null], ["Run Nightly now", null, null],
    // Making one is the app's command, after the bots themselves.
    ["New bot", null, null],
  ]);
  assert.equal(items.find((item) => item.label === "New bot")!.group, "commands");
  assert.equal(runTarget(items.find((item) => item.label === "New bot")!.target, context(store)), true);
  assert.notEqual(store.get().localBots.sheet, null);
  runTarget(items.find((item) => item.label === "Run CI watch now")!.target, context(store));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(runs, [BOT]);
  assert.deepEqual(store.get().view, { kind: "bot", id: BOT });
});

// A store stand-in that records what a palette row ran: the store method the page's own button calls.
function recorder() {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return Promise.resolve(); };
  const store = {
    show: record("show"), openFork: record("openFork"),
    environment: { start: record("environment.start"), stop: record("environment.stop"), open: record("environment.open") },
    preview: { open: record("preview.open"), reload: record("preview.reload"), pick: record("preview.pick"), close: record("preview.close") },
    localBots: { run: record("localBots.run"), stop: record("localBots.stop"), openSheet: record("localBots.openSheet") },
    bots: { runNow: record("bots.runNow"), pause: record("bots.pause"), resume: record("bots.resume"), openNew: record("bots.openNew") },
  };
  return { calls, store: store as unknown as CommandContext["store"] };
}

const ids = (items: PaletteItem[]) => items.map((item) => item.id);

test("go to by name: projects and Settings' pages are found only when typed, ranked by name", async () => {
  const { store } = await runningPlan();
  const items = paletteItems(context(store));
  assert.ok(!rankPalette(items, "").some((section) => section.group === "goto"));
  const goTo = (query: string) => rankPalette(items, query).find((section) => section.group === "goto")?.items ?? [];
  assert.deepEqual(goTo("acm").map((item) => [item.label, item.detail]), [["acme", "Project"]]);
  assert.deepEqual(goTo("agen").map((item) => item.target), [{ kind: "settings", section: "agents" }]);
  assert.deepEqual(goTo("licen").map((item) => item.label), ["Licences"], "named as Settings' column names it");
  // Requests are found by their title, as the tree words it.
  assert.deepEqual(rankPalette(items, "ref").find((section) => section.group === "requests")?.items.map((item) => item.label), ["Refunds"]);
  const { calls, store: fake } = recorder();
  runTarget(goTo("acm")[0]!.target, { ...context(store), store: fake });
  assert.deepEqual(calls, [["show", { kind: "settings", section: "projects" }]]);
});

test("lane commands are offered only when they apply, and run what the lane's own buttons run", async () => {
  const { store } = await runningPlan();
  const request = store.get().requests[store.get().order[0]!]!;
  store.follow(request.id, "t3");
  const base = context(store);
  const listed = ids(paletteItems(base));
  // No checkpoint, no preview window support: Fork and the preview commands aren't listed at all.
  for (const id of ["fork-last-turn", "open-preview", "reload-preview", "pick-element", "close-preview"]) {
    assert.ok(!listed.includes("command:" + id), id);
  }
  assert.ok(listed.includes("command:show-diff") && listed.includes("command:terminal"));

  const state = {
    ...store.get(),
    engine: { state: "ready", message: null, features: { fork: "available" } },
    checkpoints: { t3: { turns: { turns: [{ number: 1 }, { number: 3 }, { number: 2 }] } } },
    environments: { lanes: { t3: { state: "running", port: 5173, configured: true } }, prompts: [] },
    previewWindows: { support: { window: true, pick: true }, lanes: { t3: { open: true } } },
  } as unknown as CommandContext["state"];
  const { calls, store: fake } = recorder();
  const ctx: CommandContext = { ...base, state, store: fake };
  const items = paletteItems(ctx);
  const lane = items.filter((item) => item.group === "lane").map((item) => item.label);
  assert.ok(lane.includes("Fork from turn 3…"));
  assert.ok(lane.includes("Reload preview") && lane.includes("Pick an element") && lane.includes("Close preview window"));
  assert.ok(!lane.includes("Open preview window"), "already open");
  assert.ok(lane.includes("Stop server") && !lane.includes("Open preview"), "no preview address yet");
  for (const id of ["fork-last-turn", "reload-preview", "pick-element", "close-preview"] as const) assert.equal(runCommand(id, ctx), true);
  assert.deepEqual(calls, [
    ["openFork", request.id, "t3", 3], ["preview.reload", "t3"], ["preview.pick", "t3"], ["preview.close", "t3"],
  ]);

  // Closed: only Open is offered; a team request's lanes aren't forked here.
  const closed = { ...state, previewWindows: { support: { window: true, pick: true }, lanes: {} },
    requests: { ...state.requests, [request.id]: { ...request, followed: "t3", localTeam: { share: "s" } } } } as unknown as CommandContext["state"];
  const labels2 = paletteItems({ ...ctx, state: closed }).map((item) => item.label);
  assert.ok(labels2.includes("Open preview window") && !labels2.includes("Reload preview"));
  // The dev server: Start where it's stopped, and the row runs the header's own Start.
  const stopped = { ...state, environments: { lanes: { t3: { state: "stopped", port: 5173, configured: true } }, prompts: [] } } as unknown as CommandContext["state"];
  assert.ok(paletteItems({ ...ctx, state: stopped }).some((item) => item.label === "Start server"));
  runCommand("dev-server", { ...ctx, state: stopped });
  assert.deepEqual(calls.at(-1), ["environment.start", "t3"]);
  const none = { ...state, environments: { lanes: {}, prompts: [] } } as unknown as CommandContext["state"];
  assert.ok(!paletteItems({ ...ctx, state: none }).some((item) => /server$/.test(item.label)));
  assert.ok(!labels2.some((label) => label.startsWith("Fork from")));
  assert.equal(runCommand("fork-last-turn", { ...ctx, state: closed }), false);
});

test("Settings › Connectors opens from the palette even without a connected account", async () => {
  const store = createStore(ports());
  await store.load();
  const ctx = context(store);
  const entry = rankPalette(paletteItems(ctx), "connectors")[0]!.items[0]!;
  assert.equal(entry.label, "Connectors");
  assert.equal(entry.detail, "Settings");
  assert.equal(runTarget(entry.target, ctx), true);
  assert.deepEqual(store.get().view, { kind: "settings", section: "connectors" });
});

test("the palette opens account templates with an active match, once each, and hides them after disconnect", async () => {
  let accounts = [
    { id: "work", toolkit: "outlook", state: "active" },
    { id: "second", toolkit: "gmail", state: "active" },
    { id: "team", toolkit: "slack", state: "needsAttention" },
  ];
  const store = createStore(ports({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available", connectors: "available" } }),
    connectedAccounts: {
      list: async () => ({ accounts }), connect: async () => {},
      disconnect: async (id) => { accounts = accounts.filter((a) => a.id !== id); },
    },
  }));
  await store.load();
  const templates = (state = store.get()) => paletteItems({ ...context(store), state })
    .filter((item) => ACCOUNT_TEMPLATES.some((t) => item.id === "template:" + t.id));
  assert.deepEqual(templates(), []);
  await store.localBots.accounts();
  assert.deepEqual(templates().map((item) => item.id), ["template:mail", "template:reply", "template:meetings"]);
  assert.deepEqual(templates({ ...store.get(), localOnly: true }), []);
  assert.deepEqual(templates({ ...store.get(), engine: { state: "ready", message: null, features: { bots: "available" } } }), []);
  assert.equal(rankPalette(templates(), "Today's meetings and what to prepare")[0]?.items[0]?.id, "template:meetings");
  const reply = rankPalette(templates(), "Mail that needs a reply")[0]!.items[0]!;
  assert.equal(runTarget(reply.target, context(store)), true);
  assert.equal(store.get().localBots.sheet?.template, "reply");
  assert.deepEqual(store.get().localBots.sheet?.form?.sources, [{ kind: "account", toolkit: "outlook", account: "work" }]);
  await store.localBots.disconnectAccount("work");
  assert.deepEqual(templates().map((item) => item.id), ["template:mail", "template:reply"]);
  accounts = TOOLKITS.map((app) => app.id).map((toolkit) => ({ id: toolkit, toolkit, state: "active" }));
  await store.localBots.accounts();
  for (const template of ACCOUNT_TEMPLATES) {
    assert.equal(rankPalette(paletteItems(context(store)), template.title)[0]?.items[0]?.id, "template:" + template.id);
  }
  assert.deepEqual(templates().map((item) => item.target), ACCOUNT_TEMPLATES.map((t) => ({ kind: "newBotFrom", template: t.id })));
});

test("bots: Stop only while one runs, Run now otherwise, its Connectors and Settings, and a new bot from each template", async () => {
  const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
  const store = createStore(ports({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available" } }),
    bots: {
      list: async () => ({ bots: [{ id: BOT, name: "CI watch", state: "running", unread: 0, runsToday: 1, dailyCap: 2, lastLine: "Checking" }] }),
    } as never,
  }));
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { calls, store: fake } = recorder();
  const ctx = { ...context(store), store: fake };
  const items = paletteItems(ctx).filter((item) => item.group === "bots");
  const labels3 = items.map((item) => item.label);
  assert.ok(labels3.includes("Stop CI watch") && !labels3.includes("Run CI watch now"));
  assert.ok(labels3.includes("CI watch: Connectors") && labels3.includes("CI watch: Settings"));
  assert.ok(labels3.includes("New bot: Morning brief"));
  // Every template that works is offered; an idea waiting for connectors never is.
  for (const template of TEMPLATES) assert.ok(labels3.includes(`New bot: ${template.title}`), template.id);
  for (const idea of WAITING_TEMPLATES) assert.ok(!labels3.some((label) => label.includes(idea.title)), idea.id);
  for (const label of ["Stop CI watch", "CI watch: Connectors", "New bot: Morning brief"]) runTarget(items.find((item) => item.label === label)!.target, ctx);
  assert.deepEqual(calls, [["localBots.stop", BOT], ["show", { kind: "bot", id: BOT, tab: "sources" }], ["localBots.openSheet", "brief"]]);
  assert.deepEqual(items.find((item) => item.label === "CI watch: Settings")?.face, { bot: BOT });
  // A bot's own actions wait for typing, so the empty list stays short; its name finds them.
  const shown = (query: string) => rankPalette(paletteItems(ctx), query).flatMap((section) => section.items).map((item) => item.label);
  assert.ok(shown("").includes("CI watch") && !shown("").includes("Stop CI watch"));
  assert.ok(shown("ci watch").includes("Stop CI watch") && shown("ci watch").includes("CI watch: Connectors"));
});

test("routines: found by name; Run now, Pause and Resume only with the rights the Bots page checks", async () => {
  const { store } = await runningPlan();
  const routine = (id: string, enabled: boolean, owner: string | null) => ({
    kind: "routine", id, share: "s1", project: "p1", projectName: "acme", routineKind: "schedule", title: id === "r1" ? "Nightly tests" : "Weekly digest",
    enabled, owner, schedule: { cadence: "daily", hour: 9, minute: 0 }, autoStart: false,
  });
  const team = (canEdit: boolean, paused: boolean) => ({
    share: "s1", teamTitle: "Acme", role: "editor", canEdit, agents: [], pause: { paused, canPause: true, canResume: true },
    routines: [routine("r1", true, "u1"), routine("r2", false, "u1")],
  });
  const at = (teams: unknown[]) => ({ ...store.get(), bots: { ...store.get().bots, teams } }) as unknown as CommandContext["state"];
  const { calls, store: fake } = recorder();
  const ctx: CommandContext = { ...context(store), store: fake, state: at([team(true, false)]) };
  const items = paletteItems(ctx);
  const named = rankPalette(items, "nightly").find((section) => section.group === "goto")!.items;
  assert.deepEqual(named.map((item) => [item.label, item.detail]), [["Nightly tests", "Routine · Acme"]]);
  const bots = items.filter((item) => item.group === "bots").map((item) => [item.label, item.disabled ?? null]);
  assert.deepEqual(bots.filter(([label]) => /Nightly|Weekly|routine/.test(label!)), [
    ["Run Nightly tests now", null], ["Pause Nightly tests", null], ["Resume Weekly digest", null],
  ]);
  // Making one is the app's command, as New bot and New request are; Bots lists the bots themselves.
  assert.equal(items.find((item) => item.label === "New routine")?.group, "commands");
  for (const label of ["Run Nightly tests now", "Pause Nightly tests", "Resume Weekly digest"]) {
    runTarget(items.find((item) => item.label === label)!.target, ctx);
  }
  assert.deepEqual(calls.filter(([name]) => name !== "show").map(([name, arg]) => [name, typeof arg === "string" ? arg : (arg as { id: string }).id]),
    [["bots.runNow", "r1"], ["bots.pause", "r1"], ["bots.resume", "r2"]]);

  // A paused team: Run now says why. A commenter (no canEdit) gets none of them.
  const paused = paletteItems({ ...ctx, state: at([team(true, true)]) }).find((item) => item.label === "Run Nightly tests now");
  assert.equal(paused?.disabled, "The team’s agents are paused");
  const viewer = paletteItems({ ...ctx, state: at([team(false, false)]) }).map((item) => item.label);
  assert.ok(!viewer.some((label) => /^(Run|Pause|Resume) (Nightly|Weekly)|^New routine$/.test(label)));
});

test("Go back and Go forward walk where the work area has been, and say when there's nowhere to go", async () => {
  const store = createStore(ports());
  await store.load();
  let specs = commandSpecs(context(store));
  assert.equal(specs["go-back"].disabled, "Nowhere to go back to");
  assert.equal(specs["go-forward"].disabled, "Nowhere to go forward to");
  assert.equal(specs["go-back"].shortcut, "goBack");
  assert.equal(specs["go-forward"].shortcut, "goForward");
  assert.equal(runCommand("go-back", context(store)), false);
  store.show({ kind: "usage" });
  assert.equal(commandSpecs(context(store))["go-back"].disabled, undefined);
  assert.equal(runCommand("go-back", context(store)), true);
  assert.deepEqual(store.get().view, { kind: "new" });
  specs = commandSpecs(context(store));
  assert.equal(specs["go-back"].disabled, "Nowhere to go back to");
  assert.equal(specs["go-forward"].disabled, undefined);
  assert.equal(runCommand("go-forward", context(store)), true);
  assert.deepEqual(store.get().view, { kind: "usage" });
  const listed = paletteItems(context(store)).filter((item) => item.id === "command:go-back" || item.id === "command:go-forward");
  assert.deepEqual(listed.map((item) => [item.label, item.group]), [["Go back", "commands"], ["Go forward", "commands"]]);
});

test("the menu bar takes every command id the palette can report as enabled", () => {
  // src-tauri/src/menu.rs refuses more than 96 ids, or one longer than 32 characters or not in lowercase and dashes.
  assert.ok(COMMAND_IDS.length <= 96, String(COMMAND_IDS.length));
  for (const id of COMMAND_IDS) assert.match(id, /^[a-z-]{1,32}$/);
});

test("Tasks and Automations open from the palette, signed in or working without an account", async () => {
  for (const signedIn of [true, false]) {
    const store = createStore(ports({ accountState: async () => ({ signedIn, userId: signedIn ? "u1" : null, email: null }) }));
    await store.load();
    if (!signedIn) store.useLocally();
    const items = paletteItems(context(store));
    for (const [label, kind] of [["Open Tasks", "tasks"], ["Open Automations", "automations"]] as const) {
      const item = items.find((candidate) => candidate.label === label);
      assert.ok(item, `${label} is listed`);
      assert.equal(runTarget(item.target, context(store)), true);
      assert.equal(store.get().view.kind, kind);
    }
  }
});

test("with nothing typed, Jump to lists bots, then the requests and lanes opened last, then recent projects", async () => {
  const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
  const fake = ports({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available" } }),
    bots: { list: async () => ({ bots: [
      { id: BOT, name: "CI watch", state: "idle", unread: 0, runsToday: 0, dailyCap: 2, lastRunAt: 400, lastLine: "One check failed on #42",
        project: { id: "p1", name: "acme", root: "/work/acme" } },
    ] }) } as never,
  });
  const store = createStore(fake);
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const single = await store.startThread(project, "Change the text in hello.txt to Hi", "auto");
  const plan = await store.startRequest(project, "Refund part of an order", "auto");
  await store.approveRequest(plan);
  store.follow(plan, "t4");
  store.show({ kind: "usage" });
  const items = paletteItems(context(store));
  const sections = rankPalette(items, "");
  assert.deepEqual(sections.slice(0, 3).map((section) => section.label), ["Bots", "Recent requests", "Recent projects"]);
  // A bot: its face, its name, when it last ran, what it last said, and its project as its place.
  const [botRow] = sections[0]!.items;
  assert.deepEqual([botRow!.label, botRow!.at, botRow!.detail, botRow!.place, botRow!.face], ["CI watch", 400, "One check failed on #42", "acme", { bot: BOT }]);
  // Newest first: the lane followed last (its request named in its place), then the request opened before it.
  const recent = sections[1]!.items;
  const followed = store.get().requests[plan]!.lanes.find((lane) => lane.threadId === "t4")!.name;
  assert.deepEqual(recent.map((item) => [item.label, item.place]), [[followed, "acme · Refunds"], ["Change the text in hello.txt to Hi", "acme"]]);
  assert.deepEqual(recent[0]!.target, { kind: "lane", requestId: plan, threadId: "t4" });
  assert.deepEqual(recent[1]!.target, { kind: "request", requestId: single });
  assert.equal(recent[1]!.mark, "claudeCode");
  assert.equal(recent[0]!.at, store.get().requests[plan]!.lanes.find((lane) => lane.threadId === "t4")!.thread!.updatedAt);
  // Projects: by their latest request, on this computer, opening its row in Settings › Projects.
  const [projectRow] = sections[2]!.items;
  assert.deepEqual([projectRow!.label, projectRow!.place, projectRow!.target], ["acme", HOST, { kind: "settings", section: "projects" }]);
  // Typing ranks as before: the recent rows step aside and each thing is found once, in its own group.
  const typed = rankPalette(items, "review");
  assert.ok(!typed.some((section) => section.group === "recent" || section.group === "projects"));
  assert.deepEqual(typed.find((section) => section.group === "lanes")?.items.map((item) => item.label), ["Review"]);
});

test("Recent requests keeps the six opened last", async () => {
  const store = createStore(ports());
  await store.load();
  for (let i = 0; i < 8; i += 1) await store.startThread(project, `Request ${i}`, "auto");
  const recent = rankPalette(paletteItems(context(store)), "").find((section) => section.group === "recent")!.items;
  assert.deepEqual(recent.map((item) => item.label), ["Request 7", "Request 6", "Request 5", "Request 4", "Request 3", "Request 2"]);
});

test("with nothing typed, Bots lists the four that ran last; typing finds every one", () => {
  const bots: PaletteItem[] = Array.from({ length: 6 }, (_, i) => ({
    id: `bot:${i}`, group: "bots", label: `Bot ${i}`, kind: "bot", face: { bot: String(i) }, target: { kind: "bot", botId: String(i) },
  }));
  assert.deepEqual(rankPalette(bots, "")[0]!.items.map((item) => item.label), ["Bot 0", "Bot 1", "Bot 2", "Bot 3"]);
  assert.equal(rankPalette(bots, "bot")[0]!.items.length, 6);
});
