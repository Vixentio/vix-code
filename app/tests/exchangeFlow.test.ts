// A conversation that goes on: every message after finished work is a piece of work of its own, with its own decision, its
// own agents and its own end, and it is built on everything before it (model/exchange.ts, store.ts `reply`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { changedNow, exchangeAt, exchangeNow, lanesNow, lastChange, newestSaid, lastDone, turnsOf } from "../src/model/exchange.ts";
import { report, triesOf } from "../src/model/finish.ts";
import { reviewable, writers } from "../src/model/publication.ts";
import { laneSummary } from "../src/ui/laneSummary.ts";
import { laneStage, laneStateWord, summariseRequest, type Request } from "../src/model/request.ts";
import { requestTalk } from "../src/model/requestTalk.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { requestTasks } from "../src/model/requestTasks.ts";
import { parseSaved, snapshotOf } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const projects = [{ id: "p1", name: "support", root: "/work/support" }, { id: "p2", name: "finance", root: "/work/finance" }];
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const agent = (name: string, dependsOn: string[] = []) => ({ name, responsibility: "implement", brief: `Build ${name}.`, depends_on: dependsOn, areas: [] });
const several = (title: string, ...names: string[]) => ({ status: "planned", title, summary: `${title}.`, agents: names.map((name) => agent(name)), plan_first: false });
const one = (more = {}) => ({ status: "one_agent", title: "One", summary: "", question: "", choices: [], read_only: false, agents: [], plan_first: false, ...more });

/** The whole store, with a planner on this computer that answers `plans` in order, and agents that end when a test says. */
async function conversation({ plans = [] as object[], first = "Build a support app", ports = {} as Partial<Ports>, features = {}, mode = "auto", choice = undefined as never } = {}) {
  let time = 1_000, ids = 0;
  const calls: string[] = [], asked: { words: string; context?: string | null; followUp?: { after: string[]; soFar: string } }[] = [], starts: Record<string, { words: string; after: string[] }> = {}, said: Record<string, string[]> = {};
  const queue = [...plans];
  const store = createStore({
    accountState: async () => ({ signedIn: false }), signOut: async () => undefined, engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => projects, workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "offline", message: "" }; },
    herePlan: {
      make: async (plan: string, _project: string, words: string, context: string | null, followUp?: { after: string[]; soFar: string }) => {
        calls.push("plan"); asked.push({ words, context, ...(followUp ? { followUp } : {}) });
        const proposal = queue.shift() ?? one();
        const answer = typeof proposal === "function" ? await (proposal as () => Promise<object>)() : proposal;
        return { plan, succeeded: true, proposal: answer };
      },
      stop: async () => { calls.push("stop plan"); return {}; },
    },
    start: async (...args: Parameters<Ports["start"]>) => { calls.push(`start ${args[5]}`); starts[args[5]!] = { words: args[2], after: args[4] ?? [] }; return {}; },
    answer: async () => ({}), approvePlan: async () => ({}),
    steer: async (thread: string, text: string) => { calls.push(`tell ${nameOf(thread)}`); (said[nameOf(thread)] ??= []).push(text); return {}; },
    resume: async (thread: string, text?: string) => { calls.push(`resume ${nameOf(thread)}`); (said[nameOf(thread)] ??= []).push(text ?? ""); return {}; },
    stop: async (thread: string) => { calls.push(`stop ${nameOf(thread)}`); return {}; },
    newID: () => `t${++ids}`, now: () => ++time,
    environments: { inspect: async () => ({ trusted: true }), trust: async () => undefined, start: async () => undefined, open: async () => undefined, stop: async () => undefined, archive: async () => undefined },
    finishedApp: { run: async (app: string, _project: string, threads: string[]) => { calls.push(`join ${threads.length}`); apps.push(app); return { server: true, kept: [] }; } },
    ...ports,
  } as unknown as Ports);
  const apps: string[] = [];
  const nameOf = (thread: string) => Object.values(store.get().requests).flatMap((request) => request.lanes).find((lane) => lane.threadId === thread)?.name ?? thread;
  const on = Object.fromEntries(["laneBase", "finishedApp", "finishedChecks", "settles", "planHere", "planFollowUps", "retryFailed"].map((name) => [name, "available"]));
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, ...on, ...features } } as never);
  const id = await store.startRequest(projects[0]!, first, mode as never, undefined as never, choice);
  await tick();
  const now = (): Request => store.get().requests[id]!;
  const lane = (name: string) => now().lanes.find((each) => each.name === name)!;
  const state = async (name: string, task: object) => { store.notification("thread.task", { thread: lane(name).threadId, files: lane(name).thread?.task?.files ?? 0, added: lane(name).thread?.task?.added ?? 0, at: ++time, ...task }); await tick(); };
  /** An agent works, says something and ends; it changed files unless `files` is 0. */
  const works = async (name: string, words = `${name} is done.`, task: object = {}) => {
    await state(name, { status: "applying" });
    store.notification("thread.activity", { thread: lane(name).threadId, kind: "narration", text: words, at: ++time });
    await state(name, { status: "needsReview", files: 1, added: 3, ...task });
  };
  const checked = async (state: "passed" | "failed" = "passed") => {
    store.notification("environment.state", { thread: now().finish!.app, state: "running", port: 41_030 });
    await tick();
    store.notification("request.checks", { app: now().finish!.app, done: true, checks: [{ name: "npm test", role: "test", state }] });
    await tick();
  };
  const reply = async (words: string) => { const sent = await store.reply(id, words); await tick(); return sent; };
  return { store, id, calls, asked, starts, said, apps, now, lane, state, works, checked, reply, at: (index: number) => exchangeAt(now(), index) };
}
/** A first request several agents built, checked and ready. */
async function built(plans: object[] = [], more: object = {}) {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), ...plans], ...more });
  await talk.works("Tickets");
  await talk.works("Customers");
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
  talk.calls.length = 0;
  return talk;
}
const summary = (request: Request) => { const { lead, words } = report(request); return `${lead} ${words}`; };

test("A, B: a new feature after a finished build is planned anew, built by its own agents on the work there is, and no final pass of the first build runs", async () => {
  const { reply, asked, starts, now, works, checked, calls, at, lane } = await built([several("SLA and notifications", "SLA rules", "Notifications")]);
  assert.equal(await reply("Implement SLA management and real-time notifications."), true);
  assert.deepEqual(calls, ["plan", "start SLA rules", "start Notifications"]);
  assert.equal(asked.at(-1)!.words, "Implement SLA management and real-time notifications.");
  const first = [lane("Tickets").threadId, lane("Customers").threadId];
  assert.deepEqual(asked.at(-1)!.followUp!.after, first, "it reads the app as it is");
  assert.match(asked.at(-1)!.followUp!.soFar, /They asked: Build a support app[^]*Tickets: Build Tickets[^]*Nothing is unfinished/);
  for (const name of ["SLA rules", "Notifications"]) {
    assert.deepEqual(starts[name]!.after, first, `${name} starts on everything that was built`);
    assert.match(starts[name]!.words, /^Implement SLA management and real-time notifications\.\n[^]*Build on it and keep it working[^]*may be there already[^]*Your part: /);
  }
  assert.equal(now().lanes.filter(({ responsibility }) => responsibility === "integrate").length, 0);
  await works("SLA rules");
  await works("Notifications");
  assert.ok(calls.includes("join 4"), calls.join());
  await checked();
  assert.equal(now().finish?.phase, "ready");
  assert.match(summary(at(1)), /^It’s ready to try\. Both tasks are in one app\./, "its own report, about its own tasks");
  assert.equal(requestTasks(at(1)).length, 2);
  assert.equal(requestTasks(at(0)).length, 2);
});

test("G: earlier messages keep their plan, tasks, checks and report exactly as they ended, whatever comes after", async () => {
  const { reply, now, works, checked, at } = await built([several("SLA", "SLA rules", "Notifications"), one()]);
  const before = { report: summary(now()), progress: requestProgress(now(), undefined, true)!.summary, talk: JSON.stringify(requestTalk(now())) };
  await reply("Add SLA management");
  const first = at(0);
  assert.deepEqual([summary(first), requestProgress(first, undefined, true)!.summary, JSON.stringify(requestTalk(first))], [before.report, before.progress, before.talk]);
  await works("SLA rules");
  await works("Notifications");
  await checked("failed");
  await works("Final pass", "Fixed.");
  await checked();
  await reply("Make the header sticky");
  const later = at(0);
  assert.equal(summary(later), before.report);
  assert.equal(requestProgress(later, undefined, true)!.summary, before.progress);
  assert.deepEqual([at(0).instruction, at(1).instruction, at(2).instruction], ["Build a support app", "Add SLA management", "Make the header sticky"]);
  assert.equal(at(0).lanes.length, 2);
  assert.equal(now().title, "Support app", "the conversation keeps its name");
});

test("C: a small change goes to one agent on everything there is; the next one goes on with that same agent, without another start", async () => {
  const { reply, now, works, checked, calls, starts, lane, said } = await built([one(), one()]);
  await reply("Add a theme toggle to the header");
  assert.deepEqual(calls, ["plan", "start Claude"]);
  assert.deepEqual(starts["Claude"]!.after, [lane("Tickets").threadId, lane("Customers").threadId]);
  await works("Claude", "The toggle is in the header.");
  assert.ok(calls.includes("join 3"));
  await checked();
  calls.length = 0;
  await reply("Move it to the right");
  assert.deepEqual(calls, ["plan", "tell Claude"], "it has everyone’s work and knows what it did");
  assert.deepEqual(said["Claude"], ["Move it to the right"]);
  await works("Claude", "It’s on the right now.", { added: 5 });
  assert.equal(now().lanes.length, 3);
  assert.ok(calls.includes("join 3"), "the app is brought up to date");
});

test("D, E, N: a question, or something that is there already, changes nothing: no app is made, no checks run and nothing is reported again", async () => {
  const { reply, now, state, works, checked, calls, at, store, id } = await built([one({ read_only: true }), one(), one({ read_only: true })]);
  await reply("How are tickets stored?");
  assert.equal(now().lanes.at(-1)!.writes, false);
  await state("Claude", { status: "applying" });
  const asked = exchangeAt(now()).lanes[0]!;
  assert.deepEqual([laneStateWord(asked, [asked]).word, laneSummary(asked.thread, asked).currentStep], ["Looking into it", "Looking into it"], "nor does the list say it changes something");
  await works("Claude", "In memory, in store.ts.\n\nNothing is written to disk.", { files: 0, added: 0 });
  assert.deepEqual(calls, ["plan", "start Claude"]);
  assert.equal(now().finish, undefined);
  assert.equal(lastChange(now()), 0, "Try it and Review stay with the message that changed something");
  assert.match(newestSaid(now()), /^In memory, in store\.ts\./, "a list says what came of the newest message, not of the first");
  assert.match(newestSaid(at(0)), /^It’s ready to try\. Both tasks/);
  assert.ok(reviewable(now()), "and the work can still be reviewed");
  calls.length = 0;
  await reply("Add ticket search");
  assert.deepEqual(calls, ["plan", "tell Claude"]);
  await works("Claude", "Search is there already, at the top of the list. I tried it and changed nothing.", { files: 0, added: 0 });
  assert.deepEqual(calls, ["plan", "tell Claude"]);
  assert.equal(now().finish, undefined);
  assert.equal(writers(now()).length, 2);
  assert.match(summary(at(0)), /Both tasks are in one app/);
  // Try it opens the app that runs since the first build: nothing is made for it.
  await store.apps.tryIt(id);
  assert.deepEqual(calls, ["plan", "tell Claude"]);
  await checked;
});

test("D: a question to the agent that knows the work says it is looked into, and the next change that it changes something", async () => {
  const { reply, now, lane, state, works, checked, calls } = await built([one(), one({ read_only: true }), one()]);
  const word = () => { const [only] = exchangeAt(now()).lanes; return [laneStateWord(only!, [only!]).word, laneSummary(only!.thread, only).currentStep]; };
  await reply("Add a theme toggle");
  await works("Claude", "The toggle is there.");
  await checked();
  const files = lane("Claude").thread!.task!.files;
  calls.length = 0;
  await reply("Where is the theme kept?");
  assert.deepEqual(calls, ["plan", "tell Claude"]);
  await state("Claude", { status: "applying" });
  assert.deepEqual(word(), ["Looking into it", "Looking into it"]);
  assert.equal(writers(now()).length, 3, "what it made before still counts");
  await works("Claude", "In the browser.", { files, added: 3 });
  await reply("Make the toggle bigger");
  await state("Claude", { status: "applying" });
  assert.deepEqual(word(), ["Making changes", "Making changes"]);
});

test("F: 'continue' after a stop goes on with who was stopped and who waited, on their own words, and nobody is planned again", async () => {
  const talk = await built([{ ...several("SLA", "SLA rules"), agents: [agent("SLA rules"), agent("Escalation", ["SLA rules"])] }, one({ continues: true })]);
  const { reply, store, id, now, state, works, checked, calls, starts, lane, asked, said } = talk;
  await reply("Add SLA management with escalation");
  await state("SLA rules", { status: "applying" });
  await store.stopAll(id);
  await state("SLA rules", { status: "stopped", state: "cancelled" });
  assert.ok(reviewable(now()), "what was built before stays there");
  calls.length = 0;
  await reply("Continue where you stopped");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- SLA rules: [^\n]*\(stopped\)\n- Escalation: [^\n]*\(never started\)/);
  assert.deepEqual(calls, ["plan", "resume SLA rules"]);
  assert.deepEqual(said["SLA rules"], ["Continue where you stopped"]);
  assert.equal(exchangeNow(now()), 2);
  await works("SLA rules");
  assert.ok(calls.includes("start Escalation"), calls.join());
  assert.match(starts.Escalation!.words, /^Add SLA management with escalation\n[^]*Your part: Escalation[^]*Continue where you stopped/, "it gets the request it was planned for, and what was said since");
  await works("Escalation");
  assert.ok(calls.includes("join 4"));
  await checked();
  assert.equal(now().finish?.phase, "ready");
  assert.equal(laneStage(lane("SLA rules"), now().lanes), "review");
});

test("F: 'continue' goes to the agent that was stopped on a later message, and what it made before stands", async () => {
  const { reply, asked, now, works, state, checked, calls, said, at } = await built([one(), one(), one({ continues: true }), one()]);
  await reply("Add a theme toggle");
  const { name } = now().lanes.at(-1)!;
  await works(name);
  await checked();
  await reply("Add an audit log page");
  assert.equal(calls.at(-1), `tell ${name}`, "a small request goes on with the agent that has everyone's work");
  await state(name, { status: "applying" });
  await state(name, { status: "stopped", state: "cancelled" });
  await reply("continue");
  assert.match(asked.at(-1)!.followUp!.soFar, new RegExp(`Unfinished:\\n- ${name}: Add an audit log page \\(stopped\\)$`), "by what it was stopped at, not what it was made for");
  assert.equal(asked.at(-1)!.followUp!.after.includes(now().lanes.at(-1)!.threadId), true, "the theme toggle is part of what there is");
  assert.equal(calls.at(-1), `resume ${name}`);
  assert.equal(requestTasks(at(3))[0]!.title, "One", "a task has the planner's name for it, not the word \"continue\"");
  assert.equal(said[name]!.at(-1), "continue");
  assert.equal(now().lanes.at(-1)!.leftOut, undefined);
  await works(name, "The audit log is there.", { files: 2 });
  await checked();
  assert.equal(now().finish?.phase, "ready");
  await reply("Make the header sticky");
  assert.match(asked.at(-1)!.followUp!.soFar, /Nothing is unfinished\.$/);
});

test("F: what was changed before a stop is put together and checked once it goes on to the end, though nothing more had to be changed", async () => {
  const { reply, now, works, state, checked, calls, at, store } = await built([one(), one(), one({ continues: true }), one({ continues: true }), one({ readOnly: true })]);
  await reply("Add a theme toggle");
  const { name } = now().lanes.at(-1)!;
  await works(name, "The toggle is there.", { files: 1 });
  await checked();
  calls.length = 0;
  const joins = () => calls.filter((call) => call.startsWith("join")).length;
  await reply("Let me rate recipes");
  await state(name, { status: "applying", files: 3, added: 40 });
  await state(name, { status: "stopped", state: "cancelled", files: 3, added: 40 });
  assert.equal(joins(), 0, "half of it isn't tried by itself");
  await reply("continue");
  await state(name, { status: "applying", files: 3, added: 40 });
  await state(name, { status: "stopped", state: "cancelled", files: 3, added: 40 });
  await reply("continue");
  const saved = parseSaved(JSON.parse(JSON.stringify(snapshotOf(store.get()))).requests[0], 9_999_999);
  assert.deepEqual(saved?.goesOn, now().goesOn, "and a restart meanwhile changes nothing");
  await works(name, "It was all there.", { files: 3, added: 40 });
  assert.equal(joins(), 1);
  await checked();
  assert.deepEqual([now().finish?.phase, changedNow(now())], ["ready", true]);
  await reply("Where are they kept?");
  await works(name, "In local storage.", { files: 3, added: 40 });
  assert.equal(changedNow(now()), false, "a question after it changes nothing");
  assert.equal(joins(), 1);
});

test("F: 'continue' after a stop while the work was put together or checked goes on with that, and starts nobody", async () => {
  const { reply, store, id, now, works, checked, calls, asked, at } = await conversation({ plans: [{ ...several("Support app", "Tickets", "Customers"), tries: ["A ticket can be answered"] }, one({ readOnly: true }), one({ continues: true }), one(), one({ continues: true }), one()] });
  await works("Tickets");
  await works("Customers");
  assert.equal(now().finish?.phase, "checking");
  await store.stopAll(id);
  assert.match(summary(now()), /^Stopped\. Both tasks are done, but not checked together\./);
  await reply("Where are tickets kept?");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- Putting the work together, checking it and trying it \(stopped before it was done\)$/);
  await works("Claude", "In local storage.", { files: 0, added: 0 });
  calls.length = 0;
  await reply("continue");
  assert.deepEqual(calls, ["plan", "join 2"]);
  assert.deepEqual(triesOf(now()), ["A ticket can be answered"], "what the plan wanted tried still is");
  assert.deepEqual([now().finish?.phase, now().finish?.quiet, requestTasks(at(2)).map(({ lanes }) => lanes[0]!.name)], ["checking", undefined, ["Tickets", "Customers"]]);
  const saved = parseSaved(JSON.parse(JSON.stringify(snapshotOf(store.get()))).requests[0], 9_999_999);
  assert.deepEqual(saved?.goesOn, now().goesOn);
  await checked();
  assert.match(summary(at(2)), /^It’s ready to try\. Both tasks are in one app\./, "it is this message's own end");
  assert.match(at(0).finish!.phase + summary(at(0)), /^stoppedStopped\./, "the first says what became of it then");
  assert.match(newestSaid(now()), /^It’s ready to try\./, "and lists say it too");
  // One agent's change: what was cut is only the check of it.
  await reply("Add a theme toggle");
  const { name } = now().lanes.at(-1)!;
  await works(name, "The toggle is there.");
  await store.stopAll(id);
  assert.equal(now().finish?.phase, "stopped");
  calls.length = 0;
  await reply("continue");
  assert.deepEqual(calls, ["plan", "join 3"]);
  assert.deepEqual(triesOf(now()), [], "and nothing older is tried for a small change");
  await checked();
  assert.match(newestSaid(now()), /^It’s ready to try\./, "it said nothing for this message, so Vix Code does");
  assert.equal(now().finish?.phase, "ready");
  await reply("Make the header sticky");
  assert.match(asked.at(-1)!.followUp!.soFar, /Nothing is unfinished\.$/);
});

test("F: 'continue' after the final pass was stopped checks the work again, and sends another one for what is found", async () => {
  const { reply, store, now, lane, state, works, checked, calls, asked } = await conversation({ plans: [several("Support app", "Tickets", "Customers"), one({ continues: true })] });
  await works("Tickets");
  await works("Customers");
  await checked("failed");
  assert.equal(now().finish?.phase, "fixing");
  await state("Final pass", { status: "applying" });
  await store.stop(lane("Final pass").threadId);
  await state("Final pass", { status: "stopped", state: "cancelled" });
  calls.length = 0;
  await reply("continue");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- Putting the work together/);
  assert.deepEqual(calls, ["plan", "join 2"]);
  await checked("failed");
  assert.deepEqual(calls.slice(2), ["start Final pass 2"]);
  await works("Final pass 2", "Fixed.");
  await checked();
  assert.equal(now().finish?.phase, "ready");
});

test("F: 'continue' goes to a final pass that was stopped on the person's answer, or checks what it had made of it", async () => {
  const plans = [several("Support app", "Tickets", "Customers"), one({ continues: true }), one({ continues: true }), one({ continues: true })];
  const { reply, store, id, now, state, works, checked, calls, asked } = await conversation({ plans });
  await works("Tickets");
  await works("Customers");
  await checked("failed");
  await works("Final pass", "Which one should win?", { files: 0, added: 0 });
  assert.equal(now().finish?.phase, "needsYou");
  await reply("The first one");
  assert.equal(calls.at(-1), "tell Final pass");
  await state("Final pass", { status: "applying" });
  await state("Final pass", { status: "stopped", state: "cancelled", files: 1, added: 2 });
  calls.length = 0;
  await reply("continue");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- Final pass: The first one \(stopped\)$/);
  assert.deepEqual(calls, ["plan", "resume Final pass"]);
  await works("Final pass", "The first one wins.", { files: 1, added: 2 });
  assert.equal(calls.at(-1), "join 3");
  await store.stopAll(id);
  calls.length = 0;
  await reply("continue");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- Putting the work together/);
  assert.deepEqual(calls, ["plan", "join 3"], "nobody starts for what is there");
  await checked();
  assert.equal(now().finish?.phase, "ready");
});

test("F: 'continue' means what was asked last: work the person went past stays where it is while that wasn't checked", async () => {
  const { reply, store, id, now, state, works, checked, calls, asked } = await built([several("SLA", "SLA rules", "Notifications"), one(), one({ continues: true })]);
  await reply("Add SLA management");
  await state("SLA rules", { status: "applying", files: 2 });
  await store.stopAll(id);
  await state("SLA rules", { status: "stopped", state: "cancelled", files: 2 });
  await state("Notifications", { status: "stopped", state: "cancelled" });
  await reply("Forget the SLA. Add a theme toggle instead");
  await works("Claude", "The toggle is there.");
  await store.stopAll(id);
  calls.length = 0;
  await reply("continue");
  assert.match(asked.at(-1)!.followUp!.soFar, /Unfinished:\n- Putting the work together[^\n]*$/);
  assert.deepEqual(calls, ["plan", "join 3"]);
  await checked();
  assert.equal(now().finish?.phase, "ready");
});

test("F: what a plan wanted tried, and what it said for the pull request, stay with work that was stopped and went on", async () => {
  const { reply, store, id, now, lane, state, works, checked } = await built([{ ...several("SLA", "SLA rules", "Notifications"), tries: ["Set a policy"] }, one({ continues: true, summary: "Going on." }), one({ continues: true, summary: "Going on." })]);
  await reply("Add SLA management");
  for (const name of ["SLA rules", "Notifications"]) await state(name, { status: "applying" });
  await store.stopAll(id);
  for (const name of ["SLA rules", "Notifications"]) await state(name, { status: "stopped", state: "cancelled" });
  await reply("continue");
  assert.deepEqual(triesOf(now()), ["Set a policy"]);
  for (const name of ["SLA rules", "Notifications"]) await state(name, { status: "applying" });
  assert.equal(await store.steer(lane("Tickets").threadId, "Sort them by date"), true);
  await works("Tickets", "Sorted.", { files: 1, added: 5 });
  await works("SLA rules");
  await works("Notifications");
  const { generateDraft } = await import("../src/model/publication.ts");
  assert.match(generateDraft(now()).body, /^Support app\.\n\nSLA\.\n\n- Tickets/, "each plan once, though the first try of it was stopped");
  await store.stopAll(id);
  await reply("continue");
  assert.deepEqual(triesOf(now()), ["Set a policy"]);
  await checked();
  assert.equal(now().finish?.phase, "ready");
});

test("F: a task keeps its name when a final pass joins the one agent that went on", async () => {
  const { reply, store, id, now, state, works, checked } = await built([several("SLA", "SLA rules", "Notifications"), one({ continues: true, title: "Finish the notifications" })]);
  await reply("Add SLA management");
  await works("SLA rules");
  await state("Notifications", { status: "applying" });
  await store.stopAll(id);
  await state("Notifications", { status: "stopped", state: "cancelled" });
  await reply("continue");
  const titles = () => requestTasks(exchangeAt(now())).map(({ title }) => title);
  assert.deepEqual(titles(), ["Finish the notifications"]);
  await works("Notifications");
  await checked("failed");
  assert.equal(exchangeAt(now()).lanes.at(-1)!.name, "Final pass");
  assert.deepEqual(titles(), ["Finish the notifications"]);
});

test("K: a follow-up that is cancelled while it's planned, or stopped at work, leaves the work before it whole, and the next message starts afresh", async () => {
  let answer!: (plan: object) => void;
  const waits = () => new Promise<object>((resolve) => { answer = resolve; });
  const { reply, store, id, now, state, calls, lane } = await built([waits as never, several("SLA", "SLA rules", "Notifications"), one()]);
  await reply("Add SLA management");
  assert.equal(now().phase, "planning");
  store.cancelRequest(id);
  answer(several("SLA", "A", "B"));
  await tick();
  assert.deepEqual([now().phase, now().lanes.length, reviewable(now())], ["cancelled", 2, true]);
  assert.deepEqual(calls, ["plan", "stop plan"], "the late plan starts nobody");
  await store.retryPlan(id);
  await tick();
  await state("SLA rules", { status: "applying", files: 2 });
  await store.stopAll(id);
  await state("SLA rules", { status: "stopped", state: "cancelled", files: 2 });
  await state("Notifications", { status: "stopped", state: "cancelled" });
  assert.equal(lane("SLA rules").leftOut, "stopped");
  assert.deepEqual(writers(now()).map(({ name }) => name), ["Tickets", "Customers"], "half a change is in nothing that is reviewed");
  assert.ok(!calls.some((call) => call.startsWith("join")));
  await reply("Add a theme toggle instead");
  assert.equal(calls.at(-1), "start Claude");
  assert.deepEqual(lanesNow(now()).map(({ name }) => name), ["Claude"]);
});

test("words while the agents work reach them, and are no message of their own; words while a follow-up is planned are added to it", async () => {
  let answer!: (plan: object) => void;
  const waits = () => new Promise<object>((resolve) => { answer = resolve; });
  const { reply, store, now, state, lane, asked, calls } = await built([waits as never, several("SLA", "SLA rules", "Notifications")]);
  await reply("Add SLA management");
  await reply("and escalate after an hour");
  answer(one());
  await tick();
  assert.equal(asked.at(-1)!.words, "Add SLA management\n\nand escalate after an hour");
  assert.equal(exchangeNow(now()), 1);
  assert.deepEqual(calls, ["plan", "stop plan", "plan", "start SLA rules", "start Notifications"], "only the newest plan counts");
  await state("SLA rules", { status: "applying" });
  assert.equal(await reply("Use hours, not minutes"), false, "it goes to the agents");
  assert.equal(await store.steer(lane("SLA rules").threadId, "Use hours, not minutes"), true);
  assert.equal(exchangeNow(now()), 1);
});

test("the agent that made a small change puts right what the checks find in it, at most twice, and no final pass is sent", async () => {
  const { reply, now, works, checked, calls, said } = await built([one()]);
  await reply("Add a theme toggle");
  await works("Claude");
  await checked("failed");
  assert.equal(now().finish?.phase, "fixing");
  assert.equal(calls.at(-1), "tell Claude");
  assert.match(said["Claude"]!.at(-1)!, /^Fix what the checks found\.\n\nVix Code put your change together with everything that was there before it\./);
  await works("Claude", "Fixed.", { added: 6 });
  await checked("failed");
  assert.deepEqual([now().finish?.phase, now().finish?.rounds], ["fixing", 2]);
  await works("Claude", "Fixed again.", { added: 9 });
  await checked("failed");
  assert.deepEqual([now().finish?.phase, now().lanes.length, exchangeNow(now())], ["needsYou", 3, 1]);
});

test("a later build gets a final pass of its own, on all of the work, and the first build's stays as it ended", async () => {
  const { reply, now, works, checked, starts, at } = await built([several("SLA", "SLA rules", "Notifications"), several("Reports", "Charts", "Export")]);
  await reply("Add SLA management");
  await works("SLA rules");
  await works("Notifications");
  await checked("failed");
  assert.equal(now().lanes.at(-1)!.name, "Final pass");
  assert.equal(starts["Final pass"]!.after.length, 4);
  await works("Final pass", "Fixed.");
  await checked();
  await reply("Add reports");
  await works("Charts");
  await works("Export");
  await checked("failed");
  assert.deepEqual(now().lanes.filter(({ responsibility }) => responsibility === "integrate").map(({ name, exchange }) => [name, exchange]), [["Final pass", 1], ["Final pass 2", 2]]);
  assert.equal(at(1).lanes.filter(({ responsibility }) => responsibility === "integrate").length, 1);
  assert.match(summary(at(1)), /It’s ready to try/);
});

test("I: a later agent starts on approved and unapproved work alike, what was taken over by hand and what one of the first agents changed since", async () => {
  const { reply, store, lane, works, checked, starts, now } = await built([one(), one()]);
  assert.equal(await store.steer(lane("Tickets").threadId, "Sort them by date"), true, "words to one agent are a message of their own");
  assert.equal(exchangeNow(now()), 1);
  assert.deepEqual(lanesNow(now()).map(({ name }) => name), ["Tickets"]);
  await works("Tickets", "Sorted.", { added: 8 });
  await checked();
  await reply("Add a theme toggle");
  assert.deepEqual(starts["Claude"]!.after, [lane("Tickets").threadId, lane("Customers").threadId]);
  await works("Claude");
  // The first agent goes on again: the newer one's copy is of older work, so the next small change takes a new agent.
  await checked();
  await store.steer(lane("Tickets").threadId, "Newest first");
  await works("Tickets", "Newest first.", { added: 9 });
  await checked();
  await reply("Rename the toggle");
  assert.deepEqual(starts["Claude 2"]!.after.length, 3);
});

test("J: what the engine says twice or late changes nothing: one plan, one start and one end for each message", async () => {
  const { reply, store, now, lane, calls, at } = await built([several("SLA", "SLA rules", "Notifications")]);
  await reply("Add SLA management");
  const before = JSON.stringify(at(0));
  const twice = async (method: string, params: object) => { store.notification(method, { ...params }); store.notification(method, { ...params }); await tick(); };
  // The first build's turns are counted after the next message was sent.
  await twice("thread.checkpoints", { thread: lane("Tickets").threadId, turns: [{ number: 1, atMs: 1_010, filesChanged: 1 }] });
  for (const name of ["SLA rules", "Notifications"]) {
    await twice("thread.task", { thread: lane(name).threadId, status: "applying", files: 0, added: 0 });
    await twice("thread.task", { thread: lane(name).threadId, status: "needsReview", files: 1, added: 3 });
  }
  assert.deepEqual(calls, ["plan", "start SLA rules", "start Notifications", "join 4"]);
  assert.equal(now().exchanges!.length, 1);
  assert.deepEqual({ ...JSON.parse(before), lanes: 0 }, { ...JSON.parse(JSON.stringify(at(0))), lanes: 0 });
  assert.equal(at(1).lanes.length, 2, "and none of it lands under the newer message");
});

test("H: each conversation goes on in its own project, on its own agents", async () => {
  const { store, reply, now, starts, id, works } = await built([several("Budgets", "Budget"), one()]);
  const other = await store.startRequest(projects[1]!, "Build a finance tracker", "auto");
  await tick();
  assert.deepEqual(store.get().view, { kind: "thread", id: other });
  await reply("Add a theme toggle");
  assert.equal(store.get().requests[other]!.exchanges, undefined);
  assert.equal(now().projectId, "p1");
  assert.deepEqual(starts["Claude"]!.after, now().lanes.slice(0, 2).map(({ threadId }) => threadId));
  await works("Claude");
  assert.equal(store.get().requests[other]!.lanes.length, 1);
  assert.notEqual(id, other);
});

test("a restart keeps every message with its own agents and end, and the conversation goes on from there", async () => {
  const { reply, store, now, works, checked } = await built([one(), several("Reports", "Charts", "Export")]);
  await reply("Add a theme toggle");
  await works("Claude", "It’s in the header.");
  await checked();
  await reply("Add reports");
  const saved = JSON.parse(JSON.stringify(snapshotOf(store.get()))).requests.find((each: { id: string }) => each.id === now().id);
  const back = parseSaved(saved, 9_999_999)!;
  for (const index of [0, 1, 2]) {
    assert.equal(exchangeAt(back, index).instruction, exchangeAt(now(), index).instruction);
    assert.deepEqual(exchangeAt(back, index).lanes.map(({ name }) => name), exchangeAt(now(), index).lanes.map(({ name }) => name));
  }
  assert.equal(summary(exchangeAt(back, 0)), summary(exchangeAt(now(), 0)));
  assert.deepEqual(back.candidate, now().candidate);
  assert.equal(back.lanes[2]!.holds, now().lanes[2]!.holds);
});

test("without the planner that knows follow-ups, one agent's conversation goes straight on with it, and several agents' takes one more", async () => {
  const alone = await conversation({ plans: [one()], features: { planFollowUps: "engine" } });
  await alone.works("Claude");
  alone.calls.length = 0;
  await alone.reply("Make it blue");
  assert.deepEqual(alone.calls, ["tell Claude"]);
  assert.equal(exchangeNow(alone.now()), 1, "still a message of its own");
  const { reply, calls } = await built([], { features: { planFollowUps: "engine" } });
  await reply("Make it blue");
  assert.deepEqual(calls, ["start Claude"]);
});

test("Always ask shows a later plan of several before anyone starts, and a change to it makes a new one", async () => {
  const talk = await conversation({ mode: "alwaysAsk", plans: [one(), several("SLA", "SLA rules", "Notifications"), several("SLA", "SLA rules")] });
  await talk.works("Claude");
  await talk.reply("Add SLA management");
  assert.equal(talk.now().phase, "awaitingApproval");
  assert.ok(reviewable(talk.now()), "the work before it can still be reviewed");
  assert.ok(!talk.calls.some((call) => call === "start SLA rules"));
  await talk.store.approveRequest(talk.id);
  await tick();
  assert.deepEqual(talk.calls.slice(-2), ["start SLA rules", "start Notifications"]);
});

test("I: after Publish the conversation goes on from what is published, and what comes of it goes into the same pull request", async () => {
  const sent: string[][] = [], url = "https://github.com/acme/support/pull/7";
  let files: object[] = [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }];
  const publishing = {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], files }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async (threads: string[]) => { sent.push(threads); return { url, number: 7, branch: "support", base: "main", head: `c${sent.length}`, commits: sent.length }; },
  };
  const talk = await built([one({ read_only: true }), several("Refunds", "Refunds", "Wishlist")], { ports: { publishing } as never, features: { publish: "available", publishFollowUp: "available" } });
  const { store, id, now, calls, starts } = talk;
  await store.review(id);
  await store.publish(id);
  assert.equal(now().publication?.status, "published");
  const first = [...sent[0]!];
  assert.equal(first.length, 2);

  // A question leaves it as published.
  calls.length = 0;
  assert.equal(await talk.reply("How are tickets kept?"), true);
  assert.deepEqual(calls.filter((call) => !call.startsWith("start")), ["plan"], "one agent reads, nobody else is told");
  const reader = now().lanes.at(-1)!.name;
  await talk.works(reader, "In a table.", { files: 0, added: 0 });
  assert.equal(now().publication?.followUp, undefined);
  assert.equal(summariseRequest(now()).state.word, "Published");

  // A change is planned, built on it, put together and checked, and then added to the pull request.
  calls.length = 0;
  assert.equal(await talk.reply("Add refunds and a wishlist"), true);
  assert.deepEqual(calls, ["plan", "start Refunds", "start Wishlist"]);
  assert.deepEqual(starts.Refunds!.after.slice(0, 2), first);
  assert.equal(now().publication?.followUp, true);
  assert.equal(now().publication?.pullRequest?.number, 7);
  await talk.works("Refunds");
  await talk.works("Wishlist");
  assert.equal(calls.at(-1), "join 4");
  await talk.checked();
  assert.equal(now().finish?.phase, "ready");
  files = [{ path: "refunds.ts", change: "modified", added: 3, removed: 0 }];
  await store.checkPublish(id);
  assert.equal(now().publication?.status, "ready");
  await store.publish(id);
  assert.deepEqual(sent[1]!.slice(0, 2), first, "in the order they were published in");
  assert.equal(sent[1]!.length, 4);
  assert.equal(now().publication?.status, "published");
  assert.equal(now().publication?.followUp, undefined);
});

/** Publishes at once, and keeps what was sent. */
const published = () => {
  const sent: string[][] = [];
  return { sent, features: { publish: "available", publishFollowUp: "available" }, ports: { publishing: {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], files: [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }] }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async (threads: string[]) => { sent.push(threads); return { url: "https://github.com/acme/support/pull/7", number: 7, branch: "support", base: "main", head: `c${sent.length}`, commits: sent.length }; },
  } } as never };
};
/** A first build where Customers was stopped halfway. */
async function halfBuilt(plans: object[], task: object = { status: "stopped", files: 0, added: 0 }) {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Reports", "Customers"), ...plans] });
  await talk.works("Tickets");
  await talk.works("Reports");
  await talk.state("Customers", { status: "applying" });
  await talk.state("Customers", task);
  await tick();
  talk.calls.length = 0;
  return talk;
}

test("D, F: after an agent was stopped halfway a question is answered from the finished work, and 'continue' still goes to who was stopped", async () => {
  const { reply, now, lane, asked, calls, starts, works } = await halfBuilt([one({ read_only: true }), one({ continues: true })]);
  await reply("How are tickets kept?");
  const finished = [lane("Tickets").threadId, lane("Reports").threadId];
  assert.deepEqual(asked.at(-1)!.followUp!.after, finished, "who never finished has nothing to read yet");
  assert.match(asked.at(-1)!.followUp!.soFar, /Customers/);
  assert.equal(now().phase, "active");
  const reader = now().lanes.at(-1)!.name;
  assert.deepEqual(calls, ["plan", `start ${reader}`], "nobody waits for the one that was stopped");
  assert.deepEqual(starts[reader]!.after, finished);
  await works(reader, "In a table.", { files: 0, added: 0 });
  assert.equal(lane("Customers").leftOut, undefined, "a question leaves it as it is");
  calls.length = 0;
  await reply("Continue");
  assert.deepEqual(calls, ["plan", "resume Customers"]);
});

test("G: an earlier message says who failed or was stopped, and goes on saying that when they work again", async () => {
  const { reply, at, state, now } = await halfBuilt([one({ continues: true })], { status: "failed", files: 0, added: 0 });
  await reply("Continue");
  const said = at(0).lanes.length && now().exchanges![0]!.said!.lead + " " + now().exchanges![0]!.said!.words;
  assert.match(String(said), /^2 of 3 tasks are done\. Customers failed\. It wasn’t checked together\./);
  await state("Customers", { status: "applying" });
  assert.match(summary(at(0)), /^2 of 3 tasks are done\. Customers failed\./, "and nothing of what was made says otherwise");
});

test("a question while the finished work is checked is answered, and the checks go on for the message they belong to", async () => {
  const { reply, calls, now, works, checked, at } = await conversation({ plans: [several("Support app", "Tickets", "Customers"), one({ read_only: true })] });
  await works("Tickets");
  await works("Customers");
  assert.equal(calls.at(-1), "join 2");
  await reply("How are tickets kept?");
  await works(now().lanes.at(-1)!.name, "In a table.", { files: 0, added: 0 });
  assert.equal(calls.at(-1), "join 2");
  await checked();
  assert.match(summary(at(0)), /^It’s ready to try\. Both tasks are in one app\./);
  assert.equal(at(1).finish, undefined, "the answer has no report of its own");
  await reply("Thanks");
  assert.match(summary(at(0)), /^It’s ready to try\./, "and it is kept");
});

test("an answer to what a final pass left open goes to that pass", async () => {
  const { reply, works, checked, now, asked, said, calls } = await conversation({ plans: [several("Support app", "Tickets", "Customers"), one({ continues: true })] });
  await works("Tickets");
  await works("Customers");
  await checked("failed");
  await works("Final pass", "Both changed the ticket type. Which one should stay?", { files: 0, added: 0 });
  await checked("failed");
  for (let round = 0; round < 3 && now().finish?.phase !== "needsYou"; round += 1) { await works("Final pass", "Both changed the ticket type. Which one should stay?", { files: 0, added: 0 }); await checked("failed"); }
  assert.equal(now().finish?.phase, "needsYou");
  calls.length = 0;
  await reply("The first one");
  assert.match(asked.at(-1)!.followUp!.soFar, /Final pass: put everyone’s work together, and waits for the person’s answer\. It ended with: Both changed the ticket type/);
  assert.deepEqual(calls, ["plan", "tell Final pass"]);
  assert.match(said["Final pass"]!.at(-1)!, /The first one/);
});

test("Publish waits while the next message is planned, and what Review read before is read again once somebody changes something", async () => {
  const at = published();
  let answer: (plan: object) => void = () => undefined;
  const talk = await built([() => new Promise<object>((resolve) => { answer = resolve; })], at);
  const { store, id, now, calls } = talk;
  await store.review(id);
  assert.equal(now().publication?.status, "ready");
  await talk.reply("Add refunds");
  await store.publish(id);
  assert.deepEqual([at.sent.length, now().publication?.status], [0, "ready"]);
  assert.equal(now().phase, "planning", "the message is still there");
  answer(one());
  await tick();
  assert.match(calls.at(-1)!, /^start /);
  assert.equal(now().publication, undefined);
});

test("a change that is counted after its turn ended belongs to that turn, and to the next Publish", async () => {
  const at = published(), talk = await built([one(), one()], at), { store, id, now, state } = talk;
  await talk.reply("Make it blue");
  const { name } = now().lanes.at(-1)!;
  await talk.works(name);
  await talk.checked();
  await store.review(id);
  await store.publish(id);
  assert.equal(now().publication?.status, "published");
  await talk.reply("Make it green");
  await state(name, { status: "applying" });
  await state(name, { status: "needsReview", files: 1, added: 3 });
  talk.calls.length = 0;
  store.notification("thread.checkpoints", { thread: talk.lane(name).threadId, turns: [{ number: 1, atMs: 1_010, filesChanged: 1 }, { number: 2, atMs: 9_000, filesChanged: 1 }] });
  await tick();
  assert.deepEqual(talk.calls, ["join 3"]);
  assert.equal(now().publication?.followUp, true);
});

test("what comes of the work before isn't touched while the next message is planned, and is once that is cancelled", async () => {
  const { reply, works, calls, store, id, now } = await conversation({ plans: [several("Support app", "Tickets", "Customers"), () => new Promise<object>(() => undefined)] });
  await works("Tickets");
  await works("Customers");
  await reply("Add refunds");
  calls.length = 0;
  await store.apps.settled(id);
  assert.deepEqual(calls, []);
  assert.equal(now().phase, "planning");
  store.cancelRequest(id);
  await tick();
  assert.ok((calls as string[]).includes("join 2"), calls.join());
});

test("a plan that would make the conversation too big says so before anyone starts", async () => {
  const many = (name: string) => several(name, ...Array.from({ length: 7 }, (_, index) => `${name} ${index + 1}`));
  const talk = await conversation({ plans: ["A", "B", "C", "D", "E"].map(many) });
  for (const name of ["A", "B", "C", "D", "E"]) {
    if (name !== "A") await talk.reply(`Build ${name}`);
    for (const lane of lanesNow(talk.now())) if (lane.name.startsWith(name)) await talk.works(lane.name);
    if (name !== "E") await talk.checked();
  }
  assert.equal(talk.now().lanes.length, 28);
  assert.match(talk.now().planError!.message, /agents/);
  assert.ok(!talk.calls.some((call) => call.startsWith("start E")));
});

test("a message its agent can't take says so where it stands, with another try, and is nobody's work", async () => {
  let refuse = false;
  const talk = await built([one(), one(), one()], { ports: { steer: async () => { if (refuse) throw { reason: "local", message: "No." }; return {}; }, resume: async () => { throw { reason: "local", message: "No." }; } } as never });
  await talk.reply("Make it blue");
  const { name } = talk.now().lanes.at(-1)!;
  await talk.works(name);
  await talk.checked();
  refuse = true;
  await talk.reply("Make it green");
  assert.match(talk.now().planError!.message, /couldn’t be sent on/);
  assert.equal(talk.at(1).finish?.phase, "ready", "what was checked stays checked");
});

test("Never ask takes an unclear plan as one agent's work", async () => {
  const talk = await built([{ ...one(), status: "unclear", question: "Which one?", choices: [{ label: "A", recommended: true }, { label: "B", recommended: false }] }], { mode: "bypassPermissions" });
  await talk.reply("Make it better");
  assert.equal(talk.now().phase, "active");
  assert.match(talk.calls.at(-1)!, /^start /);
});

test("a conversation that began with a question is planned with what was said, on the project as it is", async () => {
  const { works, reply, now, asked, starts } = await conversation({ plans: [one({ read_only: true }), several("Refunds", "Refunds", "Wishlist")] });
  await works(now().lanes[0]!.name, "Tickets are in a table.", { files: 0, added: 0 });
  await reply("Build refunds");
  assert.equal(asked.at(-1)!.followUp, undefined, "nothing was changed, so there is nothing to build on");
  assert.match(asked.at(-1)!.context!, /Earlier in this conversation:\n[^]*They asked: Build a support app[^]*Tickets are in a table/);
  assert.deepEqual(starts.Refunds!.after, []);
});

test("the files of a message stay with it when it is planned again with an answer", async () => {
  const file = (name: string) => ({ name, media: "image/png", data: "AA==" }) as never;
  const talk = await built([{ ...one(), status: "unclear", question: "Which one?", choices: [{ label: "The header", recommended: true }, { label: "The page", recommended: false }] }, one()]);
  assert.equal(await talk.store.reply(talk.id, "Make it like this", [file("a.png")]), true);
  await tick();
  assert.equal(talk.now().phase, "unclear");
  await talk.store.reply(talk.id, "The header", [file("b.png")]);
  await tick();
  assert.deepEqual(talk.now().attachments?.map(({ name }) => name), ["a.png", "b.png"]);
  assert.match(talk.calls.at(-1)!, /^start /);
});

test("what the planner asks and what the person answers stand where they were said, and both reach the agent", async () => {
  const talk = await built([{ ...one(), status: "unclear", question: "Which list?", choices: [{ label: "The inbox", recommended: true }, { label: "The board", recommended: false }] }, one()]);
  await talk.reply("Show the last reply");
  await talk.reply("The inbox");
  const said = (request: Request) => turnsOf(exchangeAt(request)).map(({ by, text }) => `${by}: ${text}`);
  assert.deepEqual(said(talk.now()), ["you: Show the last reply", "app: Which list?", "you: The inbox"]);
  assert.match(talk.asked.at(-1)!.words, /Show the last reply\nWhich list\?\nThe inbox/);
  assert.match(Object.values(talk.starts).at(-1)!.words, /Which list\?\nThe inbox/);
  assert.deepEqual(said(parseSaved(JSON.parse(JSON.stringify(snapshotOf(talk.store.get()))).requests[0], 9_999_999)!), said(talk.now()), "after a restart too");
  assert.deepEqual(turnsOf(talk.at(0)).map(({ text }) => text), ["Build a support app"]);
});

test("a later build stopped before anyone was done says so, then and afterwards, and Try it stays with the work before it", async () => {
  const { reply, store, id, state, now, at } = await built([several("SLA", "SLA rules", "Notifications"), one()]);
  await reply("Add SLA");
  assert.equal(lastDone(now()), 0, "while they work, the buttons are where they were");
  for (const name of ["SLA rules", "Notifications"]) { await state(name, { status: "applying" }); await state(name, { status: "stopped", files: 0, added: 0 }); }
  await tick();
  const progress = requestProgress(exchangeAt(now()), undefined, true)!;
  assert.deepEqual(progress.stages.map(({ label, count }) => `${label} ${count}`), ["Plan 2 tasks", "Stopped 0 of 2"]);
  assert.equal(lastDone(now()), 0);
  await reply("Make the header taller");
  assert.equal(summary(at(1)), "Stopped before it was done. No files were changed.");
  assert.ok(store.get().requests[id]!.exchanges![1]!.said);
});

test("I: when the files earlier work changed are gone, nothing starts from less than that, and it says so", async () => {
  const talk = await built([one()]);
  const { now, calls } = talk;
  Object.assign(now().lanes.find(({ name }) => name === "Customers")!, { gone: "copy" });
  calls.length = 0;
  await talk.reply("Add refunds");
  assert.deepEqual(calls, [], "nobody is planned or started");
  assert.match(now().planError!.message, /The files Customers changed aren’t on .* any more/);
  assert.equal(now().lanes.length, 2);
});

test("I: the person's folder moved to another branch: the new agent says where it goes on from", async () => {
  const talk = await built([one()], { ports: { start: async () => ({ startedFrom: "earlierCommit" }) } as never });
  await talk.reply("Add refunds");
  assert.ok(talk.now().lanes.at(-1)!.thread!.items.some((item) => item.kind === "notice" && /on another branch now/.test(item.text)));
  assert.ok(!talk.now().lanes[0]!.thread!.items.some((item) => item.kind === "notice" && /another branch/.test(item.text)), "only for later work");
});

// MARK: - As the window draws it

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

/** Each message's part of the page, as words and as markup. */
async function drawn(talk: Awaited<ReturnType<typeof conversation>>) {
  const { ExchangeView } = await import("../src/ui/ExchangeView.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const request = talk.now();
  return Array.from({ length: exchangeNow(request) + 1 }, (_, index) => {
    const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(ExchangeView, { request, index, review: () => undefined })));
    return { html, words: html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim(), buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inner]) => inner!.replace(/<[^>]+>/g, "").trim()) };
  });
}

test("G, N: on the page each message has its own card and end; Try it and Review stand only under the last change", async () => {
  const talk = await built([several("SLA", "Policies", "Notifications"), one({ read_only: true }), one()]);
  await talk.reply("Add SLA management");
  let [first, now] = await drawn(talk);
  assert.match(first!.words, /Support app.*Built 2 tasks.*Both tasks are in one app/, "the first build's card and end stay with it");
  assert.doesNotMatch(now!.words, /Tickets|Customers|ready to try/, "and aren't shown for the new message");
  assert.match(now!.words, /Policies/);
  await talk.works("Policies");
  await talk.works("Notifications");
  await talk.checked();
  [first, now] = await drawn(talk);
  assert.ok(!first!.buttons.includes("Try it") && !first!.buttons.includes("Review"), "an earlier end has no buttons of the newest app");
  assert.ok(now!.buttons.includes("Try it") && now!.buttons.includes("Review"), now!.buttons.join());

  await talk.reply("Where are the policies kept?");
  const reader = talk.now().lanes.at(-1)!.name;
  await talk.works(reader, "In policies.ts.", { files: 0, added: 0 });
  const [, change, answer] = await drawn(talk);
  assert.match(answer!.words, /In policies\.ts\./);
  assert.doesNotMatch(answer!.words, /ready to try|passed|Put together|Policies|Finished without/, "an answer is all there is: " + answer!.words);
  assert.ok(change!.buttons.includes("Try it") && !answer!.buttons.includes("Try it"));

  await talk.reply("Make the badge red");
  await talk.works(talk.now().lanes.at(-1)!.name, "The badge is red.");
  await talk.checked();
  const all = await drawn(talk);
  assert.match(all[3]!.words, /The badge is red\./);
  assert.doesNotMatch(all[3]!.words, /Notifications|Tickets/);
  assert.deepEqual(all.map(({ buttons }) => buttons.includes("Try it")), [false, false, false, true]);
  assert.equal(all.filter(({ html }) => /Final pass/.test(html)).length, 0);
});

test("F: on the page the message that goes on with stopped checks has its own card and closing words", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), one({ continues: true, summary: "Going on with it." }), one({ read_only: true, summary: "I’ll answer that." })] });
  await talk.works("Tickets");
  await talk.works("Customers");
  await talk.store.stopAll(talk.id);
  await talk.reply("continue");
  const [stopped, going] = await drawn(talk);
  assert.match(stopped!.words, /Stopped\. Both tasks are done, but not checked together\./);
  assert.match(going!.words, /Built 2 of 2 Put together Checking/);
  await talk.checked();
  const [before, ended] = await drawn(talk);
  assert.match(ended!.words, /It’s ready to try\. Both tasks are in one app\..* Try it Review$/, ended!.words);
  assert.deepEqual([before!.buttons.includes("Try it"), ended!.buttons.includes("What each agent did")], [false, false]);
  const { generateDraft } = await import("../src/model/publication.ts");
  assert.match(generateDraft(talk.now()).body, /^Support app\.\n\n- Tickets/);
  await talk.reply("Where are tickets kept?");
  await talk.works("Claude", "In a table.", { files: 0, added: 0 });
  assert.doesNotMatch(generateDraft(talk.now()).body, /going on|answer/i, "neither going on nor an answer is a part of the change");
});
