import assert from "node:assert/strict";
import { test } from "node:test";

import {
  budget, budgetLine, clampLimit, coordinatedName, coordinatorActive, coordinatorAgents, coordinatorRefused, coordinatorStarted,
  coordinatorState, DEFAULT_LIMITS, endWords, ENTRY_LIMIT, entryWords, foldActivity, limitsLine, newCoordinator, oneAgent,
  parseActivity, parseCoordinator, stopAnswered, stopFailed, stoppedByRestart, stopping, type Coordinator,
} from "../src/model/coordinator.ts";
import { sendAll } from "../src/model/queue.ts";
import { newRequest, summariseRequest, type Request } from "../src/model/request.ts";
import { parseSaved, savedItems } from "../src/model/restore.ts";
import { said } from "../src/model/thread.ts";

const C = "c0a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b";
const SCHEMA = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const API = "6b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const T0 = 1_000_000;

function coordinated(): Request {
  const request = newRequest("r1", "p1", "acme", "Split checkout into steps", T0);
  const coordinator = coordinatorStarted(newCoordinator(C, { agents: ["claudeCode", "codex"], limits: DEFAULT_LIMITS, model: null }, T0),
    { coordinator: C, model: "claude-opus-5-5", limits: { lanes: 4, messages: 20, minutes: 60 }, agents: ["claudeCode", "codex"] }, T0 + 1000);
  return { ...request, phase: "active", coordinator };
}

const fold = (request: Request, params: Record<string, unknown>, now = T0 + 2000) => {
  const activity = parseActivity({ coordinator: C, at: now, ...params }, now);
  assert.ok(activity, JSON.stringify(params));
  return foldActivity(request, activity, now);
};

const lane = (id: string, name: string | null, agent = "claudeCode", used = 1) =>
  ({ kind: "lane", lane: id, ...(name ? { name } : {}), agent, instruction: `Do the ${name ?? "work"} part.`, mode: "auto",
    project: { id: "p1", name: "acme", root: "/work/acme" }, used: { lanes: used, messages: 0 } });

test("limits are whole numbers in their ranges, and the agents are the engine's words", () => {
  assert.equal(clampLimit("lanes", 0), 1);
  assert.equal(clampLimit("lanes", "12"), 8);
  assert.equal(clampLimit("messages", "0"), 0);
  assert.equal(clampLimit("minutes", 7.6), 8);
  assert.equal(clampLimit("minutes", ""), 60);
  assert.equal(clampLimit("minutes", "soon"), 60);
  assert.deepEqual(coordinatorAgents(["codex", "cursor", "codex", "claudeCode"]), ["codex", "claudeCode"]);
  assert.deepEqual(coordinatorAgents([]), ["claudeCode"]);
  assert.equal(limitsLine(DEFAULT_LIMITS), "Up to 4 agents, 20 messages to its agents and 60 minutes.");
  assert.equal(limitsLine({ lanes: 1, messages: 1, minutes: 5 }), "Up to 1 agent, 1 message to its agents and 5 minutes.");
});

test("it starts, then runs with what the engine took", () => {
  const fresh = newCoordinator(C.toUpperCase(), { agents: ["claudeCode"], limits: { lanes: 9, messages: 20, minutes: 60 }, model: "opus; rm" }, T0);
  assert.equal(fresh.id, C);
  assert.equal(fresh.state, "starting");
  assert.deepEqual(fresh.limits, DEFAULT_LIMITS, "an out-of-range limit isn't taken");
  assert.equal(fresh.model, null);
  assert.deepEqual(coordinatorState(fresh), { word: "Starting", tone: "running" });
  const running = coordinatorStarted(fresh, { model: "claude-opus-5-5", limits: { lanes: 2, messages: 5, minutes: 30 }, agents: ["codex"] }, T0 + 500);
  assert.equal(running.state, "running");
  assert.equal(running.startedAt, T0 + 500);
  assert.equal(running.model, "claude-opus-5-5");
  assert.deepEqual(running.limits, { lanes: 2, messages: 5, minutes: 30 });
  assert.deepEqual(running.agents, ["codex"]);
  assert.deepEqual(coordinatorState(running), { word: "Running", tone: "running" });
  const refused = coordinatorRefused(fresh, { message: "Claude Code isn’t installed." }, T0 + 10);
  assert.equal(refused.state, "ended");
  assert.equal(endWords(refused), "Didn’t start. Claude Code isn’t installed.");
  assert.deepEqual(coordinatorState(refused), { word: "Failed", tone: "failed" });
});

test("only activity the protocol describes is taken, bounded", () => {
  const now = T0;
  assert.equal(parseActivity({ kind: "message", text: "Hi" }, now), null, "no coordinator");
  assert.equal(parseActivity({ coordinator: C, kind: "message", text: "   " }, now), null);
  assert.equal(parseActivity({ coordinator: C, kind: "dance" }, now), null);
  assert.equal(parseActivity({ coordinator: C, kind: "lane", lane: SCHEMA, agent: "cursor" }, now), null, "an agent it can't use");
  assert.equal(parseActivity({ coordinator: C, kind: "sent", lane: SCHEMA, text: "Go", delivery: "queued" }, now), null, "queued without what to deliver");
  assert.equal(parseActivity({ coordinator: C, kind: "tool", tool: "rm", ok: true }, now), null);
  assert.equal(parseActivity({ coordinator: C, kind: "limit", limit: "lanes" }, now), null);
  const message = parseActivity({ coordinator: C, kind: "message", text: "x".repeat(100_000), at: -5 }, now);
  assert.equal(message?.kind === "message" && message.text.length, 100_000, "whole, as the engine sends it");
  assert.equal(message?.at, now, "a bad time is now");
  const named = parseActivity({ coordinator: C, kind: "lane", lane: SCHEMA.toUpperCase(), name: "Sch\u0007ema", agent: "codex", instruction: "Do it" }, now);
  assert.deepEqual(named?.kind === "lane" && [named.lane, named.name, named.agent], [SCHEMA, "Sch ema", "codex"]);
  const end = parseActivity({ coordinator: C, kind: "end", succeeded: false, reason: "explode", usage: { inputTokens: 10, costUSD: -1 } }, now);
  assert.deepEqual(end?.kind === "end" && [end.reason, end.usage], [null, { inputTokens: 10 }]);
});

test("its words come first, then each lane it starts becomes a lane of the request", () => {
  let request = fold(coordinated(), { kind: "message", text: "Plan: a Schema lane, then an API lane." });
  request = fold(request, lane(SCHEMA, "Schema", "codex"));
  assert.equal(request.lanes.length, 1);
  const first = request.lanes[0]!;
  assert.deepEqual([first.id, first.threadId, first.name, first.agent, first.started, first.brief], [SCHEMA, SCHEMA, "Schema", "codex", true, "Do the Schema part."]);
  assert.equal(request.followed, SCHEMA);
  // Its first message is from the coordinator, and its copy is being made (no Cancel: the engine started it).
  assert.deepEqual(first.thread?.items[0], { kind: "you", id: `${SCHEMA}:you:0`, text: "Do the Schema part.", from: "coordinator", at: T0 + 2000 });
  assert.deepEqual(first.thread?.creating, { since: T0 + 2000, setup: false, coordinated: true });
  assert.deepEqual(request.coordinator?.used, { lanes: 1, messages: 0 });

  // The same lane twice is one lane; a lane without a name takes its agent's, numbered when it's taken.
  request = fold(request, lane(SCHEMA, "Schema", "codex"));
  request = fold(request, lane(API, null, "codex", 2));
  assert.deepEqual(request.lanes.map((l) => l.name), ["Schema", "Codex"]);
  assert.equal(coordinatedName("Schema", "codex", request.lanes), "Schema 2");
  assert.equal(request.followed, SCHEMA, "the first lane stays followed");

  request = fold(request, { kind: "laneStarted", lane: SCHEMA, task: "t1", copy: "/data/copy", branch: "vixentio/schema", agent: "codex" });
  assert.equal(request.lanes[0]!.thread?.creating, undefined);
  assert.equal(request.lanes[0]!.thread?.branch, "vixentio/schema");

  request = fold(request, { kind: "laneFailed", lane: API, reason: "copyFailed", message: "The copy couldn’t be made." });
  const failed = request.lanes[1]!.thread!;
  assert.equal(failed.creating, undefined);
  const last = failed.items.at(-1);
  assert.deepEqual(last?.kind === "notice" && [last.tone, last.text], ["failed", "The copy couldn’t be made."]);
  assert.deepEqual(request.coordinator!.entries.map((e) => entryWords(e, request.lanes)), [
    "Plan: a Schema lane, then an API lane.",
    "Started Schema on Codex",
    "Started Codex on Codex",
    "Couldn’t start Codex: The copy couldn’t be made.",
  ]);
  // Another coordinator's activity changes nothing.
  const other = parseActivity({ coordinator: "00000000-0000-4000-8000-000000000000", kind: "message", text: "Not mine" }, T0)!;
  assert.equal(foldActivity(request, other, T0), request);
  assert.equal(oneAgent({ ...request, lanes: request.lanes.slice(0, 1) }), false, "one lane still reads as the coordinator's");
  assert.equal(oneAgent({ lanes: request.lanes.slice(0, 1) }), true);
});

test("its messages reach the lane's conversation, or its queue, as from the coordinator", () => {
  let request = fold(coordinated(), lane(SCHEMA, "Schema"));
  request = fold(request, { kind: "sent", lane: SCHEMA, text: "Use the new column name.", delivery: "steered", used: { lanes: 1, messages: 1 } });
  const items = request.lanes[0]!.thread!.items;
  const { at, ...sent } = items.at(-1)!;
  assert.equal(typeof at, "number", "the request's conversation puts it in its place by this");
  assert.deepEqual(sent, { kind: "you", id: `${SCHEMA}:you:1`, text: "Use the new column name.", from: "coordinator" });
  assert.deepEqual(request.coordinator?.used, { lanes: 1, messages: 1 });

  request = fold(request, { kind: "sent", lane: SCHEMA, text: "Then add a test.", delivery: "queued", deliver: "Then add a test for the migration.", used: { lanes: 1, messages: 2 } });
  const queued = request.lanes[0]!.queued!;
  assert.equal(queued.items.length, 1);
  assert.deepEqual([queued.items[0]!.text, queued.items[0]!.from, queued.held], ["Then add a test for the migration.", "coordinator", null]);
  assert.equal(request.lanes[0]!.thread!.items.length, items.length, "queued words show in the queue, not yet in the conversation");

  // A full queue says so in the lane; nothing is lost silently.
  for (let n = 0; n < 4; n += 1) request = fold(request, { kind: "sent", lane: SCHEMA, text: "More", delivery: "queued", deliver: `More ${n}` }, T0 + 3000 + n);
  assert.equal(request.lanes[0]!.queued!.items.length, 5);
  request = fold(request, { kind: "sent", lane: SCHEMA, text: "Sixth", delivery: "queued", deliver: "Sixth" }, T0 + 4000);
  assert.equal(request.lanes[0]!.queued!.items.length, 5);
  assert.match((request.lanes[0]!.thread!.items.at(-1) as { text: string }).text, /couldn’t wait in this agent’s queue/);
  assert.equal(entryWords(request.coordinator!.entries.at(-1)!, request.lanes), "Messaged Schema, but the agent couldn’t keep it");
  assert.equal(entryWords(request.coordinator!.entries[1]!, request.lanes), "Messaged Schema while it worked");

  // Send all now keeps "from the coordinator" only when every message is.
  const all = sendAll(request.lanes[0]!.queued!);
  assert.equal("send" in all && all.send.from, "coordinator");
  const mixed = sendAll({ items: [...request.lanes[0]!.queued!.items, { id: "mine", text: "Mine", at: 1 }], held: null });
  assert.equal("send" in mixed && mixed.send.from, undefined);
  // A message to a lane the request doesn't have is not a row.
  const before = request.coordinator!.entries.length;
  request = fold(request, { kind: "sent", lane: API, text: "Hello", delivery: "steered" });
  assert.equal(request.coordinator!.entries.length, before);
});

test("tool rows say what it did, the budget counts used against allowed, and its end says why", () => {
  let request = fold(coordinated(), lane(SCHEMA, "Schema"));
  for (const tool of [
    { tool: "read_lane", lane: SCHEMA, ok: true },
    { tool: "wait", ok: true, seconds: 45 },
    { tool: "wait", ok: true, seconds: 150 },
    { tool: "stop_lane", lane: SCHEMA, ok: false, note: "That lane isn’t running." },
    { tool: "start_lane", ok: false, note: "It reached its limit of agents." },
  ]) request = fold(request, { kind: "tool", ...tool });
  assert.deepEqual(request.coordinator!.entries.slice(1).map((e) => entryWords(e, request.lanes)), [
    "Read Schema", "Waited 45 s for its agents", "Waited 3 min for its agents", "Couldn’t stop Schema: That lane isn’t running.",
    "Couldn’t start an agent: It reached its limit of agents.",
  ]);
  const c = request.coordinator!;
  assert.deepEqual(budget(c, c.startedAt + 12 * 60_000 + 59_000).minutes, { used: 12, allowed: 60 });
  assert.equal(budgetLine({ ...c, used: { lanes: 2, messages: 3 } }, c.startedAt + 12 * 60_000), "2 of 4 agents · 3 of 20 messages · 12 of 60 min");
  assert.equal(budget(c, c.startedAt + 999 * 60_000).minutes.used, 60, "never past what was allowed");

  request = fold(request, { kind: "limit", limit: "lanes", allowed: 4 });
  request = fold(request, { kind: "end", succeeded: false, reason: "limit", model: "claude-opus-5-5" }, T0 + 30 * 60_000);
  const ended = request.coordinator!;
  assert.equal(ended.state, "ended");
  assert.equal(ended.end?.limit, "lanes", "the limit it reached, from its limit row");
  assert.equal(endWords(ended), "It reached its limit of 4 agents and stopped. Its agents keep working.");
  assert.deepEqual(coordinatorState(ended), { word: "Reached a limit", tone: "done" });
  assert.equal(budget(ended, T0 + 999 * 60_000).minutes.used, 29, "minutes stop at its end");
  assert.equal(coordinatorActive(request), false);
  const time = { ...ended, end: { reason: "limit" as const, succeeded: false, limit: "time" as const } };
  assert.equal(endWords(time), "It reached its limit of 60 minutes and stopped. Its agents keep working.");
});

test("Stop keeps its lanes unless asked to stop them, and each end reads plainly", () => {
  const running = coordinated();
  let request: Request = { ...running, coordinator: stopping(running.coordinator!, "stop") };
  assert.deepEqual(coordinatorState(request.coordinator!), { word: "Stopping", tone: "waiting" });
  request = fold(request, { kind: "end", succeeded: false, reason: "stopped" });
  assert.equal(endWords(request.coordinator!), "Stopped by you, with its agents. Their changes are kept.");
  assert.equal(request.coordinator!.stopping, undefined);
  assert.equal(stopAnswered(request.coordinator!, "stop", T0), request.coordinator, "the end came first");

  const kept = stopAnswered(stopping(running.coordinator!, "keep"), "keep", T0 + 5);
  assert.equal(endWords(kept), "Stopped by you. Its agents keep working.");
  assert.equal(stopFailed(stopping(running.coordinator!, "keep")).stopping, undefined);

  const ends: [string, string][] = [
    ["notSignedIn", "Failed: Claude Code isn’t signed in on this computer. Check its sign-in in Settings › AI accounts, then start again."],
    ["usageLimited", "Failed: Claude Code reached its usage limit. Start again once it resets."],
    ["modelUnavailable", "Failed: its model isn’t available to your Claude Code."],
    ["guardViolation", "Failed: it tried a step its guard doesn’t allow, so it was stopped."],
    ["agentUnavailable", "Failed: Claude Code isn’t available on this computer."],
    ["timedOut", "Failed: Claude Code stopped answering in time."],
    ["failed", "Failed: Claude Code stopped with an error."],
  ];
  for (const [reason, words] of ends) {
    const ended = fold(running, { kind: "end", succeeded: false, reason }).coordinator!;
    assert.equal(endWords(ended), words, reason);
    assert.equal(coordinatorState(ended).tone, "failed", reason);
  }
  const done = fold(running, { kind: "end", succeeded: true, summary: "Both lanes are ready for review." }).coordinator!;
  assert.equal(endWords(done), "Finished. Its agents keep their work for you to review.");
  assert.equal(done.end?.summary, "Both lanes are ready for review.");
  assert.deepEqual(coordinatorState(done), { word: "Done", tone: "done" });

  const restarted = stoppedByRestart(running.coordinator!, T0 + 9);
  assert.equal(endWords(restarted), "Stopped when the engine restarted. Its agents are kept.");
  assert.equal(stoppedByRestart(restarted, T0 + 99), restarted);
});

test("the request reads as running while its coordinator runs", () => {
  let request = coordinated();
  assert.equal(summariseRequest(request).state.tone, "running");
  request = fold(request, lane(SCHEMA, "Schema"));
  request = fold(request, { kind: "laneStarted", lane: SCHEMA, copy: "/c" });
  request = { ...request, lanes: request.lanes.map((l) => ({ ...l, thread: l.thread && { ...l.thread, task: { task: "t", title: null, state: "readyForReview", status: "needsReview", attention: null, isDraft: false, failure: null, files: 2, added: 3, removed: 1, model: null, plan: null } } })) };
  assert.equal(summariseRequest(request).state.tone, "running", "its lanes wait while it may still steer them");
  const ended = fold(request, { kind: "end", succeeded: true });
  assert.equal(summariseRequest(ended).state.tone, "review");
  const failedEarly = { ...coordinated(), coordinator: coordinatorRefused(coordinated().coordinator!, { message: "No." }, T0) };
  assert.equal(summariseRequest(failedEarly).state.tone, "failed");
});

test("a saved coordinator comes back; one that ran is stopped by the restart, and its rows stay bounded", () => {
  let request = fold(coordinated(), { kind: "message", text: "The plan." });
  request = fold(request, lane(SCHEMA, "Schema"));
  for (let n = 0; n < ENTRY_LIMIT + 10; n += 1) request = fold(request, { kind: "tool", tool: "wait", ok: true, seconds: n }, T0 + 5000 + n);
  const entries = request.coordinator!.entries;
  assert.equal(entries.length, ENTRY_LIMIT);
  assert.equal(entries[0]!.kind, "message", "its plan stays");
  assert.equal(new Set(entries.map((e) => e.id)).size, ENTRY_LIMIT, "ids never repeat");

  const saved = JSON.parse(JSON.stringify(request)) as Record<string, unknown>;
  const back = parseSaved(saved, T0 + 90_000)!;
  const c = back.coordinator as Coordinator;
  assert.equal(c.state, "ended");
  assert.equal(c.end?.reason, "restarted");
  assert.equal(c.entries.length, ENTRY_LIMIT);
  assert.equal(back.lanes[0]!.thread!.items[0]!.kind === "you" && (back.lanes[0]!.thread!.items[0] as { from?: string }).from, "coordinator");

  const ended = fold(request, { kind: "end", succeeded: false, reason: "limit", limit: "messages" });
  const again = parseSaved(JSON.parse(JSON.stringify(ended)), T0)!.coordinator!;
  assert.deepEqual([again.state, again.end?.reason, again.end?.limit], ["ended", "limit", "messages"]);
  assert.equal(parseSaved({ ...saved, coordinator: { id: "x", state: "running" } }, T0)!.coordinator, undefined);
  assert.equal(parseSaved({ ...saved, coordinator: { id: C, state: "dancing" } }, T0)!.coordinator, undefined);
  // Only a coordinator's mark survives on a saved message, and only its own word.
  assert.deepEqual(savedItems([{ kind: "you", id: "a", text: "Hi", from: "someone" }, { kind: "you", id: "b", text: "Go", from: "coordinator" }]),
    [{ kind: "you", id: "a", text: "Hi" }, { kind: "you", id: "b", text: "Go", from: "coordinator" }]);
  assert.equal(said(request.lanes[0]!.thread!, "Mine", T0).items.at(-1)!.kind === "you" && "from" in said(request.lanes[0]!.thread!, "Mine", T0).items.at(-1)!, false);
});
