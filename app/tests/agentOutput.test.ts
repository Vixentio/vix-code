import assert from "node:assert/strict";
import { test } from "node:test";

import { createAgentOutput } from "../src/agentOutputStore.ts";
import {
  failedOutput, KEPT_LINES, mergeOutput, parseAgentOutput, rawNote, rawSource, readingOutput, type AgentOutput,
} from "../src/model/agentOutput.ts";

const line = (seq: number, stream: "stdout" | "stderr" = "stdout", text = `{"n":${seq}}`) => ({ seq, stream, text, at: 1_000 + seq });
const page = (lines: ReturnType<typeof line>[], extra: Record<string, unknown> = {}) =>
  ({ thread: "t", supported: true, lines, next: lines.at(-1)?.seq ?? 0, dropped: false, more: false, ...extra });

test("the engine's answer is checked, and lines that aren't well formed are left out", () => {
  assert.deepEqual(parseAgentOutput(page([line(1), line(2, "stderr")])), {
    supported: true, lines: [line(1), line(2, "stderr")], next: 2, dropped: false, more: false,
  });
  for (const bad of [null, "x", {}, { supported: "yes", lines: [], next: 0 }, { supported: true, lines: {}, next: 0 }, { supported: true, lines: [], next: -1 }]) {
    assert.equal(parseAgentOutput(bad), null, JSON.stringify(bad));
  }
  const odd = parseAgentOutput(page([
    line(1), { ...line(2), stream: "stdin" as "stdout" }, { ...line(3), text: 3 as unknown as string }, line(1), { ...line(4), seq: 1.5 }, line(5),
  ], { next: 5 }))!;
  assert.deepEqual(odd.lines.map((l) => l.seq), [1, 5]);
  // A line longer than the engine sends is cut, never kept whole.
  const long = parseAgentOutput(page([line(1, "stdout", "x".repeat(20_000))]))!;
  assert.equal(long.lines[0]!.text.length, 8_192);
  assert.ok(long.lines[0]!.text.endsWith("…"));
});

test("pages add up in order, and an engine that started over is read again from its start", () => {
  let output: AgentOutput = readingOutput;
  output = mergeOutput(output, parseAgentOutput(page([line(1), line(2)]))!);
  assert.equal(output.status, "live");
  output = mergeOutput(output, parseAgentOutput(page([line(2), line(3)]))!);
  assert.deepEqual(output.lines.map((l) => l.seq), [1, 2, 3]);
  assert.equal(output.next, 3);
  // Nothing new: unchanged lines and place.
  output = mergeOutput(output, parseAgentOutput(page([], { next: 3 }))!);
  assert.deepEqual([output.lines.length, output.next], [3, 3]);
  // The engine restarted: its next is below ours, so what it has now replaces what was read.
  output = mergeOutput(output, parseAgentOutput(page([line(1, "stdout", "fresh")]))!);
  assert.deepEqual(output.lines.map((l) => l.text), ["fresh"]);
  assert.equal(output.next, 1);
  // The engine's ring moved past lines we hadn't read.
  output = mergeOutput(output, parseAgentOutput(page([line(40)], { dropped: true }))!);
  assert.ok(output.dropped);
  // At most as many lines as the engine keeps.
  const many = Array.from({ length: KEPT_LINES + 3 }, (_, i) => line(i + 1));
  const capped = mergeOutput(readingOutput, { supported: true, lines: many, next: many.length, dropped: false, more: false });
  assert.equal(capped.lines.length, KEPT_LINES);
  assert.equal(capped.lines[0]!.seq, 4);
  assert.ok(capped.dropped);
  // An agent that doesn't hand its output over.
  assert.deepEqual(mergeOutput(output, parseAgentOutput({ supported: false, lines: [], next: 0 })!), { status: "unsupported", lines: [], next: 0, dropped: false });
});

test("a failed read keeps what was read; an older engine has nothing", () => {
  const live = mergeOutput(readingOutput, parseAgentOutput(page([line(1)]))!);
  assert.deepEqual(failedOutput(live, { reason: "engineUnavailable" }), { ...live, status: "unavailable" });
  assert.deepEqual(failedOutput(live, { reason: "protocolMismatch" }), { status: "older", lines: [], next: 0, dropped: false });
});

test("the Raw view shows the agent's output only where the engine and the agent give it, and says why not", () => {
  const live = mergeOutput(readingOutput, parseAgentOutput(page([line(1)]))!);
  const empty = mergeOutput(readingOutput, parseAgentOutput(page([]))!);
  const unsupported = mergeOutput(live, { supported: false, lines: [], next: 0, dropped: false, more: false });
  assert.equal(rawSource(live, true, false), "agent");
  assert.equal(rawSource(live, false, false), "rebuilt");
  assert.equal(rawSource(live, true, true), "rebuilt");
  assert.equal(rawSource(undefined, true, false), "reading");
  assert.equal(rawSource(readingOutput, true, false), "reading");
  assert.equal(rawSource(empty, true, false), "rebuilt");
  assert.equal(rawSource(unsupported, true, false), "rebuilt");
  assert.equal(rawSource(failedOutput(live, {}), true, false), "agent");
  assert.equal(rawSource(failedOutput(empty, {}), true, false), "rebuilt");
  assert.equal(rawSource(failedOutput(live, { reason: "protocolMismatch" }), true, false), "rebuilt");

  assert.equal(rawNote(live, "agent"), null);
  assert.equal(rawNote({ ...live, dropped: true }, "agent"), "Only the agent’s most recent output is kept.");
  assert.equal(rawNote(failedOutput(live, {}), "agent"), "The engine stopped answering. This is the agent’s output up to then.");
  assert.equal(rawNote(empty, "rebuilt"), "The agent’s own output shows from its next run. Until then, this is rebuilt from the conversation.");
  assert.equal(rawNote(unsupported, "rebuilt"), "This agent doesn’t hand over its own output, so this is rebuilt from the conversation.");
  assert.equal(rawNote(undefined, "rebuilt"), null);
  assert.equal(rawNote(failedOutput(live, { reason: "protocolMismatch" }), "rebuilt"), null);
  // Plain words: no em dash or exclamation mark.
  for (const words of [rawNote({ ...live, dropped: true }, "agent"), rawNote(empty, "rebuilt"), rawNote(unsupported, "rebuilt")]) {
    assert.ok(words && !/[—!]/.test(words));
  }
});

/** A fake engine and a clock the test turns by hand. */
function harness(answer: (thread: string, after: number) => unknown) {
  const asked: [string, number][] = [];
  const timers: { run: () => void; ms: number; id: number }[] = [];
  let id = 0;
  const reader = createAgentOutput({
    read: async (thread, after) => {
      asked.push([thread, after]);
      return answer(thread, after);
    },
    every: 1_000,
    schedule: (run, ms) => { timers.push({ run, ms, id: ++id }); return id; },
    cancel: (handle) => { const at = timers.findIndex((t) => t.id === handle); if (at >= 0) timers.splice(at, 1); },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const tick = async () => {
    const due = timers.splice(0);
    for (const timer of due) timer.run();
    await settle();
  };
  return { reader, asked, timers, settle, tick };
}

test("an open Raw view reads from where it was, again when more is waiting, and stops when it closes", async () => {
  let printed = 2;
  const { reader, asked, timers, settle, tick } = harness((_, after) => {
    const lines = Array.from({ length: printed }, (_, i) => line(i + 1)).filter((l) => l.seq > after).slice(0, 2);
    return page(lines, { next: lines.at(-1)?.seq ?? after, more: (lines.at(-1)?.seq ?? after) < printed });
  });
  const stop = reader.watch("lane", "available");
  assert.equal(reader.get("lane")?.status, "reading");
  await settle();
  assert.deepEqual(reader.get("lane")?.lines.map((l) => l.seq), [1, 2]);
  assert.deepEqual(timers.map((t) => t.ms), [1_000]);
  printed = 5;
  await tick();
  await settle();
  // Two lines a page: more was waiting, so it read again at once.
  assert.deepEqual(asked, [["lane", 0], ["lane", 2], ["lane", 4]]);
  assert.deepEqual(reader.get("lane")?.lines.map((l) => l.seq), [1, 2, 3, 4, 5]);
  stop();
  assert.equal(timers.length, 0);
  // What was read stays for when the view opens again, which goes on from there.
  assert.equal(reader.get("lane")?.lines.length, 5);
  const again = reader.watch("lane", "available");
  await settle();
  assert.deepEqual(asked.at(-1), ["lane", 5]);
  again();
});

test("an older engine is never asked, and an agent that doesn't hand over its output is asked once", async () => {
  const { reader, asked, timers, settle, tick } = harness(() => ({ thread: "t", supported: false, lines: [], next: 0 }));
  reader.watch("old", "engine")();
  reader.watch("old", undefined)();
  assert.deepEqual(asked, []);
  assert.equal(reader.get("old"), undefined);
  const stop = reader.watch("codex", "available");
  await settle();
  assert.equal(reader.get("codex")?.status, "unsupported");
  assert.equal(timers.length, 0);
  await tick();
  reader.watch("codex", "available")();
  assert.deepEqual(asked, [["codex", 0]]);
  stop();
});

test("failed reads keep what was read and wait longer each time; protocolMismatch stops", async () => {
  let fail: unknown = null;
  const { reader, timers, settle, tick } = harness(() => {
    if (fail) throw fail;
    return page([line(1)]);
  });
  const stop = reader.watch("lane", "available");
  await settle();
  fail = { reason: "engineUnavailable" };
  await tick();
  assert.equal(reader.get("lane")?.status, "unavailable");
  assert.equal(reader.get("lane")?.lines.length, 1);
  assert.deepEqual(timers.map((t) => t.ms), [2_000]);
  await tick();
  assert.deepEqual(timers.map((t) => t.ms), [3_000]);
  fail = null;
  await tick();
  assert.equal(reader.get("lane")?.status, "live");
  assert.deepEqual(timers.map((t) => t.ms), [1_000]);
  fail = { reason: "protocolMismatch" };
  await tick();
  assert.equal(reader.get("lane")?.status, "older");
  assert.equal(timers.length, 0);
  stop();
});

test("only a few lanes' output is kept once nothing shows it", async () => {
  const { reader, settle } = harness(() => page([line(1)]));
  for (let lane = 0; lane < 9; lane++) {
    const stop = reader.watch(`lane-${lane}`, "available");
    await settle();
    stop();
  }
  const kept = Array.from({ length: 9 }, (_, lane) => reader.get(`lane-${lane}`) !== undefined);
  assert.deepEqual(kept, [false, false, false, true, true, true, true, true, true]);
});
