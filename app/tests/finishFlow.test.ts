import assert from "node:assert/strict";
import { test } from "node:test";

import { requestSignal } from "../src/attention.ts";
import { report } from "../src/model/finish.ts";
import { messageAll } from "../src/model/messageAll.ts";
import { writers } from "../src/model/publication.ts";
import { hasRoomFor, laneInstruction, laneStateWord, needsYouItems, type Request } from "../src/model/request.ts";
import { requestProgress } from "../src/model/requestProgress.ts";
import { canTryAgain } from "../src/model/workspaces.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const FILE = { sha256: "a".repeat(64), devCommand: "npm run dev" };

/** The whole store with agents that ran for real as far as the window can tell: `names` are done, `after` waits for all of
 *  them. `run`: what each try to put their work together answers, the last one again and again. */
async function team({ names = ["Core", "Page"], after = [] as string[], run = [() => ({ server: true, kept: [] as string[] })], ports = {} as Partial<Ports>, features = {} } = {}) {
  const calls: string[] = [];
  let ids = 0, runs = 0;
  /** What the project's file asks before an agent starts, and how a start and its cancel answer. */
  const engine = { asks: false, start: async (_name: string, ..._args: Parameters<Ports["start"]>): Promise<unknown> => ({}), cancel: { cancelled: true } as { cancelled: boolean; stopping?: boolean } };
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project], workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: {
      status: "planned", title: "Tracker", summary: "A tracker.",
      agents: [...names, ...after].map((name) => ({ name, responsibility: "implement", brief: `Build ${name}.`, depends_on: after.includes(name) ? names : [], areas: [] })),
    } }),
    start: async (...args: Parameters<Ports["start"]>) => { calls.push(`start ${args[5]}`); return engine.start(args[5]!, ...args); },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async (thread: string) => { calls.push(`steer ${thread}`); return {}; },
    stop: async (thread: string) => { calls.push(`stop ${thread}`); return {}; },
    newID: () => `t${++ids}`, now: () => 1000,
    environments: {
      inspect: async () => (engine.asks ? { file: FILE, trusted: false } : { trusted: true }), trust: async () => undefined, start: async () => undefined, open: async () => undefined,
      stop: async (app: string) => { calls.push(`stop app ${app}`); }, archive: async (app: string) => { calls.push(`archive app ${app}`); },
    },
    workspaces: { cancelStart: async (thread: string) => { calls.push(`cancel ${thread}`); return engine.cancel; } },
    finishedApp: { run: async (app: string) => { calls.push(`run ${app}`); return run[Math.min(runs++, run.length - 1)]!(); } },
    ...ports,
  } as unknown as Ports);
  store.engineStatus({ state: "ready", message: null, features: { ...store.get().engine.features, laneBase: "available", finishedApp: "available", finishedChecks: "available", settles: "available", ...features } } as never);
  const id = await store.startRequest(project, "A tracker", "auto");
  await store.approveRequest(id);
  const now = (): Request => store.get().requests[id]!;
  const thread = (name: string) => now().lanes.find((lane) => lane.name === name)!.threadId;
  /** An agent's turn ends. */
  const done = async (name: string, task: object = {}) => {
    store.notification("thread.task", { thread: thread(name), status: "needsReview", files: 1, added: 3, ...task });
    await tick();
  };
  const checks = async (...list: [string, string][]) => {
    store.notification("request.checks", { app: now().finish!.app, done: true, checks: list.map(([role, state]) => ({ name: `npm run ${role}`, role, state })) });
    await tick();
  };
  const server = async (state: string, more = {}) => { store.notification("environment.state", { thread: now().finish!.app, state, port: 41_030, ...more }); await tick(); };
  const stages = () => requestProgress(now(), undefined, true)!.stages.map(({ id: stage, label, mark }) => `${stage} ${label} ${mark}`);
  return { store, engine, calls, id, now, thread, done, checks, server, stages, words: () => { const { lead, words } = report(now()); return `${lead} ${words}`; } };
}
const CHECKED = { gitHubStatus: "ready", branch: "vixentio/tracker", requiredChecks: [], files: [{ path: "src/app.ts", change: "modified", added: 3, removed: 1 }] };
const overlap = () => { throw { reason: "baseConflict", message: "They conflict.", files: ["src/app.ts"] }; };

test("Stop ends a final pass that hasn't started: behind the project file's question, which goes with it", async () => {
  const { store, engine, calls, id, now, thread, done, words } = await team({ run: [overlap] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(now().finish?.phase, "settling");
  assert.equal(store.get().environments.prompts.length, 1, "the project's file waits for the person");
  calls.length = 0;
  await store.apps.stop(id);
  await tick();
  assert.equal(calls.join(), "", "the engine has no such agent");
  assert.equal(now().lanes.find((lane) => lane.name === "Final pass")!.cancelled, true);
  assert.deepEqual(store.get().environments.prompts, [], "nothing asks for an agent that doesn't start");
  assert.equal(now().finish?.phase, "needsYou");
  assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  // Try again: another one is asked.
  engine.asks = false;
  await store.apps.again(id);
  await tick();
  assert.equal(now().finish?.phase, "settling");
  assert.ok(calls.includes("start Final pass 2"));
  assert.notEqual(thread("Final pass 2"), thread("Final pass"));
});

test("a final pass that was stopped later is what the next one builds on, and the next one really starts", async () => {
  const kept = () => ({ server: false, kept: [] });
  const { id, store, calls, now, done, checks } = await team({ run: [overlap, kept, overlap, kept] });
  await done("Core");
  await done("Page");
  await done("Final pass");
  await tick();
  assert.equal(now().lanes.at(-1)!.counted, true, "its work is in");
  await done("Final pass", { status: "stopped", state: "cancelled" });
  // Another agent's new work overlaps again.
  await done("Core", { added: 9 });
  await store.apps.tryIt(id);
  await tick();
  assert.equal(now().finish?.phase, "settling");
  assert.ok(calls.includes("start Final pass 2"), calls.join());
  assert.ok(now().lanes.at(-1)!.dependsOnLaneIds.includes(now().lanes.find((lane) => lane.name === "Final pass")!.id));
  await done("Final pass 2");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  assert.ok(now().lanes.every((lane) => !lane.replaced), "with everyone's work in it");
});

test("Stop ends a final pass while its copy is made, and one whose agent began in that moment", async () => {
  for (const cancelled of [true, false]) {
    let answer!: (error: unknown) => void;
    const { store, engine, calls, id, now, thread, done, words } = await team({ run: [overlap] });
    await done("Core");
    engine.cancel = { cancelled };
    engine.start = () => new Promise((_, reject) => { answer = reject; });
    await done("Page");
    const pass = thread("Final pass");
    assert.ok(store.get().threads[pass]?.creating);
    calls.length = 0;
    await store.apps.stop(id);
    await tick();
    assert.deepEqual(calls, cancelled ? [`cancel ${pass}`] : [`cancel ${pass}`, `stop ${pass}`], "too late to cancel: it stops like any other");
    if (!cancelled) continue;
    assert.equal(now().finish?.phase, "settling", "until the engine says so");
    await store.apps.stop(id);
    assert.deepEqual(calls, [`cancel ${pass}`], "asked once");
    answer({ reason: "startCancelled", message: "Cancelled." });
    await tick();
    assert.equal(now().finish?.phase, "needsYou");
    assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  }
});

test("nobody starts on the work of an agent that still has a message to do", async () => {
  const { store, calls, thread, done } = await team({ names: ["Core"], after: ["Page"] });
  store.queue.add(thread("Core"), "Use tabs");
  calls.length = 0;
  await done("Core");
  assert.deepEqual(calls, [`steer ${thread("Core")}`]);
  store.notification("thread.task", { thread: thread("Core"), state: "executing", status: "applying" });
  await done("Core");
  assert.deepEqual(calls, [`steer ${thread("Core")}`, "start Page"]);
});

test("what the agents made isn't put together while one of them has a message to do", async () => {
  const { store, calls, thread, done } = await team();
  await done("Core");
  store.queue.add(thread("Page"), "Use tabs");
  calls.length = 0;
  await done("Page");
  assert.deepEqual(calls, [`steer ${thread("Page")}`]);
});

test("a start the engine refuses because an earlier agent isn't done waits again: for its end, or a moment", async () => {
  const waits: (() => void)[] = [];
  const watchTimers = { schedule: (run: () => void) => { waits.push(run); return waits.length; }, cancel: () => undefined };
  const { store, engine, calls, now, thread, done } = await team({ names: ["Core"], after: ["Page"], ports: { watchTimers } as never });
  const refuse = async (name: string) => { if (name === "Page") throw { reason: "upstreamUnfinished", message: "An earlier agent hasn't finished." }; return {}; };
  const page = () => now().lanes.find(({ name }) => name === "Page")!;
  const starts = () => calls.filter((call) => call === "start Page").length;
  const again = async () => { waits.splice(0).forEach((run) => run()); await tick(); };
  engine.start = refuse;
  await done("Core");
  assert.deepEqual([page().started, page().thread, starts()], [false, null, 1]);
  // It goes on: its next end starts the other, and nothing asks meanwhile.
  store.notification("thread.task", { thread: thread("Core"), state: "executing", status: "applying" });
  await again();
  assert.deepEqual([starts(), waits.length], [1, 0]);
  // The turn's end reaches the window before the engine closed it.
  await done("Core", { files: 2 });
  assert.equal(starts(), 2);
  engine.start = async () => ({});
  await again();
  assert.deepEqual([starts(), page().started, waits.length], [3, true, 0]);

  // An engine that goes on refusing isn't asked forever.
  const other = await team({ names: ["Core"], after: ["Page"], ports: { watchTimers } as never });
  other.engine.start = refuse;
  await other.done("Core");
  for (let n = 0; n < 20; n++) await again();
  const last = other.now().lanes.find(({ name }) => name === "Page")!;
  assert.deepEqual([other.calls.filter((call) => call === "start Page").length, last.thread?.items.at(-1)?.kind], [7, "notice"]);
});

const lastOf = (request: Request, name: string) => request.lanes.find((lane) => lane.name === name)!;

test("the person goes on without an agent that failed: the others' work is one app, and the last words name who is missing", async () => {
  const { store, calls, id, now, thread, done, checks, words, stages } = await team({ names: ["Core", "Page", "Mail"], run: [() => ({ server: false, kept: [] })] });
  await done("Core");
  await done("Page");
  await done("Mail", { status: "failed", files: 2, failure: { code: "turnLimit", message: "It ran out of turns." } });
  assert.deepEqual([now().finish, needsYouItems(now()).map(({ kind }) => kind)], [undefined, ["failed", "review", "review"]]);
  calls.length = 0;
  store.goOnWithout(id, lastOf(now(), "Mail").id);
  await tick();
  assert.deepEqual(calls, [`run ${now().finish!.app}`]);
  await checks();
  assert.deepEqual(writers(now()).map(({ name }) => name), ["Core", "Page"], "what it left behind is in nothing that is published");
  assert.equal(words(), "It’s ready. 2 of 3 tasks are in one place. Mail was left out. I found no checks to run here, so nothing was tested." );
  assert.deepEqual([needsYouItems(now()).some(({ kind }) => kind === "failed"), laneStateWord(lastOf(now(), "Mail"), now().lanes).word], [false, "Left out"]);
  assert.equal(stages()[1], "build Built review");
  // Its work counts again once the person writes to it.
  await store.steer(thread("Mail"), "Do the rest");
  assert.equal(lastOf(now(), "Mail").leftOut, undefined);
});

test("an agent that is taken up again closes Review: only what Review showed is ever published", async () => {
  const asked: string[][] = [], sent: string[][] = [];
  const publishing = { preflight: async (threads: string[]) => { asked.push(threads); return CHECKED; }, publish: async (threads: string[]) => { sent.push(threads); return {}; } } as unknown as Ports["publishing"];
  const { store, id, now, thread, done, checks } = await team({ names: ["Core", "Page", "Mail"], run: [() => ({ server: false, kept: [] })],
    features: { retryFailed: "available" }, ports: { publishing, resume: async () => ({}) } as never });
  await done("Core");
  await done("Page");
  await done("Mail", { status: "failed", files: 2, failure: { code: "turnLimit", message: "It ran out of turns." } });
  store.goOnWithout(id, lastOf(now(), "Mail").id);
  await tick();
  await checks();
  await store.review(id);
  await tick();
  assert.deepEqual([now().publication?.status, asked.at(-1)], ["ready", [thread("Core"), thread("Page")]]);
  await store.tryAgain(id, lastOf(now(), "Mail").id);
  assert.equal(now().publication, undefined, "what Review read is of the work before this turn");
  await done("Mail", { files: 2 });
  await store.publish(id);
  assert.deepEqual(sent, [], "nothing goes that Review didn't show");
  await store.review(id);
  await tick();
  assert.deepEqual(asked.at(-1), [thread("Core"), thread("Page"), thread("Mail")]);
});

test("an agent that goes on after its request was published opens a follow-up, unless the engine refuses it", async () => {
  let refuse = false;
  const pullRequest = { number: 7, url: "https://github.com/acme/web/pull/7", branch: "vixentio/tracker" };
  const publishing = { preflight: async () => CHECKED, publish: async () => pullRequest };
  const { store, id, now, thread, done } = await team({ run: [() => ({ server: false, kept: [] })], features: { publishFollowUp: "available" }, ports: { publishing, resume: async () => { if (refuse) throw { reason: "wrongState", message: "No." }; return {}; } } as never });
  await done("Core");
  await done("Page");
  await store.review(id);
  await tick();
  await store.publish(id);
  assert.deepEqual([now().publication?.status, now().publication?.pullRequest?.number], ["published", 7]);
  await done("Page", { status: "stopped", state: "cancelled" });
  refuse = true;
  assert.equal(await store.resume(thread("Page"), "go on"), false);
  assert.equal(now().publication!.followUp, undefined, "it never began");
  refuse = false;
  assert.equal(await store.resume(thread("Page"), "go on"), true);
  assert.deepEqual([now().publication!.followUp, now().publication!.status], [true, "published"], "so what it changes is offered for the same pull request");
});

test("who waits for an agent the person goes on without starts on what is there, and is told so", async () => {
  const starts: Record<string, Parameters<Ports["start"]>> = {};
  const { store, engine, id, now, thread, done } = await team({ names: ["Core", "Mail"], after: ["Page"] });
  engine.start = async (name, ...args) => { starts[name] = args; return {}; };
  await done("Mail", { status: "stopped", state: "cancelled" });
  store.goOnWithout(id, "mail");
  await tick();
  assert.deepEqual(Object.keys(starts), [], "Core still works");
  await done("Core");
  assert.deepEqual(starts.Page![4], [thread("Core")]);
  assert.match(starts.Page![2], /\nMail didn’t finish, and the person goes on without it, so its part isn’t in your copy\. Do yours without it, and say what is missing because of that\.\n/);
  assert.equal(lastOf(now(), "Page").started, true);
});

test("only an agent that failed or stopped can be left out, and never the only one", async () => {
  const { store, id, now, done } = await team();
  store.goOnWithout(id, "core");
  assert.equal(lastOf(now(), "Core").leftOut, undefined, "it works");
  await done("Core", { status: "failed" });
  await done("Page", { status: "failed" });
  store.goOnWithout(id, "core");
  store.goOnWithout(id, "page");
  assert.deepEqual(now().lanes.map(({ leftOut }) => leftOut), [true, undefined]);
});

const BROKE = { status: "failed", state: "failed", files: 1, failure: { code: "agentExited", message: "The agent stopped unexpectedly." } };
const lastLine = (request: Request, name: string) => lastOf(request, name).thread!.items.at(-1) as { tone?: string; text?: string };

test("an agent whose run broke off is tried again by itself, once for good", async () => {
  const { store, calls, now, thread, done } = await team({ after: ["Look"], features: { retryFailed: "available" }, ports: {
    resume: async (id: string, text?: string) => { calls.push(`resume ${id}${text ?? ""} ${lastOf(now(), "Page").retried}`); return {}; },
    saveRequests: async (snapshot: unknown) => { calls.push(`save ${JSON.stringify(snapshot).includes('"retried":true')}`); },
  } as never });
  await store.restore();
  await done("Core");
  calls.length = 0;
  await done("Page", BROKE);
  assert.deepEqual(calls.filter((call) => !call.startsWith("stop")), ["save true", `resume ${thread("Page")} true`], "it is on disk before the engine is asked");
  assert.deepEqual([lastLine(now(), "Page").tone, lastLine(now(), "Page").text], ["info", "The agent broke off, so Vix Code is trying it once more. The agent stopped unexpectedly."]);
  assert.equal(requestSignal(now()).event, null, "nobody is called for it");
  await done("Page", { status: "applying", state: "executing" });
  calls.length = 0;
  await done("Page", BROKE);
  assert.deepEqual(calls.filter((call) => call.startsWith("resume")), []);
  assert.equal(requestSignal(now()).event, "failed");
});

test("what trying again can't help isn't tried again by itself, nor what the person stopped", async () => {
  for (const [code, state] of [["noCredit"], ["notSignedIn"], ["usageLimited"], ["timedOut"], ["GuardViolation", "stoppedByGuard"], ["agentExited", "cancelled"]]) {
    const resumed: string[] = [];
    const { now, done } = await team({ features: { retryFailed: "available" }, ports: { resume: async (id: string) => { resumed.push(id); return {}; } } as never });
    await done("Page", { status: state === "cancelled" ? "stopped" : "failed", state: state ?? "failed", failure: { code, message: "It ended." } });
    assert.deepEqual([resumed, lastOf(now(), "Page").retried], [[], undefined], code);
  }
  const old: string[] = [];
  const { done } = await team({ ports: { resume: async (id: string) => { old.push(id); return {}; } } as never });
  await done("Page", BROKE);
  assert.deepEqual(old, [], "an older engine can't");
});

test("an agent that couldn't be tried again says so", async () => {
  const { now, done } = await team({ features: { retryFailed: "available" }, ports: { resume: async () => { throw { reason: "agentMissing", message: "Claude Code isn’t installed." }; } } as never });
  await done("Page", BROKE);
  assert.deepEqual([lastLine(now(), "Page").tone, lastLine(now(), "Page").text, requestSignal(now()).event], ["failed", "Claude Code isn’t installed.", null]);
  await done("Core");
  assert.equal(requestSignal(now()).event, "failed");
});

const RETRIES = { retryFailed: "available", stopTask: "available" };
/** An engine whose answer to a resume the test gives, and that says a lane was cancelled when it is stopped. */
function slowResume() {
  const asked: string[] = [], answers: (() => void)[] = [];
  return { asked, answers, ports: {
    resume: (id: string) => new Promise((resolve) => { asked.push(`resume ${id}`); answers.push(() => resolve({})); }),
    stop: async (id: string) => { asked.push(`stop ${id}`); return { ok: true, task: { thread: id, status: "stopped", state: "cancelled" } }; },
  } as never };
}

test("Stop never starts an agent: what broke off as it was pressed isn't tried again, whichever word comes first", async () => {
  for (const eventFirst of [false, true]) {
    const asked: string[] = [];
    const flow: Awaited<ReturnType<typeof team>> = await team({ features: RETRIES, ports: {
      resume: async (id: string) => { asked.push(`resume ${id}`); return {}; },
      stop: async (id: string) => {
        asked.push(`stop ${id}`);
        if (eventFirst) flow.store.notification("thread.task", { thread: id, ...BROKE });
        return { ok: true, task: { thread: id, ...BROKE } };
      },
    } as never });
    flow.store.notification("thread.task", { thread: flow.thread("Page"), status: "applying", state: "executing" });
    await flow.store.stop(flow.thread("Page"));
    await tick();
    assert.deepEqual([asked, lastOf(flow.now(), "Page").thread!.stopping], [[`stop ${flow.thread("Page")}`], false]);
  }
});

test("Stop and Stop all hold while an agent is on its way back: it is stopped once it is there", async () => {
  for (const all of [false, true]) {
    const { asked, answers, ports } = slowResume();
    const { store, id, now, thread, done } = await team({ features: RETRIES, ports });
    await done("Core");
    await done("Page", { status: "applying", state: "executing" });
    await done("Page", BROKE);
    const page = thread("Page");
    assert.deepEqual(asked, [`resume ${page}`]);
    await (all ? store.stopAll(id) : store.stop(page));
    answers[0]!();
    await tick();
    assert.deepEqual(asked, [`resume ${page}`, `stop ${page}`, `stop ${page}`]);
    assert.deepEqual([lastOf(now(), "Page").thread!.again, lastOf(now(), "Page").thread!.stopping], [undefined, false]);
  }
});

test("a retry on its way stands: the same failure told twice doesn't end it, nobody goes on without the agent, and the engine going away does", async () => {
  const { ports } = slowResume();
  const { store, id, now, done } = await team({ features: RETRIES, ports });
  await done("Core");
  await done("Page", BROKE);
  await done("Page", BROKE);
  assert.equal(lastOf(now(), "Page").thread!.again, true);
  store.goOnWithout(id, "page");
  assert.equal(lastOf(now(), "Page").leftOut, undefined);
  store.engineStatus({ state: "stopped", message: "It stopped." } as never);
  assert.equal(lastOf(now(), "Page").thread!.again, undefined, "the person can do something about it again");
});

test("a final pass that broke off is taken up again without calling the person, and Try again doesn't start a second one", async () => {
  const { asked, answers, ports } = slowResume();
  const { store, id, now, thread, done } = await team({ features: RETRIES, run: [overlap], ports });
  await done("Core");
  await done("Page");
  await done("Final pass", { status: "applying", state: "executing" });
  await done("Final pass", BROKE);
  assert.deepEqual([asked, now().finish?.phase, requestSignal(now()).event], [[`resume ${thread("Final pass")}`], "settling", null]);
  await store.apps.again(id);
  answers[0]!();
  await done("Final pass", { status: "applying", state: "executing" });
  assert.deepEqual([now().finish?.phase, now().lanes.length], ["settling", 3]);
});

test("an agent whose turns ran out goes on from where it is, once", async () => {
  const resumed: string[] = [], OUT = { status: "failed", state: "failed", files: 1, failure: { code: "maxTurns", message: "The agent used all its turns." } };
  const { now, done, thread } = await team({ features: { retryFailed: "available" }, ports: { resume: async (id: string) => { resumed.push(id); return {}; } } as never });
  await done("Page", OUT);
  assert.deepEqual([resumed, lastOf(now(), "Page").retried], [[thread("Page")], true]);
  assert.ok(lastOf(now(), "Page").thread!.items.some((item) => item.kind === "notice" && /goes on from there once more/.test(item.text)));
  await done("Page", { status: "applying", state: "executing" });
  await done("Page", OUT);
  assert.equal(resumed.length, 1);
});

test("nobody goes on without an agent whose work others were built on", async () => {
  const { store, id, now, done } = await team({ names: ["Core"], after: ["Page"], features: RETRIES });
  await done("Core");
  await done("Page");
  await done("Core", { status: "failed", state: "failed", files: 1, failure: { code: "maxTurns", message: "The agent used all its turns." } });
  store.goOnWithout(id, "core");
  assert.equal(lastOf(now(), "Core").leftOut, undefined);
});

test("words to every agent that no longer fit beside a very long request are said to have missed the agent", async () => {
  const { store, id, now, thread } = await team({ names: ["Core"], after: ["Page"] });
  store.notification("thread.task", { thread: thread("Core"), status: "applying", state: "executing" });
  const page = lastOf(now(), "Page");
  assert.equal(hasRoomFor(now(), page, "Use tabs"), true);
  const long = { ...now(), instruction: "a".repeat(19_950) };
  assert.equal(hasRoomFor(long, page, "Use tabs"), false);
  assert.doesNotMatch(laneInstruction(long, { ...page, told: ["Use tabs"] }), /What the person said/);
  assert.deepEqual(await store.tellAll(id, "Use tabs", []), []);
});

test("the person tries a failed agent again: its run goes on, one that never began starts, and who waits comes after", async () => {
  const resumed: string[] = [];
  const { store, engine, calls, id, now, thread, done } = await team({ names: ["Core", "Mail"], after: ["Page"], features: { retryFailed: "available" },
    ports: { resume: async (each: string, text?: string) => { resumed.push(`${each} ${text}`); return {}; } } as never });
  await done("Core");
  await done("Mail", { status: "failed", state: "failed", failure: { code: "timedOut", message: "The agent took too long." } });
  assert.equal(canTryAgain(lastOf(now(), "Mail"), true), true);
  assert.equal(canTryAgain(lastOf(now(), "Mail"), false), false, "an older engine takes only some of them back up");
  assert.equal(canTryAgain(lastOf(now(), "Core"), true), false);
  await Promise.all([store.tryAgain(id, "mail"), store.tryAgain(id, "mail"), store.tryAgain(id, "core")]);
  assert.deepEqual(resumed, [`${thread("Mail")} undefined`], "asked once");
  // The task still says why it failed before, so why it can't go on is said beside it, once.
  for (const message of ["Its copy is in use.", "Its copy is in use."]) store.notification("thread.failed", { thread: thread("Mail"), message });
  assert.equal(lastOf(now(), "Mail").thread!.items.filter((item) => item.kind === "notice" && item.text === "Its copy is in use.").length, 1);
  await done("Mail", { status: "applying", state: "executing" });
  engine.start = async () => { throw { reason: "setupFailed", message: "The setup failed." }; };
  await done("Mail");
  assert.equal(canTryAgain(lastOf(now(), "Page"), false), true);
  engine.start = async () => ({});
  calls.length = 0;
  await store.tryAgain(id, "page");
  await tick();
  assert.deepEqual(calls, ["start Page"]);
  await done("Page", { status: "failed", state: "stoppedByGuard", failure: { code: "GitStateChanged", message: "It was stopped." } });
  assert.equal(canTryAgain(lastOf(now(), "Page"), true), false, "the guard's own stop stays one");
});

test("words to every agent also reach the ones that haven't started: in their first words, once", async () => {
  const starts: Record<string, string> = {};
  const { store, engine, calls, id, now, thread, done } = await team({ names: ["Core"], after: ["Page"] });
  store.notification("thread.task", { thread: thread("Core"), status: "applying", state: "executing" });
  const { gets, not } = messageAll(now(), false);
  assert.deepEqual([gets.map(({ name }) => name), not.map(({ why }) => why)], [["Core"], ["Page gets it when it starts."]]);
  calls.length = 0;
  assert.deepEqual(await store.tellAll(id, " Use tabs ", [thread("Core")]), []);
  store.askMessageAll(id);
  await store.messageAll(id, "Use tabs", [thread("Core")]);
  await store.tellAll(id, "Dates are days first", [thread("Core")]);
  assert.equal(calls.length, 3);
  engine.start = async (name, _thread, _project, words) => { starts[name] = words; return {}; };
  await done("Core");
  assert.match(starts.Page!, /\nWhat the person said to every agent since, which counts where it differs from the plan:\nUse tabs\nDates are days first(\n|$)/);
});

test("an agent whose copy is being made gets the words after its first turn, and many words stay within what a start takes", async () => {
  let made!: (value: unknown) => void;
  const { store, engine, calls, id, now, thread, done } = await team({ names: ["Core"], after: ["Page"] });
  engine.start = () => new Promise((resolve) => { made = resolve; });
  await done("Core");
  assert.deepEqual(messageAll(now(), false).not.map(({ why }) => why), ["Page gets it after its first turn."]);
  await store.tellAll(id, "Use tabs", []);
  await store.tellAll(id, "Use tabs", []);
  made({});
  await tick();
  calls.length = 0;
  await done("Page");
  assert.deepEqual(calls, [`steer ${thread("Page")}`]);
  const long = { ...now(), instruction: "x".repeat(12_000), lanes: now().lanes.map((lane) => ({ ...lane, started: false, thread: null, told: ["old ".repeat(900), "new ".repeat(900)] })) } as Request;
  const words = laneInstruction(long, long.lanes[1]!);
  assert.ok(words.length <= 20_000 && words.includes("new new") && !words.includes("old old"));
});

test("an app that couldn't be stopped is said, not passed over", async () => {
  const stop = async () => { throw { reason: "engineTimeout", message: "The engine didn’t answer in time." }; };
  const { store, id, now, done, words } = await team({ ports: { environments: { inspect: async () => ({ trusted: true }), stop, archive: async () => undefined } as never } });
  await done("Core");
  await done("Page");
  assert.equal(now().finish?.phase, "checking");
  await store.apps.stop(id);
  assert.equal(now().finish?.phase, "stopped");
  assert.equal(words(), "Stopped. Both tasks are done, but not checked together. Vix Code couldn’t stop the app: The engine didn’t answer in time.");
});

test("Stop on a reply that hasn't started says that it stopped, and leaves the finished work as it was", async () => {
  const { store, engine, id, now, thread, done, checks, server, stages, words } = await team();
  await done("Core");
  await done("Page");
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  engine.asks = true;
  assert.equal(store.apps.goOn(id, "Make it blue"), true);
  await tick();
  assert.ok(stages().includes("join Working on your reply running"));
  await store.stop(thread("Final pass"));
  await tick();
  assert.deepEqual(store.get().environments.prompts, []);
  assert.ok(!stages().some((stage) => stage.includes("Working on your reply")), stages().join(", "));
  assert.equal(words(), "It needs you. The final pass stopped before it was done.");
  // Another look at the older work, which is all there is: it is ready again, and stays so.
  engine.asks = false;
  await store.apps.again(id);
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  await store.apps.settled(id);
  assert.equal(now().finish?.phase, "ready");
});

test("Stop leaves the other agents that wait for the same question", async () => {
  const { store, engine, now, thread, done } = await team({ after: ["Look", "Docs"] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(store.get().environments.prompts.length, 1);
  await store.stop(thread("Look"));
  assert.equal(store.get().environments.prompts.length, 1, "Docs waits for it too");
  await store.stop(thread("Docs"));
  assert.deepEqual(store.get().environments.prompts, []);
  await tick();
  assert.deepEqual(now().lanes.map(({ name, cancelled }) => [name, !!cancelled]), [["Core", false], ["Page", false], ["Look", true], ["Docs", true]]);
  assert.equal(now().finish?.phase, "checking", "what the others made is put together");
});

test("Stop all ends a final pass that hasn't started, and begins nothing new", async () => {
  const first = await team({ run: [overlap] });
  await first.done("Core");
  first.engine.asks = true;
  await first.done("Page");
  await first.store.stopAll(first.id);
  assert.equal(first.now().finish?.phase, "needsYou");
  assert.equal(first.words(), "It needs you. The final pass stopped before it was done.");

  const second = await team({ after: ["Look"] });
  await second.done("Core");
  second.engine.asks = true;
  await second.done("Page");
  await second.store.stopAll(second.id);
  await tick();
  assert.equal(second.now().finish?.phase, "stopped", "what the others made isn't checked after Stop all");
  assert.equal(second.store.get().environments.lanes[second.now().finish!.app]?.state === "running", false);
});

/** Both agents are done and what they made runs; its checks don't say anything yet. */
async function checking(options: Parameters<typeof team>[0] = {}) {
  const flow = await team(options);
  await flow.done("Core");
  await flow.done("Page");
  await flow.server("running");
  assert.equal(flow.now().finish?.phase, "checking");
  return flow;
}

test("archiving ends the checks and closes the finished app; what was found stays, and Try it makes it again", async () => {
  const { store, calls, id, now, server, checks, words } = await checking();
  const app = now().finish!.app;
  calls.length = 0;
  assert.equal(await store.workspaces.archive(id, "keep"), null);
  assert.ok(now().archived);
  assert.ok(calls.includes(`stop app ${app}`) && calls.includes(`archive app ${app}`), calls.join());
  assert.equal(now().finish?.phase, "stopped");
  const next = now().finish!.app;
  assert.notEqual(next, app, "the old copy is gone");
  // What the old one still says is of no use, and nobody is sent to repair a request that was put away.
  store.notification("request.checks", { app, done: true, checks: [{ name: "npm test", role: "test", state: "failed" }] });
  await server("running");
  await checks(["test", "failed"]);
  await store.apps.settled(id);
  await store.apps.tryIt(id);
  assert.deepEqual(now().lanes.map(({ name }) => name), ["Core", "Page"]);
  assert.ok(!calls.some((call) => call.startsWith("run") || call.startsWith("start")), calls.join());
  store.workspaces.restore(id);
  assert.equal(words(), "Stopped. Both tasks are done, but not checked together.");
  await store.apps.tryIt(id);
  assert.ok(calls.includes(`run ${next}`));
  await server("running");
  await checks(["test", "passed"]);
  assert.equal(now().finish?.phase, "ready");
  // Put away when it was ready, it still says so.
  await store.workspaces.archive(id, "keep");
  assert.equal(now().finish?.phase, "ready");
  assert.match(words(), /^It’s ready to try\./);
});

test("archiving takes the question of a final pass that hasn't started with it", async () => {
  const { store, engine, id, now, done } = await team({ run: [overlap] });
  await done("Core");
  engine.asks = true;
  await done("Page");
  assert.equal(await store.workspaces.archive(id, "keep"), null);
  assert.deepEqual(store.get().environments.prompts, []);
  assert.equal(now().lanes.at(-1)!.cancelled, true);
  assert.equal(now().finish?.phase, "needsYou");
});

test("the app's tab, and an agent's own, go with the request when it's archived or removed, and stay when it's published", async () => {
  const closed: string[] = [];
  const page = (thread: string, url: string) => ({ thread, keep: false, stopped: false, active: 1, agent: { using: false, action: null, at: null },
    tabs: [{ id: 1, url, title: "", loading: false, canBack: false, canForward: false, width: null, started: false, failed: false, window: false }] });
  const opened = async () => {
    closed.length = 0;
    const flow = await checking({ ports: {
      browser: { support: async () => ({ available: true, pick: true, profiles: true }), state: async (thread: string) => ({ ...page(thread, ""), tabs: [] }),
        pageOpen: async (thread: string, url: string) => page(thread, url), pageClose: async (thread: string) => { closed.push(thread); } } as unknown as Ports["browser"],
      publishing: { preflight: async () => CHECKED, publish: async () => ({ branch: "vixentio/tracker", pullRequest: { number: 4, url: "https://github.com/acme/web/pull/4" } }) } as unknown as Ports["publishing"],
      archive: async () => ({}),
    } });
    const { store, id, now, thread } = flow;
    await store.browser.load();
    await store.browser.openApp("other", 41_090, true);
    await store.browser.openAgentApp(thread("Core"), 41_020);
    const own = store.get().browser.pages[1]!;
    await store.apps.tryIt(id);
    const app = now().finish!.app;
    assert.deepEqual(store.get().browser.pages, ["other", own, app]);
    return { ...flow, own, app };
  };
  const pages = ({ store }: Awaited<ReturnType<typeof opened>>) => store.get().browser.pages;

  const archived = await opened();
  await archived.store.apps.stop(archived.id);
  assert.deepEqual(pages(archived).length, 3, "Stop leaves it open");
  await archived.store.workspaces.archive(archived.id, "keep");
  assert.deepEqual([pages(archived), closed.sort()], [["other"], [archived.own, archived.app].sort()]);
  archived.store.workspaces.restore(archived.id);
  await archived.store.apps.tryIt(archived.id);
  await archived.server("running");
  assert.deepEqual(pages(archived), ["other", archived.now().finish!.app], "one tab again");

  const removed = await opened();
  await removed.store.apps.stop(removed.id);
  removed.store.askRemove(removed.id);
  await removed.store.confirmRemove();
  assert.equal(removed.store.get().requests[removed.id], undefined, removed.store.get().removing?.error ?? "");
  assert.deepEqual([pages(removed), closed.sort()], [["other"], [removed.own, removed.app].sort()]);

  const published = await opened();
  await published.store.review(published.id);
  published.store.editPublication(published.id, { title: "Tracker" });
  await published.store.publish(published.id);
  assert.equal(published.now().publication?.status, "published");
  assert.deepEqual([pages(published), closed], [["other", published.own, published.app], []]);
  await published.store.workspaces.archive(published.id, "keep");
  assert.deepEqual(pages(published), ["other"], "put away later, its app goes too");
});

test("Publish ends the checks under way: no agent is added while the pull request opens, and one that fails can go on", async () => {
  let publish!: { resolve(value: unknown): void; reject(error: unknown): void };
  const publishing = {
    preflight: async () => CHECKED,
    publish: () => new Promise((resolve, reject) => { publish = { resolve, reject }; }),
  } as unknown as Ports["publishing"];
  const { store, calls, id, now, server, checks, words } = await checking({ ports: { publishing } });
  await store.review(id);
  assert.equal(now().publication?.status, "ready");
  store.editPublication(id, { title: "Tracker" });
  calls.length = 0;
  const sent = store.publish(id);
  await tick();
  assert.equal(now().publication?.status, "publishing");
  assert.equal(now().finish?.phase, "stopped");
  assert.ok(calls.includes(`stop app ${now().finish!.app}`));
  await server("stopped");
  await checks(["test", "failed"]);
  await store.apps.settled(id);
  assert.equal(now().lanes.length, 2, "nobody is sent to repair it");
  publish.reject({ reason: "network", message: "GitHub didn’t answer." });
  await sent;
  assert.notEqual(now().publication?.status, "publishing");
  assert.equal(words(), "Stopped. Both tasks are done, but not checked together.");
  await store.apps.tryIt(id);
  assert.equal(now().finish?.phase, "checking");
});

test("Review is read again after a final pass that was added while it was open", async () => {
  const asked: string[][] = [];
  const publishing = { preflight: async (threads: string[]) => { asked.push(threads); return CHECKED; } } as unknown as Ports["publishing"];
  const { store, id, now, thread, done, checks } = await checking({ ports: { publishing } });
  await store.review(id);
  store.editPublication(id, { title: "My own title" });
  assert.equal(now().publication?.status, "ready");
  await checks(["test", "failed"]);
  assert.equal(now().finish?.phase, "fixing");
  assert.equal(now().publication, undefined, "its list is of the older work");
  assert.equal(now().described?.title, "My own title");
  await done("Final pass");
  await store.review(id);
  assert.deepEqual(asked.at(-1), [thread("Core"), thread("Page"), thread("Final pass")]);
  assert.equal(now().publication?.title, "My own title");
});

test("a message to an agent while the checks run ends them, so nothing they find is sent after it", async () => {
  const { store, calls, id, now, thread, done, server } = await team();
  await done("Core");
  await done("Page");
  await server("running");
  assert.equal(now().finish!.phase, "checking");
  const { app } = now().finish!;
  await store.steer(thread("Page"), "Make the header blue");
  // It's a message of its own: what was being checked ended with the one before it.
  assert.deepEqual([now().finish, now().exchanges!.length, now().exchanges![0]!.finish!.phase], [undefined, 1, "stopped"]);
  assert.ok(calls.includes(`stop app ${app}`));
  store.notification("request.checks", { app, done: true, checks: [{ name: "npm run test", role: "test", state: "failed" }] });
  await tick();
  assert.deepEqual([now().lanes.length, now().finish], [2, undefined], "no final pass for work that goes on");
  store.notification("thread.task", { thread: thread("Page"), status: "applying", files: 1, added: 3 });
  await done("Page", { added: 9 });
  assert.equal(now().finish!.phase, "checking");
  assert.equal(calls.filter((call) => call.startsWith("run")).length, 2);
  assert.equal(store.get().requests[id]!.publication, undefined);
});

test("each agent's steps are noted once, by its place in the plan: what it waits for and why it failed", async () => {
  const notes: Record<string, unknown>[] = [];
  const { store, now, thread, done } = await team({ after: ["Mail"], run: [overlap], ports: { diagnostics: { note: async (note: object) => { notes.push({ ...note }); } } } as never });
  const said = () => notes.splice(0).filter(({ step }) => step === "lane").map(({ request, lane, stage, code, waitsFor }) => {
    assert.equal(request, now().id);
    return [lane, stage, ...(code ? [code] : []), ...(waitsFor === undefined ? [] : [`for ${waitsFor}`])].join(" ");
  });
  assert.deepEqual(said(), ["0 ready", "1 ready", "2 waiting for 0", "0 running", "1 running"]);
  store.notification("thread.message", { thread: thread("Page"), text: "Half of it is there." });
  assert.deepEqual(said(), []);
  await done("Core");
  assert.deepEqual(said(), ["0 review", "2 waiting for 1"]);
  await done("Page", { status: "failed", state: "failed", files: 0, failure: { code: "GuardViolation", message: "It left its copy." } });
  assert.deepEqual(said(), ["1 failed guardViolation", "2 blocked for 1"]);
  await store.goOnWithout(now().id, "page");
  await tick();
  assert.deepEqual(said(), ["1 stopped leftOut", "2 ready", "2 running"]);
  store.notification("thread.task", { thread: thread("Mail"), status: "applying", attention: "permission" });
  assert.deepEqual(said(), ["2 needsYou permission"]);
});
