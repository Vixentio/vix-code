import assert from "node:assert/strict";
import { test } from "node:test";

import {
  editQueued, enqueue, firstLine, mergedText, moveQueued, QUEUE_LIMIT, QUEUED_TEXT_LIMIT, removeQueued, restoredQueue, sendAll, sendFailed, sendNow,
  turnEnd, turnEnded, type LaneQueue,
} from "../src/model/queue.ts";
import { canQueue, canSteer, queueKey, steerBlocked } from "../src/model/steering.ts";
import { newThread, taskInfo, type Thread } from "../src/model/thread.ts";

const message = (id: string, text = `words ${id}`) => ({ id, text, at: 1 });
const queued = (...ids: string[]): LaneQueue => ({ items: ids.map((id) => message(id)), held: null });
const thread = (task: Record<string, unknown> | null, extra: Partial<Thread> = {}): Thread =>
  ({ ...newThread("t1", "p1", "acme", "do it", 0), task: task ? taskInfo(task) : null, ...extra });
const working = thread({ status: "running", state: "running" });

test("messages queue in order, trimmed, up to five of up to 4,000 characters", () => {
  let queue: LaneQueue | undefined;
  for (let index = 0; index < QUEUE_LIMIT; index += 1) {
    const result = enqueue(queue, message(String(index), `  ${index}  `));
    assert.ok("queue" in result);
    queue = result.queue;
  }
  assert.deepEqual(queue!.items.map((item) => item.text), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(enqueue(queue, message("x")), { refused: "full" });
  assert.deepEqual(enqueue(undefined, message("x", "   ")), { refused: "empty" });
  assert.deepEqual(enqueue(undefined, message("x", "a".repeat(QUEUED_TEXT_LIMIT + 1))), { refused: "tooLong" });
  assert.ok("queue" in enqueue(undefined, message("x", "a".repeat(QUEUED_TEXT_LIMIT))));
});

test("a queued message is edited or removed; the last one removed takes the hold with it", () => {
  const queue = { ...queued("a", "b"), held: "failed" as const };
  assert.equal(editQueued(queue, "a", " new ").items[0]!.text, "new");
  assert.equal(editQueued(queue, "a", "  "), queue);
  assert.equal(editQueued(queue, "zz", "x"), queue);
  assert.deepEqual(removeQueued(queue, "a"), { items: [message("b")], held: "failed" });
  assert.equal(removeQueued(removeQueued(queue, "a")!, "b"), undefined);
});

test("a follow-up turn end sends the first; the next waits for that turn to end", () => {
  const first = turnEnded(queued("a", "b"), "followUp");
  assert.equal(first.send?.id, "a");
  assert.deepEqual(first.queue, queued("b"));
  const second = turnEnded(first.queue, "followUp");
  assert.equal(second.send?.id, "b");
  assert.equal(second.queue, undefined);
  assert.deepEqual(turnEnded(undefined, "followUp"), { queue: undefined, send: null });
});

test("a turn that ends needing the person, failed or stopped holds the queue; a held queue never sends by itself", () => {
  for (const end of ["needsYou", "failed", "stopped", "closed"] as const) {
    const result = turnEnded(queued("a"), end);
    assert.equal(result.send, null);
    assert.equal(result.queue?.held, end);
    assert.equal(turnEnded(result.queue, "followUp").send, null, end);
  }
});

test("Send now lifts the hold and sends that one; a refused send goes back in front, held", () => {
  const held = { ...queued("a", "b", "c"), held: "stopped" as const };
  const now = sendNow(held, "b");
  assert.equal(now.send?.id, "b");
  assert.deepEqual(now.queue, queued("a", "c"));
  assert.deepEqual(sendNow(held, "zz"), { queue: held, send: null });
  assert.deepEqual(sendFailed(queued("c"), message("a")), { items: [message("a"), message("c")], held: "notSent" });
  assert.deepEqual(sendFailed(undefined, message("a")), { items: [message("a")], held: "notSent" });
});

test("turn ends are read from the thread before and after a notification", () => {
  const review = thread({ status: "needsReview", files: 1 });
  assert.equal(turnEnd(working, review), "followUp");
  assert.equal(turnEnd(working, working), null);
  assert.equal(turnEnd(review, review), null, "an idle lane's update isn't a turn end");
  assert.equal(turnEnd(review, working), null);
  assert.equal(turnEnd(working, thread({ status: "running", attention: "planApproval" })), "needsYou");
  assert.equal(turnEnd(working, thread({ status: "needsReview", state: "cancelled" })), "stopped");
  assert.equal(turnEnd(working, thread({ status: "needsReview", state: "interrupted" })), "stopped");
  assert.equal(turnEnd(working, thread({ status: "stopped" })), "stopped");
  assert.equal(turnEnd(working, thread({ status: "failed" })), "failed");
  assert.equal(turnEnd(working, thread({ status: "complete" })), "closed");
  const asked = thread({ status: "needsReview" }, {
    items: [{ kind: "question", id: "q", summary: "s", reason: "r", offersAlwaysAllow: false, resolved: false }],
  });
  assert.equal(turnEnd(working, asked), "needsYou");
  assert.equal(turnEnd(undefined, review), null);
});

test("a saved queue comes back held and bounded; anything else is dropped", () => {
  assert.deepEqual(restoredQueue({ items: [message("a"), { id: "b", text: "  hi " }], held: null }),
    { items: [message("a"), { id: "b", text: "hi", at: 0 }], held: "restarted" });
  assert.equal(restoredQueue(undefined), undefined);
  assert.equal(restoredQueue({ items: [] }), undefined);
  assert.equal(restoredQueue({ items: [{ id: 3, text: "x" }, { id: "c", text: "" }, { id: "d", text: "a".repeat(QUEUED_TEXT_LIMIT + 1) }] }), undefined);
  assert.equal(restoredQueue({ items: Array.from({ length: 9 }, (_, index) => message(String(index))) })!.items.length, QUEUE_LIMIT);
  assert.equal(firstLine("  one\ntwo"), "one");
});

test("steering: who takes words now, who queues, and what ⌥⏎ does", () => {
  const lane = (t: Thread | null, extra = {}) => ({ name: "Claude", thread: t, ...extra });
  assert.equal(canSteer(lane(working)), true);
  assert.equal(queueKey(lane(working)), "queue");
  const review = thread({ status: "needsReview" });
  assert.equal(canSteer(lane(review)), true);
  assert.equal(queueKey(lane(review)), "send");
  const stopped = thread({ status: "needsReview", state: "cancelled" });
  assert.equal(canSteer(lane(stopped)), true, "a stopped lane resumes with a follow-up");
  assert.equal(queueKey(lane(stopped)), "send");
  const plan = thread({ status: "running", attention: "planApproval" });
  assert.equal(canSteer(lane(plan)), false);
  assert.equal(queueKey(lane(plan)), "queue");
  assert.equal(steerBlocked(lane(plan)), "Claude is waiting for its plan to be approved.");
  // An engine that takes a change to a plan (`plansV2`), while it waits and once it was cancelled.
  const cancelled = thread({ status: "stopped", state: "cancelled", isDraft: true });
  assert.equal(canSteer(lane(cancelled)), false);
  for (const each of [plan, cancelled]) {
    assert.equal(canSteer(lane(each), false, true), true);
    assert.equal(queueKey(lane(each), false, true), "send");
    assert.equal(steerBlocked(lane(each), false, true), null);
  }
  assert.equal(canSteer(lane({ ...plan, stopping: true }), false, true), false);
  assert.equal(canSteer(lane({ ...working, stopping: true })), false);
  assert.equal(canSteer(lane(working, { gone: "copy" })), false);
  assert.equal(canQueue(lane(working, { gone: "copy" })), false);
  assert.equal(queueKey(lane(null)), null);
  assert.equal(steerBlocked(lane(null)), "Claude hasn’t started yet.");
  assert.equal(steerBlocked(lane(working)), null);
});

test("a queued message moves to a place, clamped, and the rest keep their order", () => {
  const queue = queued("a", "b", "c", "d");
  const order = (q: LaneQueue) => q.items.map((item) => item.id).join("");
  assert.equal(order(moveQueued(queue, "d", 1)), "adbc");
  assert.equal(order(moveQueued(queue, "a", -3)), "abcd");
  assert.equal(order(moveQueued(queue, "a", 10)), "bcda");
  assert.equal(moveQueued(queue, "zz", 0), queue);
  assert.equal(moveQueued(queue, "b", 1), queue);
});

test("Send all now merges in order with a blank line between, within one message's limit", () => {
  assert.deepEqual(sendAll(queued("a", "b")), { send: { id: "a", text: "words a\n\nwords b", at: 1 } });
  assert.equal(mergedText(queued("x")), "words x");
  const long = { items: [message("a", "a".repeat(QUEUED_TEXT_LIMIT - 10)), message("b", "b".repeat(9))], held: null };
  assert.deepEqual(sendAll(long), { refused: "tooLong" });
  assert.deepEqual(sendAll({ items: [], held: null }), { refused: "empty" });
});
