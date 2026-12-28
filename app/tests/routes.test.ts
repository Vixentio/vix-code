// What the person writes to nobody in particular while several agents work (model/routes.ts, store.ts `write`): it goes to
// those who have something to do because of it, each its own part, and nobody else is disturbed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { agentLabel, agentText, passedOn } from "../src/model/laneMessages.ts";
import { exchangeNow } from "../src/model/exchange.ts";
import { hearers, parseRoute, whoWorks } from "../src/model/routes.ts";
import { passedTo, requestTalk } from "../src/model/requestTalk.ts";
import { laneInstruction } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { savedSender } from "../src/model/thread.ts";
import { triesOf } from "../src/model/finish.ts";
import { agent, conversation, several, summary, tick } from "./conversation.ts";

const WORDS = "Before finishing, check your pages on a phone and on a desktop. Also have the finished Orders and Guests features checked through their main steps.";
const ROUTES = { features: { collab1: "available", messageRoutes: "available" } };
/** Base is done and so are Orders and Guests on top of it; Kitchen and Bills are at work; Reports waits for Bills. */
async function restaurant(answers: unknown[], more: object = {}) {
  const plan = { ...several("Restaurant app", "Base"), agents: [agent("Base"), ...["Orders", "Guests", "Kitchen", "Bills"].map((name) => agent(name, ["Base"])), agent("Reports", ["Bills"])] };
  const talk = await conversation({ first: "Build a restaurant app", plans: [plan, ...answers as object[]], ...ROUTES, ...more });
  for (const name of ["Base", "Orders", "Guests"]) await talk.works(name);
  for (const name of ["Kitchen", "Bills"]) await talk.state(name, { status: "applying" });
  talk.calls.length = 0;
  for (const name of Object.keys(talk.said)) delete talk.said[name];
  const write = async (words: string, attached?: never) => { const failed = await talk.store.write(talk.id, words, attached); await tick(); return failed; };
  const stages = () => Object.fromEntries(talk.now().lanes.map(({ name, thread }) => [name, thread?.task?.status ?? "waits"]));
  return { ...talk, write, stages };
}
const ROUTED = {
  answered: false,
  route: {
    to: [{ agent: "Kitchen", message: "Check the kitchen page at a phone's and a desktop's width." }, { agent: "Bills", message: "Check the bills page at a phone's and a desktop's width." }],
    together: ["Take an order and see it reach the kitchen", "Seat a guest and move them to another table"],
    said: "I’m checking the kitchen and the bills at both widths now. Orders and Guests get tried once it’s all one app.",
  },
};

test("a message about some of the work goes to those it concerns, each its own part, and who is done is left alone", async () => {
  const talk = await restaurant([ROUTED]);
  assert.deepEqual(await talk.write(WORDS), []);
  assert.deepEqual(talk.calls, ["plan", "tell Kitchen", "tell Bills"]);
  assert.deepEqual(talk.stages(), { Base: "needsReview", Orders: "needsReview", Guests: "needsReview", Kitchen: "applying", Bills: "applying", Reports: "waits" });
  assert.match(talk.said.Kitchen![0]!, /^Check the kitchen page at a phone's and a desktop's width\.\n\nThis is your part[^]*They wrote:\n> Before finishing/);
  assert.doesNotMatch(talk.said.Kitchen![0]!, /bills page/, "nobody reads what another was asked");
  assert.equal(talk.lane("Reports").told, undefined);
  // The person's words stand once, with what is done about them, and no agent's part passes for something they wrote.
  assert.deepEqual(talk.now().asides?.map(({ question, answer, to }) => [question, answer, to?.map(({ state }) => state)]), [[WORDS, ROUTED.route.said, ["sent", "sent"]]]);
  const theirs = talk.lane("Kitchen").thread!.items.findLast(({ kind }) => kind === "you") as { text: string; from?: never };
  assert.deepEqual([theirs.text, agentLabel(theirs.from)], [ROUTED.route.to[0]!.message, "From Vix Code"]);
  assert.ok(!JSON.stringify(requestTalk(talk.now())).includes("phone's and a desktop's width"));
});

test("the planner hears who works, where each stands and whose work each can see", async () => {
  const talk = await restaurant([ROUTED]);
  await talk.write(WORDS);
  const { followUp } = talk.asked.at(-1)!;
  assert.deepEqual([followUp!.atWork, followUp!.together], [true, true]);
  assert.deepEqual(followUp!.agents!.map(({ name, stands, has }) => [name, stands, has]), [
    ["Base", "finished", []], ["Orders", "finished", ["Base"]], ["Guests", "finished", ["Base"]], ["Kitchen", "working", ["Base"]], ["Bills", "working", ["Base"]], ["Reports", "waiting", ["Base", "Bills"]],
  ]);
  assert.match(followUp!.agents![1]!.part, /Build Orders/);
});

test("what needs everyone's work is tried once it is one app, and said when it wasn't", async () => {
  const talk = await restaurant([ROUTED]);
  await talk.write(WORDS);
  assert.deepEqual(triesOf(talk.now()).slice(0, 2), ROUTED.route.together);
  for (const name of ["Kitchen", "Bills", "Reports"]) await talk.works(name);
  // Without one app to try them in, it says so as well.
  const apart = { ...talk.now(), finish: undefined };
  assert.match(summary(apart), /I didn’t try:[^]*Take an order and see it reach the kitchen/);
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
  assert.match(summary(talk.now()), /I didn’t try:\n• Take an order and see it reach the kitchen\n• Seat a guest/, "its page never opened here");
  await talk.reply("Add a wine list");
  assert.deepEqual(triesOf(talk.now()), [], "the next message has its own");
});

test("one that hasn't begun reads its part in its first words", async () => {
  const talk = await restaurant([{ answered: false, route: { to: [{ agent: "Reports", message: "Use euros in every report." }], together: [], said: "" } }]);
  await talk.write("The reports should be in euros");
  assert.deepEqual([talk.calls, talk.now().asides?.[0]?.to?.map(({ state }) => state), talk.now().asides?.[0]?.answer], [["plan"], ["waits"], "I’m on it."]);
  assert.match(laneInstruction(talk.now(), talk.lane("Reports")), /Use euros in every report\./);
});

test("a finished agent works again only when the message is for it", async () => {
  const talk = await restaurant([{ answered: false, route: { to: [{ agent: "Orders", message: "Show the newest order at the top." }], together: [], said: "The newest order goes to the top." } }]);
  await talk.write("The newest order should be at the top");
  assert.deepEqual(talk.calls, ["plan", "tell Orders"]);
});

test("a question is answered and goes to nobody", async () => {
  const talk = await restaurant([{ answered: "Orders and Guests are done. Kitchen and Bills are being built." }]);
  await talk.write("How far are we?");
  assert.deepEqual([talk.calls, talk.now().asides?.[0]?.answer, talk.now().asides?.[0]?.to], [["plan"], "Orders and Guests are done. Kitchen and Bills are being built.", undefined]);
});

test("without an answer that can be used it goes to those at work, as the person wrote it", async () => {
  const lost = () => { throw { reason: "noAnswer", message: "" }; };
  const nobody = { answered: false, route: { to: [{ agent: "Cellar", message: "Check it." }], together: [], said: "" } };
  for (const answer of [{ answered: false }, nobody, lost]) {
    const talk = await restaurant([answer]);
    await talk.write("Use bigger buttons");
    assert.deepEqual(talk.calls, ["plan", "tell Kitchen", "tell Bills"]);
    assert.deepEqual([talk.said.Kitchen, talk.lane("Reports").told, talk.now().asides], [["Use bigger buttons"], ["Use bigger buttons"], undefined]);
  }
  // With an engine that can't say, nobody is asked first.
  const older = await restaurant([], { features: { collab1: "available" } });
  await older.write("Use bigger buttons");
  assert.deepEqual(older.calls, ["tell Kitchen", "tell Bills"]);
  await older.write("Guests needs a search");
  assert.deepEqual(older.calls.slice(2), ["tell Guests", "tell Kitchen", "tell Bills"], "one that is named hears it as well");
});

test("when the person says everybody should know, everybody gets their words", async () => {
  const talk = await restaurant([{ answered: false, route: { everyone: true, to: [], together: [], said: "" } }]);
  await talk.write("Tell every agent: no new packages");
  assert.deepEqual(talk.calls, ["plan", "tell Base", "tell Orders", "tell Guests", "tell Kitchen", "tell Bills"]);
  assert.deepEqual([talk.said.Base, talk.lane("Reports").told, talk.now().asides], [["Tell every agent: no new packages"], ["Tell every agent: no new packages"], undefined]);
});

test("everyone gets what the person sends to everyone, and one agent what is for it", async () => {
  const talk = await restaurant([]);
  const threads = whoWorks(talk.now(), false, false).filter(({ agent }) => agent.stands !== "waiting").map(({ lane }) => lane.threadId);
  assert.deepEqual(await talk.store.tellAll(talk.id, "Stop using icons", threads), []);
  assert.deepEqual(talk.calls, ["tell Base", "tell Orders", "tell Guests", "tell Kitchen", "tell Bills"]);
  assert.deepEqual(talk.lane("Reports").told, ["Stop using icons"]);
  talk.calls.length = 0;
  await talk.store.say(talk.lane("Orders").threadId, "Only you");
  assert.deepEqual(talk.calls, ["tell Orders"]);
});

test("two messages in a row while it is seen who they are for are one", async () => {
  let answer = (_: object) => {};
  const slow = () => new Promise<object>((resolve) => { answer = resolve; });
  const talk = await restaurant([slow, ROUTED]);
  await talk.write("Check your pages on a phone");
  assert.deepEqual(talk.now().asides?.map(({ question }) => question), ["Check your pages on a phone"]);
  await talk.write("and on a desktop");
  answer(ROUTED);
  await tick();
  assert.deepEqual(talk.now().asides?.map(({ question }) => question), ["Check your pages on a phone\n\nand on a desktop"]);
  assert.equal(talk.asked.at(-1)!.words, "Check your pages on a phone\n\nand on a desktop");
  assert.deepEqual(talk.calls.filter((call) => call.startsWith("tell")), ["tell Kitchen", "tell Bills"]);
});

test("a message while the one before is on its way to its agents doesn't send that one again", async () => {
  let arrive = () => {};
  const gate = new Promise<void>((resolve) => { arrive = resolve; }), told: string[] = [];
  const steer = async (_: string, text: string) => { told.push(text.split("\n")[0]!); await gate; return {}; };
  const again = { answered: false, route: { to: [{ agent: "Bills", message: "Make the bills blue." }], together: [], said: "They turn blue." } };
  const talk = await restaurant([ROUTED, again], { ports: { steer } });
  await talk.write(WORDS);
  assert.equal(told.length, 1, "the first agent is being told");
  const second = talk.write("Make the bills blue");
  await tick();
  arrive();
  await second;
  await tick();
  assert.deepEqual(told, [ROUTED.route.to[0]!.message, ROUTED.route.to[1]!.message, "Make the bills blue."]);
  assert.deepEqual(talk.now().asides?.map(({ question }) => question), [WORDS, "Make the bills blue"]);
});

test("when everyone is done by the time it is seen, it is the next thing they asked for", async () => {
  let answer = (_: object) => {};
  const talk = await restaurant([() => new Promise<object>((resolve) => { answer = resolve; }), several("Checks", "Look")]);
  await talk.write(WORDS);
  for (const name of ["Kitchen", "Bills", "Reports"]) await talk.works(name);
  answer(ROUTED);
  await tick();
  assert.deepEqual([exchangeNow(talk.now()), talk.now().instruction, talk.now().asides], [1, WORDS, undefined]);
  assert.deepEqual(talk.calls.filter((call) => call.startsWith("tell")), []);
});

test("one the person stopped meanwhile isn't started again, and it says when nobody has it", async () => {
  let answer = (_: object) => {};
  const slow = () => new Promise<object>((resolve) => { answer = resolve; });
  const talk = await restaurant([slow, slow]);
  await talk.write(WORDS);
  await talk.state("Kitchen", { status: "stopped" });
  answer(ROUTED);
  await tick();
  assert.deepEqual(talk.now().asides?.[0]?.to?.map(({ state }) => state), ["missed", "sent"]);
  assert.deepEqual(talk.calls, ["plan", "tell Bills"]);
  await talk.write("Make the bills blue");
  await talk.state("Bills", { status: "stopped" });
  answer({ answered: false, route: { to: [{ agent: "Bills", message: "Make it blue." }], together: [], said: "It turns blue." } });
  await tick();
  assert.deepEqual([talk.now().asides?.[1]?.to, /Nobody got it/.test(talk.now().asides?.[1]?.answer ?? "")], [undefined, true]);
});

test("after Stop all nothing starts because of a message that was still being read or was on its way", async () => {
  let answer = (_: object) => {}, arrive = () => {};
  const toDone = { answered: false, route: { ...ROUTED.route, to: [...ROUTED.route.to, { agent: "Orders", message: "Check the orders page." }] } };
  const read = await restaurant([() => new Promise<object>((resolve) => { answer = resolve; })]);
  await read.write(WORDS);
  await read.store.stopAll(read.id);
  answer(toDone);
  await tick();
  assert.deepEqual(read.calls.filter((call) => /^(?:tell|resume|start)/.test(call)), []);
  assert.deepEqual([read.now().asides?.map(({ question, to, together }) => [question, to, together]), /Nobody got it/.test(read.now().asides?.[0]?.answer ?? "")], [[[WORDS, undefined, undefined]], true]);

  const gate = new Promise<void>((resolve) => { arrive = resolve; }), told: string[] = [];
  const sent = await restaurant([toDone], { ports: { steer: async (_: string, text: string) => { told.push(text.split("\n")[0]!); await gate; return {}; } } });
  await sent.write(WORDS);
  await sent.store.stopAll(sent.id);
  arrive();
  await tick();
  assert.equal(told.length, 1, "only the one that was being told");
  assert.deepEqual(sent.now().asides?.[0]?.to?.map(({ state }) => state), ["sent", "missed", "missed"]);
});

test("what is tried at the end doesn't stand in for the agents who were to do something now", async () => {
  let answer = (_: object) => {};
  const talk = await restaurant([() => new Promise<object>((resolve) => { answer = resolve; })]);
  await talk.write(WORDS);
  for (const name of ["Kitchen", "Bills"]) await talk.state(name, { status: "stopped" });
  answer(ROUTED);
  await tick();
  assert.deepEqual([talk.now().asides?.[0]?.to, /Nobody got it/.test(talk.now().asides?.[0]?.answer ?? "")], [undefined, true]);
});

test("closing the app between two parts leaves who has theirs and who doesn't", async () => {
  let arrive = () => {}, second = false;
  const talk = await restaurant([ROUTED], { ports: { steer: async () => { if (second) await new Promise<void>((resolve) => { arrive = resolve; }); second = true; return {}; } } });
  await talk.write(WORDS);
  const back = parseSaved(JSON.parse(JSON.stringify(talk.now())), 1)!;
  assert.deepEqual(back.asides?.[0]?.to?.map(({ state }) => state), ["sent", "missed"]);
  assert.equal(back.asides?.[0]?.answer, ROUTED.route.said);
  arrive();
  await tick();
  assert.deepEqual(talk.now().asides?.[0]?.to?.map(({ state }) => state), ["sent", "sent"]);
});

test("a part that waits in an agent's queue is not said to be done when the person takes it out, and keeps its name when it goes", async () => {
  const refuse = async () => { throw { reason: "tooLate", message: "" }; };
  const talk = await restaurant([ROUTED], { ports: { steer: refuse } });
  await talk.write(WORDS);
  const queued = (name: string) => talk.lane(name).queued?.items ?? [];
  assert.deepEqual([queued("Kitchen").length, passedTo(talk.now(), talk.now().asides![0]!).map(({ state }) => state)], [1, ["waits", "waits"]]);
  talk.store.queue.remove(talk.lane("Kitchen").threadId, queued("Kitchen")[0]!.id);
  assert.deepEqual(passedTo(talk.now(), talk.now().asides![0]!).map(({ state }) => state), ["missed", "waits"]);
});

test("an agent that sums up its conversation reads its part after that", async () => {
  const talk = await restaurant([ROUTED]);
  talk.store.get().threads[talk.lane("Kitchen").threadId]!.summarising = true as never;
  await talk.write(WORDS);
  assert.deepEqual([talk.calls, talk.lane("Kitchen").queued?.items.length, passedTo(talk.now(), talk.now().asides![0]!)[0]!.state], [["plan", "tell Bills"], 1, "waits"]);
});

test("what was passed on is there after a restart, and what comes next knows of it", async () => {
  const talk = await restaurant([ROUTED, { answered: "Yes." }]);
  await talk.write(WORDS);
  const back = parseSaved(JSON.parse(JSON.stringify(talk.now())), 1)!;
  assert.deepEqual(back.asides, talk.now().asides);
  assert.deepEqual(savedSender({ routed: "a1" }), { routed: "a1" });
  await talk.write("Is it checked?");
  assert.match(talk.asked.at(-1)!.followUp!.soFar, /They also wrote: Before finishing[^]*Kitchen was asked: Check the kitchen page[^]*To be tried once it is one app: Take an order/);
});

test("an answer about somebody who isn't there, or twice about one, isn't used", async () => {
  const talk = await restaurant([]), who = whoWorks(talk.now(), false, false), part = (name: string, message = "Do it.") => ({ agent: name, message });
  const read = (to: unknown, together: unknown = [], said: unknown = "") => parseRoute({ to, together, said }, who);
  assert.equal(read([part("Orders")])?.to.length, 1);
  for (const wrong of [[part("Nobody")], [part("Orders"), part("Orders")], [part("Orders", " ")], [null], "Orders"]) assert.equal(read(wrong), null);
  assert.equal(read([]), null);
  assert.deepEqual(read([], ["Take an order", 4, " "], 7), { to: [], together: ["Take an order"], said: "" });
  // Without a planner: whoever is at work, and whoever is named as a whole word.
  const names = (words: string) => hearers(who, words).map((thread) => talk.now().lanes.find(({ threadId }) => threadId === thread)!.name);
  assert.deepEqual([names("Make the baseline blue"), names("orders: bigger rows")], [["Kitchen", "Bills"], ["Orders", "Kitchen", "Bills"]]);
});

test("an agent's part carries the person's words, and is shown without them", () => {
  const text = passedOn("Check your page.", "Check all pages.\nAlso the menu.");
  assert.match(text, /^Check your page\.\n\n[^]*> Check all pages\.\n> Also the menu\.$/);
  assert.equal(agentText(text, { routed: "a" }), "Check your page.");
  assert.equal(passedOn("Use blue", " Use blue "), "Use blue");
  assert.ok(passedOn("Do it.", "w".repeat(20_000)).length < 6_500);
});

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    // The microphone's state has none for a page that is only drawn once.
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8").replace(/useSyncExternalStore\(([^;\n]+?), ([^;\n]+)\);/g, "useSyncExternalStore($1, $2, $2);"), {
      fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

test("the message box is to Vix Code while several work, and one agent or every agent only when the person picks them", async () => {
  const { RequestComposer } = await import("../src/ui/RequestComposer.tsx"), { StoreContext } = await import("../src/ui/useStore.ts");
  const talk = await restaurant([]);
  const html = renderToStaticMarkup(createElement(StoreContext, { value: talk.store }, createElement(RequestComposer, { request: talk.now() })));
  assert.match(html, /aria-label="Message to Vix Code"/);
  assert.match(html, /title="Who it goes to"[^>]*>[^]*Vix Code/);
  assert.doesNotMatch(html, /Message to every agent/);
});
