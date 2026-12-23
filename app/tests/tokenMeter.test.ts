import assert from "node:assert/strict";
import { test } from "node:test";

import { contextMeter, parseUsage, tokenMeter, tokenWords } from "../src/model/usage.ts";
import { createUsage } from "../src/usageStore.ts";

const answer = {
  thread: "t", turns: 2, activeMs: 9000, costUSD: 0.4, agent: "claude",
  inputTokens: 12_400, outputTokens: 3_420, cacheReadTokens: 182_000, cacheWriteTokens: 9_000,
  invocations: [
    { step: "execute", startedAt: 100, model: "m", costUSD: 0.2, inputTokens: 400, outputTokens: 20, cacheReadTokens: 2_000 },
    { step: "refine", startedAt: 300, model: "m", costUSD: 0.2, inputTokens: 12_000, outputTokens: 3_400, cacheReadTokens: 180_000, cacheWriteTokens: 9_000 },
  ],
};

test("token counts are read as the engine sent them, and left out where it sent none", () => {
  const usage = parseUsage(answer)!;
  assert.deepEqual(usage.tokens, { input: 12_400, output: 3_420, cacheRead: 182_000, cacheWrite: 9_000 });
  assert.deepEqual(usage.invocations[0]!.tokens, { input: 400, output: 20, cacheRead: 2_000, cacheWrite: null });
  const older = parseUsage({ turns: 1, invocations: [{ step: "execute", startedAt: 1 }] })!;
  assert.equal(older.tokens, undefined);
  assert.equal(older.invocations[0]!.tokens, undefined);
  assert.equal(parseUsage({ inputTokens: -4, outputTokens: 1.5, invocations: [] })!.tokens, undefined);
});

test("the meter says only what was reported, and that the context window isn't", () => {
  const meter = tokenMeter(parseUsage(answer));
  assert.equal(meter.line, "Tokens 12k in · 3.4k out · 182k cached");
  assert.deepEqual(meter.details, [
    "Input: 12,400", "Output: 3,420", "Read from cache: 182,000", "Written to cache: 9,000",
    "Latest run: 12,000 in, 3,400 out, 180,000 from cache",
    "Context window: not reported by the agent",
  ]);
  assert.deepEqual(tokenMeter(null), { line: "Tokens not reported", details: ["Tokens: not reported by the agent", "Context window: not reported by the agent"] });
  const partial = tokenMeter(parseUsage({ outputTokens: 50, invocations: [] }));
  assert.equal(partial.line, "Tokens 50 out");
  assert.equal(partial.details[0], "Input: not reported");
});

test("the context shows only when the agent said both the tokens and the window", () => {
  const read = (context: unknown) => parseUsage({ ...answer, context });
  assert.deepEqual(read({ usedTokens: 124_000, windowTokens: 200_000 })!.context, { used: 124_000, window: 200_000 });
  for (const half of [undefined, null, {}, { usedTokens: 5 }, { windowTokens: 5 }, { usedTokens: 0, windowTokens: 5 }, { usedTokens: 5, windowTokens: 0 },
    { usedTokens: "5", windowTokens: 9 }, { usedTokens: -5, windowTokens: 9 }, { usedTokens: 1.5, windowTokens: 9 }]) {
    assert.equal(read(half)!.context, undefined, JSON.stringify(half));
    assert.equal(contextMeter(read(half)), null);
    assert.equal(tokenMeter(read(half)).details.at(-1), "Context window: not reported by the agent");
  }
  assert.equal(contextMeter(null), null);
  assert.equal(tokenMeter(read({ usedTokens: 124_000, windowTokens: 200_000 })).details.at(-1), "Context window: 124,000 of 200,000 tokens");
  // Said even when the agent reported no totals yet.
  assert.deepEqual(tokenMeter(parseUsage({ invocations: [], context: { usedTokens: 1, windowTokens: 2 } })).details,
    ["Tokens: not reported by the agent", "Context window: 1 of 2 tokens"]);
});

test("the context is plain until it's near full, and then says what to do", () => {
  const at = (used: number) => contextMeter(parseUsage({ invocations: [], context: { usedTokens: used, windowTokens: 1000 } }))!;
  assert.deepEqual(at(620), { percent: 62, tone: "plain", line: "Context 62% full", advice: null });
  assert.equal(at(5).line, "Context under 1% full");
  assert.equal(at(799).tone, "plain");
  assert.equal(at(800).tone, "near");
  assert.match(at(800).advice!, /summary.*new request/);
  assert.equal(at(949).tone, "near");
  assert.equal(at(950).tone, "full");
  assert.match(at(950).advice!, /almost out of room.*summary.*new request/);
  assert.equal(at(1_200).line, "Context 100% full");
});

test("counts are written short", () => {
  assert.deepEqual([0, 999, 1000, 1234, 12_345, 999_999, 1_000_000, 1_450_000].map(tokenWords),
    ["0", "999", "1k", "1.2k", "12k", "1M", "1M", "1.4M"]);
});

test("a lane's meter is read from thread.usage; a failed read keeps the last answer", async () => {
  let reply: unknown = answer;
  const store = createUsage({ now: () => 1, usage: async () => { if (reply instanceof Error) throw reply; return reply; } });
  await store.readLane("t");
  assert.equal(store.get().meters.t?.tokens?.input, 12_400);
  reply = new Error("engine gone");
  await store.readLane("t");
  assert.equal(store.get().meters.t?.tokens?.input, 12_400);
  await store.readLane("u");
  assert.equal(store.get().meters.u, null);
  const none = createUsage({ now: () => 1 });
  await none.readLane("t");
  assert.deepEqual(none.get().meters, {});
});
