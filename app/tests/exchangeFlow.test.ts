// A conversation that goes on: every message after finished work is a piece of work of its own, with its own decision, its
// own agents and its own end, and it is built on everything before it (model/exchange.ts, store.ts `reply`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { placeAsides } from "../src/model/asides.ts";
import { changedNow, earlierWork, exchangeAt, exchangeNow, lanesNow, lastChange, newestSaid, lastDone, turnsOf, soFarNow } from "../src/model/exchange.ts";
import { report, triesOf, verdicts } from "../src/model/finish.ts";
import { replacesWords, reviewable, writers } from "../src/model/publication.ts";
import { laneSummary } from "../src/ui/laneSummary.ts";
import { laneStage, laneStateWord, summariseRequest, type Request } from "../src/model/request.ts";
import { requestTalk } from "../src/model/requestTalk.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { requestTasks } from "../src/model/requestTasks.ts";
import { parseSaved, snapshotOf } from "../src/model/restore.ts";
import { projects, tick, agent, several, one, conversation, built, summary, reviewer, FOUND, stockroom } from "./conversation.ts";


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
  assert.equal(asked.at(-1)!.followUp!.after!.includes(now().lanes.at(-1)!.threadId), true, "the theme toggle is part of what there is");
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

test("F: asked to go on with nothing unfinished, one agent does what the message says, and nothing is said to be untried", async () => {
  const { reply, now, works, calls } = await built([one({ continues: true, tries: ["Look at Tickets in dark mode"] })]);
  await reply("Also look at the tickets in dark mode.");
  assert.equal(calls.filter((call) => /^(start|tell)/.test(call)).length, 1, calls.join());
  assert.deepEqual(triesOf(now()), []);
  await works(now().lanes.at(-1)!.name, "They look right.", { files: 0, added: 0 });
  assert.doesNotMatch(newestSaid(now()), /didn’t try/);
});

test("F: more to check before it ends joins what was asked before, message after message", async () => {
  const { reply, now, works, checked } = await conversation({ plans: [{ ...several("Support app", "Tickets", "Customers"), tries: ["A ticket can be answered"] }, one({ continues: true, tries: ["Open every page"] }), one({ continues: true, tries: ["Look at Tickets in dark mode"] })] });
  await works("Tickets");
  await works("Customers");
  await reply("Before finishing, check every page.");
  assert.equal(now().finish?.phase, "checking", "nobody had to stop anything");
  await reply("Also look at the tickets in dark mode.");
  assert.deepEqual(triesOf(now()), ["Open every page", "Look at Tickets in dark mode", "A ticket can be answered"]);
  await checked();
  assert.match(summary(now()), /I didn’t try:[^]*Open every page[^]*dark mode/);
});

test("F: a message that has the open check go on reaches the agent that checks, with its own part, and what it asks to have checked is tried first", async () => {
  const words = "Before finishing, check the remaining pages at desktop and mobile widths.", page = "Open every page at desktop and phone width.";
  const { reply, store, id, now, works, checked, starts } = await conversation({ plans: [{ ...several("Support app", "Tickets", "Customers"), tries: ["A ticket can be answered"] }, one({ continues: true, summary: "Check the pages.", tries: [page] }), one({ tries: ["Not for a new change"] })] });
  await works("Tickets");
  await works("Customers");
  await store.stopAll(id);
  await reply(words);
  assert.deepEqual(triesOf(now()), [page, "A ticket can be answered"], "what the person asks for, and what the plan wanted");
  const saved = parseSaved(JSON.parse(JSON.stringify(snapshotOf(store.get()))).requests[0], 9_999_999)!;
  assert.deepEqual(triesOf(saved), triesOf(now()), "also after a restart");
  await checked("failed");
  assert.match(starts["Final pass"]!.words, /^Before finishing, check[^]*Your part: Final pass\. Fix what the checks found\.[^]*npm test/, "it knows what failed");
  await works("Final pass", "Fixed.");
  await checked();
  assert.match(summary(now()), /I didn’t try: (?:• )?Open every page at desktop and phone width/i, "its page never opened here, and that is said");
  await reply("Add a theme toggle");
  assert.deepEqual(triesOf(now()), [], "a small change lists nothing");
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
    let text = readFileSync(new URL(url), "utf8");
    // What a press would copy, readable on the page.
    if (url.endsWith("/CopyMessage.tsx")) text = text.replace('onClick={copy}', '$& data-copies={text} data-always={always}');
    const source = ts.transpileModule(text, {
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

// MARK: - What a review finds


test("what a review finds while the others still build reaches them, is put right by them, and is looked at again before the work is ready", async () => {
  const talk = await stockroom();
  assert.match(talk.starts["Data review"]!.words, /End with what you found/);
  await talk.works("Data review", FOUND, { files: 0 });
  assert.ok(!talk.calls.some((call) => call.startsWith("tell")), "nobody is interrupted");
  await talk.works("Items", "Items is done. Whose part is deliveries? Not mine.");
  await talk.works("Deliveries");
  // What each gets: which file whose is, isn't known here, so the last whose part it could be isn't guessed.
  const { findings } = talk.lane("Data review").review!;
  assert.deepEqual(findings.map(({ id, severity }) => [id, severity]), [["F1", "blocker"], ["F2", "should-fix"]]);
  assert.deepEqual(talk.calls.filter((call) => call.startsWith("join")), ["join 2"]);
  await talk.checked();
  const pass = talk.now().lanes.at(-1)!;
  assert.equal(pass.responsibility, "integrate");
  assert.match(talk.starts[pass.name]!.words, /F1 \[blocker\] A delivery that is sent twice[^]*F2 \[should-fix\] An empty name/);
  await talk.works(pass.name, "Both hold.\n\nFixed F1: refused when it is there\nFixed F2: a name is needed");
  const again = talk.now().lanes.at(-1)!;
  assert.deepEqual([again.name, again.rechecks], ["Data review 2", ["F1", "F2"]]);
  await talk.works(again.name, "Fixed F1: sent twice, counted once\nFixed F2: seen", { files: 0 });
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
  assert.match(summary(talk.now()), /The review found 2 things: both are put right and checked again\./);
  assert.equal(requestTasks(talk.now()).length, 3, "who looked again is no more a task than who put it together");
});

test("a review of finished work goes back to the agent whose work it is, in the same conversation, and only then is everything put together", async () => {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] }] });
  await talk.works("Deliveries");
  await talk.works("Items");
  await talk.works("Data review", "- [blocker] A delivery that is sent twice is counted twice\n  Whose: Deliveries", { files: 0 });
  assert.deepEqual(talk.calls.filter((call) => /^(tell|join)/.test(call)), ["tell Deliveries"]);
  assert.match(talk.said.Deliveries![0]!, /F1 \[blocker\]/);
  assert.equal(talk.now().finish, undefined, "nothing is made of it yet");
  const message = talk.lane("Deliveries").thread!.items.at(-1)!;
  assert.deepEqual([message.kind, message.kind === "you" && message.from], ["you", "app"], "it says who wrote it");
  await talk.works("Deliveries", "Fixed F1: refused");
  assert.equal(talk.now().lanes.at(-1)!.name, "Data review 2");
  assert.deepEqual(talk.starts["Data review 2"]!.after, [talk.lane("Deliveries").threadId, talk.lane("Items").threadId], "its copy has the change");
  await talk.works("Data review 2", "Fixed F1: seen", { files: 0 });
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
  assert.equal(talk.now().lanes.filter(({ responsibility }) => responsibility === "integrate").length, 0);
});

test("work with something open that spoils it is never called ready, and says what it is", async () => {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] }] });
  await talk.works("Deliveries");
  await talk.works("Items");
  await talk.works("Data review", "- [blocker] A delivery that is sent twice is counted twice\n  Whose: Deliveries", { files: 0 });
  await talk.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "needsYou");
  assert.match(summary(talk.now()), /^It needs you\. Should the second one be refused, or changed\?/);
  assert.equal(summariseRequest(talk.now()).section, "needs-you");
});

test("a later question about the review is answered from what is known of each finding", async () => {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] }, one({ read_only: true })] });
  await talk.works("Deliveries");
  await talk.works("Items");
  await talk.works("Data review", "- [blocker] A delivery that is sent twice is counted twice\n  Whose: Deliveries\n- [nit] A heading is in two sizes", { files: 0 });
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.works("Data review 2", "Fixed F1: sent twice, counted once", { files: 0 });
  await talk.checked();
  await talk.reply("Were all the issues the review found addressed? Which are still open?");
  const known = /Data review reviewed the work and found 2 things \(1 is put right and checked again and 1 is left as it is\):[^]*F2 \[nit\][^\n]*Now: left as it is[^]*F1 \[blocker\][^\n]*Now: put right, and checked again by another agent, Data review 2: sent twice, counted once/;
  const { soFar } = talk.asked.at(-1)!.followUp!;
  assert.match(soFar.replace(/(  - F1[^\n]*)\n(  - F2[^\n]*)/, "$2\n$1"), known);
  assert.match(soFar, /Who did what:[^]*Deliveries: Build Deliveries\.[^]*It said: Fixed F1: refused/);
  const answers = talk.now().lanes.at(-1)!;
  assert.match(talk.starts[answers.name]!.words.replace(/(  - F1[^\n]*)\n(  - F2[^\n]*)/, "$2\n$1"), known, "whoever answers has it too");
});

test("a report from before findings were kept one by one can still be asked about", async () => {
  const talk = await stockroom();
  await talk.works("Data review", FOUND, { files: 0 });
  await talk.works("Items");
  await talk.works("Deliveries");
  await talk.checked();
  const older = { ...talk.now(), lanes: talk.now().lanes.map(({ review: _review, ...lane }) => lane) };
  assert.match(earlierWork({ ...older, exchanges: [{ ...exchangeAt(older), at: 1, endedAt: 2, lanes: older.lanes.map((lane) => ({ thread: lane.threadId, task: lane.thread!.task })) }] } as unknown as Request, { exchange: 1 } as never, 6_000).join("\n"),
    /Data review: Review how[^\n]*\n    It said: I sent the same delivery twice\. - \[blocker\] A delivery that is sent twice/);
});

test("how the review stands is one line among the stages, and says more only when something needs the person", async () => {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] }] });
  const progress = () => requestProgress(exchangeAt(talk.now()), undefined, true)!, line = () => { const { mark, label, note, count } = progress().stages.find(({ id }) => id === "review") ?? { mark: "", label: "", note: "", count: "" }; return [mark, label, note, count]; };
  await talk.works("Deliveries");
  await talk.works("Items");
  assert.deepEqual(line(), ["", "", "", ""], "nothing is said of a review that hasn't reported");
  await talk.works("Data review", "- [blocker] A delivery that is sent twice is counted twice\n  Whose: Deliveries\n- [nit] A heading", { files: 0 });
  await talk.state("Deliveries", { status: "applying" });
  assert.deepEqual(line(), ["running", "Fixing what the review found", "Deliveries", "1 of 2 settled"]);
  assert.deepEqual(progress().stages.map(({ id, mark }) => `${id} ${mark}`), ["plan review", "build review", "review running", "join waiting", "check waiting"], "what was built stays built while something of it is put right");
  assert.equal(progress().settled, false);
  await talk.works("Deliveries", "Fixed F1: refused");
  assert.deepEqual(line(), ["running", "Checking the fixes", "Data review 2", "2 of 2 settled"]);
  await talk.works("Data review 2", "Fixed F1: seen", { files: 0 });
  await talk.checked();
  assert.deepEqual(line(), ["review", "Reviewed", "", "2 settled"]);
  assert.deepEqual([progress().settled, progress().summary], [true, "Built 3 tasks · reviewed · put together · app starts · 1 check passed"]);
});

// MARK: - Questions that nobody has to work for

test("a question the record answers starts nobody, and the work before it stays as it was, with its app", async () => {
  const talk = await built([{ answered: "Both were built, and the tests passed." }], { features: { collab1: "available" } });
  const before = talk.now();
  await talk.reply("What was done?");
  assert.deepEqual(talk.calls, ["plan"]);
  assert.deepEqual([exchangeNow(talk.now()), talk.now().phase, talk.now().finish, talk.now().lanes.length], [0, "active", before.finish, before.lanes.length]);
  assert.deepEqual(talk.now().asides?.map(({ question, answer, exchange, rest }) => [question, answer, exchange, rest]), [["What was done?", "Both were built, and the tests passed.", 0, true]]);
  await talk.reply("Add search");
  assert.match(talk.asked.at(-1)!.followUp!.soFar, /They also asked: What was done\? It was answered: Both were built/, "what comes next knows of it");
  assert.equal(exchangeNow(talk.now()), 1);
  const back = parseSaved(JSON.parse(JSON.stringify(talk.now())), 1)!;
  assert.deepEqual(back.asides, talk.now().asides);
});

test("a question while they work is answered beside it, and nobody is written to or stopped", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), { answered: "Tickets is done, Customers is at work." }], features: { collab1: "available" } });
  await talk.works("Tickets");
  await talk.state("Customers", { status: "applying" });
  talk.calls.length = 0;
  assert.deepEqual(await talk.store.askOrTell(talk.id, "How far is it?", [talk.lane("Customers").threadId]), []);
  await tick();
  assert.deepEqual(talk.calls, ["plan"]);
  const { followUp } = talk.asked.at(-1)!;
  assert.deepEqual([followUp!.atWork, followUp!.after], [true, undefined]);
  assert.match(followUp!.soFar, /Going on now:[^]*They asked: Build a support app[^]*Tickets: Build Tickets[^]*It said: Tickets is done[^]*Customers \(at work now\): Build Customers/);
  assert.deepEqual(talk.now().asides?.map(({ question, answer, rest }) => [question, answer, rest]), [["How far is it?", "Tickets is done, Customers is at work.", undefined]]);
  assert.equal(talk.lane("Customers").thread?.task?.status, "applying");
});

test("a question while one agent works alone is answered beside it too, from what it does and has changed", async () => {
  const talk = await conversation({ plans: [one(), { answered: "It is editing the page." }, { answered: "" }], features: { collab1: "available" } });
  const { threadId } = talk.now().lanes[0]!, name = talk.now().lanes[0]!.name;
  await talk.state(name, { status: "applying" });
  talk.now().lanes[0]!.thread!.items.push(
    { kind: "agent", id: "a1", text: "I start with the rules." },
    { kind: "tool", id: "t1", summary: "Edit src/stock.js", allowed: true, succeeded: true },
    { kind: "tool", id: "t2", summary: "Edit .env", allowed: false },
    { kind: "tool", id: "t3", summary: "Edit src/App.jsx", allowed: true });
  talk.calls.length = 0;
  assert.deepEqual(await talk.store.askOrTell(talk.id, "What are you doing, and which files change?", [threadId]), []);
  await tick();
  assert.deepEqual(talk.calls, ["plan"]);
  assert.match(talk.asked.at(-1)!.followUp!.soFar, /Going on now:[^]*One agent works on it now\. Its newest step: Editing App\.jsx\. Files it changed so far: src\/stock\.js, src\/App\.jsx\.\n  It said last: I start with the rules\./);
  assert.equal(talk.now().asides?.at(-1)?.answer, "It is editing the page.");
  const newest = (...tools: string[]) => {
    talk.now().lanes[0]!.thread!.items.splice(-3, 3, ...tools.map((summary, i) => ({ kind: "tool" as const, id: `n${i}`, summary, allowed: true, succeeded: true })), ...Array.from({ length: 3 - tools.length }, (_, i) => ({ kind: "agent" as const, id: `m${i}`, text: "So." })));
    return soFarNow(talk.now());
  };
  assert.match(newest("Read src/stock.js"), /It has changed no file so far\./);
  assert.match(newest("Read src/stock.js", "Run python3 - <<'EOF'"), /\. It ran commands that may have changed files; which ones isn’t known yet\./, "a script writes files too");
  assert.match(newest("Edit src/stock.js", "Run sed -i '' s/a/b/ src/App.jsx"), /Files it changed so far: src\/stock\.js\. It ran commands that may have changed files too\./);
  assert.equal(talk.now().lanes[0]!.thread!.items.filter(({ kind }) => kind === "you").length, 1, "the agent isn't asked");
  await talk.store.askOrTell(talk.id, "Can you use blue?", [threadId]);
  await tick();
  assert.deepEqual(talk.calls.slice(1), ["plan", `tell ${name}`], "what nothing known answers is the agent's, once");
});

test("a question stands where it was asked: before what came later, else at the end", () => {
  const aside = (id: string, at: number) => ({ id, at, question: "?", exchange: 0 });
  const places = placeAsides([aside("early", 5), aside("between", 25), aside("again", 26), aside("late", 90)], [10, undefined, 20, 30]);
  assert.deepEqual([...places].map(([index, asides]) => [index, asides.map(({ id }) => id)]), [[0, ["early"]], [3, ["between", "again"]], [4, ["late"]]]);
});

test("what the record can't answer goes to those at work, once, and what is no question goes at once", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), { answered: "" }], features: { collab1: "available" } });
  for (const name of ["Tickets", "Customers"]) await talk.state(name, { status: "applying" });
  const threads = ["Tickets", "Customers"].map((name) => talk.lane(name).threadId);
  talk.calls.length = 0;
  await talk.store.askOrTell(talk.id, "Can you use blue?", threads);
  await tick();
  assert.deepEqual(talk.calls, ["plan", "tell Tickets", "tell Customers"]);
  assert.equal(talk.now().asides, undefined);
  talk.calls.length = 0;
  await talk.store.askOrTell(talk.id, "Use blue", threads);
  assert.deepEqual(talk.calls, ["tell Tickets", "tell Customers"]);
});

test("a question while the work is checked doesn't end the checks", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), { answered: "It is being checked." }], features: { collab1: "available" } });
  await talk.works("Tickets");
  await talk.works("Customers");
  assert.equal(talk.now().finish?.phase, "checking");
  await talk.reply("Is it ready?");
  assert.equal(talk.now().finish?.phase, "checking");
  assert.equal(talk.now().asides?.[0]?.answer, "It is being checked.");
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
});

test("an older engine is asked nothing new: a question goes where every message goes", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers")] });
  for (const name of ["Tickets", "Customers"]) await talk.state(name, { status: "applying" });
  talk.calls.length = 0;
  await talk.store.askOrTell(talk.id, "How far is it?", [talk.lane("Tickets").threadId]);
  assert.deepEqual(talk.calls, ["tell Tickets"]);
});

// MARK: - Words that arrive once

test("a message that took long is asked for again under its own id, and one that comes too late waits for the turn to end", async () => {
  const sent: (string | undefined)[][] = [];
  let answers: (() => unknown)[] = [() => { throw { reason: "engineTimeout", message: "It took too long." }; }, () => ({ delivery: "repeated" })];
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers")], features: { collab1: "available" }, ports: { steer: async (thread: string, text: string, _files: unknown, message?: string) => { sent.push([thread, text, message]); return answers.shift()?.() ?? {}; } } as never });
  const { threadId } = talk.lane("Tickets"), said = () => talk.lane("Tickets").thread!.items.filter(({ kind }) => kind === "you").length;
  await talk.state("Tickets", { status: "applying" });
  const before = said();
  assert.equal(await talk.store.steer(threadId, "Use blue"), true);
  assert.equal(sent.length, 2);
  assert.ok(sent[0]![2]);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(said(), before + 1, "it stands once");
  answers = [() => { throw { reason: "tooLate", message: "It takes no words now." }; }];
  assert.equal(await talk.store.steer(threadId, "Use red"), true);
  assert.equal(said(), before + 1);
  assert.deepEqual(talk.lane("Tickets").queued?.items.map(({ text }) => text), ["Use red"]);
  await talk.works("Tickets");
  assert.deepEqual(sent.at(-1)!.slice(0, 2), [threadId, "Use red"], "it goes when the turn ends");
  assert.equal(talk.lane("Tickets").queued?.items.length ?? 0, 0);
});

test("what is asked after the pull request was merged gets a pull request of its own, described by itself", async () => {
  const sent: { threads: string[]; title: string; body: string }[] = [];
  let answer: object = { files: [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }] };
  const publishing = {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], ...answer }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async (threads: string[], text: { title: string; body: string }) => { sent.push({ threads, ...text }); const number = 6 + sent.length; return { url: `https://github.com/acme/support/pull/${number}`, number, branch: "support", base: "main", head: `c${number}`, commits: 1 }; },
  };
  const talk = await built([one({ title: "Add refunds" })], { ports: { publishing } as never, features: { publish: "available", publishFollowUp: "available" } });
  const { store, id, now } = talk;
  await store.review(id);
  await store.publish(id);
  await talk.reply("Add refunds");
  await talk.works(now().lanes.at(-1)!.name, "Refunds are in.");
  await talk.checked();
  answer = { files: [{ path: "refunds.ts", change: "created", added: 3, removed: 0 }], replaces: { number: 7, state: "merged" } };
  await store.checkPublish(id);
  const { publication } = now();
  assert.deepEqual([publication?.status, publication?.pullRequest, publication?.followUp, publication?.title, publication?.body], ["ready", undefined, undefined, "Add refunds", "Refunds are in."]);
  assert.equal(replacesWords(publication!), "Pull request #7 was merged. What changed since goes into a new one.");
  assert.equal(summariseRequest(now()).state.word !== "Published", true);
  await store.publish(id);
  assert.deepEqual([sent[1]!.title, now().publication?.status, now().publication?.pullRequest?.number, replacesWords(now().publication!)], ["Add refunds", "published", 8, null]);
  // Nothing new after a merge publishes nothing.
  answer = { files: [], replaces: { number: 8, state: "closed" } };
  await talk.reply("Make it blue");
  await talk.works(now().lanes.at(-1)!.name, "It is blue already.");
  await store.checkPublish(id);
  assert.deepEqual([now().publication?.status, now().publication?.pullRequest?.number, now().publication?.followUp], ["published", 8, undefined]);
});

test("so does what one agent made after the merge, when the person writes to it directly", async () => {
  const sent: { title: string; body: string }[] = [];
  let answer: object = { files: [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }] };
  const publishing = {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], ...answer }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async (_threads: string[], text: { title: string; body: string }) => { sent.push(text); const number = Math.min(6 + sent.length, 8); return { url: `https://github.com/acme/support/pull/${number}`, number, branch: "support", head: "a".repeat(40), commits: 1 }; },
  };
  const { store, id, now, works, reply } = await conversation({ first: "Add a switch", choice: { agent: "codex" } as never, ports: { publishing } as never,
    features: { publish: "available", publishFollowUp: "available", planFollowUps: undefined } });
  const name = now().lanes[0]!.name;
  await works(name, "The switch is in.");
  await store.review(id);
  await store.publish(id);
  // More for the open pull request.
  await reply("Write the currency under it");
  await works(name, "The currency is there.");
  await store.checkPublish(id);
  assert.equal(now().publication?.title, sent[0]!.title);
  await store.publish(id);
  // It's merged, and more is asked.
  answer = { ...answer, replaces: { number: 7, state: "merged" } };
  await reply("Take the currency out again");
  await works(name, "The currency is gone.");
  await store.checkPublish(id);
  assert.equal(now().lanes.length, 1);
  assert.deepEqual([now().publication?.title, now().publication?.body], ["Take the currency out again", "The currency is gone."]);
});

// MARK: - One agent's turn, in the conversation

const said = (text: string) => ({ kind: "narration", text });
const call = (id: string, text: string) => [{ kind: "tool", id, text }, { kind: "toolFinished", id, succeeded: true, durationMs: 10 }];
/** The agent's turn so far: it looked, said what it found, and runs the tests. */
const onTheWay = [said("I’ll look at the header first."), ...call("r1", "Read src/ui/Header.tsx"), said("Every color comes from a token."), { kind: "tool", id: "t1", text: "Run npm test" }];
const checkpoint = (talk: Awaited<ReturnType<typeof conversation>>, name: string, files: number) => talk.store.notification("thread.checkpoints", {
  thread: talk.lane(name).threadId, current: 1, turns: [{ number: 1, base: 0, at: new Date(5_000).toISOString(), state: "current", filesChanged: files, added: 64, removed: 9, truncated: false,
    files: Array.from({ length: files }, (_, n) => ({ path: `src/file${n}.ts`, change: "modified", added: 1, removed: 0 })) }],
});
/** The turn's own line: the button that opens it, and all of the line's words. */
const turnLine = (html: string) => {
  const line = /<li data-key="work[^"]*"[^>]*>(.*?)<\/li>/s.exec(html)?.[1] ?? "";
  return { button: /<button[^>]*aria-expanded="false"[^>]*>(.*?)<\/button>/s.exec(line)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), line };
};

test("one agent's turn is one line while it runs, that and its answer once it ended, and so it stays after the next message", async () => {
  const talk = await conversation({ plans: [one(), one()], first: "Add a theme toggle" });
  const name = talk.now().lanes[0]!.name;
  await talk.state(name, { status: "applying" });
  await talk.does(name, ...onTheWay);
  const [running] = await drawn(talk);
  assert.doesNotMatch(running!.words, /look at the header|Every color|Header\.tsx|Read/, "what it did and said on the way is under the line: " + running!.words);
  assert.match(turnLine(running!.html).button ?? "", /^Working for .+ Working · Running the tests$/);
  await talk.does(name, { kind: "toolFinished", id: "t1", succeeded: true, durationMs: 10 }, said("The tests pass. Now the settings page."));
  assert.match(turnLine((await drawn(talk))[0]!.html).button ?? "", /Working · The tests pass\.$/, "said on the way, it is on the line too");

  await talk.does(name, said("The toggle is in the header."));
  await talk.state(name, { status: "needsReview", files: 2, added: 64, removed: 9 });
  checkpoint(talk, name, 2);
  const [ended] = await drawn(talk);
  assert.match(ended!.words, /The toggle is in the header\./);
  assert.doesNotMatch(ended!.words, /look at the header|Every color|Header\.tsx|tests|file0/, "ended, only its answer stays: " + ended!.words);
  assert.match(turnLine(ended!.html).button ?? "", /^Worked for .+, 2 files, \+64 −9$/);
  assert.match(turnLine(ended!.html).line, /aria-label="Turn 1 actions"/, "Rewind and Fork are beside it");

  await talk.reply("Move it to the right");
  const [earlier] = await drawn(talk);
  assert.deepEqual(turnLine(earlier!.html).button, turnLine(ended!.html).button, "the line doesn’t change when the conversation goes on");
  assert.match(earlier!.words, /The toggle is in the header\./);
  assert.doesNotMatch(earlier!.words, /look at the header|Every color/);
  assert.match(turnLine(earlier!.html).line, /aria-label="Turn 1 actions"/, "nor does Rewind go");
});

test("a follow-up by one agent, after several built the request, is one line too, with Stop beside it", async () => {
  const talk = await built([one()]);
  await talk.reply("Add a theme toggle");
  const name = talk.now().lanes.at(-1)!.name;
  await talk.state(name, { status: "applying" });
  await talk.does(name, ...onTheWay);
  const running = (await drawn(talk)).at(-1)!, { button, line } = turnLine(running.html);
  assert.match(button ?? "", /Running the tests$/);
  assert.match(line, /<\/button>.*title="Stop this\.[^>]*>Stop<\/button>/s, "Stop is a button of its own");
  assert.doesNotMatch(running.words, /look at the header|Every color/);
});

test("the agent's own page never closes a turn", async () => {
  const talk = await conversation({ plans: [one()], first: "Add a theme toggle" });
  const name = talk.now().lanes[0]!.name;
  await talk.state(name, { status: "applying" });
  await talk.does(name, ...onTheWay);
  const { Events } = await import("../src/ui/Events.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(Events, { items: talk.lane(name).thread!.items, active: true, lane: true })));
  assert.match(html, /look at the header.*Every color comes from a token/s);
  assert.equal(turnLine(html).button, undefined);
});

test("a failure is said once, where the turn ends, and find goes there for it", async () => {
  const talk = await conversation({ plans: [one(), one()], first: "Add a theme toggle" });
  const name = talk.now().lanes[0]!.name, message = "The model is overloaded.";
  await talk.state(name, { status: "applying" });
  await talk.does(name, ...onTheWay);
  talk.store.notification("thread.failed", { thread: talk.lane(name).threadId, message });
  await talk.state(name, { status: "failed", failure: { code: "overloaded", message } });
  const [failed] = await drawn(talk);
  assert.equal(failed!.words.split(message).length - 1, 1, failed!.words);
  assert.match(failed!.words, /Failed : The model is overloaded\./);
  const { loneItems } = await import("../src/ui/ExchangeView.tsx");
  const notice = loneItems(talk.now()).find((item) => item.kind === "notice")!;
  assert.ok(failed!.html.includes(`data-key="notice${notice.id}"`), "what find reads has its place on the page");
});

/** The words of a message a pointer couldn't select, buttons and names aside. The progress of several tasks is a list of buttons (RunProgress). */
function unselectable(html: string): string[] {
  const open: { tag: string; message: boolean; may: boolean }[] = [], found: string[] = [];
  for (const [, close, tag, attributes, text] of html.matchAll(/<(\/?)([\w-]+)([^>]*?)>|([^<]+)/g)) {
    const at = open.at(-1);
    if (text !== undefined) { if (at?.message && !at.may && text.trim()) found.push(text.trim()); continue; }
    if (close) { while (open.length && open.pop()!.tag !== tag); continue; }
    if (/^(?:br|img|input|hr|wbr)$/.test(tag!) || attributes!.endsWith("/")) continue;
    const classes = /class="([^"]*)"/.exec(attributes!)?.[1]?.split(" ") ?? [];
    open.push({ tag: tag!, message: at?.message || classes.includes("message"),
      may: !!at?.may || classes.includes("selectable") || classes.includes("sr-only") || /^(?:button|svg|time|summary)$/.test(tag!) || attributes!.includes("data-find-skip") });
  }
  return found;
}

test("every word of a message can be selected", async () => {
  assert.deepEqual(unselectable('<li class="message"><p>These can’t.</p><p class="selectable">These <b>can</b>.</p><button><svg><path d="M0 0"></path></svg>Nor need these.</button><p>Nor<br/>can these.</p></li><p>No message.</p>'), ["These can’t.", "Nor", "can these."]);
  // All but the title over a plan for one agent, which RequestPlan draws as a heading ("One" here).
  const check = async (talk: Awaited<ReturnType<typeof conversation>>, what: string) =>
    assert.deepEqual((await drawn(talk)).flatMap(({ html }) => unselectable(html)), [], what);
  const talk = await built([one(), one(), one()]);
  await check(talk, "several agents' work, put together");
  await talk.reply("Add a theme toggle");
  await talk.works(talk.now().lanes.at(-1)!.name, "The toggle is there.");
  await talk.checked();
  await check(talk, "one agent's answer");
  const alone = await conversation({ plans: [one()], first: "Add a theme toggle" }), name = alone.now().lanes[0]!.name;
  await alone.does(name, ...onTheWay);
  await alone.state(name, { status: "failed", failure: { code: "x", message: "The model is overloaded." } });
  await check(alone, "a failure");
  const idle = await conversation({ plans: [one()], first: "Add a theme toggle" });
  await idle.works(idle.now().lanes[0]!.name, "It is there already.", { files: 0, added: 0 });
  await check(idle, "work that changed nothing");
  const cancelled = await conversation({ plans: [several("Support app", "Tickets", "Customers")] });
  await cancelled.store.stopAll(cancelled.id);
  await check(cancelled, "everybody stopped");
  const over = await conversation({ plans: [{ ...several("Support app", "Tickets", "Customers"), plan_first: true }] });
  over.store.cancelRequest(over.id);
  await tick();
  assert.equal(over.now().phase, "cancelled");
  await check(over, "a plan cancelled");
});

/** What a press of each Copy would copy, in order, and which of them always show. */
const copies = (html: string) => [...html.matchAll(/data-copies="([^"]*)" data-always="(\w+)"/g)].map(([, text, always]) => ({ text: text!.replace(/&#x27;/g, "'").replace(/&quot;/g, '"'), always: always === "true" }));

test("Copy takes a message whole, as it was written, and never the steps under a turn's line", async () => {
  const answer = "It’s in **the header**.\n\n- `ThemeToggle` keeps the choice\n- the tokens switch with it";
  const talk = await conversation({ plans: [one()], first: "Add a theme toggle" }), name = talk.now().lanes[0]!.name;
  await talk.does(name, ...onTheWay);
  await talk.works(name, answer);
  assert.deepEqual(copies((await drawn(talk))[0]!.html), [{ text: answer, always: true }], "the final answer’s always shows");
  await talk.reply("Move it to the right");
  assert.deepEqual(copies((await drawn(talk))[0]!.html), [{ text: answer, always: false }]);

  const { ExchangeWords } = await import("../src/ui/ExchangeView.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const long = Array.from({ length: 60 }, (_, n) => `Line ${n}`).join("\n");
  const asked = await conversation({ plans: [one()], first: long });
  const html = renderToStaticMarkup(createElement(StoreContext, { value: asked.store }, createElement(ExchangeWords, { view: asked.now(), index: 0, arrived: false })));
  assert.deepEqual(copies(html).map(({ text }) => text), [long], "a folded message’s too");
});

test("Copy takes all of what several agents' work came to, and the whole of an answer that is shown short", async () => {
  const talk = await built();
  const { lead, words } = report(talk.now());
  assert.deepEqual(copies((await drawn(talk))[0]!.html).at(-1), { text: `${lead} ${words}`, always: true });

  const whole = "Tickets are in one table.\n\nThe rest of it, further down.";
  // One question to several agents: each answer is shown short.
  const request = talk.now(), at = 90_000;
  const asked = { ...request, lanes: request.lanes.filter((lane) => ["Tickets", "Customers"].includes(lane.name)).map((lane) => ({ ...lane, thread: { ...lane.thread!, items: [...lane.thread!.items,
    { kind: "you", id: `${lane.name}:asks`, text: "Where is it kept?", at }, { kind: "agent", id: `${lane.name}:says`, text: whole, at: at + 1 }, { kind: "turn", id: `${lane.name}:turn`, thread: lane.threadId, number: 9, at: at + 2 }] } })) } as typeof request;
  const { RequestTalk } = await import("../src/ui/RequestTalk.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(RequestTalk, { request: asked })));
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /further down/, "shown short");
  assert.equal(copies(html).filter(({ text }) => text === whole).length, 2, html);

  const { wrapUp } = await import("../src/model/wrapUp.ts");
  const writers = await conversation({ plans: [several("Support app", "Tickets", "Customers")] });
  await writers.works("Tickets", whole);
  await writers.works("Customers");
  assert.deepEqual(wrapUp(writers.now())!.map((part) => [part.text, part.whole])[0], ["Tickets are in one table.", whole], "what each agent did, too");
});

test("the clipboard's answer is told: copied, refused, or no clipboard at all", async () => {
  const { putOnClipboard } = await import("../src/ui/Markdown.tsx"), taken: string[] = [];
  assert.equal(await putOnClipboard({ writeText: async (text) => void taken.push(text) }, "**All** of it"), "copied");
  assert.deepEqual(taken, ["**All** of it"]);
  assert.equal(await putOnClipboard({ writeText: async () => { throw new Error("no"); } }, "x"), "refused");
  assert.equal(await putOnClipboard(undefined, "x"), "refused");
});

test("a question asked beside the work stands in the conversation with its answer: among what is said while they work, under the work once it's done", async () => {
  const talk = await built([{ answered: "The stock rules, by Tickets." }], { features: { collab1: "available" } });
  const words = async () => (await drawn(talk)).map((each) => each.words).join(" ");
  await talk.reply("Who wrote the stock rules?");
  let said = await words();
  assert.match(said, /ready to try\..*You .{0,24}Who wrote the stock rules\? Vix Code The stock rules, by Tickets\./);
  assert.equal(said.split("Who wrote").length, 2, "it stands once");
  assert.deepEqual((await drawn(talk)).flatMap(({ html }) => unselectable(html)), []);

  const busy = await conversation({ plans: [several("Support app", "Tickets", "Customers"), { answered: "Tickets is at the queue now." }], features: { collab1: "available" } });
  await busy.state("Tickets", { status: "applying" });
  await busy.state("Customers", { status: "applying" });
  await busy.store.askOrTell(busy.id, "How is it going?", busy.now().lanes.map(({ threadId }) => threadId));
  await tick();
  said = (await drawn(busy)).map((each) => each.words).join(" ");
  assert.match(said, /You .{0,24}How is it going\? Vix Code .{0,24}Tickets is at the queue now\..*Building/);
  assert.equal(busy.calls.filter((call) => call.startsWith("stop") || call.startsWith("steer")).length, 0);
});

test("a message after a decided race is built on what the winner made, and what its agents make reaches Review and the app", async () => {
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), several("More", "Refunds", "Reports")] });
  for (const name of ["Tickets", "Customers"]) await talk.works(name);
  await talk.checked();
  // As `pickRaceWinner` leaves it.
  Object.assign(talk.now(), { race: { lanes: 2, winner: talk.lane("Tickets").id, decidedAt: 1, archived: [] }, finish: undefined });
  talk.calls.length = 0;
  assert.equal(await talk.reply("Add refunds and reports"), true);
  assert.deepEqual(talk.starts.Refunds!.after, [talk.lane("Tickets").threadId]);
  for (const name of ["Refunds", "Reports"]) await talk.works(name);
  assert.deepEqual(talk.calls, ["plan", "start Refunds", "start Reports", "join 3"]);
  assert.deepEqual(writers(talk.now()).map(({ name }) => name), ["Tickets", "Refunds", "Reports"]);
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
});

test("in a conversation with one agent a question and its answer stand in the turn they were asked in, over its report, and the turn stays one line", async () => {
  const { Events } = await import("../src/ui/Events.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const talk = await conversation({ plans: [one()] });
  const items = [
    { kind: "you" as const, id: "y1", at: 500, text: "Show the value of all stock" },
    { kind: "tool" as const, id: "t1", at: 1_000, summary: "Edit src/stock.js", allowed: true, succeeded: true, durationMs: 10 },
    { kind: "tool" as const, id: "t2", at: 9_000, summary: "Run npm test", allowed: true, succeeded: true, durationMs: 10 },
    { kind: "agent" as const, id: "a1", at: 12_000, text: "The overview shows the value." },
  ];
  const asides = [{ id: "q1", at: 5_000, exchange: 0, question: "Which files change?", answer: "So far src/stock.js." }];
  const drawn = (more: object) => renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(Events, { items, active: false, lane: true, folds: true, numbered: false, ...more }))).replace(/<style[^]*?<\/style>/g, "");
  const html = drawn({ asides });
  const order = ["Worked for", "Which files change?", "So far src/stock.js.", "The overview shows the value."].map((words) => html.indexOf(words));
  assert.ok(order.every((at, index) => at > (order[index - 1] ?? -1)), order.join(" "));
  assert.equal(html.split("Worked for").length, 2);
  assert.ok(!drawn({}).includes("Which files change?"));
});

test("what only the person can decide isn't tried again, with an older question open too; and an agent's name stands over something", async () => {
  const review = (name: string, ...of: string[]) => ({ ...several(name), agents: [...of.map((each) => agent(each)), reviewer(`${name} review`, of)] });
  const talk = await conversation({ plans: [review("Stock", "Deliveries", "Items"), review("Search", "Search", "Filters")] });
  for (const [name, of, message] of [["Stock", ["Deliveries", "Items"], ""], ["Search", ["Search", "Filters"], "Add a search page and filters"]] as const) {
    if (message) await talk.reply(message);
    for (const each of of) await talk.works(each);
    await talk.works(`${name} review`, `- [blocker] ${of[0]} counts twice\n  Whose: ${of[0]}`, { files: 0 });
    await talk.works(of[0], `Ask F${name === "Stock" ? 1 : 2}: Should it be refused, or changed?`);
    await talk.checked();
  }
  assert.equal(talk.now().finish?.phase, "needsYou");
  const { buttons } = (await drawn(talk)).at(-1)!;
  assert.ok(buttons.includes("Try it") && !buttons.includes("Try again"), buttons.join());

  const { Events } = await import("../src/ui/Events.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const step = (id: string, at: number) => ({ kind: "tool" as const, id, at, summary: `Read ${id}`, allowed: true, succeeded: true, durationMs: 1 });
  const items = [{ kind: "you" as const, id: "y", at: 1, text: "Do it" }, { kind: "agent" as const, id: "a", at: 20, text: "I’m reading the page." }, step("x.ts", 30), { kind: "notice" as const, id: "n", at: 33, tone: "info" as const, text: "Paused." }, step("z.ts", 50)];
  const asides = [{ id: "q", at: 35, exchange: 0, question: "How far is it?", answer: "It is reading the page." }];
  const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(Events, { items, asides, active: true, folds: true, lane: true, numbered: false, voice: "Claude Code" } as never)));
  assert.equal(html.replace(/<[^>]+>/g, "|").split("|Claude Code|").length, 2, "once, over its words");
});

test("the record says what each agent tried by its steps, however long its report is, and nothing its steps don't prove", async () => {
  const talk = await conversation({ plans: [several("Clinic", "Booking page", "Staff page", "Server")] });
  let steps = 0;
  const step = (text: string) => call(`s${steps += 1}`, text);
  await talk.does("Booking page", ...step("Open a page in the browser"), ...step("Click on the page"), ...step("Run npm test 2>&1 | grep pass"));
  await talk.does("Staff page", ...step("Open a page in the browser"), ...step("Run cd public && cat > staff.html"));
  await talk.does("Server", ...step("Edit server.js"), ...step("Run grep -rnE \"jest|vitest|mocha\" package.json"), ...step("Run npm install --save-dev vitest"), ...step("Run cat > README.md <<'E'\nnpm test\nE"), step("Run npm test")[0]!);
  for (const name of ["Booking page", "Staff page", "Server"]) await talk.works(name, `${name} is done. ${"It does a lot. ".repeat(400)}`);
  const record = soFarNow(talk.now());
  assert.match(record, /- Booking page: [^\n]*\n    By its steps it used it in the browser and ran checks\.\n    It said: /);
  assert.match(record, /- Staff page: [^\n]*\n    By its steps it looked at it in the browser\.\n/);
  assert.match(record, /- Server: [^\n]*\n    It said: /, "looking for a tool, getting it, writing about it and a command nobody saw end are no check, and what isn't known isn't said");
});

test("that an agent at work changed nothing is only said while all it did was read", async () => {
  const at = async (...texts: string[]) => {
    const talk = await conversation({ plans: [one()] }), { name } = talk.now().lanes[0]!;
    await talk.does(name, ...texts.map((text, index) => ({ kind: "tool", id: `s${index}`, text })));
    return { talk, record: () => soFarNow(talk.now()) };
  };
  assert.match((await at("Read a.ts", "Search src")).record(), /It has changed no file so far\./);
  for (const step of ["Use mcp__filesystem__write_file", "Delete old.ts", "Move a.ts to b.ts"]) assert.doesNotMatch((await at("Read a.ts", step)).record(), /changed no file/, step);
});

test("tests that were cut off say so and why, and are never told as passed", async () => {
  const { Check } = await import("../src/ui/RunProgress.tsx");
  const MAY = "Vix Code can't tell whether this passes: tests can't open ports of their own here.";
  const ran = async (check: object, tries: string[] = []) => {
    const talk = await conversation({ plans: [{ ...several("App", "A", "B"), tries }] });
    for (const name of ["A", "B"]) await talk.works(name);
    const { app } = talk.now().finish!;
    talk.calls.length = 0;
    talk.store.notification("environment.state", { thread: app, state: "running", port: 41_030 });
    await tick();
    talk.store.notification("request.checks", { app, done: true, checks: [{ name: "npm run typecheck", role: "typecheck", state: "passed", seconds: 2 }, check] });
    await tick(); await tick();
    return talk;
  };
  const late = await ran({ name: "npm test", role: "test", state: "notRun", kind: "timedOut", seconds: 300, lines: [MAY, "It took too long and was stopped."] });
  assert.deepEqual(late.calls.filter((call) => /tell|start/.test(call)), [], "nobody is sent to repair it");
  assert.match(summary(late.now()), /The type check passed\. The tests took too long and were stopped, so I can’t tell whether they pass\./);
  const row = renderToStaticMarkup(createElement(Check, { check: verdicts(late.now().finish!).find(({ label }) => label === "Tests")! }));
  assert.match(row, /<button[^>]*aria-expanded="false".*Took too long/s, "its lines open, with the reason first");
  assert.match(soFarNow(late.now()), /How it stands: it is together and ready to try, and not all of its checks ran\./);

  // The time was up before its turn came.
  const never = await ran({ name: "npm test", role: "test", state: "notRun", kind: "timedOut", lines: ["The checks before it took too long."] });
  assert.match(summary(never.now()), /The tests weren’t run\./);

  const now = late.now(), stands = (states: string[]) => soFarNow({ ...now, finish: { ...now.finish!, phase: "trying", checks: states.map((state) => ({ name: "npm test", role: "test", state })) as never } }).split("\n").at(-1)!;
  assert.match(stands(["passed"]), /is being tried, and its checks passed\.$/);
  assert.match(stands(["notRun"]), /is being tried, and it wasn’t checked\.$/);
  assert.match(stands([]), /is being tried, and it wasn’t checked\.$/);
});
