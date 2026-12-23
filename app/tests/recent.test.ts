import assert from "node:assert/strict";
import { test } from "node:test";

import { noteRecent, RECENT_LIMIT, recentAfter, recentKey } from "../src/model/recent.ts";

test("what was opened goes first, once, and the list stays bounded", () => {
  let list = noteRecent([], { request: "r1", thread: null });
  list = noteRecent(list, { request: "r2", thread: "t2" });
  list = noteRecent(list, { request: "r1", thread: null });
  assert.deepEqual(list, [{ request: "r1", thread: null }, { request: "r2", thread: "t2" }]);
  // A lane of a request is its own entry: the request and each lane it followed.
  list = noteRecent(list, { request: "r2", thread: "t3" });
  assert.deepEqual(list.map(recentKey), ["r2:t3", "r1", "r2:t2"]);
  // Opening the first again changes nothing (the same array, so the store needn't publish).
  assert.equal(noteRecent(list, { request: "r2", thread: "t3" }), list);
  for (let i = 0; i < RECENT_LIMIT + 5; i += 1) list = noteRecent(list, { request: `x${i}`, thread: null });
  assert.equal(list.length, RECENT_LIMIT);
  assert.equal(list[0]!.request, `x${RECENT_LIMIT + 4}`);
});

test("the request on screen is noted, by its followed lane when it has several", () => {
  const one = { lanes: [{}], followed: "t1" };
  const several = { lanes: [{}, {}], followed: "t3" };
  const requests = { r1: one, r2: several };
  assert.deepEqual(recentAfter({ view: { kind: "thread", id: "r1" }, requests, recent: [] }), [{ request: "r1", thread: null }]);
  assert.deepEqual(recentAfter({ view: { kind: "thread", id: "r2" }, requests, recent: [] }), [{ request: "r2", thread: "t3" }]);
  // Another page, or a request that's gone: the list as it was.
  const recent = [{ request: "r1", thread: null }];
  assert.equal(recentAfter({ view: { kind: "usage" }, requests, recent }), recent);
  assert.equal(recentAfter({ view: { kind: "thread", id: "gone" }, requests, recent }), recent);
});
