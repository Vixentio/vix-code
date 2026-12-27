import assert from "node:assert/strict";
import { test } from "node:test";

import { apply, newThread } from "../src/model/thread.ts";
import {
  keptUntil, parseRewind, parseTurns, previousCheckpoint, rewindBlocker, rewindLine, shownTurn, turnLine, turnTag, undoDestination, type LaneTurns,
} from "../src/model/turns.ts";
import { defaultRewindColumn, pendingRevert, rewindSpot } from "../src/checkpointStore.ts";
import { createStore, type Ports } from "../src/store.ts";
import { commandSpecs, paletteItems } from "../src/ui/palette/items.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 18, 14, minutes)).toISOString();
const file = (path: string, change = "modified", added = 1, removed = 0) => ({ path, change, added, removed });

/** The engine's list after three turns, as `thread.turns` answers it. */
const listed = (current = 3, states: string[] = ["current", "current", "current"]) => ({
  thread: "t1", current,
  turns: [
    { number: 1, base: 0, at: at(10), state: states[0], files: [file("a.ts", "modified", 3, 1)], filesChanged: 1, added: 3, removed: 1, truncated: false },
    { number: 2, base: 1, at: at(18), state: states[1], files: [file("a.ts"), file("b.ts", "created", 18)], filesChanged: 2, added: 19, removed: 0, truncated: false },
    { number: 3, base: 2, at: at(29), state: states[2], expires: states[2] === "abandoned" ? at(40) : undefined, files: [file("c.test.ts", "created", 31)],
      filesChanged: 1, added: 31, removed: 0, truncated: false },
  ],
});

test("the engine's turns are checked and anything malformed is dropped", () => {
  const sample = listed().turns[0]!;
  const precise = Date.parse(sample.at) + 123;
  assert.equal(parseTurns({ turns: [{ ...sample, atMs: precise }] })?.turns[0]?.at, precise);
  assert.equal(parseTurns({ turns: [{ ...sample, atMs: 9e15 }] })?.turns[0]?.at, Date.parse(sample.at));
  const lane = parseTurns(listed())!;
  assert.deepEqual(lane.turns.map((turn) => turn.number), [1, 2, 3]);
  assert.equal(lane.current, 3);
  assert.equal(lane.reason, null);
  assert.deepEqual(lane.turns[1]!.files.map((f) => f.change), ["modified", "created"]);
  const messy = parseTurns({
    current: -1, reason: "elsewhere",
    turns: [
      { number: 2, base: 1, at: at(1), files: [{ path: "x", change: "renamed" }, { path: 3 }, file("ok.ts")], filesChanged: 0 },
      { number: 2, base: 1, at: at(2) },
      { number: 1, base: 1, at: at(3) },
      { number: 0, base: 0, at: at(4) },
      { number: 4, base: 0, at: "yesterday" },
      "nonsense",
    ],
  })!;
  assert.deepEqual(messy.turns.map((turn) => [turn.number, turn.files.map((f) => f.path), turn.filesChanged]), [[2, ["ok.ts"], 1]]);
  assert.equal(messy.current, 0);
  assert.equal(messy.reason, null);
  assert.equal(parseTurns({ reason: "turnLimit", turns: [] })?.reason, "turnLimit");
  assert.equal(parseTurns({}), null);
});

test("a turn reads as its divider says it", () => {
  const [first, second] = parseTurns(listed())!.turns;
  assert.equal(turnLine(second!, () => "14:18"), "Turn 2 · 14:18 · 2 files");
  assert.equal(turnLine(first!, () => "14:10"), "Turn 1 · 14:10 · 1 file");
  // The work line's tag leaves the time to its title.
  assert.equal(turnTag(second!), "Turn 2 · 2 files");
  assert.equal(turnTag({ ...first!, filesChanged: 0 }), "Turn 1 · no file changes");
  // In a conversation with Vix Code an agent's turn numbers aren't the person's messages.
  assert.equal(turnTag({ ...first!, filesChanged: 0 }, { files: true, number: false }), "No file changes");
  assert.equal(turnTag(second!, { files: false, number: false }), "");
  assert.equal(turnLine({ ...first!, filesChanged: 0, files: [] }, () => "14:10"), "Turn 1 · 14:10 · no file changes");
  assert.match(turnLine(first!), /^Turn 1 · \d\d:\d\d( [AP]M)? · 1 file$/);
  assert.equal(keptUntil(null), null);
  assert.match(keptUntil(Date.UTC(2027, 0, 17, 12)) ?? "", /^Kept until Jan 1[67]$/);
});

test("rewind says plainly why it can't run", () => {
  const lane = parseTurns(listed())!;
  const context = { lane, unsupported: false, taskState: "readyForReview", busy: false };
  assert.equal(rewindBlocker(context, 1), null);
  assert.equal(rewindBlocker(context, 0), null);
  assert.equal(rewindBlocker(context, 3), "It’s already here");
  assert.equal(rewindBlocker(context, 7), "That checkpoint is gone");
  assert.equal(rewindBlocker({ ...context, taskState: "executing" }, 1), "Wait for the turn to end, or stop the agent");
  assert.equal(rewindBlocker({ ...context, taskState: null }, 1), "Wait for the turn to end, or stop the agent");
  assert.equal(rewindBlocker({ ...context, taskState: "accepted" }, 1), "Accepted for publishing");
  assert.equal(rewindBlocker({ ...context, taskState: "awaitingPlanApproval" }, 1), "Approve or change the plan first");
  assert.equal(rewindBlocker({ ...context, busy: true }, 1), "Rewinding");
  assert.equal(rewindBlocker({ ...context, lane: undefined }, 1), "No checkpoint yet");
  assert.equal(rewindBlocker({ ...context, unsupported: true }, 1), "Update Vix Code's engine to rewind");
  assert.equal(rewindBlocker({ ...context, lane: { ...lane, reason: "checkpointsUnavailable" } }, 1), "Checkpoints aren't available for this agent");
});

test("the last turn rewinds to where it began, and the Diff tab's turn follows the lane", () => {
  const lane = parseTurns(listed())!;
  assert.equal(previousCheckpoint(lane), 2);
  const rewound: LaneTurns = parseTurns(listed(1, ["current", "abandoned", "abandoned"]))!;
  assert.equal(previousCheckpoint(rewound), 0);
  assert.equal(previousCheckpoint({ ...lane, current: 0 }), null);
  assert.equal(previousCheckpoint(undefined), null);
  assert.equal(shownTurn(lane)?.number, 3);
  assert.equal(shownTurn(rewound)?.number, 1);
  assert.equal(shownTurn(lane, 2)?.number, 2);
  assert.equal(shownTurn(lane, 9)?.number, 3);
  assert.equal(shownTurn(undefined), undefined);
  assert.equal(rewound.turns[2]!.state, "abandoned");
  assert.equal(rewound.turns[2]!.expires, Date.parse(at(40)));
});

test("a rewind's answer is checked and read back in words", () => {
  const outcome = parseRewind({ turn: 1, preview: false, restored: ["a.ts", "b.ts", 4], kept: ["notes.md"], restoredCount: 2, keptCount: 1 })!;
  assert.deepEqual(outcome, { turn: 1, preview: false, restored: ["a.ts", "b.ts"], kept: ["notes.md"], restoredCount: 2, keptCount: 1 });
  assert.equal(rewindLine(outcome), "Rewound to turn 1 · 2 files put back · 1 kept");
  assert.equal(rewindLine({ ...outcome, turn: 0, restoredCount: 1, keptCount: 0 }), "Rewound to the start · 1 file put back");
  assert.equal(rewindLine({ ...outcome, restoredCount: 0, keptCount: 0 }), "Rewound to turn 1 · no files needed to change");
  // Counts never read lower than the paths listed.
  assert.equal(parseRewind({ turn: 2, restored: ["x"], restoredCount: 0 })?.restoredCount, 1);
  assert.equal(parseRewind({ restored: [] }), null);
});

test("each recorded turn adds one divider where it ended, and rewinds never move them", () => {
  let thread = newThread("t1", "p1", "acme", "Do it", 0);
  thread = apply(thread, "thread.activity", { kind: "narration", text: "First." }, 1);
  thread = apply(thread, "thread.checkpoints", { turns: [{ number: 1 }] }, 2);
  thread = apply(thread, "thread.activity", { kind: "narration", text: "Second." }, 3);
  thread = apply(thread, "thread.checkpoints", { turns: [{ number: 1 }, { number: 2 }, { number: 2 }] }, 4);
  const again = apply(thread, "thread.checkpoints", { turns: [{ number: 2 }, { number: 1 }], current: 1 }, 5);
  assert.equal(again, thread);
  assert.deepEqual(thread.items.map((item) => item.kind === "turn" ? `turn ${item.number}` : item.kind),
    ["you", "agent", "turn 1", "agent", "turn 2"]);
  assert.deepEqual(thread.items[2], { kind: "turn", id: "t1:turn:1", thread: "t1", number: 1 });
  assert.equal(apply(thread, "thread.checkpoints", { turns: "no" }, 6), thread);
});

const project = { id: "p1", name: "acme", root: "/work/acme" };

function ports(calls: string[], rewind: (turn: number, preview: boolean) => unknown = (turn, preview) => ({
  thread: "t1", turn, preview, restored: ["b.ts", "c.test.ts"], kept: ["notes.md"], restoredCount: 2, keptCount: 1,
})): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("not used"); },
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
    checkpoints: {
      turns: async (thread) => { calls.push(`turns ${thread}`); return listed(); },
      turnDiff: async () => ({}),
      turnFileDiff: async () => ({ path: "a.ts", added: 0, removed: 0 }),
      rewind: async (thread, turn, preview) => { calls.push(`rewind ${thread} ${turn} ${preview}`); return rewind(turn, preview); },
      undoRevert: async () => null,
      carryRevert: async () => null,
    },
  };
}

test("only an unambiguous, unexpired continuation can restore Undo rewind", () => {
  const after = parseTurns(listed(2, ["current", "current", "abandoned"]))!;
  const now = Date.parse(at(35));
  assert.equal(undoDestination(after, now), 3);
  assert.equal(undoDestination(after, Date.parse(at(40))), null);
  assert.equal(undoDestination(parseTurns(listed())!, now), null);
  assert.equal(undoDestination({ ...after, current: 1 }, now), null);
  const start = parseTurns(listed(0, ["abandoned", "abandoned", "abandoned"]))!;
  for (const turn of start.turns) turn.expires = Date.parse(at(40));
  assert.equal(undoDestination(start, now), 3);
  assert.equal(rewindLine({ turn: 0 }), "Rewound to the start");
  start.turns[2]!.expires = Date.parse(at(42));
  assert.equal(undoDestination(start, now), null);
  start.turns[2]!.expires = Date.parse(at(40));
  start.turns[2]!.base = 1;
  assert.equal(undoDestination(start, now), null, "two branches");
  start.turns[2]!.state = "current";
  assert.equal(undoDestination({ ...start, current: 3 }, now), null, "new turn after a rewind");
});

test("a restored list offers one Undo rewind without inventing file counts", async () => {
  const calls: string[] = [];
  const fake = ports(calls);
  fake.checkpoints!.turns = async () => listed(2, ["current", "current", "abandoned"]);
  const store = createStore(fake);
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  await store.checkpoints.load(id);
  const lane = store.get().checkpoints[id]!;
  assert.equal(rewindLine(lane.last!.outcome), "Rewound to turn 2");
  assert.equal(rewindSpot(lane, "thread", [1, 2, 3]), 2);
  assert.equal(rewindSpot(lane, "lane", [1, 2, 3]), null);
  await store.checkpoints.undo(id);
  await store.checkpoints.undo(id);
  assert.deepEqual(calls, [`rewind ${id} 3 false`]);
});

test("a delayed checkpoint read cannot bring back an undo after a newer notification", async () => {
  const fake = ports([]);
  fake.checkpoints!.turns = async () => listed(2, ["current", "current", "abandoned"]);
  const store = createStore(fake);
  const id = await store.startThread(project, "Do it", "auto");
  const loading = store.checkpoints.load(id);
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  await loading;
  assert.equal(store.get().checkpoints[id]?.turns?.current, 3);
  assert.equal(store.get().checkpoints[id]?.last, undefined);
});

test("Rewind to here previews, confirms, rewinds and can be undone", async () => {
  const calls: string[] = [];
  const store = createStore(ports(calls));
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "executing", status: "applying" });
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  assert.equal(store.get().checkpoints[id]?.turns?.current, 3);
  assert.equal(store.get().threads[id]?.items.filter((item) => item.kind === "turn").length, 3);

  // While the agent works, nothing is even asked of the engine.
  await store.checkpoints.ask(id, 1);
  assert.deepEqual(calls, []);
  assert.equal(store.checkpoints.blocker(id, 1), "Wait for the turn to end, or stop the agent");

  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  await store.checkpoints.ask(id, 1);
  assert.deepEqual(store.get().checkpoints[id]?.confirm?.preview?.kept, ["notes.md"]);
  store.checkpoints.cancel(id);
  assert.equal(store.get().checkpoints[id]?.confirm, undefined);

  await store.checkpoints.ask(id, 1);
  await store.checkpoints.confirm(id);
  assert.deepEqual(calls, [`rewind ${id} 1 true`, `rewind ${id} 1 true`, `rewind ${id} 1 false`]);
  const last = store.get().checkpoints[id]?.last;
  assert.equal(last?.from, 3);
  assert.ok(last && "restoredCount" in last.outcome);
  assert.equal(last.outcome.restoredCount, 2);
  assert.equal(store.get().checkpoints[id]?.confirm, undefined);

  // The engine's list follows the rewind; Undo rewind goes back to where the lane was.
  store.notification("thread.checkpoints", { ...listed(1, ["current", "abandoned", "abandoned"]), thread: id });
  await store.checkpoints.undo(id);
  assert.equal(calls.at(-1), `rewind ${id} 3 false`);
  assert.equal(store.get().checkpoints[id]?.last?.undone, true);
  await store.checkpoints.undo(id);
  assert.equal(calls.length, 4, "an undone rewind isn't undone twice");
});

test("the Rewind confirmation and its result are drawn once, in the column asked from, under the chosen turn", async () => {
  const calls: string[] = [];
  const store = createStore(ports(calls));
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  const dividers = [1, 2, 3];
  const spots = () => [rewindSpot(store.get().checkpoints[id], "thread", dividers), rewindSpot(store.get().checkpoints[id], "lane", dividers)];
  assert.deepEqual(spots(), [null, null], "nothing to show before anyone asks");

  // From a turn's divider in the agent pane: only there, under that turn.
  await store.checkpoints.ask(id, 2, "lane");
  assert.deepEqual(spots(), [null, 2]);
  await store.checkpoints.confirm(id);
  assert.ok(store.get().checkpoints[id]?.last);
  assert.deepEqual(spots(), [null, 2], "the result line stays where the confirmation was");

  // From the palette or the menu bar (no column named): the thread column, which shows a one-lane request's lane.
  await store.checkpoints.ask(id, 1);
  assert.deepEqual(spots(), [1, null]);
  // A plan's lane, which the thread column doesn't show: its agent pane.
  const plan = { r: { lanes: [{ threadId: "x" }, { threadId: "y" }] } } as unknown as Parameters<typeof defaultRewindColumn>[0];
  assert.equal(defaultRewindColumn(plan, "y"), "lane");
  assert.equal(defaultRewindColumn(store.get().requests, id), "thread");
  // The start has no divider of its own: the end of the column.
  assert.equal(rewindSpot({ confirm: { turn: 0 }, at: { column: "thread", turn: 0 } }, "thread", dividers), "end");
});

test("an engine without checkpoints and a failed rewind say so", async () => {
  const calls: string[] = [];
  const store = createStore(ports(calls, () => { throw { reason: "laneRunning", message: "Stop the agent or wait for its turn to end, then rewind." }; }));
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  await store.checkpoints.ask(id, 2);
  assert.equal(store.get().checkpoints[id]?.confirm?.error, "Stop the agent or wait for its turn to end, then rewind.");

  const old = createStore({
    ...ports(calls),
    checkpoints: { ...ports(calls).checkpoints!, turns: async () => { throw { reason: "protocolMismatch", message: "Update." }; } },
  });
  const other = await old.startThread(project, "Do it", "auto");
  await old.checkpoints.load(other);
  assert.equal(old.get().checkpoints[other]?.unsupported, true);
  assert.equal(old.checkpoints.blocker(other, 1), "Update Vix Code's engine to rewind");
});

test("the palette's rewind commands follow the lane on screen", async () => {
  const store = createStore(ports([]));
  await store.load();
  const id = await store.startThread(project, "Do it", "auto");
  const env = () => ({ state: store.get(), sidebarHidden: false });
  store.notification("thread.task", { thread: id, task: "k", state: "executing", status: "applying" });
  assert.equal(commandSpecs(env())["rewind-last-turn"].disabled, "No checkpoint yet");
  assert.equal(commandSpecs(env())["turn-diff"].disabled, "No checkpoint yet");
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  assert.equal(commandSpecs(env())["rewind-last-turn"].disabled, "Wait for the turn to end, or stop the agent");
  assert.equal(commandSpecs(env())["turn-diff"].disabled, undefined);
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  const specs = commandSpecs(env());
  assert.equal(specs["rewind-last-turn"].label, "Rewind to turn 2");
  assert.equal(specs["rewind-last-turn"].disabled, undefined);
  assert.equal(specs["undo-rewind"].disabled, "No rewind to undo");
  const labels = paletteItems(env()).filter((item) => item.group === "lane").map((item) => item.label);
  assert.ok(labels.includes("Rewind to turn 2") && labels.includes("Undo rewind") && labels.includes("Show this turn's changes"));
});

test("Against main belongs to its lane and preserves the chosen turn", () => {
  const store = createStore(ports([]));
  store.checkpoints.setScope("a", "turn", 2);
  store.checkpoints.setScope("b", "agent");
  store.checkpoints.setScope("a", "base");
  assert.deepEqual(store.get().checkpoints.a, { scope: "base", chosen: 2 });
  assert.equal(store.get().checkpoints.b?.scope, "agent");
});

test("a partial revert belongs to its checkpoint and invalidates an open rewind preview", async () => {
  const store = createStore(ports([]));
  const id = await store.startThread(project, "Do it", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "readyForReview", status: "needsReview" });
  store.notification("thread.checkpoints", { ...listed(), thread: id });
  await store.checkpoints.ask(id, 1);
  const edit = { path: "a.ts", turn: 3, scope: "agent", hunk: 1, diff: "sample" };
  store.checkpoints.reverted(id, edit);
  assert.deepEqual(store.get().checkpoints[id]?.reverts, [edit]);
  assert.equal(store.get().checkpoints[id]?.confirm, undefined);
  assert.equal(store.get().checkpoints[id]?.turns?.current, 3);
});

test("review notes survive a restart without saving source and wait for the affected file", async () => {
  const values = new Map<string, string>();
  const make = () => createStore({ ...ports([]), preferences: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  } });
  const store = make();
  const id = await store.startThread(project, "Review", "auto");
  store.checkpoints.reverting(id, true);
  assert.equal(pendingRevert(store.get().checkpoints[id]), true);
  store.checkpoints.reverting(id, false);
  assert.equal(pendingRevert(store.get().checkpoints[id]), false);
  store.checkpoints.reverted(id, { path: "a.ts", turn: 2, scope: "agent", hunk: 0, diff: "private source" });
  assert.ok(![...values.values()].join("").includes("private source"));
  const restored = make();
  await restored.startThread(project, "Review", "auto");
  await restored.checkpoints.load(id);
  assert.equal(pendingRevert(restored.get().checkpoints[id]), true);
  const answer = listed();
  answer.turns[2]!.files.push(file("a.ts"));
  restored.notification("thread.checkpoints", { ...answer, thread: id });
  assert.equal(pendingRevert(restored.get().checkpoints[id]), false);
});
