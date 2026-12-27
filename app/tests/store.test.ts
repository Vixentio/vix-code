import assert from "node:assert/strict";
import { test } from "node:test";

import { rememberModels } from "../src/model/agents.ts";
import { laneStage, laneStateWord, needsYouItems, orderLanes, summariseRequest, teamStart, teamVisibility } from "../src/model/request.ts";
import { followUpDue, followUpReady, followUpWords } from "../src/model/publication.ts";
import { createStore, type Ports } from "../src/store.ts";
import { composerStart, laneRow } from "../src/ui/selectors.ts";
import { laneSummary } from "../src/ui/laneSummary.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[] } {
  const calls: string[] = [];
  let id = 0;
  return {
    calls,
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => { calls.push("signOut"); },
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [{ id: "w1", title: "Revenue chart polish", state: "in_progress", teamTitle: "Acme", updatedAt: "2026-12-17T10:00:00Z" }] }),
    planRequest: async () => gateway(planned),
    start: async (thread, projectID, instruction, mode) => { calls.push(`start ${thread} ${projectID} ${mode} ${instruction}`); return {}; },
    answer: async (question, answer) => { calls.push(`answer ${question} ${answer}`); return {}; },
    approvePlan: async (thread) => { calls.push(`approve ${thread}`); return {}; },
    steer: async (thread, text) => { calls.push(`steer ${thread} ${text}`); return {}; },
    stop: async (thread) => { calls.push(`stop ${thread}`); return {}; },
    newID: () => `t${++id}`,
    now: () => 1000,
    ...overrides,
  };
}

test("the account alone does not mean the window is loaded", async () => {
  let finish!: () => void;
  const restore = new Promise<void>((resolve) => { finish = resolve; });
  const store = createStore(ports({ restoreRequests: () => restore }));
  assert.equal(store.get().loaded, false);
  const loading = store.load();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.get().account?.signedIn, true);
  assert.equal(store.get().loaded, false);
  finish();
  await loading;
  assert.equal(store.get().loaded, true);
});

test("a status the engine sends while the account is still being read isn't overwritten by the launch's snapshot", async () => {
  let answer!: (account: { signedIn: boolean; userId: null; email: null }) => void;
  const account = new Promise<{ signedIn: boolean; userId: null; email: null }>((resolve) => { answer = resolve; });
  const store = createStore(ports({
    accountState: () => account as never,
    // Asked at the very start of the launch, before the engine was up.
    engineStatus: async () => ({ state: "starting", message: null }) as never,
  }));
  const loading = store.load();
  await new Promise((resolve) => setImmediate(resolve));
  // The stored session waits on the Keychain; meanwhile the engine says it's ready.
  store.engineStatus({ state: "ready", message: null } as never);
  answer({ signedIn: false, userId: null, email: null });
  await loading;
  assert.equal(store.get().engine.state, "ready");

  // With no event in between, the snapshot is what the window shows.
  const quiet = createStore(ports({ engineStatus: async () => ({ state: "starting", message: null }) as never }));
  await quiet.load();
  assert.equal(quiet.get().engine.state, "starting");
});

test("a rejected initial restore leaves the window unloaded", async () => {
  const store = createStore(ports({ restoreRequests: async () => { throw new Error("Unavailable"); } }));
  await assert.rejects(store.load(), /Unavailable/);
  assert.equal(store.get().loaded, false);
});

test("loading reads the account, the engine, the projects and the team's work", async () => {
  const store = createStore(ports());
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const state = store.get();
  assert.equal(state.account?.signedIn, true);
  assert.equal(state.engine.state, "ready");
  assert.deepEqual(state.projects, [project]);
  assert.deepEqual(state.work.items.map((w) => w.id), ["w1"]);
});

test("groups of projects load with the projects, change only through Rust and follow a removed project", async () => {
  const site = { id: "p2", name: "acme-site", root: "/work/acme-site" };
  let kept = [{ id: "g1", name: "Acme", projects: ["p1", "p2"] }];
  let listed = [project, site];
  const asked: string[] = [];
  const projectGroups = {
    list: async () => kept,
    create: async (name: string, members: string[]) => { asked.push(`create ${name} ${members.join(",")}`); kept = [...kept, { id: "g2", name, projects: members }]; return kept; },
    rename: async (id: string, name: string) => { asked.push(`rename ${id} ${name}`); if (!name.trim()) throw { reason: "invalidInput", message: "Name the group in 1 to 60 characters, on one line." }; return kept; },
    move: async (projectID: string, group: string | null) => { asked.push(`move ${projectID} ${group}`); return kept; },
    ungroup: async (id: string) => { asked.push(`ungroup ${id}`); kept = kept.filter((g) => g.id !== id); return kept; },
  };
  const store = createStore(ports({
    listProjects: async () => listed,
    removeProject: async (id) => { listed = listed.filter((p) => p.id !== id); kept = [{ id: "g1", name: "Acme", projects: ["p1"] }]; },
    projectGroups,
  }));
  await store.load();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(store.get().projectGroups, [{ id: "g1", name: "Acme", projects: ["p1", "p2"] }]);

  assert.equal(await store.ungroupProjects("g1"), true);
  assert.deepEqual(store.get().projectGroups, [], "the window shows what Rust kept");
  assert.equal(store.get().projects.length, 2, "ungrouping removes no project");
  assert.equal(await store.renameProjectGroup("g1", " "), false);
  assert.equal(store.get().banner, "Name the group in 1 to 60 characters, on one line.", "a refusal says why");
  assert.equal(await store.createProjectGroup("Acme", ["p1", "p2"]), true);
  assert.equal(store.get().banner, null);
  assert.equal(await store.moveProjectToGroup("p2", null), true);
  assert.deepEqual(asked, ["ungroup g1", "rename g1  ", "create Acme p1,p2", "move p2 null"]);

  // Rust takes a removed project from its group; the window reads the groups again.
  store.askRemoveProject("p2");
  assert.equal(await store.confirmRemoveProject(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(store.get().projectGroups, [{ id: "g1", name: "Acme", projects: ["p1"] }]);

  // Without the port (an older core) nothing is grouped and nothing is asked.
  const plain = createStore(ports());
  await plain.load();
  assert.deepEqual(plain.get().projectGroups, []);
  assert.equal(await plain.createProjectGroup("Acme", ["p1"]), false);
});

test("a started thread shows at once and the engine's notifications reach it", async () => {
  const fake = ports();
  const store = createStore(fake);
  let changes = 0;
  store.subscribe(() => { changes += 1; });
  const id = await store.startThread(project, "Change the text in hello.txt to Hi", "auto");
  assert.equal(store.get().view.kind, "thread");
  assert.deepEqual(store.get().order, [id]);
  assert.deepEqual(fake.calls, [`start ${id} p1 auto Change the text in hello.txt to Hi`]);
  store.notification("thread.activity", { thread: id, kind: "narration", text: "On it." });
  store.notification("thread.question", { thread: id, question: "q1", summary: "Edit hello.txt", reason: "Always Ask" });
  store.notification("thread.activity", { thread: "someone-else", kind: "narration", text: "Not mine." });
  store.notification("thread.questionResolved", { question: "q1" });
  const thread = store.get().threads[id];
  assert.deepEqual(thread?.items.map((item) => item.kind), ["you", "agent", "question"]);
  assert.equal(thread?.items.find((item) => item.kind === "question")?.kind === "question" && (thread.items[2] as { resolved: boolean }).resolved, true);
  assert.ok(changes >= 4);
});

test("notifications find their thread whatever case its id arrives in", async () => {
  const store = createStore(ports({ newID: () => "3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab" }));
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id.toUpperCase(), task: "K", state: "executing", status: "applying" });
  store.notification("thread.question", { thread: id.toUpperCase(), question: "9E1D0000-AAAA-4BBB-8CCC-0123456789AB", summary: "Edit" });
  store.notification("thread.questionResolved", { question: "9e1d0000-aaaa-4bbb-8ccc-0123456789ab" });
  const thread = store.get().threads[id];
  assert.equal(thread?.task?.status, "applying");
  assert.deepEqual(thread?.items.at(-1), { kind: "question", id: "9e1d0000-aaaa-4bbb-8ccc-0123456789ab", summary: "Edit", reason: "", offersAlwaysAllow: false, resolved: true });
});

test("a start the engine refuses becomes a notice in the thread", async () => {
  const store = createStore(ports({ start: async () => { throw { reason: "notClean", message: "Vix Code needs the project to be a git repository with at least one commit." }; } }));
  const id = await store.startThread(project, "Do it", "auto");
  const last = store.get().threads[id]?.items.at(-1);
  assert.deepEqual(last, { kind: "notice", id: `${id}:notice:1`, tone: "failed", text: "Vix Code needs the project to be a git repository with at least one commit." });
});

test("steering, stopping and approving go to the engine and show in the thread", async () => {
  const fake = ports();
  const store = createStore(fake);
  const id = await store.startThread(project, "Do it", "alwaysAsk");
  await store.steer(id, "Also keep the old palette");
  await store.stop(id);
  await store.approvePlan(id);
  await store.answer("q9", "deny");
  assert.deepEqual(fake.calls.slice(1), [`steer ${id} Also keep the old palette`, `stop ${id}`, `approve ${id}`, "answer q9 deny"]);
  assert.equal(store.get().threads[id]?.stopping, true);
  assert.deepEqual(store.get().threads[id]?.items.map((item) => item.kind), ["you", "you"]);
});

test("Approve sends the plan that was read with the answers to its questions, once, and says so when the agent goes on", async () => {
  const sent: unknown[] = [], answered: (() => void)[] = [];
  const store = createStore(ports({ approvePlan: (thread, given) => { sent.push([thread, given]); return new Promise((resolve) => { answered.push(() => resolve({ ok: true })); }); } }));
  const id = await store.startThread(project, "Do it", "auto");
  const lines = () => store.get().threads[id]!.items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  store.notification("thread.task", laneTask(id, "awaitingPlanApproval", "draft", AT_PLAN));
  const first = store.approvePlan(id, [{ question: "Which currency?", answer: " Euros " }, { question: "Which language?", answer: "  " }]);
  await store.approvePlan(id);
  assert.deepEqual(sent, [[id, { plan: "a1", answers: [{ question: "Which currency?", answer: "Euros" }] }]], "a second press sends nothing");
  assert.deepEqual(lines(), [], "not before it does");
  // The engine answers Approve when the task next stops, so the agent has long been at work by then.
  store.notification("thread.task", laneTask(id, "executing", "applying"));
  assert.deepEqual(lines(), ["Plan approved. The agent is making the changes."]);
  answered[0]!();
  await first;
  assert.equal(lines().length, 1);
  // The next plan of the same agent is a new one to approve; here the answer comes first.
  store.notification("thread.task", laneTask(id, "awaitingPlanApproval", "draft", { ...AT_PLAN, plan: { goals: ["More"], changes: [] } }));
  const second = store.approvePlan(id);
  answered[1]!();
  await second;
  assert.equal(lines().length, 1);
  store.notification("thread.task", laneTask(id, "executing", "applying"));
  assert.deepEqual(sent[1], [id, {}], "an older engine's plan has no id");
  assert.equal(lines().length, 2);
});

test("a message and a resume the person stopped before the agent began aren't failures, and the message can be sent again", async () => {
  const stopped = async () => { throw { reason: "turnStopped", message: "It was stopped before the agent began." }; };
  const store = createStore(ports({ steer: stopped, resume: stopped }));
  for (const [status, state, ask] of [["readyForReview", "readyToReview", "steer"], ["cancelled", "stopped", "resume"]] as const) {
    const id = await store.startThread(project, "Do it", "auto");
    store.notification("thread.task", laneTask(id, status, state));
    assert.equal(await store[ask](id, "And the footer"), false);
    const tones = store.get().threads[id]!.items.flatMap((item) => (item.kind === "notice" ? [item.tone] : []));
    assert.deepEqual(tones, ["info"], ask);
  }
});

test("a plan that changed while it was read stays, and one line says so; a refused approval says why and nothing else", async () => {
  for (const [error, tone, line] of [
    [{ reason: "planChanged", message: "The plan changed." }, "info", "The plan changed before you approved it, so nothing started. This is the new one."],
    [{ reason: "wrongState", message: "This plan can’t be approved now." }, "failed", "This plan can’t be approved now."],
    [{ reason: "turnStopped", message: "It was stopped before the agent began." }, "info", "It was stopped before the agent began."],
  ] as const) {
    const store = createStore(ports({ approvePlan: async () => { throw error; } }));
    const id = await store.startThread(project, "Do it", "auto");
    store.notification("thread.task", laneTask(id, "awaitingPlanApproval", "draft", AT_PLAN));
    await store.approvePlan(id);
    // A change to the plan takes the agent back to work: that isn't an approval.
    store.notification("thread.task", laneTask(id, "analyzing", "planning", { isDraft: true }));
    const notices = store.get().threads[id]!.items.flatMap((item) => (item.kind === "notice" ? [[item.tone, item.text]] : []));
    assert.deepEqual(notices, [[tone, line]]);
  }
});

/** A lane's task as `thread.task` and the answer of `thread.stop` carry it. */
const laneTask = (thread: string, state: string, status: string, more: object = {}) =>
  ({ thread, task: "k1", title: "Do it", state, status, attention: null, isDraft: false, files: 0, added: 0, removed: 0, ...more });
const AT_PLAN = { attention: "planApproval", isDraft: true, plan: { id: "a1", goals: ["A tracker"], changes: [] } };

test("Stop ends with the engine's answer, whether the agent was at its plan, had finished or was stopped already", async () => {
  for (const [before, answered] of [
    [laneTask("t1", "awaitingPlanApproval", "draft", AT_PLAN), ["cancelled", "stopped"]],
    [laneTask("t1", "readyForReview", "needsReview", { files: 2 }), ["readyForReview", "needsReview"]],
    [laneTask("t1", "cancelled", "stopped"), ["cancelled", "stopped"]],
  ] as const) {
    const store = createStore(ports({ stop: async (thread) => ({ ok: true, task: laneTask(thread, answered[0], answered[1], { files: 2 }) }) }));
    const id = await store.startThread(project, "Do it", "auto");
    store.notification("thread.task", { ...before, thread: id });
    // No `thread.task` comes: the end was told before the stop, or got lost.
    await store.stop(id);
    assert.equal(store.get().threads[id]?.stopping, false, before.state);
    assert.equal(store.get().threads[id]?.task?.status, answered[1]);
  }
});

test("an answer that says the agent still works leaves Stopping to the event, and so does an engine that answers nothing", async () => {
  for (const answer of [(thread: string) => ({ ok: true, task: laneTask(thread, "executing", "applying") }), () => ({ ok: true }), () => null]) {
    const store = createStore(ports({ stop: async (thread) => answer(thread) }));
    const id = await store.startThread(project, "Do it", "auto");
    store.notification("thread.task", laneTask(id, "executing", "applying"));
    await store.stop(id);
    assert.equal(store.get().threads[id]?.stopping, true);
    store.notification("thread.task", laneTask(id, "cancelled", "stopped"));
    assert.equal(store.get().threads[id]?.stopping, false);
  }
});

test("a second Stop while the first is on its way sends nothing", async () => {
  const fake = ports();
  const store = createStore(fake);
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", laneTask(id, "executing", "applying"));
  await Promise.all([store.stop(id), store.stop(id)]);
  await store.stop(id);
  assert.deepEqual(fake.calls.slice(1), [`stop ${id}`]);
});

test("words to a waiting plan change it, and words to a cancelled one make a new plan, with an engine that takes them", async () => {
  for (const [state, status, more, call] of [
    ["awaitingPlanApproval", "draft", AT_PLAN, "steer"], ["cancelled", "stopped", { isDraft: true }, "resume"],
  ] as const) {
    const fake = ports({ resume: async (thread, text) => { fake.calls.push(`resume ${thread} ${text}`); return {}; } });
    const store = createStore(fake);
    const id = await store.startThread(project, "Do it", "auto");
    store.engineStatus({ state: "ready", message: null, features: { plans2: "available" } });
    store.notification("thread.task", laneTask(id, state, status, more));
    assert.equal(await store.steer(id, "Use euros"), true);
    assert.deepEqual(fake.calls.slice(1), [`${call} ${id} Use euros`]);
    assert.deepEqual(store.get().threads[id]!.items.flatMap((item) => (item.kind === "you" ? [item.text] : [])), ["Do it", "Use euros"]);
  }
});

test("signing out forgets the team's work", async () => {
  const fake = ports();
  const store = createStore(fake);
  await store.load();
  await store.signOut();
  assert.equal(store.get().account?.signedIn, false);
  assert.deepEqual(store.get().work.items, []);
  assert.deepEqual(fake.calls, ["signOut"]);
});

function memory() {
  const stored = new Map<string, string>();
  return { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } };
}

test("Getting started shares a preference across views and launches, including a restored completed list", async () => {
  const preferences = memory();
  const store = createStore(ports({ preferences }));
  await store.load();
  store.setChecklistShown(false);
  assert.equal(preferences.getItem("onboarding.checklist"), "hidden");
  const next = createStore(ports({ preferences }));
  await next.load();
  assert.equal(next.get().checklistPreference, "hidden");
  next.show({ kind: "settings", section: "general" });
  next.setChecklistShown(true);
  assert.equal(next.get().checklistPreference, null);
  const thread = await next.startThread(project, "Change the wording", "auto");
  next.notification("thread.task", { thread, status: "needsReview", files: 1 });
  await next.review(thread);
  assert.equal(next.get().checklistPreference, "done");
  next.setChecklistShown(true);
  assert.equal(next.get().checklistPreference, "shown");
  next.closeReview();
  assert.equal(preferences.getItem("onboarding.checklist"), "shown");
});

test("using Vix Code without an account is remembered on the next launch until the person asks to sign in", async () => {
  const preferences = memory();
  const signedOut = { accountState: async () => ({ signedIn: false, userId: null, email: null }), preferences };
  const first = createStore(ports(signedOut));
  await first.load();
  assert.equal(first.get().localOnly, false);
  first.useLocally();

  const second = createStore(ports(signedOut));
  await second.load();
  assert.equal(second.get().localOnly, true);
  second.showSignIn();

  const third = createStore(ports(signedOut));
  await third.load();
  assert.equal(third.get().localOnly, false);
});

test("a signed-in session wins over a remembered local choice, and signing out returns to the sign-in screen", async () => {
  const preferences = memory();
  preferences.setItem("localOnly", "yes");
  const store = createStore(ports({ preferences }));
  await store.load();
  assert.equal(store.get().account?.signedIn, true);
  assert.equal(store.get().localOnly, false);
  await store.signOut();
  assert.equal(store.get().localOnly, false);

  const next = createStore(ports({ accountState: async () => ({ signedIn: false, userId: null, email: null }), preferences }));
  await next.load();
  assert.equal(next.get().localOnly, true, "the remembered choice still applies while signed out");
  next.signedIn({ signedIn: true, userId: "u1", email: "ada@example.test" });
  const after = createStore(ports({ accountState: async () => ({ signedIn: false, userId: null, email: null }), preferences }));
  await after.load();
  assert.equal(after.get().localOnly, false, "signing in forgets the local choice");
});

const planned = {
  status: "planned", title: "Refunds", summary: "Split the work across three agents.",
  agents: [
    { name: "Dialog", responsibility: "implement", brief: "Add a refund dialog.", depends_on: ["API"], areas: ["checkout"] },
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Review", responsibility: "review", brief: "Check the existing rules.", depends_on: [], areas: ["tax rules"] },
  ],
};
const gateway = (proposal: unknown) => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal });

test("approval starts independent copies together and hands off the last summary once, even in the background", async () => {
  const fake = ports();
  const store = createStore(fake);
  const id = await store.startRequest(project, "Refund an order", "alwaysAsk");
  const current = () => store.get().requests[id]!;
  assert.equal(current().phase, "awaitingApproval");
  assert.deepEqual(fake.calls, []);
  await Promise.all([store.approveRequest(id), store.approveRequest(id)]);
  assert.equal(fake.calls.length, 2);
  assert.match(fake.calls[0]!, /^start t3 p1 alwaysAsk Refund an order/);
  assert.match(fake.calls[0]!, /Split the work/);
  assert.match(fake.calls[0]!, /Support partial refunds.*\nYour areas: payments/);
  assert.match(fake.calls[0]!, /stay out.*Review \(tax rules\)/);
  assert.match(fake.calls[1]!, /API \(payments\)/);
  assert.match(fake.calls[1]!, /Read only/);
  assert.deepEqual(orderLanes(current().lanes).waiting[0]?.waitingOn, ["API"]);
  assert.equal(current().followed, "t3");
  store.show({ kind: "new" });
  for (const text of ["Starting", "Refund amounts are in cents."]) {
    store.notification("thread.activity", { thread: "T3", kind: "narration", text });
  }
  for (const status of ["needsReview", "complete"]) store.notification("thread.task", { thread: "T3", status });
  assert.equal(fake.calls.length, 3);
  assert.match(fake.calls[2]!, /^start t2 p1 alwaysAsk/);
  assert.match(fake.calls[2]!, /copy starts with the upstream changes applied in plan order/);
  assert.match(fake.calls[2]!, /API: Refund amounts are in cents/);
  assert.doesNotMatch(fake.calls[2]!, /Starting/);
  assert.deepEqual(current().handoffs, [{ from: "API", to: "Dialog", summary: "Refund amounts are in cents." }]);
  assert.equal(store.get().view.kind, "new");
});

test("one agent starts immediately with the planner turn, without approval", async () => {
  const proposal = { status: "one_agent", agents: [], title: "Orders", summary: "Inspect orders.", read_only: true };
  const fake = ports({ planRequest: async () => gateway(proposal) });
  const store = createStore(fake);
  const id = await store.startRequest(project, "Check orders", "auto");
  assert.equal(store.get().requests[id]?.title, "Orders");
  assert.equal(store.get().requests[id]?.followed, id);
  assert.match(fake.calls[0]!, /^start t1 p1 auto Check orders\nPlan: Inspect orders.\nRead only/);
});

test("clarifying sends the project id and amended request once, and cancelling precludes approval", async () => {
  const calls: string[][] = [];
  const fake = ports({ planRequest: async (project, text) => {
    calls.push([project, text]);
    return gateway(calls.length === 1 ? {
      status: "unclear", agents: [], question: "Which orders?",
      choices: [{ label: "EU", recommended: true }, { label: "All", recommended: false }],
    } : planned);
  } });
  const store = createStore(fake);
  const id = await store.startRequest(project, "Refunds", "alwaysAsk");
  assert.equal(store.get().requests[id]?.phase, "unclear");
  await Promise.all([store.clarify(id, "EU"), store.clarify(id, "All")]);
  assert.deepEqual(calls, [["p1", "Refunds"], ["p1", "Refunds\nWhich orders?\nEU"]]);
  assert.equal(store.get().requests[id]?.phase, "awaitingApproval");
  store.cancelRequest(id);
  await store.approveRequest(id);
  assert.equal(store.get().requests[id]?.phase, "cancelled");
  assert.deepEqual(fake.calls, []);
});

test("whatever keeps the planners from answering, one agent starts with the person's words", async () => {
  for (const reason of ["plannerUnreachable", "offline", "pro_required", "rate_limited", "context_too_large", "refused", "validation_failed"]) {
    let attempts = 0;
    const fake = ports({ planRequest: async () => {
      attempts++;
      if (reason === "validation_failed") return gateway({ status: "planned", agents: [] });
      throw { reason, message: "Internal detail" };
    } });
    const store = createStore(fake);
    const id = await store.startRequest(project, "Refunds", "auto");
    await store.retryPlan(id);
    await store.startOne(id);
    assert.equal(attempts, 1);
    assert.equal(store.get().requests[id]?.phase, "active");
    assert.equal(store.get().requests[id]?.planError ?? null, null);
    assert.equal(store.get().requests[id]?.proposal, null);
    assert.deepEqual(fake.calls, [`start ${id} p1 auto Refunds`]);
  }
});

test("without an account a request starts as one agent at once, with no planner step", async () => {
  const fake = ports({ planRequest: async () => { throw new Error("the planner must not be asked"); } });
  const store = createStore(fake);
  store.useLocally();
  const id = await store.startRequest(project, "Refunds", "auto");
  assert.deepEqual(fake.calls, [`start ${id} p1 auto Refunds`]);
  assert.equal(store.get().requests[id]?.planError ?? null, null);
  assert.equal(store.get().requests[id]?.lanes.length, 1);
});

test("questions, steering and Stop route independently of the followed lane, Stop all cancels waiting work", async () => {
  const fake = ports();
  const store = createStore(fake);
  const id = await store.startRequest(project, "Refunds", "auto");
  const current = () => store.get().requests[id]!;
  await store.approveRequest(id);
  for (const thread of ["t3", "t4"]) store.notification("thread.question", { thread, question: "q" + thread });
  assert.deepEqual(needsYouItems(current()).map((q) => q.laneName), ["API", "Review"]);
  store.follow(id, "t4");
  store.follow(id, "unknown");
  assert.equal(current().followed, "t4");
  await store.steer(current().followed!, "Check VAT");
  store.notification("thread.questionResolved", { question: "qt3" });
  assert.deepEqual(needsYouItems(current()).map((q) => q.laneName), ["Review"]);
  await store.stop(current().followed!);
  assert.equal(current().lanes[2]?.thread?.stopping, true);
  assert.equal(current().lanes[1]?.thread?.stopping, false);
  await store.stopAll(id);
  store.notification("thread.task", { thread: "t3", status: "needsReview" });
  assert.equal(laneStage(current().lanes[0]!, current().lanes), "stopped");
  assert.deepEqual(fake.calls.slice(2), ["steer t4 Check VAT", "stop t4", "stop t3"]);
});

test("a join waits for every upstream and budgets space for each handoff in the engine request", async () => {
  const agents = planned.agents.map((agent) => agent.name === "Dialog" ? { ...agent, depends_on: ["API", "Review"] } : agent);
  const fake = ports({ planRequest: async () => gateway({ ...planned, agents }) });
  const store = createStore(fake);
  const id = await store.startRequest(project, "Refunds", "auto");
  await store.approveRequest(id);
  store.follow(id, "t2");
  for (const thread of ["t3", "t4"]) {
    assert.equal(fake.calls.length, 2);
    store.notification("thread.activity", { thread, kind: "narration", text: thread.repeat(10_000) });
    store.notification("thread.task", { thread, status: "complete" });
  }
  const brief = fake.calls[2]!.slice("start t2 p1 auto ".length);
  assert.ok(brief.length <= 20_000);
  assert.match(brief, /API: t3/);
  assert.match(brief, /Review: t4/);
  assert.equal(store.get().requests[id]?.followed, "t2");
  assert.equal(store.get().requests[id]?.handoffs.length, 2);
});

test("a join sends engine ids in plan order even when dependencies are named and finish in reverse", async () => {
  const agents = planned.agents.map((agent) => agent.name === "Dialog"
    ? { ...agent, depends_on: ["Review", "API"] } : { ...agent, responsibility: "implement" });
  const calls: Parameters<Ports["start"]>[] = [];
  const store = createStore(ports({
    planRequest: async () => gateway({ ...planned, agents }),
    start: async (...args) => { calls.push(args); },
  }));
  const id = await store.startRequest(project, "Refunds", "auto");
  await store.approveRequest(id);
  for (const thread of ["t4", "t3"]) store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  assert.deepEqual(calls.map(([thread, , , , after]) => [thread, after]), [
    ["t3", undefined], ["t4", undefined], ["t2", ["t3", "t4"]],
  ]);
  assert.match(calls[0]![2], /Their work and yours become one\. Put what is only yours in files of its own/, "agents at work at once are told how to share a file");
  assert.doesNotMatch(calls[2]![2], /become one/, "one that works alone isn't");
});

async function conflictedPlan(reason = "baseConflict") {
  const calls: Parameters<Ports["start"]>[] = [];
  const agents = [...planned.agents, {
    name: "Tests", responsibility: "test", brief: "Test the dialog.", depends_on: ["Dialog"], areas: ["tests"],
  }];
  const fake = ports({
    planRequest: async () => gateway({ ...planned, agents }),
    start: async (...args) => {
      calls.push(args);
      if (args[4]?.includes("t3")) throw { reason, message: "Cannot apply change.", files: ["src/api.ts", "src/tax.ts"] };
    },
  });
  const store = createStore(fake);
  const id = await store.startRequest(project, "Refunds", "alwaysAsk");
  await store.approveRequest(id);
  store.notification("thread.activity", { thread: "t3", kind: "narration", text: "Refunds are in cents." });
  store.notification("thread.task", { thread: "t3", status: "needsReview", files: 2 });
  await Promise.resolve();
  store.notification("thread.task", { thread: "t3", status: "complete", files: 2 });
  return { store, id, current: () => store.get().requests[id]!, calls, controls: fake.calls };
}

test("conflicts wait for a decision, then retry exactly once from committed state with the summaries", async () => {
  const { store, id, current, calls } = await conflictedPlan();
  const lane = current().lanes[0]!;
  assert.equal(calls.length, 3);
  assert.equal(lane.started, false);
  assert.equal(store.get().threads.t2, undefined);
  assert.equal(laneStage(lane, current().lanes), "needs-you");
  assert.equal(laneStateWord(lane, current().lanes).word, "Needs you");
  assert.equal(laneRow(current(), lane).step, "Earlier changes conflict");
  assert.equal(summariseRequest(current()).counts.needsYou, 1);
  assert.equal(laneSummary(null, lane, { allLanes: current().lanes }).needsYou, true);
  const card = needsYouItems(current())[0];
  assert.ok(card?.kind === "baseConflict");
  assert.deepEqual(card.files, ["src/api.ts", "src/tax.ts"]);
  assert.equal(card.laneName, "Dialog");
  await Promise.all([store.resolveBaseConflict(id, "t2", "committed"), store.resolveBaseConflict(id, "t2", "committed")]);
  assert.equal(calls.length, 4);
  assert.equal(calls[3]![4], undefined);
  assert.match(calls[3]![2], /committed state.*do not have the upstream changes/);
  assert.match(calls[3]![2], /API: Refunds are in cents/);
  assert.equal(current().handoffs.length, 1);
  assert.equal(needsYouItems(current()).length, 0);
  store.notification("thread.task", { thread: "t2", status: "needsReview", files: 1 });
  assert.deepEqual(calls[4]![4], ["t2"]);
});

test("an agent that goes on after one other settles what the project changed at the same place meanwhile", async () => {
  const agents = [{ name: "API", responsibility: "implement", brief: "Build the API.", depends_on: [], areas: [] }, { name: "Page", responsibility: "implement", brief: "Build the page.", depends_on: ["API"], areas: [] }];
  const calls: Parameters<Ports["start"]>[] = [];
  const store = createStore(ports({
    planRequest: async () => gateway({ ...planned, agents }),
    start: async (...args) => {
      calls.push(args);
      if (!args[4]?.length) return {};
      if (!args[13]) throw { reason: "baseConflict", message: "The earlier changes conflict.", files: ["src/api.ts"] };
      return { conflicts: ["src/api.ts"] };
    },
  }));
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, laneBase: "available", settles: "available" } } as never);
  const id = await store.startRequest(project, "Refunds", "auto"), current = () => store.get().requests[id]!;
  await store.approveRequest(id);
  store.notification("thread.task", { thread: current().lanes[0]!.threadId, status: "needsReview", files: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([calls.length, calls[0]![13], calls[1]![13]], [2, undefined, true]);
  assert.ok(!needsYouItems(current()).some(({ kind }) => kind === "baseConflict"), "nobody is asked");
  assert.ok(store.get().threads[current().lanes[1]!.threadId]!.items.some((item) => "text" in item && /^Starts by settling src\/api\.ts, which changed at the same place in your project meanwhile\.$/.test(String(item.text))));
});

test("work that overlaps is settled by the agent that builds on it, or by a final pass before one that only reads", async () => {
  const agents = [
    { name: "API", responsibility: "implement", brief: "Build the API.", depends_on: [], areas: [] }, { name: "Page", responsibility: "implement", brief: "Build the page.", depends_on: [], areas: [] },
    { name: "Tests", responsibility: "test", brief: "Test both.", depends_on: ["API", "Page"], areas: [] }, { name: "Review", responsibility: "review", brief: "Review both.", depends_on: ["API", "Page"], areas: [] },
  ];
  const calls: Parameters<Ports["start"]>[] = [];
  const store = createStore(ports({
    planRequest: async () => gateway({ ...planned, agents }),
    start: async (...args) => {
      calls.push(args);
      const after = args[4] ?? [];
      if (after.length === 2 && !args[13]) throw { reason: "baseConflict", message: "Cannot apply change.", files: ["src/api.ts"] };
      return after.length === 2 ? { conflicts: ["src/api.ts"] } : {};
    },
  }));
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, laneBase: "available", finishedApp: "available", settles: "available" } } as never);
  const id = await store.startRequest(project, "Refunds", "auto");
  const current = () => store.get().requests[id]!, called = (name: string) => calls.filter((args) => args[5] === name);
  await store.approveRequest(id);
  const thread = (name: string) => current().lanes.find((lane) => lane.name === name)!.threadId;
  for (const name of ["API", "Page"]) store.notification("thread.task", { thread: thread(name), status: "needsReview", files: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(called("Tests").length, 1);
  assert.equal(called("Tests")[0]![13], true, "it settles them, then builds on that");
  assert.ok(store.get().threads[thread("Tests")]!.items.some((item) => "text" in item && /Starts by settling src\/api\.ts/.test(String(item.text))));
  assert.deepEqual([called("Review").length, called("Final pass").length], [1, 1]);
  assert.deepEqual([called("Final pass")[0]![4], called("Final pass")[0]![13]], [[thread("API"), thread("Page")], true]);
  assert.match(called("Final pass")[0]![2], /src\/api\.ts/);
  assert.ok(!needsYouItems(current()).some(({ kind }) => kind === "baseConflict"), "nobody is asked");
  store.notification("thread.task", { thread: thread("Final pass"), status: "needsReview", files: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(called("Review").at(-1)![4], [thread("API"), thread("Page"), thread("Final pass")], "the review reads what was settled");
});

test("cancel lane blocks dependents and does not stop an engine thread that never started", async () => {
  const { store, id, current, calls, controls } = await conflictedPlan();
  await store.resolveBaseConflict(id, "t2", "cancel");
  await store.resolveBaseConflict(id, "t2", "committed");
  assert.equal(laneStage(current().lanes[0]!, current().lanes), "stopped");
  assert.equal(laneStage(current().lanes[3]!, current().lanes), "blocked");
  assert.equal(needsYouItems(current()).length, 0);
  assert.equal(calls.length, 3);
  assert.deepEqual(controls, []);
});

test("stop all cancels conflicted lanes without engine calls for them", async () => {
  const { store, id, current, controls } = await conflictedPlan();
  await store.stopAll(id);
  assert.equal(needsYouItems(current()).length, 0);
  assert.deepEqual(controls, ["stop t4"]);
});

test("other upstream errors fail the lane without offering a conflict retry", async () => {
  const { current } = await conflictedPlan("upstreamEmpty");
  assert.equal(needsYouItems(current())[0]?.kind, "failed");
  assert.equal(laneStage(current().lanes[3]!, current().lanes), "blocked");
});

test("following and opening an agent keep the request in front; an unknown one is ignored", async () => {
  const store = createStore(ports());
  const id = await store.startRequest(project, "Refunds A", "alwaysAsk");
  await store.approveRequest(id);
  const lanes = () => store.get().requests[id]!.lanes;
  const reviewLane = lanes().find((lane) => lane.name === "Review")!;
  store.follow(id, reviewLane.threadId);
  assert.equal(store.get().requests[id]?.followed, reviewLane.threadId);

  // A row reads the same thread snapshots as the agent's own page, through laneSummary.
  const apiLane = lanes().find((lane) => lane.name === "API")!;
  store.notification("thread.activity", { thread: apiLane.threadId, kind: "tool", id: "tool-1", text: "Edit src/api.ts" });
  const liveThread = store.get().threads[apiLane.threadId]!;
  assert.equal(liveThread, lanes().find((l) => l.id === apiLane.id)?.thread);
  assert.equal(laneSummary(liveThread, apiLane, { allLanes: lanes(), now: 5_000 }).currentStep, "Edit src/api.ts");

  store.show({ kind: "usage" });
  store.openLane(id, "unknown-lane");
  assert.deepEqual(store.get().view, { kind: "usage" });
  store.openLane(id, apiLane.id);
  assert.equal(store.get().requests[id]?.followed, apiLane.threadId);
  assert.deepEqual(store.get().view, { kind: "thread", id });
});

const hostRequest = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const hostTask = "bbbb0000-bbbb-4bbb-8bbb-000000000002";
function hostPorts(overrides: Partial<NonNullable<Ports["host"]>> = {}): NonNullable<Ports["host"]> {
  return {
    state: async () => ({ supported: true, isSharing: true }),
    setSharing: async () => {},
    setMemoryPass: async () => {},
    setPolicy: async () => {},
    setAccess: async () => ({}),
    decide: async () => {},
    takeover: async () => {},
    task: async () => {},
    move: async () => { throw new Error("Unexpected move"); },
    publishPreflight: async () => ({ remoteHost: "github.com", gitHubStatus: "ready", usesSSH: false, blocker: null }),
    githubRecovery: async () => ({ remoteHost: "github.com", gitHubStatus: "notSignedIn", usesSSH: false, blocker: "signed_out" }),
    shareReview: async () => { throw new Error("Unexpected review"); },
    continueWithGuidance: async () => { throw new Error("Unexpected continuation"); },
    finalMessage: async () => { throw { reason: "messageUnavailable" }; },
    ...overrides,
  };
}

test("Team work follows a teammate's ask, acceptance and review without reading on host heartbeats", async () => {
  const mine = { id: "mine", title: "Header", state: "ready" };
  const theirs = { id: "theirs", title: "CSV export", state: "ready" };
  let reads = 0;
  let tasks: { task: string; status: string }[] = [];
  const store = createStore(ports({
    host: hostPorts({
      state: async () => ({ state: { tasks } }),
      decide: async () => { tasks = [{ task: hostTask, status: "running" }]; },
    }),
    workList: async () => ({ work: ++reads === 1 ? [mine] : [mine, { ...theirs }] }),
  }));
  await store.load();
  assert.equal(store.get().work.items.length, 1);
  store.notification("host.ask", { request: { id: hostRequest, workTitle: theirs.title } });
  await tick();
  assert.deepEqual(store.get().work.items.map(w => w.id), ["mine", "theirs"]);
  theirs.state = "in_progress";
  await store.hosting.decide(hostRequest, "accept");
  assert.equal(store.get().work.items[1]?.state, "in_progress");
  store.notification("host.state", { tasks });
  assert.equal(reads, 3);
  theirs.state = "in_review";
  store.notification("host.state", { tasks: [{ task: hostTask, status: "needsReview" }] });
  await tick();
  assert.equal(store.get().work.items[1]?.state, "in_review");
  assert.equal(reads, 4);
});

test("Team work refreshes on focus and every 30 seconds while visible, and stops on sign-out or disposal", async () => {
  const focusTarget = new EventTarget();
  const visibilityTarget = Object.assign(new EventTarget(), { visibilityState: "visible" });
  let timer: (() => void) | undefined;
  let reads = 0;
  const store = createStore(ports({
    focusTarget, workList: async () => { reads++; return { work: [] }; },
    watchTimers: {
      visibilityTarget,
      schedule(fn, ms) {
        assert.equal(ms, 30_000);
        timer = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      cancel() { timer = undefined; },
    },
  }));
  await store.load();
  timer!();
  await tick();
  focusTarget.dispatchEvent(new Event("focus"));
  await tick();
  assert.equal(reads, 3);
  visibilityTarget.visibilityState = "hidden";
  visibilityTarget.dispatchEvent(new Event("visibilitychange"));
  focusTarget.dispatchEvent(new Event("focus"));
  assert.equal(timer, undefined);
  assert.equal(reads, 3);
  visibilityTarget.visibilityState = "visible";
  visibilityTarget.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(reads, 4);
  await store.signOut();
  assert.equal(timer, undefined);
  focusTarget.dispatchEvent(new Event("focus"));
  assert.equal(reads, 4);
  store.signedIn({ signedIn: true, userId: "u2", email: null });
  await tick();
  store.dispose();
  assert.equal(timer, undefined);
  focusTarget.dispatchEvent(new Event("focus"));
  assert.equal(reads, 5);
});

test("Team work follows up a pending read once and drops results after sign-out", async () => {
  const reads: ((answer: unknown) => void)[] = [];
  const store = createStore(ports({ workList: () => new Promise(resolve => reads.push(resolve)) }));
  await store.load();
  store.notification("host.ask", { request: hostRequest });
  store.notification("host.state", { tasks: [{ task: hostTask, status: "running" }] });
  assert.equal(reads.length, 1);
  reads[0]!({ work: [] });
  await tick();
  assert.equal(reads.length, 2);
  await store.signOut();
  reads[1]!({ work: [{ id: "old", title: "Previous account", state: "ready" }] });
  await tick();
  assert.deepEqual(store.get().work.items, []);
});

test("host asks use the three host decisions once, then reconcile with the latest snapshot", async () => {
  for (const decision of ["accept", "decline", "alwaysAllow"] as const) {
    const calls: string[] = [];
    const store = createStore(ports({ host: hostPorts({ decide: async (request, answer) => { calls.push(request, answer); } }) }));
    await store.load();
    store.notification("host.state", { incoming: [{ id: hostRequest, workTitle: "CSV export" }] });
    store.notification("host.ask", { request: hostRequest });
    assert.equal(store.get().host.live.incoming.length, 1);
    assert.equal(store.get().host.live.incoming[0]?.title, "CSV export");
    const pending = store.hosting.decide(hostRequest, decision);
    assert.equal(await store.hosting.decide(hostRequest, "decline"), false);
    assert.equal(await pending, true);
    assert.equal(await store.hosting.decide(hostRequest, "accept"), false);
    assert.deepEqual(calls, [hostRequest, decision]);
  }
});

test("a declined native confirmation leaves hosting as it was, without an error", async () => {
  let sharing = false;
  const asked: string[] = [];
  const declined = { reason: "declined", message: "Nothing was changed." };
  const store = createStore(ports({ host: hostPorts({
    state: async () => ({ supported: true, isSharing: sharing }),
    setSharing: async (enabled) => { asked.push(`sharing ${enabled}`); throw declined; },
    setPolicy: async () => { asked.push("policy"); throw declined; },
    setAccess: async (share, limited, people) => { asked.push(`access ${share} ${limited} ${people.join(",")}`); throw declined; },
  }) }));
  await store.load();
  assert.equal(await store.hosting.enabled(true), false);
  assert.equal(store.get().host.enabled, false);
  assert.equal(store.get().host.error, null);
  const policy = { acceptance: "editors" as const, people: [], modes: ["auto" as const], hours: null, agentLimit: null, agent: null, model: "" };
  assert.equal(await store.hosting.policy("cccc0000-cccc-4ccc-8ccc-000000000003", policy), false);
  assert.equal(store.get().host.error, null);
  // Who may ask goes through the core, which confirms a widening natively; never the plain sharing proxy.
  assert.equal(await store.hosting.saveAccess("cccc0000-cccc-4ccc-8ccc-000000000003", { limited: false, people: ["x"] }), false);
  assert.equal(store.get().host.error, null);
  assert.equal(store.get().host.pending, null);
  assert.deepEqual(asked, ["sharing true", "policy", "access cccc0000-cccc-4ccc-8ccc-000000000003 false "]);
  // Any other refusal is still shown.
  const failing = createStore(ports({ host: hostPorts({ setSharing: async () => { throw { reason: "signedOut" }; } }) }));
  await failing.load();
  assert.equal(await failing.hosting.enabled(true), false);
  assert.notEqual(failing.get().host.error, null);
});

test("Never ask asks the core before anything starts; a no starts nothing, and a yes starts the plan with no approval", async () => {
  const asked: string[] = [];
  let yes = false;
  const p = ports({ confirmMode: async (projectId, mode) => { asked.push(`${projectId} ${mode}`); return yes; } });
  const store = createStore(p);
  await store.load();
  assert.equal(await store.confirmMode(project, "auto"), true);
  assert.deepEqual(asked, [], "other modes never ask");
  assert.equal(await store.confirmMode(project, "bypassPermissions"), false);
  const id = await store.startRequest(project, "Refunds in Bypass", "bypassPermissions");
  const before = store.get().requests[id];
  await store.approveRequest(id);
  assert.equal(store.get().requests[id], before, "a declined dialog leaves the request as it was");
  assert.ok(!p.calls.some((call) => call.startsWith("start ")));
  yes = true;
  await store.approveRequest(id);
  assert.ok(p.calls.some((call) => call.startsWith("start ") && call.includes("bypassPermissions")));
  assert.equal(asked.length, 4, "each of the page's own tries asked; a yes is remembered by the core");
  // With the core's yes, a plan of several agents starts as soon as it's there: no plan to approve. Auto starts it too, without the
  // native question, and Always Ask waits.
  const never = await store.startRequest(project, "Refunds without questions", "bypassPermissions");
  assert.equal(store.get().requests[never]!.phase, "active");
  const questions = asked.length;
  const auto = await store.startRequest(project, "Refunds in Auto", "auto");
  assert.equal(store.get().requests[auto]!.phase, "active");
  assert.equal(asked.length, questions);
  const ask = await store.startRequest(project, "Refunds in Always Ask", "alwaysAsk");
  assert.equal(store.get().requests[ask]!.phase, "awaitingApproval");
});

test("Run without asking is read from the core, and a declined turn-on changes nothing and says nothing", async () => {
  let rust = { on: false, projects: {} as Record<string, string>, agents: {} as Record<string, string> };
  let yes = false;
  const p = ports({
    runWithoutAsking: {
      state: async () => rust,
      set: async (on: boolean) => {
        if (on && !rust.on && !yes) throw { reason: "declined", message: "Nothing was changed." };
        rust = { ...rust, on };
        return rust;
      },
      override: async (target: { project: string } | { agent: string }, value: string) => {
        if ("project" in target && target.project === "gone") throw { reason: "projectMissing", message: "That project isn't in Vix Code any more." };
        const key = "project" in target ? "projects" : "agents";
        const id = "project" in target ? target.project : target.agent;
        const next = { ...rust[key] };
        if (value === "follow") delete next[id]; else next[id] = value;
        rust = { ...rust, [key]: next };
        return rust;
      },
    },
  });
  const store = createStore(p);
  await store.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.get().runWithoutAsking.on, false);
  assert.equal(await store.setRunWithoutAsking(true), null, "a no says nothing");
  assert.equal(store.get().runWithoutAsking.on, false);
  yes = true;
  assert.equal(await store.setRunWithoutAsking(true), null);
  assert.equal(store.get().runWithoutAsking.on, true);
  assert.equal(await store.setRunOverride({ project: project.id }, "alwaysAsk"), null);
  assert.equal(await store.setRunOverride({ agent: "codex" }, "auto"), null);
  assert.deepEqual(store.get().runWithoutAsking, { on: true, projects: { [project.id]: "alwaysAsk" }, agents: { codex: "auto" } });
  assert.equal(await store.setRunOverride({ project: "gone" }, "auto"), "That project isn't in Vix Code any more.");
});

test("the Bypass question goes to the core with the request's agent and whether it is a team's", async () => {
  const asked: unknown[][] = [];
  const p = ports({ confirmMode: async (...args) => { asked.push(args); return true; } });
  const store = createStore(p);
  await store.load();
  await store.confirmMode(project, "bypassPermissions", "codex");
  await store.confirmMode(project, "bypassPermissions", null, true);
  assert.deepEqual(asked, [[project.id, "bypassPermissions", "codex", false], [project.id, "bypassPermissions", "claudeCode", true]]);
});

test("takeover reports progress, lets Bridge keep hosting after a failure, and reminds on success", async () => {
  let takeover = true;
  let fail = true;
  const store = createStore(ports({ host: hostPorts({
    state: async () => ({ supported: true, takeover }),
    takeover: async () => { if (fail) throw { reason: "bridgeRunning" }; takeover = false; },
    setSharing: async enabled => { assert.equal(enabled, false); takeover = false; },
  }) }));
  await store.load();
  assert.ok(store.get().host.takeover);
  const attempt = store.hosting.takeover(true);
  assert.equal(store.get().host.pending, "takeover");
  assert.equal(await attempt, false);
  assert.match(store.get().host.error!, /Bridge is still running/);
  await store.hosting.takeover(false);
  assert.equal(store.get().host.takeover, false);
  assert.equal(store.get().host.reminder, false);
  store.notification("host.takeover", {});
  assert.ok(store.get().host.takeover);
  fail = false;
  assert.equal(await store.hosting.takeover(true), true);
  assert.equal(store.get().host.reminder, true);
  assert.equal(store.get().host.error, null);
});

test("publish recovery runs fixed recovery action and rechecks preflight cleanly", async () => {
  const calls: string[] = [];
  let signedIn = false;
  const store = createStore(ports({
    host: hostPorts({
      githubRecovery: async (task, action) => {
        calls.push(`recover:${task}:${action}`);
        signedIn = true;
        return { remoteHost: "github.com", gitHubStatus: "notSignedIn", usesSSH: false, blocker: "signed_out" };
      },
      publishPreflight: async (task) => {
        calls.push(`check:${task}`);
        return signedIn
          ? { remoteHost: "github.com", gitHubStatus: "ready", usesSSH: false, blocker: null }
          : { remoteHost: "github.com", gitHubStatus: "notSignedIn", usesSSH: false, blocker: "signed_out" };
      },
    }),
  }));
  await store.load();
  store.notification("host.state", {
    online: true,
    tasks: [{ task: hostTask, title: "CSV export", status: "needsReview", publishHoldup: "signed_out" }],
    publishHoldups: { [hostTask]: "signed_out" },
  });
  assert.equal(await store.hosting.recoverPublish(hostTask, "signIn"), true);
  const checked = await store.hosting.checkPublish(hostTask);
  assert.equal(checked?.gitHubStatus, "ready");
  assert.equal(checked?.blocker, null);
  assert.equal(store.get().host.preflights[hostTask]?.gitHubStatus, "ready");
  assert.deepEqual(calls, [`recover:${hostTask}:signIn`, `check:${hostTask}`]);
});

test("late reads do not replace asks, sign-out drops hosted work and ignores later notifications", async () => {
  const store = createStore(ports({ host: hostPorts() }));
  await store.load();
  const read = store.hosting.refresh();
  store.notification("host.ask", { request: { id: hostRequest, workTitle: "CSV export" } });
  await read;
  assert.equal(store.get().host.live.incoming[0]?.title, "CSV export");
  store.notification("host.error", { reason: "hostBusy", message: "ignore this" });
  assert.match(store.get().host.error!, /Another app/);
  await store.signOut();
  store.notification("host.ask", { request: hostRequest });
  assert.equal(store.get().host.live.incoming.length, 0);
  assert.equal(store.get().host.error, null);
});

const pullRequest = { number: 76, url: "https://github.com/example/app/pull/76", branch: "vixentio/refund-123abc" };
const ready = {
  gitHubStatus: "ready", branch: pullRequest.branch, requiredChecks: ["Unit tests"],
  files: [{ path: "refund.ts", change: "modified", added: 3, removed: 1 }],
};

type Publishing = NonNullable<Ports["publishing"]>;
function withPublishing(overrides: Partial<Publishing> = {}) {
  return createStore(ports({ publishing: {
    preflight: async () => ready,
    recover: async () => {},
    publish: async () => pullRequest,
    fileDiff: async (_, path) => ({ path, diff: "+refund", added: 1, removed: 0 }),
    open: async () => {},
    ...overrides,
  } }));
}

test("review waits for all lanes, shows integrated changes and submits only writers in plan order", async () => {
  const submits: Parameters<Publishing["publish"]>[] = [];
  const links: string[] = [];
  const store = withPublishing({
    preflight: async (threads) => {
      assert.deepEqual(threads, ["t2", "t3"]);
      return ready;
    },
    publish: async (...args) => { submits.push(args); return pullRequest; },
    open: async (url) => { links.push(url); },
  });
  const id = await store.startRequest(project, "Refund an order", "auto");
  await store.approveRequest(id);
  const current = () => store.get().requests[id]!;
  for (const [thread, text] of [["t3", "API changed"], ["t2", "Dialog added"]]) {
    store.notification("thread.activity", { thread, kind: "narration", text });
    store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  }
  await store.review(id);
  assert.equal(current().publication, undefined);
  store.notification("thread.task", { thread: "t4", status: "complete", files: 0 });
  await store.review(id);
  store.follow(id, "t2");
  assert.deepEqual(store.get().view, { kind: "thread", id, review: true });
  assert.equal(current().publication?.title, "Refunds");
  assert.equal(current().publication?.body, "Split the work across three agents.\n\n- Dialog: Dialog added\n- API: API changed");
  assert.deepEqual(current().publication?.requiredChecks, ["Unit tests"]);
  assert.equal((await store.requestFileDiff(id, "refund.ts")).diff, "+refund");
  await assert.rejects(store.requestFileDiff(id, "unrelated"));
  const draft = { title: "Refund orders", body: "Recompute VAT.", draft: true };
  store.editPublication(id, draft);
  store.closeReview();
  await store.review(id);
  const result = store.publish(id);
  await store.publish(id);
  store.show({ kind: "new" });
  await result;
  await store.publish(id);
  assert.deepEqual(submits, [[["t2", "t3"], draft]]);
  assert.equal(store.get().view.kind, "new");
  assert.equal(summariseRequest(current()).state.word, "Published");
  assert.deepEqual(needsYouItems(current()), []);
  await store.openPullRequest(id);
  assert.deepEqual(links, [pullRequest.url]);
});

test("a single lane retains edits through recovery, permission prompts and retry", async () => {
  let blocker: string | null = "signed_out";
  let attempts = 0;
  let recovered = false;
  const store = withPublishing({
    preflight: async () => blocker ? { blocker, gitHubStatus: "notSignedIn" } : ready,
    recover: async (ids, action) => {
      assert.deepEqual(ids, ["t1"]);
      assert.equal(action, "signIn");
      recovered = true;
      blocker = null;
    },
    publish: async (threads, details) => {
      attempts++;
      assert.deepEqual(threads, ["t1"]);
      assert.equal(details.body, "Edited");
      if (attempts === 1) {
        store.notification("thread.task", { thread: "t1", status: "complete", state: "accepted", files: 1 });
        assert.equal(summariseRequest(store.get().requests.t1!).state.word, "Publishing");
        store.notification("thread.question", { thread: "t1", question: "q", summary: "Push?" });
        assert.equal(summariseRequest(store.get().requests.t1!).state.word, "Needs you");
        assert.equal(needsYouItems(store.get().requests.t1!)[0]?.kind, "permission");
        store.notification("thread.questionResolved", { question: "q" });
        throw { reason: "publishFailed", message: "Denied" };
      }
      return pullRequest;
    },
  });
  const id = await store.startThread(project, "Edit text", "alwaysAsk");
  const publication = () => store.get().requests[id]?.publication;
  store.notification("thread.activity", { thread: id, kind: "narration", text: "Changed the greeting" });
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  assert.equal(publication()?.status, "blocked");
  assert.equal(publication()?.title, "Edit text");
  assert.equal(publication()?.body, "Changed the greeting");
  store.editPublication(id, { body: "Edited" });
  await store.publish(id);
  assert.equal(attempts, 0);
  await store.recoverPublish(id, "signIn");
  assert.ok(recovered);
  await store.checkPublish(id);
  await store.publish(id);
  assert.equal(publication()?.error, "Denied");
  assert.equal(summariseRequest(store.get().requests.t1!).state.word, "Needs review");
  assert.equal(needsYouItems(store.get().requests.t1!)[0]?.kind, "review");
  await store.checkPublish(id);
  await store.publish(id);
  assert.equal(publication()?.status, "published");
  assert.equal(attempts, 2);
});

test("a published lane takes a follow-up, and Publish adds it to the same pull request", async () => {
  const roundFiles = [{ path: "refund.ts", change: "modified", added: 2, removed: 1 }];
  const submits: Parameters<Publishing["publish"]>[] = [];
  const steers: string[] = [];
  let round = 0;
  let moved = false;
  const store = createStore(ports({
    steer: async (thread, text) => { steers.push(`${thread} ${text}`); return {}; },
    publishing: {
      preflight: async () => round ? { ...ready, files: roundFiles, pullRequest: { number: 76, url: pullRequest.url } } : ready,
      recover: async () => {},
      publish: async (...args) => {
        submits.push(args);
        if (moved) throw { reason: "remoteBranchMoved", message: "The branch changed on GitHub, so nothing was added to the pull request." };
        return { ...pullRequest, head: `c${round + 1}`, commits: round + 1 };
      },
      fileDiff: async (_, path) => ({ path, diff: "+refund", added: 1, removed: 0 }),
      open: async () => {},
    },
  }));
  const id = await store.startThread(project, "Refund part of an order", "auto");
  const request = () => store.get().requests[id]!;
  const publication = () => request().publication!;
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.publish(id);
  assert.equal(publication().pullRequest?.head, "c1");
  store.notification("thread.task", { thread: id, status: "complete", state: "accepted", files: 1 });

  // An older engine, or Windows, keeps the published lane's turn finished.
  assert.equal(await store.steer(id, "Fix the failing check"), false);
  assert.deepEqual(steers, []);
  store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available" } });
  assert.equal(await store.steer(id, "Fix the failing check"), true);
  assert.deepEqual(steers, [`${id} Fix the failing check`]);
  assert.equal(publication().followUp, true);
  assert.equal(publication().status, "published");
  assert.equal(publication().pullRequest?.number, 76);
  store.notification("thread.task", { thread: id, status: "applying", state: "refining", files: 1 });
  assert.notEqual(summariseRequest(request()).state.word, "Published");
  assert.equal(followUpWords(publication()), "A follow-up is under way. When it’s done, publish it here to add one commit to pull request #76.");
  // Nothing goes to the pull request before the round's own preflight.
  await store.publish(id);
  assert.equal(submits.length, 1);

  round = 1;
  store.notification("thread.activity", { thread: id, kind: "narration", text: "Fixed the check in refund.ts." });
  store.notification("thread.task", { thread: id, status: "needsReview", state: "readyForReview", files: 1, added: 2, removed: 1 });
  assert.ok(followUpDue(request()));
  assert.equal(needsYouItems(request())[0]?.kind, "review");
  await store.checkPublish(id);
  assert.ok(followUpReady(publication()));
  assert.equal(publication().title, "Refund part of an order");
  assert.equal(followUpWords(publication()), "Adds 1 changed file to pull request #76 as one commit.");
  // A revert in Review the engine hasn't recorded yet holds the follow-up too: Publish would add the old patch.
  store.checkpoints.reverting(id, true);
  await store.publish(id);
  assert.equal(submits.length, 1);
  store.checkpoints.reverting(id, false);
  store.editPublication(id, { title: "Something else" });
  assert.equal(publication().title, "Refund part of an order");
  await store.publish(id);
  assert.equal(submits.length, 2);
  assert.deepEqual(submits[1]![0], [id]);
  // The new commit says what the round did; the first one was the description itself.
  assert.equal(submits[1]![1].note, "Fixed the check in refund.ts.");
  assert.ok(!("note" in submits[0]![1]));
  assert.deepEqual(publication().pullRequest, { ...pullRequest, head: "c2", commits: 2 });
  assert.equal(publication().followUp, undefined);
  assert.equal(publication().status, "published");
  store.notification("thread.task", { thread: id, status: "complete", state: "accepted", files: 1 });
  assert.equal(summariseRequest(request()).state.word, "Published");
  assert.deepEqual(needsYouItems(request()), []);

  // Someone else pushed to the branch: the engine refuses, and the pull request stays as it was.
  assert.equal(await store.steer(id, "And the review comment"), true);
  store.notification("thread.task", { thread: id, status: "needsReview", state: "readyForReview", files: 1, added: 4, removed: 1 });
  await store.checkPublish(id);
  moved = true;
  await store.publish(id);
  assert.equal(publication().status, "failed");
  assert.equal(publication().error, "The branch changed on GitHub, so nothing was added to the pull request.");
  assert.equal(publication().pullRequest?.head, "c2");
  assert.equal(publication().followUp, true);
});

test("a follow-up that changed nothing ends as published, though the engine closes the turn a moment later", async () => {
  let published = false, unfinished = 2, asked = 0;
  const store = createStore(ports({
    steer: async () => ({}),
    watchTimers: { schedule: (fn) => { queueMicrotask(fn); return 0 as unknown as ReturnType<typeof setTimeout>; }, cancel: () => {} },
    publishing: {
      preflight: async () => {
        if (!published) return ready;
        asked++;
        if (unfinished-- > 0) throw { reason: "upstreamUnfinished", message: "An earlier agent hasn't finished." };
        return { ...ready, files: [], pullRequest: { number: 76, url: pullRequest.url } };
      },
      recover: async () => {},
      publish: async () => { published = true; return { ...pullRequest, head: "c1", commits: 1 }; },
      fileDiff: async (_, path) => ({ path, diff: "+refund", added: 1, removed: 0 }),
      open: async () => {},
    },
  }));
  const id = await store.startThread(project, "Refund part of an order", "auto");
  const request = () => store.get().requests[id]!;
  store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available" } });
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.publish(id);
  await store.steer(id, "Take a picture");
  store.notification("thread.task", { thread: id, status: "needsReview", state: "readyForReview", files: 1 });
  await store.checkPublish(id);
  assert.equal(asked, 3);
  assert.equal(request().publication?.status, "published");
  assert.equal(request().publication?.followUp, undefined);
  assert.equal(request().publication?.pullRequest?.number, 76);
  assert.equal(summariseRequest(request()).state.word, "Published");
  assert.deepEqual(needsYouItems(request()), []);
  // One that never closes still says so.
  await store.steer(id, "And another");
  store.notification("thread.task", { thread: id, status: "needsReview", state: "readyForReview", files: 1 });
  unfinished = 100;
  await store.checkPublish(id);
  assert.equal(request().publication?.status, "failed");
});

test("a follow-up the engine refuses leaves the published request as it was", async () => {
  const store = createStore(ports({
    steer: async () => { throw { reason: "wrongState", message: "The change has already been accepted for publishing." }; },
    publishing: {
      preflight: async () => ready, recover: async () => {}, publish: async () => pullRequest,
      fileDiff: async (_, path) => ({ path, diff: "", added: 0, removed: 0 }), open: async () => {},
    },
  }));
  store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available" } });
  const id = await store.startThread(project, "Edit text", "auto");
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.publish(id);
  store.notification("thread.task", { thread: id, status: "complete", state: "accepted", files: 1 });
  const published = store.get().requests[id]!.publication;
  assert.equal(await store.steer(id, "Fix it"), false);
  assert.deepEqual(store.get().requests[id]!.publication, published);
});

test("unrecognized preflight answers and integration conflicts never enable publishing", async () => {
  let checked = false;
  const store = withPublishing({
    preflight: async () => {
      if (checked) throw { reason: "integrationConflict", files: ["orders.ts"], message: "Changes conflict." };
      checked = true;
      return { gitHubStatus: "ready", blocker: "unknown" };
    },
  });
  const id = await store.startThread(project, "Edit orders", "auto");
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  assert.equal(store.get().requests[id]?.publication?.status, "failed");
  await store.checkPublish(id);
  await store.publish(id);
  assert.deepEqual(store.get().requests[id]?.publication?.conflicts, ["orders.ts"]);
  assert.equal(store.get().requests[id]?.publication?.status, "failed");
});

test("a project on a host Publish doesn't work with keeps its review, says so, and can be checked again", async () => {
  let moved = false;
  const store = withPublishing({
    preflight: async () => {
      if (moved) return ready;
      throw { reason: "unsupportedHost", message: "This project is on Bitbucket." };
    },
  });
  const id = await store.startThread(project, "Edit the greeting", "auto");
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  const publication = store.get().requests[id]?.publication;
  assert.deepEqual([publication?.status, publication?.error], ["unavailable", "This project is on Bitbucket."]);
  await store.publish(id);
  assert.equal(store.get().requests[id]?.publication?.status, "unavailable");
  moved = true;
  await store.checkPublish(id);
  assert.deepEqual([store.get().requests[id]?.publication?.status, store.get().requests[id]?.publication?.error], ["ready", undefined]);
});

test("a late check cannot restore a review after steering and recovery can discover a ready CLI", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => { finish = resolve; });
  let calls = 0;
  const store = withPublishing({
    preflight: async () => ++calls === 1 ? { blocker: "github_cli_missing", gitHubStatus: "notInstalled" } : pending,
    recover: async () => ready,
  });
  const id = await store.startThread(project, "Edit the greeting", "auto");
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.recoverPublish(id, "installCli");
  assert.equal(store.get().requests[id]?.publication?.status, "ready");
  const check = store.checkPublish(id);
  store.closeReview();
  await store.steer(id, "Change the greeting again");
  finish(ready);
  await check;
  assert.equal(store.get().requests[id]?.publication, undefined);
});

const sourceRun = "cccc0000-cccc-4ccc-8ccc-000000000001";
const nextRun = "cccc0000-cccc-4ccc-8ccc-000000000002";
const share = "dddd0000-dddd-4ddd-8ddd-000000000001";
const teamProject = "dddd0000-dddd-4ddd-8ddd-000000000002";
const user = "eeee0000-eeee-4eee-8eee-000000000001";
const author = "eeee0000-eeee-4eee-8eee-000000000002";
const suggestion = { id: hostRequest, revision: 1, seq: 1, kind: "guidance", status: "received",
  run: sourceRun, author, authorName: "Jun", body: "Move to cloud" };
const task = { run: sourceRun, task: hostTask, title: "Update billing", share, work: hostRequest,
  teamProject, status: "applying", projectName: "Web" };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function movingStore(
  move: NonNullable<Ports["host"]>["move"],
  enabled = true,
  instructions: unknown[] = [],
) {
  const store = createStore(ports({
    accountState: async () => ({ signedIn: true, userId: user, email: null }),
    host: hostPorts({ state: async () => ({ supported: true, moveSupported: true, isSharing: true, state: { tasks: [task] } }), move }),
    sharing: async (action) => {
      switch (action) {
        case "teamProjects": return { projects: [{ share, project: teamProject, name: "Web", teamTitle: "Acme", role: "editor" }] };
        case "cloudProjectRead": return { project: { enabled, available: true, share, projectID: teamProject, defaultCapMilli: 350_000 } };
        case "steerSnapshot": return { steering: { work: hostRequest, instructions, authority: {}, workRevision: 2 } };
        case "runSnapshot": return { runs: [{ id: nextRun, work: hostRequest, state: "running", revision: 5, hostKind: "cloud" }] };
        case "runEvents": return { events: [] };
        case "runQuestionsRead": return { questions: { open: [] } };
        default: return {};
      }
    },
  }));
  await store.load();
  await tick();
  store.show({ kind: "hosted", id: hostTask });
  return store;
}

test("the consent card only opens after a positive cloud answer and sleep is opt-in", async t => {
  const refused = await movingStore(async () => assert.fail(), false);
  const store = await movingStore(async () => assert.fail());
  t.after(() => { refused.dispose(); store.dispose(); });
  refused.moving.open(hostTask);
  assert.deepEqual(refused.get().moves.consent, []);
  store.notification("host.willSleep", {});
  assert.deepEqual(store.get().moves.consent, []);
  store.moving.setSleep(true);
  store.notification("host.willSleep", {});
  assert.deepEqual(store.get().moves.consent, [hostTask]);
  assert.equal(store.get().moves.options[hostTask]?.capMilli, 350_000);
  store.moving.close();
  assert.deepEqual(store.get().moves.consent, []);
  store.notification("host.state", { tasks: [{ ...task, status: "stopped" }] });
  store.notification("host.willSleep", {});
  assert.deepEqual(store.get().moves.consent, []);
});

test("a teammate’s pending request is scoped to this run and agent and never consents", async t => {
  const store = await movingStore(async () => assert.fail(), true, [
    suggestion, { ...suggestion, run: nextRun }, { ...suggestion, agent: nextRun },
    { ...suggestion, author: user }, { ...suggestion, author: undefined }, { ...suggestion, status: "rejected" },
    { ...suggestion, body: "We could Move to cloud" },
  ]);
  t.after(() => store.dispose());
  assert.deepEqual(store.get().moves.asks, [{ author: "Jun", id: hostRequest, task: hostTask, declineRevision: null }]);
  assert.deepEqual(store.get().moves.consent, []);
  store.moving.dismiss(hostRequest);
  assert.deepEqual(store.get().moves.asks, []);
});

test("a replacement run cannot inherit an open consent card", async t => {
  const store = await movingStore(async () => assert.fail());
  t.after(() => store.dispose());
  store.moving.open(hostTask);
  assert.deepEqual(store.get().moves.consent, [hostTask]);
  store.notification("host.state", { tasks: [{ ...task, run: nextRun }] });
  await tick();
  assert.deepEqual(store.get().moves.consent, []);
  await store.moving.confirm(true);
});

test("only activation changes the host, then normal cloud watching takes over", async t => {
  let resolve!: (value: { run: string }) => void;
  const activation = new Promise<{ run: string }>(done => { resolve = done; });
  const calls: unknown[] = [];
  const store = await movingStore(async (...args) => { calls.push(args); return activation; });
  t.after(() => store.dispose());
  await store.moving.confirm(false);
  store.moving.open(hostTask);
  const pending = store.moving.confirm(true);
  await store.moving.confirm(true);
  assert.deepEqual(calls, [[hostTask, true, 350_000, sourceRun]]);
  assert.equal(store.get().host.live.tasks[0]?.id, hostTask);
  assert.equal(store.get().view.kind, "hosted");
  resolve({ run: nextRun });
  await pending;
  await tick();
  assert.deepEqual(store.get().view, { kind: "thread", id: nextRun });
  assert.equal(store.get().threads[nextRun]?.cloud?.revision, 5);
  assert.equal(store.get().threads[nextRun]?.cloud?.work, hostRequest);
  store.notification("host.state", { tasks: [task] });
  assert.deepEqual(store.get().host.live.tasks, []);
});

test("a refusal keeps this Mac and shows fixed words, never a server message", async t => {
  const store = await movingStore(async (_task, history) => {
    assert.equal(history, false);
    throw { reason: "moveSecrets", message: "untrusted words" };
  });
  t.after(() => store.dispose());
  store.moving.open(hostTask);
  await store.moving.confirm(false);
  assert.equal(store.get().host.live.tasks[0]?.id, hostTask);
  assert.equal(store.get().moves.errors[hostTask], "The safety scan found a possible secret. Remove it before moving this agent.");
  assert.equal(store.get().view.kind, "hosted");
});


test("signing out while activation is in flight cannot open another account’s lane", async t => {
  let resolve!: (value: { run: string }) => void;
  const activation = new Promise<{ run: string }>(done => { resolve = done; });
  const store = await movingStore(() => activation, true, [suggestion]);
  t.after(() => store.dispose());
  store.moving.setSleep(true);
  store.moving.open(hostTask);
  const pending = store.moving.confirm(true);
  await store.signOut();
  resolve({ run: nextRun });
  await pending;
  assert.equal(store.get().moves.pending, false);
  assert.equal(store.get().moves.offerOnSleep, false);
  assert.deepEqual(store.get().moves.asks, []);
  assert.deepEqual(store.get().threads, {});
});

function environmentFake() {
  const calls: string[] = [];
  let digest = "a".repeat(64);
  let trusted = "";
  let now = 100;
  const fake = ports({
    environments: {
      inspect: async () => ({ file: { sha256: digest, include: [], devCommand: "npm run dev", devPort: 3000 }, trusted: digest === trusted }),
      trust: async (id, sha) => {
        calls.push("trust " + id);
        if (sha !== digest) throw { reason: "projectFileChanged", message: "File changed" };
        trusted = sha;
      },
      start: async id => { calls.push("start dev " + id); },
      stop: async id => { calls.push("stop dev " + id); },
      archive: async id => { calls.push("archive " + id); },
      open: async id => { calls.push("open " + id); },
    },
    start: async (_id, _project, _instruction, _mode, _after, _name, sha) => { calls.push("start lane " + (sha ?? "plain")); },
    now: () => now,
  });
  const store = createStore(fake);
  return {
    store, calls, fake, change: () => { digest = "b".repeat(64); },
    decide: (trust: boolean) => store.environment.decide(store.get().environments.prompts[0]!, trust),
    notify: (thread: string, state: string) => store.notification("environment.state", { thread, state, port: 41000 }),
    advance: () => { now += 15 * 60_000; store.environment.tick(); },
  };
}

test("approval is scoped to exact bytes and asked again on a change during confirmation", async () => {
  const { store, calls, decide, change } = environmentFake();
  await store.startThread(project, "Work", "auto");
  assert.deepEqual(calls, []);
  change();
  await decide(true);
  assert.equal(store.get().environments.prompts[0]?.file.sha256, "b".repeat(64));
  assert.deepEqual(calls, ["trust p1"]);
  await decide(true);
  await store.startThread(project, "More", "auto");
  assert.deepEqual(calls, ["trust p1", "trust p1", "start lane " + "b".repeat(64), "start lane " + "b".repeat(64)]);
});

test("a server found in the copy itself gets the Dev server row, and starts again without a question", async () => {
  const { store, calls, fake, notify } = environmentFake();
  fake.environments!.inspect = async () => ({ trusted: false });
  const id = await store.startThread(project, "Work", "auto");
  notify(id, "stopped");
  assert.equal(store.get().environments.lanes[id]?.configured, false);
  await store.environment.start(id);
  assert.ok(!calls.includes("start dev " + id), "none is known yet");
  notify(id, "starting");
  notify(id, "running");
  assert.equal(store.get().environments.lanes[id]?.configured, true);
  notify(id, "stopped");
  await store.environment.start(id);
  assert.deepEqual(calls.filter((call) => call.startsWith("start dev")), ["start dev " + id]);
  assert.deepEqual(store.get().environments.prompts, []);
  assert.equal(store.get().environments.lanes[id]?.configured, true);
});

test("Never ask raises no trust card: the agent starts without the project's setup file, its lane says so, and the dev server still asks", async () => {
  const { store, calls, notify, decide } = environmentFake();
  const id = await store.startThread(project, "Work", "bypassPermissions");
  assert.deepEqual(store.get().environments.prompts, []);
  assert.deepEqual(calls, ["start lane plain"]);
  const told = () => store.get().threads[id]!.items.filter((item) => item.kind === "notice" && item.text.includes("setup file")).length;
  assert.equal(told(), 1);
  // Starting the dev server is the person's own click, so it asks as before; once trusted, a new lane uses the file.
  notify(id, "stopped");
  await store.environment.start(id);
  assert.equal(store.get().environments.prompts.length, 1);
  await decide(true);
  calls.length = 0;
  const next = await store.startThread(project, "More", "bypassPermissions");
  assert.deepEqual(calls, ["start lane " + "a".repeat(64)]);
  assert.ok(!store.get().threads[next]!.items.some((item) => item.kind === "notice" && item.text.includes("setup file")));
});

test("Not now starts plain copies and subsequent dev action asks for trust", async () => {
  const { store, calls, notify, decide } = environmentFake();
  const id = await store.startRequest(project, "Work", "auto");
  await store.approveRequest(id);
  assert.equal(store.get().environments.prompts.length, 1);
  await decide(false);
  assert.deepEqual(calls, ["start lane plain", "start lane plain"]);
  const thread = store.get().requests[id]!.lanes.find(lane => lane.started)!.threadId;
  notify(thread.toUpperCase(), "stopped");
  await store.environment.start(thread);
  await decide(false);
  assert.equal(calls.length, 2);
  await store.environment.start(thread);
  await decide(true);
  assert.deepEqual(calls.slice(2), ["trust p1", "start dev " + thread]);
});

test("a no to what a changed start would run leaves the server stopped and says nothing", async () => {
  const { store, fake, notify, decide } = environmentFake();
  const id = await store.startThread(project, "Work", "auto");
  await decide(true);
  const thread = Object.keys(store.get().threads)[0] ?? id;
  notify(thread, "stopped");
  for (const [reason, shown] of [["declined", undefined], ["startNeedsYou", "The scripts aren’t the project’s own."]] as const) {
    fake.environments!.start = async () => { throw { reason, message: "The scripts aren’t the project’s own." }; };
    await store.environment.start(thread);
    assert.equal(store.get().environments.lanes[thread]!.error, shown);
    assert.equal(store.get().environments.lanes[thread]!.busy, false);
  }
});

test("only idle opted-in servers hibernate and wake goes through trust", async () => {
  const { store, calls, notify, decide, advance, change } = environmentFake();
  const id = await store.startThread(project, "Work", "auto");
  await decide(true);
  notify(id, "running");
  store.environment.setIdle(id, true);
  advance();
  assert.equal(calls.length, 2);
  store.notification("thread.task", { thread: id, status: "complete" });
  advance();
  await Promise.resolve();
  assert.equal(calls.at(-1), "stop dev " + id);
  notify(id, "stopped");
  assert.equal(store.get().environments.lanes[id]?.hibernating, true);
  change();
  store.environment.activity(id);
  await Promise.resolve();
  assert.equal(store.get().environments.prompts.length, 1);
  await decide(true);
  assert.equal(calls.at(-1), "start dev " + id);
  notify(id, "running");
  await store.environment.open(id);
  assert.equal(calls.at(-1), "open " + id);
  await store.environment.stop(id);
  notify(id, "stopped");
  store.environment.activity(id);
  assert.equal(store.get().environments.lanes[id]?.hibernating, false);
  assert.equal(calls.at(-1), "stop dev " + id);
});

test("bad project files fail closed and Stop all cancels pending trust", async () => {
  const { store, fake, calls } = environmentFake();
  const id = await store.startThread(project, "Work", "auto");
  const prompt = store.get().environments.prompts[0]!;
  await store.stopAll(id);
  await store.environment.decide(prompt, true);
  fake.environments!.inspect = async () => { throw { reason: "invalidProjectFile", message: "Invalid project file" }; };
  const failed = await store.startThread(project, "Work", "auto");
  assert.equal(store.get().threads[failed]?.items.at(-1)?.kind, "notice");
  assert.deepEqual(calls, []);
});

test("publishing retires the server, removes pending dev trust and ignores late events", async () => {
  const { store, calls, fake, decide, notify, change } = environmentFake();
  fake.publishing = {
    preflight: async () => ready, publish: async () => pullRequest,
    recover: async () => {}, open: async () => {}, fileDiff: async (_, path) => ({ path, added: 1, removed: 0 }),
  };
  const id = await store.startThread(project, "Work", "auto");
  await decide(true);
  notify(id, "stopped");
  change();
  await store.environment.start(id);
  assert.equal(store.get().environments.prompts.length, 1);
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.publish(id);
  assert.equal(calls.at(-1), "archive " + id);
  notify(id, "running");
  assert.deepEqual(store.get().environments, { lanes: {}, prompts: [] });
});

test("a file changed between native approval and lane launch asks again before retrying", async () => {
  const { store, fake, change, decide } = environmentFake();
  const id = await store.startThread(project, "Work", "auto");
  const start = fake.start;
  fake.start = async () => {
    fake.start = start;
    change();
    throw { reason: "projectFileChanged", message: "File changed" };
  };
  await decide(true);
  assert.equal(store.get().threads[id], undefined);
  assert.equal(store.get().environments.prompts[0]?.file.sha256, "b".repeat(64));
  store.engineStatus({ state: "restarting", message: null });
  await decide(true);
  assert.equal(store.get().threads[id]?.id, id);
});

// A thread in a team project is the team's request (design § 7).
const teamShare = "11111111-1111-4111-8111-111111111111";
const teamProjectID = "22222222-2222-4222-8222-222222222222";

function teamPorts(stored: Map<string, string> = new Map()) {
  const teams: unknown[] = [];
  const fake = ports({
    sharing: async (action) => action === "teamProjects"
      ? { projects: [{ share: teamShare, project: teamProjectID, name: "acme-web", teamTitle: "Acme", role: "editor", localProjectIds: ["p1"] }] }
      : {},
    preferences: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    planRequest: async () => gateway({ status: "one_agent", agents: [], title: "Header", summary: "Fix the header.", read_only: false }),
    start: async (thread, _project, _instruction, _mode, _after, _agent, _trusted, team) => { teams.push({ thread, team }); return {}; },
  });
  return { fake, teams, stored };
}

test("Team work refreshes when a local request is shared and when the run ends", async (t) => {
  const { fake } = teamPorts();
  let reads = 0;
  fake.workList = async () => { reads++; return { work: [] }; };
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  const thread = await store.startRequest(project, "Fix the header", "auto");
  store.notification("thread.team", { thread, kind: "shared" });
  await tick();
  assert.equal(reads, 2);
  store.notification("thread.task", { thread, status: "running" });
  assert.equal(reads, 2);
  store.notification("thread.task", { thread, status: "needsReview" });
  await tick();
  store.notification("thread.task", { thread, status: "needsReview" });
  assert.equal(reads, 3);
});

test("a matched team project's request is shared by default and shows its mark and the team's answers", async (t) => {
  const { fake, teams } = teamPorts();
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  assert.equal(store.get().shareRequests.p1, true);
  const id = await store.startRequest(project, "Fix the header\nUse the brand colour", "auto");
  assert.deepEqual(teams, [{ thread: id, team: { share: teamShare, project: teamProjectID, work: id, title: "Fix the header", lanes: 1 } }]);
  assert.deepEqual(teamVisibility(store.get().requests[id]!), { tone: "pending", text: "Sharing with Acme" });

  store.notification("thread.team", { thread: id, kind: "shared", work: id, share: teamShare });
  assert.deepEqual(teamVisibility(store.get().requests[id]!), { tone: "shared", text: "Visible to Acme" });
  store.notification("thread.team", { thread: id, kind: "answer", text: "Allowed from the web: Edit hello.txt" });
  store.notification("thread.team", { thread: id, kind: "steer", text: "Keep it short" });
  const notices = store.get().threads[id]!.items.flatMap((item) => item.kind === "notice" ? [item.text] : []);
  assert.deepEqual(notices, ["Team answer · Allowed from the web: Edit hello.txt", "Team guidance · Keep it short"]);

  store.show({ kind: "new" });
  store.openWork({ id, share: teamShare, title: "Fix the header", state: "in_progress", projectName: "acme-web", teamTitle: "Acme", updatedAt: "" });
  assert.deepEqual(store.get().view, { kind: "thread", id });
});

test("a team lane says what it started with, and its memory pass while it runs and what it used", async (t) => {
  const { fake } = teamPorts();
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  const id = await store.startRequest(project, "Fix the header", "auto");
  const notices = () => store.get().threads[id]!.items.flatMap((item) => item.kind === "notice" ? [item.text] : []);
  store.notification("thread.team", { thread: id, kind: "context", given: { memory: 0, personal: 0, specs: 0, instructions: 0, skills: 0 } });
  assert.deepEqual(notices(), []);
  store.notification("thread.team", { thread: id, kind: "context", given: { memory: 12, personal: 0, specs: 0, instructions: 1, skills: 3 } });
  assert.deepEqual(notices(), ["Started with 12 team memories, the team’s instructions and 3 skills."]);

  store.notification("thread.team", { thread: id, kind: "memoryPass", state: "started" });
  assert.equal(store.get().threads[id]!.memoryPass, true);
  store.notification("thread.team", { thread: id, kind: "memoryPass", state: "ended", costUSD: 0.0123, durationMs: 14_200 });
  assert.equal(store.get().threads[id]!.memoryPass, undefined);
  assert.equal(notices().at(-1), "Read this work once more for the team’s memory in 14.2s. Claude reported $0.01.");

  // The engine went away: the pass went with it, and nothing says it still runs.
  store.notification("thread.team", { thread: id, kind: "memoryPass", state: "started" });
  store.engineStatus({ state: "restarting", message: null });
  assert.equal(store.get().threads[id]!.memoryPass, undefined);
});

test("the memory pass switch is Rust's, read back after it changes, and says when it couldn't", async (t) => {
  let on = true;
  const asked: boolean[] = [];
  const store = createStore(ports({ host: hostPorts({
    state: async () => ({ memoryPassSupported: true, memoryPass: on }),
    setMemoryPass: async (next: boolean) => { asked.push(next); if (asked.length > 1) throw { reason: "storage" }; on = next; },
  }) }));
  t.after(() => store.dispose());
  await store.load();
  assert.deepEqual([store.get().host.memoryPassSupported, store.get().host.memoryPass], [true, true]);
  assert.equal(await store.hosting.memoryPass(false), null);
  assert.equal(store.get().host.memoryPass, false);
  assert.match((await store.hosting.memoryPass(true))!, /couldn’t save/);
  assert.equal(store.get().host.memoryPass, false);
  assert.deepEqual(asked, [false, true]);
});

test("turning sharing off keeps a project's requests local and is remembered for it", async (t) => {
  const { fake, teams, stored } = teamPorts();
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  store.setShareRequests("p1", false);
  assert.equal(stored.get("vix.shareRequests.u1.p1"), "no");
  const id = await store.startRequest(project, "Fix the header", "auto");
  assert.deepEqual(teams, [{ thread: id, team: undefined }]);
  assert.equal(store.get().requests[id]?.localTeam, undefined);

  const again = createStore(teamPorts(stored).fake);
  t.after(() => again.dispose());
  await again.load();
  await again.loadTeams();
  assert.equal(again.get().shareRequests.p1, false);
});

test("a refusal shows one plain line, keeps the lane running and leaves later lanes local", async (t) => {
  const { fake } = teamPorts();
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  const id = await store.startRequest(project, "Fix the header", "auto");
  store.notification("thread.team", { thread: id, kind: "refused", reason: "paused" });
  store.notification("thread.team", { thread: id, kind: "shared", work: id, share: teamShare });
  const request = store.get().requests[id]!;
  assert.deepEqual(teamVisibility(request), { tone: "refused", text: "Acme paused its work, so this request stays local." });
  assert.equal(teamStart(request, request.lanes[0]!), undefined);
  store.notification("thread.task", { thread: id, task: "K", state: "executing", status: "applying" });
  assert.equal(store.get().threads[id]?.task?.status, "applying");
});

test("signing out keeps a team project's local request, which runs on this computer", async (t) => {
  const { fake } = teamPorts();
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  const id = await store.startRequest(project, "Fix the header", "auto");
  await store.signOut();
  assert.ok(store.get().requests[id]);
  assert.deepEqual(store.get().shareRequests, {});
});

test("each lane starts on its own agent: the composer's for one agent, each row's for a plan", async () => {
  const calls: Parameters<Ports["start"]>[] = [];
  const single = createStore(ports({ start: async (...args) => { calls.push(args); } }));
  await single.startThread(project, "Fix the header", "auto", { agent: "codex", model: null });
  assert.deepEqual(calls[0]?.[8], { agent: "codex", model: null });
  assert.equal(single.get().threads[calls[0]![0]]?.agent, "codex");

  calls.length = 0;
  const plan = createStore(ports({ start: async (...args) => { calls.push(args); } }));
  const id = await plan.startRequest(project, "Refunds", "alwaysAsk", true, { agent: "codex", model: null });
  const [, first, second] = (plan.get().requests[id]?.proposal as { agents: { slug: string }[] }).agents;
  plan.chooseLaneAgent(id, second!.slug, { agent: "gemini", model: null });
  await plan.approveRequest(id);
  const bySlug = Object.fromEntries(plan.get().requests[id]!.lanes.map((lane) => [lane.id, lane.threadId]));
  const started = Object.fromEntries(calls.map((args) => [args[0], args[8]?.agent]));
  // The planner never chooses agents: a row the person left alone runs the agent they sent the request to.
  assert.equal(started[bySlug[first!.slug]!], "codex");
  assert.equal(started[bySlug[second!.slug]!], "gemini");
});

test("agents are asked of the engine at most every 30 seconds unless forced", async () => {
  let asked = 0;
  let now = 1000;
  const store = createStore(ports({
    now: () => now,
    listAgents: async () => { asked += 1; return { agents: [{ kind: "claudeCode", installed: true, supported: true, commands: true, vixentioTools: true, claudeModels: true }] }; },
  }));
  assert.equal(store.get().agents, null);
  await store.refreshAgents();
  await store.refreshAgents();
  assert.equal(asked, 1);
  assert.equal(store.get().agents?.[0]?.kind, "claudeCode");
  now += 31_000;
  await store.refreshAgents();
  await store.refreshAgents(true);
  assert.equal(asked, 3);
});

test("an agent's models are asked for once at a time, kept, and asked again for another sign-in", async () => {
  const asked: [string, string | null][] = [];
  let answer: () => Promise<unknown> = async () => ({ state: "reported", models: [{ id: "claude-nova-6", name: "Nova 6" }] });
  const store = createStore(ports({
    listModels: async (agent, thread) => { asked.push([agent, thread]); return answer(); },
    profiles: { list: async () => ({ agents: [] }), add: async () => null, remove: async () => null, order: async (agent) => ({ agent, profiles: [{ id: "default", signedIn: true }] }) },
  }));
  await store.askModels("claudeCode");
  assert.equal(asked.length, 0, "an engine that hasn't said it can is never asked");
  store.engineStatus({ state: "ready", message: null, features: { agentModels: "available" } });
  await Promise.all([store.askModels("claudeCode"), store.askModels("claudeCode"), store.askModels("claudeCode", "t1")]);
  assert.deepEqual(asked, [["claudeCode", null], ["claudeCode", "t1"]]);
  assert.equal(store.get().agentModels.claudeCode?.models[0]?.id, "claude-nova-6");
  // A failure keeps the last list; a new sign-in drops it, with any answer still on its way for the old one.
  answer = async () => { throw { reason: "engineError", message: "x" }; };
  await store.askModels("claudeCode");
  assert.equal(store.get().agentModels.claudeCode?.state, "reported");
  let late: (value: unknown) => void = () => {};
  answer = () => new Promise((resolve) => { late = resolve; });
  const old = store.askModels("claudeCode");
  await store.changeProfiles("claudeCode", { order: ["default"] });
  assert.deepEqual(store.get().agentModels, {});
  late({ state: "reported", models: [{ id: "claude-old", name: "Old" }] });
  await old;
  assert.deepEqual(store.get().agentModels, {});
  rememberModels({});
});

test("a lane's unsent words live in the store per request and lane, and an empty text drops them", () => {
  const store = createStore(ports());
  store.editDraft("r1", "t1", "Use the shared money type");
  store.editDraft("r1", "t2", "Wait for the API");
  store.editDraft("r2", "t1", "Other request");
  const before = store.get().drafts;
  store.editDraft("r1", "t1", "Use the shared money type");
  assert.equal(store.get().drafts, before, "the same words change nothing");
  assert.deepEqual(store.get().drafts, {
    r1: { t1: "Use the shared money type", t2: "Wait for the API" },
    r2: { t1: "Other request" },
  });
  store.editDraft("r1", "t1", "");
  assert.deepEqual(store.get().drafts.r1, { t2: "Wait for the API" });
});

test("the store remembers, in memory, the requests and lanes opened most recently, newest first", async () => {
  const store = createStore(ports());
  assert.deepEqual(store.get().recent, []);
  const first = await store.startThread(project, "Change the text in hello.txt to Hi", "auto");
  const second = await store.startThread(project, "Add a goodbye.txt", "auto");
  assert.deepEqual(store.get().recent, [{ request: second, thread: null }, { request: first, thread: null }]);
  store.show({ kind: "thread", id: first });
  assert.deepEqual(store.get().recent.map((entry) => entry.request), [first, second]);
  // Another place on screen changes nothing; going back to the same request doesn't repeat it.
  store.show({ kind: "usage" });
  store.show({ kind: "thread", id: first });
  assert.deepEqual(store.get().recent.map((entry) => entry.request), [first, second]);
});

test("all approved lanes keep the chosen base and a new request defaults to the current branch", async () => {
  const bases: unknown[] = [];
  const store = createStore(ports({ start: async (...args) => { bases.push(args[10]); } }));
  const base = { kind: "branch" as const, reference: "refs/remotes/origin/topic" };
  await store.approveRequest(await store.startRequest(project, "Refund an order", "auto", true, undefined, undefined, base));
  await store.approveRequest(await store.startRequest(project, "Another request", "auto"));
  assert.deepEqual(bases, [base, base, undefined, undefined]);
});

test("a local review revert cannot silently publish the old agent snapshot", async () => {
  let publishes = 0;
  const store = withPublishing({
    preflight: async () => ready,
    publish: async () => { publishes++; return pullRequest; },
  });
  const id = await store.startThread(project, "Edit text", "alwaysAsk");
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  assert.equal(store.get().requests[id]?.publication?.status, "ready");
  store.checkpoints.reverted(id, { path: "a.ts", turn: 2, scope: "agent", hunk: null, diff: "sample" });
  await store.publish(id);
  assert.equal(publishes, 0);
});

test("a click on a project's folder, on any page, makes it the project New request starts in", async () => {
  const other = { id: "p2", name: "snakepit", root: "/work/snakepit" };
  const store = createStore(ports({ listProjects: async () => [project, other] }));
  await store.load();
  store.show({ kind: "work" });
  store.pickProject("p2");
  // Picking alone leaves the page on screen; New request, opened next (as the sidebar's click does), starts in it.
  assert.deepEqual(store.get().view, { kind: "work" });
  assert.deepEqual(store.get().composerProject, { id: "p2", seq: 1 });
  store.show({ kind: "new" });
  assert.deepEqual(store.get().composerProject, { id: "p2", seq: 1 });
  assert.equal(composerStart(store.get()), "p2");
  // The same folder again counts again (the composer's own picker may have moved away since); unknown ids are ignored.
  store.pickProject("p2");
  assert.deepEqual(store.get().composerProject, { id: "p2", seq: 2 });
  store.pickProject("gone");
  assert.deepEqual(store.get().composerProject, { id: "p2", seq: 2 });
});

test("New request starts in a suggestion's project before a clicked one, and in the first when neither is here", () => {
  const projects = [project, { id: "p2", name: "snakepit", root: "/work/snakepit" }];
  const picked = { id: "p2", seq: 1 };
  const prefill = { text: "Fix it", project: project.id, bot: "b", suggestion: "s" };
  assert.equal(composerStart({ projects, composerProject: picked, requestPrefill: prefill }), project.id);
  assert.equal(composerStart({ projects, composerProject: picked, requestPrefill: { ...prefill, project: null } }), "p2");
  assert.equal(composerStart({ projects: [project], composerProject: picked, requestPrefill: null }), project.id);
  assert.equal(composerStart({ projects: [], composerProject: picked, requestPrefill: null }), null);
});

test("hosted actions keep the shared version, refresh refusals and never follow an old run into the next", async () => {
  const row = { task: hostTask, run: hostRequest, work: hostTask, state: "readyForReview", status: "needsReview", files: 1 };
  let reads = 0, attempts = 0;
  const store = createStore(ports({
    host: hostPorts({
      state: async () => {
        reads++;
        return { supported: true, isSharing: true, shareReviewSupported: true, continueWithGuidanceSupported: true, state: { tasks: [row] } };
      },
      shareReview: async (task, run) => {
        assert.deepEqual([task, run], [hostTask, hostRequest]);
        if (++attempts === 1) throw { reason: "review_needs_capture" };
        return { board: hostTask, version: hostRequest };
      },
      continueWithGuidance: async (task, run) => {
        assert.deepEqual([task, run], [hostTask, hostRequest]);
        return { run: hostTask, attempt: 2 };
      },
    }),
    sharing: async () => ({ steering: { work: hostTask, workRevision: 1, authority: {}, instructions: [
      { id: hostRequest, work: hostTask, seq: 1, kind: "guidance", status: "queued", revision: 1, body: "Add tests", decidedAt: "2026-12-21T12:00:00Z" },
    ] } }),
  }));
  try {
    await store.load();
    await tick();
    const task = store.get().host.live.tasks[0]!;
    const before = reads;
    await Promise.all([store.hostGuidance.act(task, "share"), store.hostGuidance.act(task, "share")]);
    assert.equal(attempts, 1);
    assert.ok(reads > before);
    const result = () => store.get().hostGuidance.results[hostRequest];
    assert.match(result()!.error!, /picture/);
    await store.hostGuidance.act(task, "share");
    assert.equal(result()?.version, hostRequest);
    await store.hostGuidance.act(task, "continue");
    assert.equal(result()?.attempt, 2);
    store.notification("host.state", { tasks: [{ ...row, run: hostTask, state: "executing", status: "applying" }] });
    assert.equal(result(), undefined);
    await store.hostGuidance.act(task, "share");
    assert.equal(attempts, 2);
  } finally { store.dispose(); }
});

test("opening the same work as a Team page replaces the thread watch with one that reads runs", async t => {
  const { fake } = teamPorts();
  const sharing = fake.sharing!;
  fake.newID = () => sourceRun;
  fake.sharing = async (action, body) => {
    if (action === "handoffSnapshot") return { handoffs: { work: sourceRun, handoffs: [], transfers: [] } };
    if (action === "steerSnapshot") return { steering: { work: sourceRun, workRevision: 1, authority: {}, instructions: [] } };
    if (action === "runSnapshot") return { runs: [] };
    return sharing(action, body);
  };
  const store = createStore(fake);
  t.after(() => store.dispose());
  await store.load();
  await store.loadTeams();
  const id = await store.startRequest(project, "Fix the header", "auto");
  store.notification("thread.team", { thread: id, kind: "shared", work: id, share: teamShare });
  await tick();
  assert.equal(store.get().team?.work, id);
  assert.equal(store.get().team?.runs, undefined);
  store.show({ kind: "shared", item: { id, share: teamShare, title: "Header", state: "needs_review", projectName: "", teamTitle: "", updatedAt: "" } });
  await tick();
  assert.deepEqual(store.get().team?.runs, []);
  assert.ok(store.get().team?.steering);
});

test("a gateway's token goes to the core once and is in nothing the window keeps, refused or not", async () => {
  const token = "MARKER-GW-7f3a91", gateway = { address: "https://gateway.acme.com", small: "a", middle: "b", large: "c" };
  const id = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", sent: unknown[] = [];
  const answer = { agent: "claudeCode", profiles: [{ id, name: "Acme", signedIn: false, provider: { kind: "gateway", address: gateway.address, models: { small: "a", middle: "b", large: "c" }, hasToken: true } }] };
  let refuse = false;
  const take = async (...args: unknown[]) => { sent.push(args); if (refuse) throw { reason: "credentialStore", message: "Unlock it and try again." }; return answer; };
  const store = createStore(ports({ profiles: { list: async () => ({ agents: [] }), add: take, remove: take, order: take, addGateway: take, gatewayToken: take } }));
  assert.equal(await store.changeProfiles("claudeCode", { add: "Acme", gateway, token }), true);
  assert.equal(await store.changeProfiles("claudeCode", { renew: id, token }), true);
  assert.deepEqual(sent, [["Acme", gateway, token], [id, token]]);
  refuse = true;
  assert.equal(await store.changeProfiles("claudeCode", { renew: id, token }), false);
  assert.equal(store.get().profileProblem, "Unlock it and try again.");
  assert.equal(store.get().profiles?.[0]?.profiles[0]?.name, "Acme");
  assert.ok(!JSON.stringify(store.get()).includes(token));
});
