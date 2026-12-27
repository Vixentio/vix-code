import assert from "node:assert/strict";
import { test } from "node:test";

import { roundsOf } from "../src/model/attribution.ts";
import type { Request } from "../src/model/request.ts";
import type { LaneTurns, Turn } from "../src/model/turns.ts";

const turn = (number: number, at: number, paths: string[], state: Turn["state"] = "current"): Turn => ({
  number, base: number - 1, at, state, expires: null, files: paths.map((path) => ({ path, change: "modified", added: 1, removed: 0 })), filesChanged: paths.length, added: paths.length, removed: 0, truncated: false,
});
const turns = (...list: Turn[]): LaneTurns => ({ turns: list, current: list.length, reason: null });
const lane = (id: string, exchange?: number, more = {}) => ({ id, threadId: id, name: id, role: "", instruction: "", writes: true, dependsOnLaneIds: [], started: true, thread: null, ...(exchange === undefined ? {} : { exchange }), ...more });
/** Three messages: the app at 100, a drawer at 200 that A goes on for, and a question at 300 that changes nothing. */
const request = (over: Partial<Request> = {}) => ({
  id: "r", projectId: "p", title: "", instruction: "How is stock kept?", phase: "active", createdAt: 100, askedAt: 300, updatedAt: 300, followed: null, handoffs: [],
  exchanges: [{ at: 100, endedAt: 190, instruction: "Build the shop. It sells tea.", changed: true, lanes: [] }, { at: 200, endedAt: 290, instruction: "Add a drawer", changed: true, lanes: [], goesOn: [{ thread: "A", files: 1, added: 1, removed: 0 }] }],
  lanes: [lane("A"), lane("B"), lane("C", 1), lane("Reviewer", 0, { writes: false })], ...over,
}) as unknown as Request;

test("each message stands with the files its agents changed, also one an earlier agent went on for", () => {
  const kept = { A: turns(turn(1, 150, ["shop.ts"]), turn(2, 250, ["drawer.ts", "shop.ts"])), B: turns(turn(1, 160, ["stock.ts"])), C: turns(turn(1, 260, ["drawer.css"])) };
  assert.deepEqual(roundsOf(request(), kept).map(({ index, title, files }) => [index, title, files.map(({ path, thread }) => `${path} ${thread}`)]), [
    [0, "Build the shop", ["shop.ts A", "stock.ts B"]],
    [1, "Add a drawer", ["drawer.css C", "drawer.ts A", "shop.ts A"]],
  ]);
});

test("an agent stopped by the next message finished what the one before asked", () => {
  assert.deepEqual(roundsOf(request(), { B: turns(turn(1, 201, ["stock.ts"])) }).map(({ index }) => index), [0]);
});

test("what was taken back, rewound, left out or isn't in the pull request belongs to no message", () => {
  const kept = { A: { ...turns(turn(1, 150, ["shop.ts", "old.ts"]), turn(2, 160, ["gone.ts"], "abandoned")), reverted: ["old.ts"] }, B: turns(turn(1, 160, ["stock.ts"])), C: turns(turn(1, 260, ["secret.ts"])) };
  const left = request({ lanes: [lane("A"), lane("B", undefined, { leftOut: "failed" }), lane("C", 1)] as never });
  assert.deepEqual(roundsOf(left, kept, ["shop.ts", "old.ts", "gone.ts"]).map(({ index, files }) => [index, files.map(({ path }) => path)]), [[0, ["shop.ts"]]]);
});

test("a file two agents changed for the same message is with the one that changed it last, and nobody who doesn't count has any", () => {
  const kept = { A: turns(turn(1, 170, ["shop.ts"])), B: turns(turn(1, 160, ["shop.ts"])), C: turns(turn(1, 260, ["drawer.css"])) };
  assert.deepEqual(roundsOf(request(), kept)[0]!.files, [{ path: "shop.ts", thread: "A" }]);
  const race = { lanes: 2, winner: "B", decidedAt: 180, archived: [] };
  assert.deepEqual(roundsOf(request({ race } as never), kept).map(({ index, files }) => [index, files]), [[0, [{ path: "shop.ts", thread: "B" }]], [1, [{ path: "drawer.css", thread: "C" }]]], "of a race the winner, and whoever came later");
});
