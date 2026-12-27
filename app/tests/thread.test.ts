import assert from "node:assert/strict";
import { test } from "node:test";

import { apply, isRunning, newThread, notice, openQuestions, said, type Thread } from "../src/model/thread.ts";

const start = () => newThread("t1", "p1", "acme", "Change the text in hello.txt to Hi", 1000);

test("a thread starts with the person's request and builds its chat from notifications", () => {
  let thread = start();
  assert.deepEqual(thread.items, [{ kind: "you", id: "t1:you:0", text: "Change the text in hello.txt to Hi" }]);
  assert.equal(isRunning(thread), true);
  thread = apply(thread, "thread.activity", { thread: "t1", kind: "narration", text: "I'll change the greeting." }, 1001);
  thread = apply(thread, "thread.activity", { thread: "t1", kind: "tool", id: "toolu_1", text: "Edit hello.txt" }, 1002);
  thread = apply(thread, "thread.activity", { thread: "t1", kind: "toolDecided", id: "toolu_1", allowed: true, text: "Inside the project" }, 1003);
  thread = apply(thread, "thread.activity", { thread: "t1", kind: "toolFinished", id: "toolu_1", succeeded: true }, 1004);
  thread = apply(thread, "thread.filesWritten", { thread: "t1", paths: ["hello.txt"] }, 1005);
  thread = apply(thread, "thread.task", { thread: "t1", task: "k1", state: "readyForReview", status: "needsReview", files: 1, added: 1, removed: 1, isDraft: false }, 1006);
  assert.deepEqual(thread.items.slice(1), [
    { kind: "agent", id: "t1:agent:1", text: "I'll change the greeting." },
    { kind: "tool", id: "toolu_1", summary: "Edit hello.txt", allowed: true, reason: "Inside the project", succeeded: true },
  ]);
  assert.deepEqual(thread.written, ["hello.txt"]);
  assert.equal(thread.task?.status, "needsReview");
  assert.equal(thread.updatedAt, 1006);
  assert.equal(isRunning(thread), false);
});

test("questions open, are answered once and resolve", () => {
  let thread = apply(start(), "thread.question", { thread: "t1", question: "q1", summary: "Claude Code wants to edit hello.txt", reason: "Always Ask", offersAlwaysAllow: false }, 1001);
  thread = apply(thread, "thread.question", { thread: "t1", question: "q1", summary: "again" }, 1002);
  assert.equal(openQuestions(thread).length, 1);
  thread = apply(thread, "thread.questionResolved", { question: "q1" }, 1003);
  assert.equal(openQuestions(thread).length, 0);
  assert.equal(apply(thread, "thread.questionResolved", { question: "other" }, 1004), thread);
});

test("a question closed by Stop reads as not answered", () => {
  const asked = apply(start(), "thread.question", { thread: "t1", question: "q1", summary: "Write docs/one.md" }, 1001);
  const resolved = (thread: typeof asked) => apply(thread, "thread.questionResolved", { question: "q1" }, 1002).items.at(-1) as { unanswered?: true };
  assert.equal(resolved(asked).unanswered, undefined);
  assert.equal(resolved({ ...asked, stopping: true }).unanswered, true);
});

test("a plan waits for approval and isn't running; a failure becomes a notice", () => {
  let thread = apply(start(), "thread.task", { task: "k1", state: "awaitingPlanApproval", status: "draft", attention: "planApproval", isDraft: true,
    plan: { goals: ["Use the chart tokens"], changes: [{ description: "Swap the colors", files: ["src/Chart.tsx"] }] } }, 1001);
  assert.equal(isRunning(thread), false);
  assert.deepEqual(thread.task?.plan, { goals: ["Use the chart tokens"], changes: [{ description: "Swap the colors", files: ["src/Chart.tsx"] }], questions: [], checks: [], notes: [] }, "an older engine sends no more");
  thread = apply(thread, "thread.task", { task: "K1", state: "awaitingPlanApproval", status: "waiting", attention: "planApproval", isDraft: true, files: 0, plan: {
    id: "a1b2", goals: [], changes: [], questions: ["Which currency?", 4, ""], checks: ["npm test"], notes: ["Keeps the export."], blocker: "It would change every page." } }, 1001);
  assert.deepEqual(thread.task?.plan, { id: "a1b2", goals: [], changes: [], questions: ["Which currency?"], checks: ["npm test"], notes: ["Keeps the export."], blocker: "It would change every page." });
  thread = apply(thread, "thread.failed", { thread: "t1", reason: "agentNotInstalled", message: "Claude Code isn't installed on this computer." }, 1002);
  assert.deepEqual(thread.items.at(-1), { kind: "notice", id: "t1:notice:1", tone: "failed", text: "Claude Code isn't installed on this computer." });
});

test("unknown methods, kinds and malformed values change nothing or are bounded", () => {
  const thread = start();
  assert.equal(apply(thread, "thread.unknown", {}, 2000), thread);
  assert.equal(apply(thread, "thread.activity", { kind: "narration", text: "   " }, 2000), thread);
  assert.equal(apply(thread, "thread.activity", { kind: "somethingNew", text: "x" }, 2000), thread);
  const long = apply(thread, "thread.activity", { kind: "narration", text: "x".repeat(300_000) }, 2000);
  assert.match((long.items.at(-1) as { text: string }).text, /^x{210000}\n\n… \(90000 more characters aren't shown\.\)$/u);
  const odd = apply(thread, "thread.task", { status: 5, files: "many", failure: "no" }, 2000);
  assert.equal(odd.task?.status, "");
  assert.equal(odd.task?.files, 0);
  assert.equal(odd.task?.failure, null);
});

test("the person's own messages and notices join the chat at once", () => {
  let thread = said(start(), "Also keep the old palette", 1500);
  thread = notice(thread, "info", "Stopping…", 1600);
  assert.deepEqual(thread.items.slice(1).map((item) => item.kind), ["you", "notice"]);
});

test("engine times stay on their own items and only a finish supplies elapsed time", () => {
  let thread = apply(start(), "thread.activity", { kind: "narration", text: "Reading", at: 100 }, 300);
  thread = apply(thread, "thread.activity", { kind: "tool", id: "a", text: "Read", at: 101, durationMs: 5 }, 310);
  assert.deepEqual(thread.items.at(-1), { kind: "tool", id: "a", summary: "Read", at: 101 });
  thread = apply(thread, "thread.activity", { kind: "toolFinished", id: "a", succeeded: false, at: 201, durationMs: 100 }, 320);
  thread = apply(thread, "thread.question", { question: "q", at: 202 }, 330);
  thread = apply(thread, "thread.questionResolved", { question: "q", at: 210 }, 340);
  thread = apply(thread, "thread.failed", { message: "Failed", at: 220 }, 350);
  thread = apply(thread, "thread.checkpoints", { turns: [{ number: 1, at: 230 }, { number: 2, at: "1970-01-01T00:00:01Z", atMs: 1000 }], at: 1001 }, 1100);
  assert.deepEqual(thread.items.slice(1).map(item => item.at), [100, 101, 202, 220, 230, 1000]);
  assert.deepEqual(thread.items[2], { kind: "tool", id: "a", summary: "Read", at: 101, succeeded: false, durationMs: 100 });
  assert.equal(apply(thread, "thread.task", { at: 240 }, 1200).task?.at, 240);
});

test("invalid timing metadata leaves the original chat shape intact", () => {
  for (const bad of [-1, 1.1, NaN, Infinity, 1e20, "100", null, false]) {
    const tool = apply(start(), "thread.activity", { kind: "tool", id: "a", at: bad }, 1);
    const result = apply(tool, "thread.activity", { kind: "toolFinished", id: "a", durationMs: bad }, 2);
    assert.deepEqual(result.items.at(-1), { kind: "tool", id: "a", summary: "", succeeded: false });
  }
});

test("one failure is one line: what the engine says of a task that already says why isn't added to it", () => {
  const failed = { status: "failed", state: "failed", failure: { code: "preparationFailed", message: "Vix Code couldn’t prepare the task." } };
  const lines = (thread: Thread) => thread.items.filter((item) => item.kind === "notice").map((item) => item.kind === "notice" && item.text);
  const begun = apply(newThread("t1", "p1", "acme", "Fix it", 1000), "thread.task", failed, 1001);
  const after = apply({ ...begun, stopping: true }, "thread.failed", { message: "The agent couldn’t continue." }, 1002);
  assert.deepEqual([lines(after), after.stopping], [[], false]);
  // Without words of its own, or about another try, it is said.
  assert.deepEqual(lines(apply(apply(newThread("t1", "p1", "acme", "Fix it", 1000), "thread.task", { status: "failed", state: "failed" }, 1001), "thread.failed", { message: "It broke." }, 1002)), ["It broke."]);
  assert.deepEqual(lines(apply({ ...begun, again: true }, "thread.failed", { message: "It can’t go on." }, 1002)), ["It can’t go on."]);
});

test("a turn's divider stands before words that were sent as soon as it ended, and after ones it answered", () => {
  const at = (method: string, params: object, now: number) => { thread = apply(thread, method, { thread: "t1", ...params }, now); };
  let thread = newThread("t1", "p1", "support", "Add refunds", 1);
  const turns = (...numbers: number[]) => ({ turns: numbers.map((number) => ({ number, atMs: 90, filesChanged: 1 })) });
  at("thread.task", { status: "applying" }, 2);
  at("thread.activity", { kind: "narration", text: "Refunds are in." }, 3);
  at("thread.task", { status: "needsReview" }, 4);
  thread = { ...thread, items: [...thread.items, { kind: "you", id: "m1", text: "Check this.", from: "app", at: 5 }] };
  at("thread.task", { status: "applying" }, 6);
  at("thread.checkpoints", turns(1), 7);
  at("thread.task", { status: "needsReview" }, 8);
  at("thread.checkpoints", turns(1, 2), 9);
  assert.deepEqual(thread.items.map((item) => (item.kind === "turn" ? `turn ${item.number}` : item.kind)), ["you", "agent", "turn 1", "you", "turn 2"]);
});
