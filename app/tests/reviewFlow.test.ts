// What becomes of what a review found when things don't go straight: who has the last word on it, what the person decides,
// what is stopped or fails on the way, and what they write meanwhile (model/findings.ts, reviewStore.ts, store.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { exchangeAt, soFarNow } from "../src/model/exchange.ts";
import { mayAsk } from "../src/model/asides.ts";
import { allFindings, findingsRecord, openWords, stateOf } from "../src/model/findings.ts";
import { heldByReview } from "../src/model/finish.ts";
import { updateHelps } from "../src/model/publication.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { summariseRequest, type Request } from "../src/model/request.ts";
import { createStore, type Ports } from "../src/store.ts";
import { agent, built, conversation, FOUND, one, projects, reviewer, several, stockroom, summary, tick } from "./conversation.ts";

type Talk = Awaited<ReturnType<typeof conversation>>;
const collab = { features: { collab1: "available" } } as object;
const ONE = "- [blocker] A delivery that is sent twice is counted twice\n  Whose: Deliveries";
const states = (request: Request) => allFindings(request).map((finding) => `${finding.id} ${stateOf(finding)}`);
const later = <T,>() => { let done!: (value: T) => void; const promise = new Promise<T>((resolve) => { done = resolve; }); return { promise, done }; };
const settle = async () => { await tick(); await tick(); };
const stockPlan = { ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] };
/** Two agents built, and the review after both is at work. */
async function reviewedUpTo(ports: object): Promise<Talk> {
  const talk = await conversation({ first: "Build a stock app", plans: [stockPlan], ports } as object);
  for (const name of ["Deliveries", "Items"]) await talk.works(name);
  return talk;
}
/** Two agents build, and a review after both says `report`. */
async function reviewed(report: string, plans: object[] = [], more: object = {}): Promise<Talk> {
  const talk = await conversation({ first: "Build a stock app", plans: [stockPlan, ...plans], ...more });
  for (const name of ["Deliveries", "Items"]) await talk.works(name);
  await talk.works("Data review", report, { files: 0 });
  return talk;
}
/** One builds, one reviews that, and one waits for the review. The one that built asks the person about it. */
async function asks(...plans: object[]): Promise<Talk> {
  const talk = await conversation({ first: "Build a stock app", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), reviewer("Data review", ["Deliveries"]), agent("Screens", ["Data review"])] }, ...plans] });
  await talk.works("Deliveries");
  await talk.works("Data review", ONE, { files: 0 });
  await talk.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  talk.calls.length = 0;
  return talk;
}
/** Two agents at work, and a question to both whose answer is still looked up. */
async function askedMeanwhile(ports: object = {}) {
  const wait = later<object>();
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), () => wait.promise], ...collab, ports } as object);
  for (const name of ["Tickets", "Customers"]) await talk.state(name, { status: "applying" });
  const threads = ["Tickets", "Customers"].map((name) => talk.lane(name).threadId);
  await talk.store.askOrTell(talk.id, "Can you use blue?", threads);
  talk.calls.length = 0;
  return { ...talk, threads, noAnswer: async () => { wait.done({ answered: "" }); await settle(); } };
}

// MARK: - Who has the last word

test("work isn't ready on the word of who changed it: a second look that fails, or says nothing, leaves it to the person", async () => {
  const failed = await reviewed(ONE);
  await failed.works("Deliveries", "Fixed F1: refused");
  await failed.state("Data review 2", { status: "failed", failure: { code: "usageLimit", message: "Out of usage." } });
  await failed.checked();
  assert.deepEqual([failed.now().finish?.phase, states(failed.now())], ["needsYou", ["F1 asks"]]);
  assert.match(summary(failed.now()), /It was put right, but the second look ended before it was done\./);

  const silent = await reviewed(ONE);
  await silent.works("Deliveries", "Fixed F1: refused");
  await silent.works("Data review 2", "Looks good to me.", { files: 0 });
  assert.deepEqual([silent.calls.at(-1), silent.now().finish], ["tell Data review 2", undefined], "asked for its lines once");
  assert.match(silent.said["Data review 2"]![0]!, /^Say what came of each of these\.[^]*F1 A delivery that is sent twice/);
  await silent.works("Data review 2", "As I said, good.", { files: 0 });
  await silent.checked();
  assert.deepEqual([silent.now().finish?.phase, states(silent.now())], ["needsYou", ["F1 asks"]]);
  // The person looks for themselves.
  await silent.store.decideFinding(silent.id, "F1", "leave");
  assert.deepEqual([silent.now().finish?.phase, states(silent.now())], ["ready", ["F1 fixed"]]);
});

test("a second look that says it in other marks counts, for and against", async () => {
  for (const [words, phase] of [["**F1 is fixed** — sent twice, counted once", "ready"], ["Not fixed F1 (blocker): counted twice", undefined]] as const) {
    const talk = await reviewed(ONE);
    await talk.works("Deliveries", "Fixed F1 — a second one is refused");
    await talk.works("Data review 2", words, { files: 0 });
    if (phase) await talk.checked();
    assert.deepEqual([talk.now().finish?.phase, states(talk.now())], [phase, [phase ? "F1 verified" : "F1 repairing"]], words);
  }
});

test("asking the reviewer for its list again opens nothing that was put right", async () => {
  const talk = await reviewed(ONE);
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.works("Data review 2", "Fixed F1: seen", { files: 0 });
  await talk.checked();
  await talk.store.steer(talk.lane("Data review").threadId, "List your findings again, please");
  await talk.works("Data review", ONE, { files: 0 });
  assert.deepEqual(states(talk.now()), ["F1 verified"]);
});

test("a final pass that can't be reached doesn't make what it was sent for disappear, and gets no more than a message holds", async () => {
  let refuse = false;
  const talk = await stockroom({ ports: { steer: async () => { if (refuse) throw { reason: "engineTimeout", message: "It took too long." }; return {}; } } });
  await talk.works("Data review", FOUND, { files: 0 });
  for (const name of ["Items", "Deliveries"]) await talk.works(name);
  await talk.checked();
  await talk.works("Final pass", "Fixed F1: refused when it is there\nFixed F2: a name is needed");
  refuse = true;
  await talk.works("Data review 2", "Still there F1: it is counted twice\nFixed F2: seen", { files: 0 });
  if (talk.now().finish?.phase === "checking") await talk.checked();
  await settle();
  assert.deepEqual([talk.now().finish?.phase, states(talk.now())], ["needsYou", ["F1 open", "F2 verified"]]);

  const long = (n: number) => `- [blocker] Problem number ${n} loses what was saved\n  Where: src/a${n}.ts\n  Why: ${"it goes wrong in this way and that way ".repeat(24)}`;
  const many = await stockroom();
  await many.works("Data review", FOUND, { files: 0 });
  for (const name of ["Items", "Deliveries"]) await many.works(name);
  await many.checked();
  await many.works("Final pass", "Fixed F1: refused when it is there\nFixed F2: a name is needed");
  await many.works("Data review 2", `Still there F1: it is counted twice\nFixed F2: seen\n\n${[1, 2, 3, 4, 5, 6].map(long).join("\n\n")}`, { files: 0 });
  await many.checked();
  const lengths = Object.values(many.said).flat().map(({ length }) => length);
  assert.ok(lengths.length && lengths.every((length) => length <= 4_000), String(lengths));
});

// MARK: - What the person decides

test("what an agent asks about a finding is answered by writing: it goes on with that, and whoever waited for it starts", async () => {
  for (const plan of [one({ continues: true }), one()]) {
    const talk = await asks(plan);
    assert.equal(summariseRequest(talk.now()).section, "needs-you");
    await talk.reply("Refuse it.");
    assert.deepEqual([talk.calls, talk.said.Deliveries!.at(-1), states(talk.now())], [["plan", "tell Deliveries"], "Refuse it.", ["F1 repairing"]]);
    await talk.works("Deliveries", "Fixed F1: the second one is refused");
    assert.deepEqual(talk.calls.slice(2), ["start Data review 2", "start Screens"], "nobody who waited was left out");
  }
});

test("a finding the person wants left as it is stays settled, also in what they ask for next", async () => {
  const talk = await reviewed(ONE, [one({ continues: true }), one()]);
  await talk.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "needsYou");
  await talk.reply("Leave it, that is what I want.");
  await talk.works("Deliveries", "Left F1: you want it that way");
  assert.deepEqual(states(talk.now()), ["F1 left"]);
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready", "what waited for that word is checked to the end");
});

test("Leave it and Fix it settle one without a word written, and the work goes on from there", async () => {
  const left = await reviewed(ONE);
  await left.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  await left.checked();
  assert.equal(heldByReview(exchangeAt(left.now())), true, "there is nothing for the checks to try again");
  assert.deepEqual(requestProgress(exchangeAt(left.now()), undefined, true)!.stages.slice(-3).map(({ id, mark }) => `${id} ${mark}`), ["review needs-you", "join review", "check review"]);
  await left.store.decideFinding(left.id, "F1", "leave");
  assert.deepEqual([left.now().finish?.phase, states(left.now())], ["ready", ["F1 left"]]);
  assert.match(summary(left.now()), /^It’s ready to try\./);

  const fix = await asks();
  await fix.store.decideFinding(fix.id, "F1", "leave");
  assert.deepEqual(fix.calls, ["start Screens"], "who waited for it starts");

  const again = await reviewed(ONE);
  await again.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  await again.checked();
  again.calls.length = 0;
  await again.store.decideFinding(again.id, "F1", "fix");
  assert.deepEqual([again.calls, states(again.now())], [["tell Deliveries"], ["F1 repairing"]]);
  await again.works("Deliveries", "Fixed F1: refused");
  await again.works("Data review 2", "Fixed F1: seen", { files: 0 });
  await again.checked();
  assert.equal(again.now().finish?.phase, "ready");
});

test("Always ask gives what a review found to nobody by itself: the person says so for each", async () => {
  const talk = await conversation({ first: "Build a stock app", mode: "alwaysAsk", plans: [{ ...several("Stock app"), agents: [agent("Deliveries"), agent("Items"), reviewer("Data review", ["Deliveries", "Items"])] }] });
  await talk.store.approveRequest(talk.id);
  await tick();
  for (const name of ["Deliveries", "Items"]) await talk.works(name);
  talk.calls.length = 0;
  await talk.works("Data review", ONE, { files: 0 });
  assert.deepEqual([talk.calls, states(talk.now()), summariseRequest(talk.now()).section], [[], ["F1 open"], "needs-you"]);
  await talk.store.decideFinding(talk.id, "F1", "fix");
  assert.deepEqual(talk.calls, ["tell Deliveries"]);
  await talk.works("Deliveries", "Fixed F1: refused");
  assert.deepEqual([talk.calls, states(talk.now())], [["tell Deliveries"], ["F1 fixed"]], "nor does another one look by itself");
});

// MARK: - Stopped, and closed

test("Stop while somebody looks again begins nothing; going on without that look is the person's word for it", async () => {
  const talk = await reviewed(ONE);
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.state("Data review 2", { status: "applying" });
  talk.calls.length = 0;
  await talk.store.stopAll(talk.id);
  await talk.state("Data review 2", { status: "stopped", state: "interrupted" });
  assert.deepEqual([talk.calls, talk.now().finish], [["stop Data review 2"], undefined]);
  assert.match(summary(talk.now()), /it’s put right, but nobody checked that again/);
  talk.store.goOnWithout(talk.id, talk.lane("Data review 2").id);
  await tick();
  await talk.checked();
  assert.equal(talk.now().finish?.phase, "ready");
});

test("after a restart nothing says that somebody is still at it, and going on gives it back to its agent", async () => {
  const talk = await reviewed(ONE);
  await talk.state("Deliveries", { status: "applying" });
  const raw = JSON.parse(JSON.stringify(talk.now())), calls: string[] = [];
  raw.lanes.find(({ name }: { name: string }) => name === "Deliveries").thread.task = { ...raw.lanes[0].thread.task, status: "needsReview", state: "needsReview" };
  let time = 50_000, ids = 900;
  const store = createStore({
    accountState: async () => ({ signedIn: false }), signOut: async () => undefined, engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => projects, workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "offline", message: "" }; }, herePlan: { make: async (plan: string) => ({ plan, succeeded: true, proposal: one({ continues: true }) }), stop: async () => ({}) },
    start: async (...args: unknown[]) => { calls.push(`start ${args[5]}`); return {}; }, answer: async () => ({}), approvePlan: async () => ({}), stop: async () => ({}), resume: async () => ({}),
    steer: async (thread: string, text: string) => { calls.push(`${thread === raw.lanes[0].threadId ? "Deliveries" : thread}: ${text.split("\n")[0]}`); return {}; },
    newID: () => `u${++ids}`, now: () => ++time, restoreRequests: async () => ({ saved: { version: 1, requests: [raw] }, lanes: {}, orphans: [], quit: true }), saveRequests: async () => undefined,
    environments: { inspect: async () => ({ trusted: true }), trust: async () => undefined, start: async () => undefined, open: async () => undefined, stop: async () => undefined, archive: async () => undefined },
  } as unknown as Ports);
  const on = Object.fromEntries(["laneBase", "finishedApp", "finishedChecks", "settles", "planHere", "planFollowUps", "retryFailed", "collab1"].map((name) => [name, "available"]));
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, ...on } } as never);
  await store.restore();
  await settle();
  const now = () => store.get().requests[raw.id]!;
  assert.deepEqual([states(now()), calls, summariseRequest(now()).section], [["F1 open"], [], "needs-you"]);
  await store.reply(raw.id, "Go on");
  await settle();
  assert.deepEqual([states(now()), calls], [["F1 repairing"], ["Deliveries: Check what a review found."]]);
});

// MARK: - What the person writes meanwhile

test("a question that turns out to need an agent goes to those at work, before what was written after it", async () => {
  const talk = await askedMeanwhile();
  await talk.store.askOrTell(talk.id, "No, use red", talk.threads);
  await talk.noAnswer();
  assert.deepEqual([talk.said.Tickets, talk.said.Customers], [["Can you use blue?", "No, use red"], ["Can you use blue?", "No, use red"]]);
});

test("nobody the person stopped meanwhile is taken up again for a question, and one that nobody got says so", async () => {
  const talk = await askedMeanwhile();
  await talk.store.stop(talk.lane("Tickets").threadId);
  await talk.state("Tickets", { status: "stopped", state: "interrupted", attention: "resumable" });
  await talk.noAnswer();
  assert.deepEqual(talk.calls.filter((call) => /^(tell|resume|start)/.test(call)), ["tell Customers"]);

  const none = await askedMeanwhile();
  await none.store.stopAll(none.id);
  for (const name of ["Tickets", "Customers"]) await none.state(name, { status: "stopped", state: "interrupted", attention: "resumable" });
  none.calls.length = 0;
  await none.noAnswer();
  assert.deepEqual(none.calls, []);
  assert.deepEqual(none.now().asides?.map(({ question, answer }) => [question, /Nobody got it/.test(answer ?? "")]), [["Can you use blue?", true]]);
});

test("a question from the checks goes to the final pass when that is at work by the time nobody could answer it", async () => {
  const wait = later<object>();
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers"), () => wait.promise], ...collab });
  for (const name of ["Tickets", "Customers"]) await talk.works(name);
  await talk.reply("Can you make the header blue?");
  await talk.checked("failed");
  await talk.state("Final pass", { status: "applying" });
  wait.done({ answered: "" });
  await settle();
  assert.deepEqual(talk.said["Final pass"], ["Can you make the header blue?"]);
});

test("what the person did with a conversation while a question was looked up stays", async () => {
  const wait = later<object>();
  const talk = await built([() => wait.promise], collab);
  await talk.reply("What was done?");
  await talk.store.workspaces.archive(talk.id, "keep");
  await tick();
  const { archived } = talk.now();
  assert.ok(archived);
  wait.done({ answered: "Both were built." });
  await settle();
  assert.deepEqual([talk.now().archived, talk.now().asides?.at(-1)?.answer], [archived, "Both were built."]);
});

test("the person's waiting message and what a review found go to an agent one after the other", async () => {
  const talk = await stockroom(collab);
  for (const name of ["Deliveries", "Items"]) await talk.state(name, { status: "applying" });
  await talk.works("Data review", ONE, { files: 0 });
  talk.store.queue.add(talk.lane("Deliveries").threadId, "Also log it");
  await talk.works("Deliveries");
  await tick();
  assert.deepEqual([talk.said.Deliveries, states(talk.now())], [["Also log it"], ["F1 queued"]]);
  await talk.works("Deliveries", "It is logged.");
  assert.equal(talk.said.Deliveries!.length, 2);
  assert.match(talk.said.Deliveries![1]!, /^Check what a review found\./);
  assert.deepEqual(states(talk.now()), ["F1 repairing"]);
});

test("two agents that end at once, told twice by the engine, get what is theirs once", async () => {
  const talk = await stockroom();
  await talk.works("Data review", ONE, { files: 0 });
  for (const name of ["Deliveries", "Items"]) await talk.state(name, { status: "applying" });
  talk.calls.length = 0;
  for (let twice = 0; twice < 2; twice += 1) for (const name of ["Deliveries", "Items"]) talk.store.notification("thread.task", { thread: talk.lane(name).threadId, files: 1, added: 3, status: "needsReview", at: 500 });
  await settle();
  assert.deepEqual([talk.calls, states(talk.now())], [["tell Deliveries"], ["F1 repairing"]]);
});

test("a message that came too late for a turn goes with the next one, also when that turn was over before the answer came", async () => {
  const wait = later<object>(), sent: string[] = [];
  let first = true;
  const talk = await conversation({ plans: [several("Support app", "Tickets", "Customers")], ...collab, ports: { steer: async (_thread: string, text: string) => {
    if (first) { first = false; await wait.promise; throw { reason: "tooLate", message: "It takes no words now." }; }
    sent.push(text);
    return {};
  } } as never });
  for (const name of ["Tickets", "Customers"]) await talk.state(name, { status: "applying" });
  const going = talk.store.steer(talk.lane("Tickets").threadId, "Use red");
  await talk.works("Tickets");
  wait.done({});
  await going;
  await settle();
  assert.deepEqual([sent, talk.lane("Tickets").queued], [["Use red"], undefined]);
});

// MARK: - A pull request that is merged meanwhile

test("a pull request that is merged between the check and Publish gets nothing more: the person reads what goes out instead first", async () => {
  const sent: { title: string }[] = [];
  let merged = false;
  const files = [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }];
  const publishing = {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], files, ...(merged ? { replaces: { number: 7, state: "merged" } } : {}) }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async (_threads: string[], text: { title: string }) => { sent.push(text); const number = merged ? 8 : 7; return { url: `https://github.com/acme/support/pull/${number}`, number, branch: "support", base: "main", head: `c${sent.length}`, commits: 1 }; },
  };
  const talk = await built([one({ title: "Add refunds" })], { ports: { publishing } as never, features: { publish: "available", publishFollowUp: "available", collab1: "available" } });
  await talk.store.review(talk.id);
  await talk.store.publish(talk.id);
  await talk.reply("Add refunds");
  await talk.works(talk.now().lanes.at(-1)!.name, "Refunds are in.");
  await talk.checked();
  await talk.store.checkPublish(talk.id);
  merged = true;
  await talk.store.publish(talk.id);
  assert.deepEqual([sent.length, talk.now().publication?.status, talk.now().publication?.replaces?.number, talk.now().publication?.title], [1, "ready", 7, "Add refunds"], "nothing went out under the old words");
  await talk.store.publish(talk.id);
  assert.deepEqual([sent.at(-1)!.title, talk.now().publication?.pullRequest?.number], ["Add refunds", 8]);
});

test("what was made after a merge and no longer fits says which files, and the branch can be updated from there", async () => {
  let merged = false, fits = false;
  const updated: unknown[] = [];
  const publishing = {
    preflight: async () => ({ gitHubStatus: "ready", branch: "support", requiredChecks: [], files: [{ path: "tickets.ts", change: "modified", added: 3, removed: 0 }], ...(merged ? { replaces: { number: 7, state: "merged" } } : {}) }), recover: async () => undefined, open: async () => undefined, fileDiff: async () => ({}),
    publish: async () => {
      if (merged && !fits) throw { reason: "newestBaseConflict", message: "It doesn’t fit tickets.ts on main any more.", files: ["tickets.ts"] };
      return { url: "https://github.com/acme/support/pull/7", number: merged ? 8 : 7, branch: "support", base: "main", head: "c1", commits: 1 };
    },
    updateBranch: async (_threads: string[], base?: string) => { updated.push(base); fits = true; return { state: "merged", branch: "main", commit: "abc", conflicts: [], unpublished: 1 }; },
  };
  const talk = await built([one({ title: "Add refunds" })], { ports: { publishing } as never, features: { publish: "available", publishFollowUp: "available", updateBranch: "available", collab1: "available" } });
  await talk.store.review(talk.id);
  await talk.store.publish(talk.id);
  await talk.reply("Add refunds");
  await talk.works(talk.now().lanes.at(-1)!.name, "Refunds are in.");
  await talk.checked();
  merged = true;
  await talk.store.checkPublish(talk.id);
  await talk.store.publish(talk.id);
  assert.deepEqual([talk.now().publication?.status, talk.now().publication?.conflicts, talk.now().publication?.replaces?.state], ["failed", ["tickets.ts"], "merged"]);
  assert.ok(updateHelps(talk.now().publication!));
  assert.deepEqual([updateHelps({ reason: "updateUnfinished" }), updateHelps({ reason: "newestBaseConflict", replaces: { number: 7, state: "closed" } }), updateHelps({ reason: "conflictMarkers" }), updateHelps({})], [true, false, false, false]);
  await talk.store.updateBranch(talk.id);
  assert.deepEqual([updated, talk.now().publication?.status, talk.now().publication?.conflicts], [[undefined], "ready", undefined]);
  await talk.store.publish(talk.id);
  assert.equal(talk.now().publication?.pullRequest?.number, 8);
});

test("the person's words take up an agent whose turn failed, and Vix Code's own don't", async () => {
  const talk = await conversation({ plans: [one()], ...collab });
  const name = talk.now().lanes[0]!.name;
  await talk.state(name, { status: "failed", failure: { code: "agentFailed", message: "It broke." } });
  talk.calls.length = 0;
  await talk.store.steer(talk.lane(name).threadId, "Look again", undefined, "app");
  assert.ok(!talk.calls.some((call) => call.startsWith("resume")));
  assert.equal(await talk.store.steer(talk.lane(name).threadId, "Try it with the smaller file"), true);
  assert.deepEqual([talk.calls.at(-1), talk.said[name]!.at(-1)], [`resume ${name}`, "Try it with the smaller file"]);
});

// MARK: - What never went

test("a message the engine refused is nobody's turn: the finding goes back to the person, and the work is put together", async () => {
  const refusing = async (reason: string) => {
    const engine = { refuses: false };
    const talk = await reviewedUpTo({ steer: async () => { if (engine.refuses) throw { reason, message: "It couldn’t start." }; return {}; } });
    return { ...talk, engine };
  };
  for (const reason of ["notSignedIn", "agentUnavailable", "turnNotStarted", "engineTimeout"]) {
    // Everything it is written to is refused, so it is tried twice and is the person's then.
    const talk = await refusing(reason);
    talk.engine.refuses = true;
    await talk.works("Data review", ONE, { files: 0 });
    await settle();
    assert.deepEqual([states(talk.now()), talk.now().finish?.phase], [["F1 open"], "checking"], reason);
    assert.match(allFindings(talk.now())[0]!.steps.at(-1)!.words ?? "", /^It couldn’t be passed on/);

    // The person's own message is refused while the review runs: what it finds still goes to that agent.
    const own = await refusing(reason);
    own.engine.refuses = true;
    assert.equal(await own.store.steer(own.lane("Deliveries").threadId, "Also log it"), false);
    own.engine.refuses = false;
    await own.works("Data review", ONE, { files: 0 });
    await settle();
    assert.deepEqual(states(own.now()), ["F1 repairing"], reason);
    await own.works("Deliveries", "Fixed F1: refused");
    assert.deepEqual(states(own.now()), ["F1 fixed"], reason);
  }

  // Asked for its lines, and that is refused: the one that repairs, and the one that looks again.
  const silent = await refusing("notSignedIn");
  await silent.works("Data review", ONE, { files: 0 });
  silent.engine.refuses = true;
  await silent.works("Deliveries", "I looked at it.");
  await settle();
  assert.deepEqual([states(silent.now()), silent.now().finish?.phase], [["F1 open"], "checking"]);
  const look = await refusing("notSignedIn");
  await look.works("Data review", ONE, { files: 0 });
  await look.works("Deliveries", "Fixed F1: refused");
  look.engine.refuses = true;
  await look.works("Data review 2", "Looks good to me.", { files: 0 });
  await settle();
  assert.deepEqual([states(look.now()), look.now().finish?.phase], [["F1 asks"], "checking"]);
});

test("the engine restarts while an agent puts a finding right: the person is asked, as after Stop", async () => {
  const talk = await reviewed(ONE, [one()]);
  await talk.state("Deliveries", { status: "applying" });
  const { engine } = talk.store.get();
  for (const state of ["restarting", "ready"]) talk.store.engineStatus({ ...engine, state } as never);
  await settle();
  assert.deepEqual([states(talk.now()), summariseRequest(talk.now()).section], [["F1 open"], "needs-you"]);
  await talk.reply("Add a search page");
  await talk.works(talk.now().lanes.at(-1)!.name);
  await settle();
  assert.equal(talk.now().finish?.phase, "checking", "the next message's work is put together");
});

test("what the person says arrives in the order they said it, whichever box they said it in", async () => {
  const mine = "Use red for the tickets", both = ["Can you use blue?"];
  const box = await askedMeanwhile();
  await box.store.say(box.threads[0]!, mine);
  await box.noAnswer();
  assert.deepEqual([box.said.Tickets, box.said.Customers], [[...both, mine], both], "an agent's own box");

  const queued = await askedMeanwhile();
  queued.store.queue.add(queued.threads[0]!, mine);
  await queued.noAnswer();
  await queued.works("Tickets");
  await settle();
  assert.deepEqual(queued.said.Tickets, [...both, mine], "words that wait for the turn's end");

  // Its agent takes no words while it is at work, so the question waits as well: before what was written after it.
  const late = await askedMeanwhile({ steer: async () => { throw { reason: "tooLate", message: "Not now." }; } });
  assert.equal(late.store.queue.add(late.threads[0]!, mine), null);
  await late.noAnswer();
  assert.deepEqual(late.lane("Tickets").queued?.items.map(({ text }) => text), [...both, mine], "both wait");

  const every = await askedMeanwhile();
  every.store.askMessageAll(every.id);
  await every.store.messageAll(every.id, mine, every.threads);
  await every.noAnswer();
  assert.deepEqual([every.said.Tickets, every.said.Customers], [[...both, mine], [...both, mine]], "Message every agent");

  const on = await askedMeanwhile();
  await on.store.writesMore(on.id);
  assert.deepEqual(on.said.Tickets, both, "the box that talks to everyone");
});

test("a question nobody could answer reaches who can do something about it, and isn't said to be lost when it isn't", async () => {
  // One that waits has no room left for more words; the one at work has them.
  const full = await conversation({ first: `Build it. ${"z".repeat(19_950)}`, plans: [{ ...several("App"), agents: [agent("Tickets"), agent("Customers", ["Tickets"])] }, { answered: "" }], ...collab });
  await full.state("Tickets", { status: "applying" });
  await full.store.askOrTell(full.id, "Can you use blue?", [full.lane("Tickets").threadId]);
  await settle();
  assert.deepEqual([full.said.Tickets, full.now().asides], [["Can you use blue?"], undefined]);
  assert.equal(full.store.get().banner, "Your message didn’t fit into what Customers will read.", "sending it again would change nothing");

  // Only the second look is still at work, and it changes nothing.
  const wait = later<object>(), talk = await reviewed(ONE, [() => wait.promise] as object[], collab);
  await talk.state("Deliveries", { status: "applying" });
  await talk.store.askOrTell(talk.id, "Can you make the header blue?", [talk.lane("Deliveries").threadId]);
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.state("Data review 2", { status: "applying" });
  wait.done({ answered: "" });
  await settle();
  assert.ok(talk.said.Deliveries!.includes("Can you make the header blue?"), "the one whose work it is has it");
});

test("only words that may be a question are looked up", () => {
  for (const words of ["Do not delete the users table", "Do the header first", "Have the button say Save", "Will do, use red", "Is not what I want, use red", "When a delivery is empty, show a message",
    "Change the heading to “Need help?”", 'Change the title to "Ready?" and make it red', "Rename the FAQ to 'How does it work?'", "What's missing is a save button", "What’s wrong is the color, use red", "Which is wrong, use red",
    "Why is there a border, remove it", "Is there a header, remove it", "Where it says Save, say Send", "What I want is red buttons", "status bar in blue please", "Use the layout at https://x.dev/?a=b", "Could you use blue"]) assert.equal(mayAsk(words), false, words);
  for (const words of ["Which issues did the reviewer identify, which ones were fixed, and which remain outstanding?", "which issues did the reviewer find", "what is left", "what’s left", "is it done", "did the tests pass", "status",
    "What does “Are you sure?” mean", "Why isn't it red?", "which issues did it find, and which are fixed", "is it done or not", "How many files did it change", "Can you use blue?", "What does https://x.dev/?a=b do?"]) assert.equal(mayAsk(words), true, words);
});

test("with an older question open too, what a review holds back is still the newest message's, and unchecked work isn't called checked", async () => {
  const search = { ...several("Search"), agents: [agent("Search"), agent("Filters"), reviewer("Search review", ["Search", "Filters"])] };
  const talk = await reviewed(ONE, [search]);
  await talk.works("Deliveries", "Ask F1: Should the second one be refused, or changed?");
  await talk.checked();
  await talk.reply("Add a search page and filters, and have it reviewed");
  for (const name of ["Search", "Filters"]) await talk.works(name);
  await talk.works("Search review", "- [blocker] A search for nothing crashes the page\n  Whose: Search", { files: 0 });
  await talk.works("Search", `Ask ${allFindings(talk.now()).at(-1)!.id}: Should it show all, or nothing?`);
  talk.store.notification("environment.state", { thread: talk.now().finish!.app, state: "running", port: 41_030 });
  talk.store.notification("request.checks", { app: talk.now().finish!.app, done: true, checks: [] });
  await settle();
  assert.equal(talk.now().finish?.phase, "needsYou");
  assert.equal(heldByReview(exchangeAt(talk.now())), true);
  const line = requestProgress(exchangeAt(talk.now()), undefined, true)!.stages.at(-1)!;
  assert.deepEqual([line.label, line.mark], ["Not checked", "review"]);
});

test("whoever works on the person's answer says for each open point whether that settled it, and the record gives the numbers", async () => {
  const talk = await reviewed(`${ONE}\n\n- [should-fix] Anyone can read the staff data\n  Whose: Items\n\n- [nit] A long name is cut`, [several("Sign-in", "Staff sign-in", "Blocked days")], collab);
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.works("Items", "Ask F2: `/api/day` shows phone numbers to anyone. Should staff sign in?");
  await talk.works("Data review 2", "Fixed F1: seen", { files: 0 });
  await talk.checked();
  assert.match(summary(talk.now()), /The review found 3 things: 1 is put right and checked again, 1 is left as it is, and 1 is for you to decide\. \/api\/day shows phone numbers/);
  assert.match(soFarNow(talk.now()), /found 3 things \(1 is put right and checked again, 1 is left as it is, and 1 is for the person to decide\):/);

  await talk.reply("Yes, with one shared password. And let them block a day.");
  assert.match(talk.starts["Staff sign-in"]!.words, /However it went, the last lines of your report are one for each of F2 and F3\. Each starts with “Fixed” .* “Still open”/);
  await talk.works("Blocked days", "Days can be blocked.\n\nStill open F2");
  assert.deepEqual(states(talk.now()), ["F1 verified", "F2 asks", "F3 left"]);
  await talk.works("Staff sign-in", "Staff sign in.\n\nFixed F2: the staff API wants the password\nStill open F3");
  assert.deepEqual(states(talk.now()), ["F1 verified", "F2 fixed", "F3 left"], "one that was left stays that, and is nobody's to ask about");
});

test("a finding that waited behind the person's message goes to its agent when that message is refused", async () => {
  const wait = later<object>(), heard: string[] = [];
  let refuses = false;
  const talk = await reviewedUpTo({ steer: async (_thread: string, text: string) => {
    if (refuses) { refuses = false; await wait.promise; throw { reason: "notSent", message: "It didn’t take it." }; }
    heard.push(text);
    return {};
  } });
  refuses = true;
  const going = talk.store.steer(talk.lane("Deliveries").threadId, "Also log every delivery");
  await tick();
  await talk.works("Data review", ONE, { files: 0 });
  assert.deepEqual([states(talk.now()), heard], [["F1 queued"], []]);
  wait.done({});
  assert.equal(await going, false);
  await settle();
  assert.deepEqual([states(talk.now()), heard.length], [["F1 repairing"], 1]);
  assert.match(heard[0]!, /A delivery that is sent twice is counted twice/);
});

test("a finding that is put right only in part isn't settled, whatever the line says first", async () => {
  const talk = await reviewed(ONE, [], collab);
  await talk.works("Deliveries", "Fixed F1: refused");
  await talk.works("Data review 2", "Fixed F1 (partly): the second one is refused, but only on the server", { files: 0 });
  await settle();
  assert.ok(!states(talk.now()).includes("F1 verified"), states(talk.now()).join());
  assert.notEqual(talk.now().finish?.phase, "ready");
});

test("a small thing that was left as it is counts as put right once the person asks for it", async () => {
  const talk = await reviewed("- [nit] A long name is cut", [one()]);
  await talk.checked();
  assert.deepEqual([states(talk.now()), talk.now().finish?.phase], [["F1 left"], "ready"]);
  await talk.reply("Show long names in full.");
  const { name } = talk.now().lanes.at(-1)!;
  await talk.works(name, "Names wrap now.\n\nFixed F1: the name wraps instead");
  assert.deepEqual(states(talk.now()), ["F1 fixed"]);
  assert.match(soFarNow(talk.now()), /F1 \[nit\] A long name is cut\. Now: put right/);
});

test("the record names every finding and where it stands, also when the details of all don't fit", () => {
  const each = (id: string, state: string) => ({ id, severity: "nit", title: `Thing ${id} is wrong.`, where: `src/${id}.ts`, steps: [{ state, at: 1, words: "w".repeat(200) }] });
  const lane = { threadId: "r", name: "Review", review: { item: "i", findings: [each("F1", "fixed"), each("F2", "left"), each("F3", "asks"), each("F4", "verified")] } };
  const lines = findingsRecord({ lanes: [lane] } as never, 600);
  assert.deepEqual(lines.slice(1).map((line) => /F\d/.exec(line)![0]).sort(), ["F1", "F2", "F3", "F4"]);
  assert.match(lines[1]!, /F3 .*src\/F3\.ts.*Now: the person has to decide: w/, "the open one first, with its details");
  assert.match(lines.at(-1)!, /^  - F4 \[nit\] Thing F4 is wrong\. Now: put right, and checked again by another agent$/);
  assert.ok(lines.slice(1).join("\n").length <= 600);
});

test("one finding with much to say keeps no other from whoever settles them", () => {
  const long = { id: "F1", severity: "blocker", title: "Anyone can read it", where: "a.ts", why: "w".repeat(1_000), fix: "f".repeat(500), steps: [{ state: "asks", at: 1 }] };
  const short = { id: "F2", severity: "blocker", title: "It counts twice", steps: [{ state: "asks", at: 1 }] };
  const request = { lanes: [{ threadId: "r", exchange: 0, review: { item: "i", findings: [long, short] } }] } as unknown as Request;
  const words = openWords(request, { exchange: 1 } as never, 1_500).join("\n");
  assert.match(words, /F1 \[blocker\] Anyone can read it\nF2 \[blocker\] It counts twice\n.*one for each of F1 and F2\./);
  assert.doesNotMatch(words, /left out/);
});
