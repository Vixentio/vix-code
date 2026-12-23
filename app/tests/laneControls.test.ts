import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CONTINUE_MESSAGE, forkLine, forkModel, forkRefusalWords, parseForkedFrom, parseForkResult, parsePause, parsePauseAnswer,
  parseSideActivity, sideActivity, sideAsked, sideCommand, sideDraft, sideEndWords, sideInFlight, sideRefused, sideRefusalWords,
  sideStarted, type SideChat,
} from "../src/model/laneControls.ts";
import { laneFeature } from "../src/model/engineFeatures.ts";
import { apply, isRunning, newThread } from "../src/model/thread.ts";
import { laneStage, laneStateWord, type Request } from "../src/model/request.ts";
import { canSteer, queueKey } from "../src/model/steering.ts";
import { parseListed, parseSaved, reconcileLane } from "../src/model/restore.ts";
import { PAUSE_READ_MS } from "../src/laneControlStore.ts";
import { requestSignal } from "../src/attention.ts";
import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, laneKeyCommand } from "../src/ui/palette/items.ts";
import { shortcutLabel, SHORTCUTS } from "../src/ui/shortcuts.ts";

const T = "11111111-1111-4111-8111-111111111111";
const SIDE = "22222222-2222-4222-8222-222222222222";
const FORK = "33333333-3333-4333-8333-333333333333";

const activity = (kind: "message" | "end", extra: Record<string, unknown> = {}) =>
  parseSideActivity({ thread: T, side: SIDE, kind, ...extra })!;

test("a side chat streams its answer, ends once and says why it didn't finish", () => {
  let chat: SideChat = sideAsked(undefined, "x1", "  Why the second table? ", 5);
  assert.equal(chat.open, true);
  assert.equal(chat.exchanges[0]!.question, "Why the second table?");
  assert.equal(sideInFlight(chat)?.id, "x1");
  // Activity that arrives before `thread.side` answered belongs to the one question still waiting for its id.
  chat = sideActivity(chat, activity("message", { text: "It keeps refunds apart." }));
  assert.equal(chat.exchanges[0]!.side, SIDE);
  chat = sideStarted(chat, "x1", SIDE);
  chat = sideActivity(chat, activity("message", { text: "  " }));
  chat = sideActivity(chat, activity("message", { text: "Full refunds still use the first." }));
  assert.equal(chat.exchanges[0]!.answer, "It keeps refunds apart.\n\nFull refunds still use the first.");
  assert.equal(chat.exchanges[0]!.status, "answering");
  chat = sideActivity(chat, activity("end", { succeeded: true }));
  assert.equal(chat.exchanges[0]!.status, "answered");
  assert.equal(sideInFlight(chat), null);
  // A second end, or activity for a side chat this window never asked, changes nothing.
  assert.equal(sideActivity(chat, activity("end", { succeeded: false, reason: "failed" })), chat);
  const other = parseSideActivity({ thread: T, side: "44444444-4444-4444-8444-444444444444", kind: "message", text: "x" })!;
  assert.equal(sideActivity(chat, other), chat);

  let stopped = sideStarted(sideAsked(chat, "x2", "And the index?", 6), "x2", "55555555-5555-4555-8555-555555555555");
  stopped = sideActivity(stopped, parseSideActivity({ thread: T, side: "55555555-5555-4555-8555-555555555555", kind: "end", reason: "stopped" })!);
  assert.deepEqual([stopped.exchanges[1]!.status, stopped.exchanges[1]!.problem], ["stopped", null]);

  let limited = sideStarted(sideAsked(chat, "x3", "?", 7), "x3", "66666666-6666-4666-8666-666666666666");
  limited = sideActivity(limited, parseSideActivity({ thread: T, side: "66666666-6666-4666-8666-666666666666", kind: "end", reason: "usageLimited" })!);
  assert.equal(limited.exchanges[1]!.status, "failed");
  assert.match(limited.exchanges[1]!.problem!, /usage limit/);
  assert.equal(sideEndWords("whatever"), "The side chat couldn’t finish.");

  assert.equal(parseSideActivity({ thread: T, side: SIDE, kind: "tool" }), null);
  assert.equal(parseSideActivity({ thread: T, kind: "end" }), null);
});

test("a side chat's refusals are plain words", () => {
  const refused = sideRefused(sideAsked(undefined, "x", "Why?", 1), "x", { reason: "sideChatUnavailable", message: "Codex can't…" });
  assert.deepEqual([refused.exchanges[0]!.status, refused.exchanges[0]!.problem], ["refused", "Side chats work with Claude Code lanes."]);
  assert.match(sideRefusalWords({ reason: "sideChatBusy", message: "" }), /already answering/);
  // The agent's own words (not signed in, a usage limit) are the engine's message.
  assert.equal(sideRefusalWords({ reason: "agentNotSignedIn", message: "Claude Code isn't signed in." }), "Claude Code isn't signed in.");
  assert.match(sideRefusalWords({ reason: "protocolMismatch", message: "Update the engine to ask about a lane's work." }), /Update the engine/);
});

test("/side opens the side chat, and Send to the agent drafts the answer without sending it", () => {
  assert.equal(sideCommand("/side "), "");
  assert.equal(sideCommand("/side why two tables"), "why two tables");
  assert.equal(sideCommand("/side"), null);
  assert.equal(sideCommand("/sidebar x"), null);
  assert.equal(sideCommand("please /side x"), null);
  const answered = { id: "x", question: "q", answer: "  Use the first table.  ", side: SIDE, status: "answered" as const, problem: null, at: 1 };
  assert.equal(sideDraft(answered, ""), "Use the first table.");
  assert.equal(sideDraft(answered, "Also: "), "Also:\n\nUse the first table.");
  assert.equal(sideDraft({ ...answered, answer: " " }, "kept"), "kept");
});

test("pause words, fork answers and the fork's line back are checked", () => {
  assert.equal(parsePause("held"), "held");
  assert.equal(parsePause("none"), null);
  assert.equal(parsePauseAnswer({ thread: T, state: "requested" }), "requested");
  assert.equal(parsePauseAnswer({ state: "none" }), "none");
  assert.equal(parsePauseAnswer({ state: "later" }), null);

  const answer = parseForkResult({ thread: FORK.toUpperCase(), task: "k", copy: "/data/thread-x", branch: "vixentio/x", agent: "codex",
    forkedFrom: { thread: T, turn: 2 } });
  assert.deepEqual(answer, { thread: FORK, task: "k", copy: "/data/thread-x", branch: "vixentio/x", agent: "codex", forkedFrom: { thread: T, turn: 2 } });
  assert.equal(parseForkResult({ thread: FORK, forkedFrom: { thread: T, turn: -1 } }), null);
  assert.equal(parseForkResult({ thread: FORK }), null);

  assert.equal(forkLine({ thread: T, turn: 3, title: "Tidy the parser" }), "Forked from Tidy the parser, turn 3");
  assert.equal(forkLine({ thread: T, turn: 0, title: "" }), "Forked from an earlier request, at its start");
  assert.deepEqual(parseForkedFrom({ thread: T, turn: 1, title: "x".repeat(500) })?.title.length, 400);
  assert.equal(parseForkedFrom({ thread: T, turn: 1.5 }), null);
});

test("a fork's model: the source's by saying nothing, Auto as a word, another agent's default by saying nothing", () => {
  const source = { agent: "claudeCode", model: "claude-sonnet-5-5" };
  assert.equal(forkModel(source, "claudeCode", "claude-sonnet-5-5"), null);
  assert.equal(forkModel(source, "claudeCode", ""), "auto");
  assert.equal(forkModel(source, "claudeCode", "claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(forkModel(source, "codex", ""), null);
  assert.equal(forkModel(source, "codex", "gpt-6.3"), "gpt-6.3");
  assert.equal(forkModel({ agent: "claudeCode", model: null }, "claudeCode", ""), null);
});

test("a fork's refusals are plain words", () => {
  assert.equal(forkRefusalWords({ reason: "teamLane", message: "x" }, "claudeCode"), "A team request can’t be forked here: its review is the team’s.");
  assert.match(forkRefusalWords({ reason: "checkpointNotFound", message: "x" }, "claudeCode"), /isn’t kept any more/);
  assert.match(forkRefusalWords({ reason: "forkTooLarge", message: "x" }, "claudeCode"), /changed too much/);
  assert.match(forkRefusalWords({ reason: "agentNotInstalled", message: "x" }, "codex"), /^Codex isn't installed/);
  assert.equal(forkRefusalWords({ reason: "laneLimit", message: "Vix Code keeps up to 64 lanes." }, "codex"), "Vix Code keeps up to 64 lanes.");
});

test("a fork waits for its first message: not running, needs you, takes words, and its first task starts it", () => {
  const waiting = { ...newThread(FORK, "p1", "acme", "Continue from here.", 1), forkWaiting: true };
  assert.equal(isRunning(waiting), false);
  const lane = { id: "main", threadId: FORK, name: "Claude", responsibility: "implement" as const, writes: true, brief: "", dependsOn: [],
    dependsOnLaneIds: [], areas: [], started: true, thread: waiting };
  assert.equal(laneStage(lane, [lane]), "needs-you");
  assert.equal(laneStateWord(lane, [lane]).word, "Needs you");
  assert.equal(canSteer(lane), true);
  assert.equal(queueKey(lane), "send");
  // A first message that didn't go leaves it waiting, not failed.
  const failed = { ...lane, thread: { ...waiting, items: [...waiting.items, { kind: "notice" as const, id: "n", tone: "failed" as const, text: "x" }] } };
  assert.equal(laneStage(failed, [failed]), "needs-you");
  const started = apply(waiting, "thread.task", { thread: FORK, task: "k", state: "applying", status: "applying", files: 0 }, 2);
  assert.equal(started.forkWaiting, undefined);
  assert.equal(isRunning(started), true);
});

test("the engine's list says a lane's pause and fork, and a saved request keeps where it was forked from", () => {
  const listed = parseListed({ thread: FORK, project: { id: "p1", name: "acme" }, agent: "codex", createdAt: "2026-12-19T10:00:00Z",
    pause: "held", forkedFrom: { thread: T, turn: 2 }, stoppedByRestart: false });
  assert.equal(listed?.pause, "held");
  assert.deepEqual(listed?.forkedFrom, { thread: T, turn: 2 });
  assert.equal(parseListed({ thread: FORK, pause: "none" })?.pause, null);

  const thread = newThread(FORK, "p1", "acme", "x", 1);
  const lane = { id: "main", threadId: FORK, name: "Codex", responsibility: "implement" as const, writes: true, brief: "", dependsOn: [],
    dependsOnLaneIds: [], areas: [], started: true, thread };
  assert.equal(reconcileLane(lane, { status: "live", lane: listed! }).thread?.forkWaiting, true);

  const saved = (forkedFrom: unknown) => parseSaved({ id: FORK, projectId: "p1", projectName: "acme", instruction: "x", title: "x", lanes: [lane], forkedFrom }, 1);
  assert.deepEqual(saved({ thread: T, turn: 2, title: "Tidy" })?.forkedFrom, { thread: T, turn: 2, title: "Tidy" });
  assert.equal(saved({ thread: "not an id", turn: 2 })?.forkedFrom, undefined);
});

// The store

const project = { id: "p1", name: "acme", root: "/work/acme" };

function fakePorts(overrides: Partial<Ports> = {}) {
  const calls: string[] = [];
  const timers: (() => void)[] = [];
  let id = 0;
  const ports: Ports = {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null, features: { sideChat: "available", fork: "available", pause: "available", usage: "available" } }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); },
    start: async (thread) => { calls.push(`start ${thread}`); return { thread, copy: "/c" }; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async (thread, text) => { calls.push(`steer ${thread} ${text}`); return {}; },
    stop: async (thread) => { calls.push(`stop ${thread}`); return {}; },
    restoreRequests: async () => { calls.push("restore"); return { lanes: {}, saved: { requests: [] } }; },
    lanes: {
      side: async (thread, question) => { calls.push(`side ${thread} ${question}`); return { thread, side: SIDE }; },
      sideStop: async (thread, side) => { calls.push(`sideStop ${thread} ${side}`); return {}; },
      fork: async (thread, turn, agent, model, mode) => {
        calls.push(`fork ${thread} ${turn} ${agent} ${model} ${mode}`);
        return { thread: FORK, task: "k2", copy: "/data/thread-fork", agent: agent ?? "claudeCode", forkedFrom: { thread, turn: turn ?? 2 } };
      },
      pause: async (thread) => { calls.push(`pause ${thread}`); return { thread, state: "requested" }; },
      continue: async (thread) => { calls.push(`continue ${thread}`); return { thread, state: "none" }; },
      usage: async () => ({}),
    },
    watchTimers: { schedule: (fn) => { timers.push(fn); return timers.length as never; }, cancel: () => {} },
    newID: () => `00000000-0000-4000-8000-00000000000${++id}`,
    now: () => 1000,
    ...overrides,
  };
  return { ports, calls, timers };
}

async function started(overrides: Partial<Ports> = {}) {
  const fake = fakePorts(overrides);
  const store = createStore(fake.ports);
  await store.load();
  store.useLocally();
  const thread = await store.startThread(project, "Tidy the parser", "auto");
  store.notification("thread.task", { thread, task: "k", title: "Tidy the parser", state: "applying", status: "applying", files: 1, model: "claude-sonnet-5-5" });
  const request = Object.values(store.get().requests)[0]!;
  return { ...fake, store, thread, request };
}

test("a side chat is asked of the lane, streams in, and its answer goes to the composer only as a draft", async () => {
  const { store, thread, request, calls } = await started();
  store.lanes.openSide(thread, "why two");
  assert.equal(store.lanes.sideDraft(thread), "why two");
  store.lanes.clearSideDraft(thread);
  assert.equal(store.lanes.sideDraft(thread), "");
  assert.equal(await store.lanes.ask(thread, " Why two tables? "), true);
  assert.ok(calls.includes(`side ${thread} Why two tables?`));
  // One at a time, as the engine allows.
  assert.equal(await store.lanes.ask(thread, "And?"), false);
  store.notification("thread.sideActivity", { thread, side: SIDE, kind: "message", text: "Refunds are kept apart." });
  await store.lanes.stopSide(thread);
  assert.ok(calls.includes(`sideStop ${thread} ${SIDE}`));
  store.notification("thread.sideActivity", { thread, side: SIDE, kind: "end", succeeded: true });
  const exchange = store.get().laneControls[thread]!.side!.exchanges[0]!;
  assert.equal(exchange.status, "answered");
  store.lanes.sendToAgent(thread, exchange.id);
  assert.equal(store.get().drafts[request.id]?.[thread], "Refunds are kept apart.");
  assert.ok(!calls.some((call) => call.startsWith("steer")), "nothing is sent by itself");
  store.lanes.closeSide(thread);
  assert.equal(store.get().laneControls[thread]!.side!.open, false);
  assert.equal(store.get().laneControls[thread]!.side!.exchanges.length, 1, "kept for the session");
});

test("a pause is asked, read again from the engine's list every 2 s while it's asked for or holds, and stops reading after", async () => {
  let pause: string | undefined = "held";
  const restoreRequests = async () => ({ lanes: { [threadOf()]: { status: "live", lane: { thread: threadOf(), pause } } }, saved: { requests: [] } });
  let current = "";
  const threadOf = () => current;
  const { store, thread, calls, timers } = await started({ restoreRequests });
  current = thread;
  assert.equal(PAUSE_READ_MS, 2000);
  await store.lanes.pause(thread);
  assert.ok(calls.includes(`pause ${thread}`));
  assert.equal(store.get().laneControls[thread]?.pause, "requested");
  assert.equal(timers.length, 1, "a read is scheduled");
  timers.shift()!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.get().laneControls[thread]?.pause, "held");
  // Still held: the next read is scheduled.
  assert.equal(timers.length, 1);
  await store.lanes.continue(thread);
  assert.equal(store.get().laneControls[thread]?.pause, null);
  pause = undefined;
  timers.shift()!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(timers.length, 0, "no pause, no timer");
});

test("a fork makes a new request that waits, sends its first message and says where it came from", async () => {
  const { store, thread, request, calls } = await started();
  store.openFork(request.id, thread, 2);
  assert.equal(store.get().forking?.message, "");
  assert.equal(await store.confirmFork(), null, "a fork needs its first message");
  store.editFork({ message: "Now add tests." });
  const id = await store.confirmFork();
  assert.equal(id, FORK);
  // The source's agent, model and mode: nothing said, so the engine keeps them.
  assert.ok(calls.includes(`fork ${thread} 2 null null null`), calls.join("\n"));
  assert.ok(calls.includes(`steer ${FORK} Now add tests.`));
  const fork = store.get().requests[FORK]!;
  assert.deepEqual(fork.forkedFrom, { thread, turn: 2, title: "Tidy the parser" });
  assert.equal(fork.lanes[0]!.thread?.forkWaiting, true);
  assert.deepEqual(store.get().view, { kind: "thread", id: FORK });
  assert.equal(store.get().forking, null);
  assert.equal(store.get().order[0], FORK);
  store.notification("thread.task", { thread: FORK, task: "k2", state: "applying", status: "applying", files: 0 });
  assert.equal(requestSignal(store.get().requests[FORK]!).localAgents, 1, "once started it counts as a started lane does");
});

test("Continue with another agent forks from where the lane is, and a first message that fails waits in the composer", async () => {
  const { store, thread, request, calls } = await started({ steer: async () => { throw { reason: "busy", message: "The fork is starting." }; } });
  store.openFork(request.id, thread, null, true);
  assert.equal(store.get().forking?.message, CONTINUE_MESSAGE);
  store.editFork({ agent: "codex", model: "", mode: "alwaysAsk" });
  await store.confirmFork();
  assert.ok(calls.includes(`fork ${thread} null codex null alwaysAsk`), calls.join("\n"));
  const fork = store.get().requests[FORK]!;
  assert.equal(fork.lanes[0]!.agent, "codex");
  assert.equal(store.get().drafts[FORK]?.[FORK], CONTINUE_MESSAGE);
  assert.equal(laneStage(fork.lanes[0]!, fork.lanes), "needs-you");
  // It waits for the person, but no agent runs here yet: the quit question doesn't count it.
  assert.equal(requestSignal(fork).localAgents, 0);
  const last = fork.lanes[0]!.thread!.items.at(-1);
  assert.ok(last?.kind === "notice" && /in the composer/.test(last.text));
});

test("a refused fork keeps its sheet open with the reason", async () => {
  const base = fakePorts();
  const { store, thread, request } = await started({
    lanes: { ...base.ports.lanes!, fork: async () => { throw { reason: "teamLane", message: "x" }; } },
  });
  store.openFork(request.id, thread, 1);
  store.editFork({ message: "Go." });
  assert.equal(await store.confirmFork(), null);
  assert.equal(store.get().forking?.error, "A team request can’t be forked here: its review is the team’s.");
  assert.equal(store.get().forking?.busy, false);
  store.cancelFork();
  assert.equal(store.get().forking, null);
});

test("the pause keys: . pauses where the engine can pause and stops elsewhere; ⇧. continues a paused lane", async () => {
  const { store, thread } = await started();
  const env = () => ({ state: store.get(), sidebarHidden: false });
  assert.equal(laneKeyCommand(env(), "stopLane"), "pause-lane");
  assert.equal(laneKeyCommand(env(), "resumeLane"), "resume-lane");
  assert.equal(commandSpecs(env())["stop-lane"].shortcut, undefined);
  await store.lanes.pause(thread);
  assert.equal(laneKeyCommand(env(), "resumeLane"), "continue-lane");
  assert.equal(commandSpecs(env())["pause-lane"].disabled, "Pausing");

  const older = { ...store.get(), engine: { state: "ready", message: null, features: { hosting: "available" } } };
  assert.equal(laneKeyCommand({ state: older, sidebarHidden: false }, "stopLane"), "stop-lane");
  assert.equal(laneFeature(older.engine, "pause"), false);
  assert.equal(shortcutLabel("stopLane", { pause: true }), "Pause the followed lane’s agent");
  assert.equal(shortcutLabel("stopLane"), SHORTCUTS.stopLane.label);
});

test("an older engine hides side chats and forks from the palette", async () => {
  const { store } = await started({ engineStatus: async () => ({ state: "ready", message: null, features: { hosting: "available" } }) });
  const specs = commandSpecs({ state: store.get(), sidebarHidden: false });
  assert.equal(specs["side-chat"].disabled, "Update the engine first");
  assert.equal(specs["continue-with-agent"].disabled, "Update the engine first");
  const request = Object.values(store.get().requests)[0] as Request;
  assert.ok(request);
});
