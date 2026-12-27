import assert from "node:assert/strict";
import { test } from "node:test";

import { generateDraft, reviewable, writers } from "../src/model/publication.ts";
import {
  canWin, checksWords, contenders, laneChecks, parseRace, pickWords, raceComparable, raceCount, raceLanes, raceLoser, raceNames, racing,
} from "../src/model/race.ts";
import { messageAll, offersMessageAll } from "../src/model/messageAll.ts";
import { parseSaved } from "../src/model/restore.ts";
import { apply, newThread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme", root: "/work/acme" };

test("a race is 2 to 4 lanes of the same words, named by their agents", () => {
  assert.equal(raceCount(1), null);
  assert.equal(raceCount(2), 2);
  assert.equal(raceCount(4), 4);
  assert.equal(raceCount(5), null);
  assert.equal(raceCount(2.5), null);
  assert.deepEqual(raceNames(["claudeCode", "codex", "claudeCode"]), ["Claude 1", "Codex", "Claude 2"]);
  let n = 0;
  const lanes = raceLanes("  Fix the header  ", [{ agent: "claudeCode", model: "claude-opus-4-1" }, { agent: "codex", model: null }], () => `T${++n}`);
  assert.deepEqual(lanes.map((lane) => [lane.id, lane.threadId, lane.name, lane.agent ?? "default", lane.model ?? null, lane.brief, lane.writes, lane.dependsOn.length]), [
    ["race-1", "t1", "Claude", "default", "claude-opus-4-1", "Fix the header", true, 0],
    ["race-2", "t2", "Codex", "codex", null, "Fix the header", true, 0],
  ]);
});

const finished = (id: string, files: number, tools: [string, boolean][] = []) => {
  let thread = apply(newThread(id, "p1", "acme", "x", 0), "thread.task", { status: "applying", state: "running" }, 1);
  tools.forEach(([summary, ok], index) => {
    thread = apply(thread, "thread.activity", { kind: "tool", id: `${id}-${index}`, text: summary }, 2);
    thread = apply(thread, "thread.activity", { kind: "toolDecided", id: `${id}-${index}`, allowed: true }, 2);
    thread = apply(thread, "thread.activity", { kind: "toolFinished", id: `${id}-${index}`, succeeded: ok }, 2);
  });
  return apply(thread, "thread.task", { status: "needsReview", state: "readyForReview", files, added: files * 3, removed: 1 }, 3);
};

function raced() {
  let n = 0;
  const lanes = raceLanes("Fix the header", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }, { agent: "gemini", model: null }], () => `0000000${++n}-aaaa-4bbb-8ccc-0123456789ab`)
    .map((lane, index) => ({ ...lane, started: true, thread: finished(lane.threadId, [2, 1, 0][index]!, index === 0 ? [["Run `npm test`", true], ["Run `npm run lint`", false], ["Read src/a.ts", true]] : []) }));
  return {
    id: "r1", projectId: "p1", projectName: "acme", instruction: "Fix the header", title: "Fix the header", createdAt: 0, updatedAt: 0,
    phase: "active" as const, mode: "auto" as const, followed: null, handoffs: [], interactionId: null, proposal: null, planError: null, lanes,
    race: { lanes: 3 },
  };
}

test("an undecided race is compared, not reviewed; a decided one reviews and publishes its winner alone", () => {
  const request = raced();
  assert.equal(racing(request), true);
  assert.equal(raceComparable(request), true);
  assert.deepEqual(writers(request), []);
  assert.equal(reviewable(request), false);
  assert.equal(canWin(request.lanes[0]!), true);
  assert.equal(canWin(request.lanes[2]!), false, "no changes");
  // Still working: nothing to compare yet.
  const working = { ...request, lanes: request.lanes.map((lane, i) => i === 1 ? { ...lane, thread: apply(lane.thread!, "thread.task", { status: "applying", state: "running" }, 4) } : lane) };
  assert.equal(raceComparable(working), false);
  const decided = { ...request, race: { lanes: 3, winner: "race-2" }, lanes: request.lanes.map((lane) => lane.id === "race-2" ? lane : { ...lane, gone: "copy" as const }) };
  assert.equal(racing(decided), false);
  assert.deepEqual(contenders(decided).map((lane) => lane.id), ["race-2"]);
  assert.deepEqual(writers(decided).map((lane) => lane.id), ["race-2"]);
  assert.equal(reviewable(decided), true, "the losers' freed copies don't block Review");
  assert.equal(raceLoser(decided, { id: "race-1" }), true);
  assert.equal(raceLoser(decided, { id: "race-2" }), false);
  assert.ok(!generateDraft(decided).body.includes("Claude"));
});

test("checks are the test, lint and build commands each agent ran, as its own rows say", () => {
  const request = raced();
  const checks = laneChecks(request.lanes[0]!.thread);
  assert.deepEqual([checks.passed, checks.failed], [1, 1]);
  assert.equal(checksWords(checks), "1 passed · 1 failed");
  assert.equal(checksWords(laneChecks(request.lanes[1]!.thread)), "No checks run");
  assert.equal(checksWords(laneChecks(null)), "No checks run");
  assert.equal(pickWords(request, request.lanes[1]!),
    "Keep Codex’s changes. Claude and Gemini are archived: their copies are removed and their changes saved as a patch.");
});

test("a saved race comes back only as one", () => {
  assert.deepEqual(parseRace({ lanes: 3, winner: "race-2", decidedAt: 5, archived: { t1: "patch", t2: "odd" } }, ["race-1", "race-2"]),
    { lanes: 3, winner: "race-2", decidedAt: 5, archived: { t1: "patch" } });
  assert.deepEqual(parseRace({ lanes: 2, winner: "race-9" }, ["race-1"]), { lanes: 2 });
  assert.equal(parseRace({ lanes: 7 }, []), undefined);
  const saved = parseSaved({ ...raced(), id: "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f" }, 9);
  assert.deepEqual(saved?.race, { lanes: 3 });
});

function ports(calls: unknown[][], free: (thread: string) => Promise<{ patch: boolean; bytes: number }>): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { calls.push(["planner"]); throw new Error("no planner"); },
    start: async (...args) => { calls.push(["start", args[0], args[2], args[8]?.agent]); return {}; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    workspaces: { free: async (thread: string) => { calls.push(["free", thread]); return free(thread); } } as unknown as Ports["workspaces"],
    newID: () => `0000000${++id}-aaaa-4bbb-8ccc-0123456789ab`,
    now: () => 1000,
  };
}

test("the tabs of the others' own apps go with them; the winner's stays", async () => {
  const page = (thread: string, url: string) => ({ thread, keep: false, stopped: false, active: 1, agent: { using: false, action: null, at: null },
    tabs: [{ id: 1, url, title: "", loading: false, canBack: false, canForward: false, width: null, started: false, failed: false, window: false }] });
  const store = createStore({ ...ports([], async () => ({ patch: true, bytes: 10 })), browser: {
    support: async () => ({ available: true, pick: true, profiles: true }), state: async (thread: string) => ({ ...page(thread, ""), tabs: [] }),
    pageOpen: async (thread: string, url: string) => page(thread, url), pageClose: async () => undefined,
  } as unknown as Ports["browser"] });
  const id = (await store.startRace(project, "Fix the header", "auto", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }]))!;
  const { lanes } = store.get().requests[id]!;
  for (const [at, { threadId }] of lanes.entries()) {
    store.notification("thread.task", { thread: threadId, status: "needsReview", state: "readyForReview", files: 1 });
    await store.browser.openAgentApp(threadId, 41_000 + at * 10);
  }
  const [first] = store.get().browser.pages;
  await store.pickRaceWinner(id, "race-1");
  assert.deepEqual(store.get().browser.pages, [first]);
});

test("the store starts every lane of a race with the same words, then keeps the winner and frees the others", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls, async (thread) => ({ patch: !thread.startsWith("00000004"), bytes: 10 })));
  const id = await store.startRace(project, "Fix the header", "auto", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }, { agent: "claudeCode", model: null }]);
  assert.ok(id);
  const request = store.get().requests[id!]!;
  assert.deepEqual(request.race, { lanes: 3 });
  const starts = calls.filter((call) => call[0] === "start");
  assert.equal(starts.length, 3);
  assert.ok(starts.every((call) => call[2] === "Fix the header"));
  assert.deepEqual(starts.map((call) => call[3]), ["claudeCode", "codex", "claudeCode"]);
  assert.ok(!calls.some((call) => call[0] === "planner"));
  // Nothing to pick while they work.
  assert.equal(await store.pickRaceWinner(id!, "race-2"), "Choose an agent that finished with changes.");
  for (const [index, lane] of request.lanes.entries()) store.notification("thread.task", { thread: lane.threadId, status: "needsReview", state: "readyForReview", files: index + 1 });
  assert.equal(raceComparable(store.get().requests[id!]!), true);
  assert.equal(await store.pickRaceWinner(id!, "race-2"), null);
  const after = store.get().requests[id!]!;
  assert.equal(after.race?.winner, "race-2");
  assert.deepEqual(calls.filter((call) => call[0] === "free").map((call) => call[1]), [request.lanes[0]!.threadId, request.lanes[2]!.threadId]);
  assert.deepEqual(after.race?.archived, { [request.lanes[0]!.threadId]: "patch", [request.lanes[2]!.threadId]: "clean" });
  assert.deepEqual(after.lanes.map((lane) => lane.gone ?? null), ["copy", null, "copy"]);
  assert.equal(after.followed, request.lanes[1]!.threadId);
  assert.deepEqual(writers(after).map((lane) => lane.id), ["race-2"]);
  // Too few, or no words: no race.
  assert.equal(await store.startRace(project, "x", "auto", [{ agent: "claudeCode", model: null }]), null);
});

test("the freed lanes keep the cost they reported, so Usage still counts every agent", async () => {
  const calls: unknown[][] = [];
  const base = ports(calls, async () => ({ patch: true, bytes: 10 }));
  base.lanes = { usage: async (thread: string) => {
    calls.push(["usage", thread]);
    if (thread.startsWith("00000004")) throw { reason: "threadNotFound", message: "Gone." };
    return { activeMs: 1000, costUSD: 0.25, turns: 2, invocations: [{ model: "m", startedAt: 1, durationMs: 1000, costUSD: 0.25 }] };
  } } as unknown as Ports["lanes"];
  const store = createStore(base);
  store.engineStatus({ state: "ready", message: null, features: { usage: "available" } });
  const id = (await store.startRace(project, "Fix it", "auto", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }, { agent: "gemini", model: null }]))!;
  for (const lane of store.get().requests[id]!.lanes) store.notification("thread.task", { thread: lane.threadId, status: "needsReview", files: 1 });
  assert.equal(await store.pickRaceWinner(id, "race-1"), null);
  const lanes = store.get().requests[id]!.lanes;
  // Read before the lanes were freed (afterwards the engine lists them no longer).
  assert.ok(calls.findIndex((call) => call[0] === "usage") < calls.findIndex((call) => call[0] === "free"));
  assert.equal(lanes[0]!.usage, undefined, "the winner is still the engine's");
  assert.deepEqual(lanes[1]!.usage, { activeMs: 1000, costUSD: 0.25, turns: 2 });
  assert.equal(lanes[2]!.usage, undefined, "nothing read, nothing kept, never a guess");
  // Saved and read back with the request.
  assert.deepEqual(parseSaved({ ...store.get().requests[id]!, lanes }, 9)?.lanes[1]?.usage, { activeMs: 1000, costUSD: 0.25, turns: 2 });
});

test("a lane that can't be freed keeps its copy and is still left out", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls, async () => { throw { reason: "engineError", message: "The engine couldn't save the changes." }; }));
  const id = (await store.startRace(project, "Fix it", "auto", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }]))!;
  for (const lane of store.get().requests[id]!.lanes) store.notification("thread.task", { thread: lane.threadId, status: "needsReview", files: 1 });
  const problem = await store.pickRaceWinner(id, "race-1");
  assert.match(problem ?? "", /couldn't save the changes\. Its copy is kept/);
  const after = store.get().requests[id]!;
  assert.equal(after.race?.winner, "race-1");
  assert.deepEqual(after.lanes.map((lane) => lane.gone ?? null), [null, null]);
  assert.deepEqual(writers(after).map((lane) => lane.id), ["race-1"]);
});

test("one message goes to every agent that takes it, and the ones it missed are named", async () => {
  const request = raced();
  const names = (r: Parameters<typeof messageAll>[0]) => { const { gets, not } = messageAll(r, false); return [gets.map((l) => l.name), not.map((l) => l.why)]; };
  assert.deepEqual(names(request), [["Claude", "Codex", "Gemini"], []]);
  const decided = { ...request, race: { lanes: 3, winner: "race-2" } };
  assert.deepEqual(names(decided), [["Codex"], []]);
  assert.equal(offersMessageAll(request), true);
  assert.equal(offersMessageAll(decided), false);
  const waiting = { ...request, lanes: request.lanes.map((lane, i) => i === 0 ? { ...lane, started: false, thread: null } : i === 1 ? { ...lane, cancelled: true } : lane) };
  assert.deepEqual(names(waiting), [["Gemini"], ["Claude gets it when it starts."]]);

  const sent: string[] = [];
  const base = ports([], async () => ({ patch: false, bytes: 0 }));
  base.steer = async (thread: string, text: string) => {
    if (thread === threads()[1] && sent.length < 2) { sent.push("refused"); throw { message: "It can't take that now." }; }
    sent.push(`${thread}:${text}`);
    return {};
  };
  const store = createStore(base);
  const id = (await store.startRace(project, "Fix the header", "auto", [{ agent: "claudeCode", model: null }, { agent: "codex", model: null }]))!;
  const threads = () => store.get().requests[id]!.lanes.map((lane) => lane.threadId);
  for (const thread of threads()) store.notification("thread.task", { thread, status: "needsReview", state: "readyForReview", files: 1 });
  store.askMessageAll(id);
  await store.messageAll(id, "  Use tabs ", threads());
  assert.deepEqual(store.get().messaging, { id, busy: false, failed: [threads()[1]] });
  await store.messageAll(id, "Use tabs", [threads()[1]!]);
  assert.equal(store.get().messaging, null);
  assert.deepEqual(sent, [`${threads()[0]}:Use tabs`, "refused", `${threads()[1]}:Use tabs`]);
  assert.equal(threads().length, 2);
});
