// Development only: a lane of three turns with checkpoints (`?preview=lanes&turns=1`), answering the checkpoint
// commands as the engine would (protocol 1.6). &rewind=confirm opens Rewind to here on turn 1; &rewind=done rewinds
// there; &diff=turn shows the Diff tab's "This turn" scope. Nothing here runs anything.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";

interface File { path: string; change: "created" | "modified"; added: number; removed: number; before?: string; after?: string; diff?: string }
/** A tool call as the engine reports it: its line, how it ended, how long it took and what it did (`toolResultV1`; the
 *  first turn has none, as an older engine's). */
type Call = [line: string, succeeded?: boolean, ms?: number, did?: Record<string, unknown>];

const PARTIAL = `@@ -12,5 +12,17 @@
 import { rateFor } from "../vat/VatTable"
 
-export function refund(order: Order): Refund {
-  return full(order)
+// Part of an order, by line. VAT follows the shipping country.
+export function refund(order: Order, lines: Line[]): Refund {
+  const rate = rateFor(order.shipTo.country)
+  const net = sum(lines, (line) => line.price * line.quantity)
+  if (net > order.net) throw new Error("Refund exceeds the order")
+  return { net, vat: round(net * rate), lines }
+}
+
+/** The whole order, as before. */
+export function refundAll(order: Order): Refund {
+  return refund(order, order.lines)
 }
@@ -40,3 +52,3 @@ export function audit(refund: Refund) {
   log.info("refund", { net: refund.net })
-  return refund.net
+  return refund.net + refund.vat
 }
`;

const FAILED_TESTS = ` ✓ tests/refunds/full.test.ts (6 tests) 204ms
 ❯ tests/refunds/partial.test.ts (4 tests | 1 failed) 191ms
   ✓ refunds one item
   ✓ keeps the full refund as it was
   × rounds each line before the sum
   ✓ refuses more than the order

 FAIL  tests/refunds/partial.test.ts > rounds each line before the sum
AssertionError: expected 4759 to be 4760

- Expected
+ Received

- 4760
+ 4759

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 9 passed (10)`;

const TURNS: { say?: string; narration: string; tools: Call[]; files: File[] }[] = [
  {
    narration: "Partial refunds now compute VAT per line item from the shipping country.",
    tools: [["Read src/server/refunds/routes.ts", true, 12], ["Read src/server/vat/VatTable.ts", true, 9], ["Search src/server", true, 60],
      ["Read src/server/refunds/partial.ts", true, 8], ["Read src/server/orders/Order.ts", true, 7], ["Read tests/refunds/full.test.ts", true, 7],
      ["Read src/server/audit/log.ts", true, 7], ["Edit src/server/refunds/partial.ts", true, 40], ["Edit src/server/refunds/routes.ts", true, 35],
      ["Edit src/server/refunds/partial.ts", true, 31], ["Run pnpm typecheck", true, 4100]],
    files: [
      { path: "src/server/refunds/partial.ts", change: "modified", added: 11, removed: 3, diff: PARTIAL },
      { path: "src/server/refunds/routes.ts", change: "modified", added: 4, removed: 1,
        before: "router.post(\"/refunds\", fullRefund)", after: "router.post(\"/refunds\", fullRefund)\nrouter.post(\"/refunds/partial\", partialRefund)" },
    ],
  },
  {
    say: "Round each line's VAT before summing, the way the invoices do.",
    narration: "Each line's VAT is rounded half up to the cent before the total is summed.",
    tools: [["Search src/server", true, 40, { search: { pattern: "Math\\.round\\(" } }],
      ["Write src/server/vat/rounding.ts", true, 30, { files: [{ path: "src/server/vat/rounding.ts", change: "created", added: 3, removed: 0,
        diff: "--- /dev/null\n+++ b/src/server/vat/rounding.ts\n@@ -0,0 +1,3 @@\n+export function roundVat(cents: number) {\n+  return Math.floor(cents)\n+}\n" }] }],
      ["Edit src/server/refunds/partial.ts", true, 28, { files: [{ path: "src/server/refunds/partial.ts", change: "modified", added: 1, removed: 1,
        diff: "--- a/src/server/refunds/partial.ts\n+++ b/src/server/refunds/partial.ts\n@@ -20,1 +20,1 @@\n-  return { net, vat: round(net * rate), lines }\n+  return { net, vat: sum(lines, (line) => roundVat(line.price * rate)), lines }\n" }] }],
      ["Run pnpm test refunds", false, 6300, { output: { exitCode: 1, truncated: true, text: FAILED_TESTS } }],
      ["Read src/server/vat/rounding.ts", true, 8], ["Edit src/server/vat/rounding.ts", true, 22, { files: [{ path: "src/server/vat/rounding.ts", change: "modified", added: 1, removed: 1,
        diff: "--- a/src/server/vat/rounding.ts\n+++ b/src/server/vat/rounding.ts\n@@ -1,3 +1,3 @@\n export function roundVat(cents: number) {\n-  return Math.floor(cents)\n+  return Math.round(cents)\n }\n" }] }],
      ["Run pnpm test refunds", true, 6100, { output: { exitCode: 0, text: " ✓ tests/refunds/full.test.ts (6 tests) 210ms\n ✓ tests/refunds/partial.test.ts (4 tests) 188ms\n\n Test Files  2 passed (2)\n      Tests  10 passed (10)" } }],
      ["Run pnpm env:check", false, 300, { output: { exitCode: 1, hidden: "secret" } }]],
    files: [
      { path: "src/server/vat/rounding.ts", change: "created", added: 18, removed: 0,
        before: "", after: "export function roundVat(cents: number) {\n  return Math.round(cents)\n}" },
      { path: "src/server/refunds/partial.ts", change: "modified", added: 6, removed: 2,
        before: "  return items.reduce((sum, item) => sum + tax.gross(item.amount), 0)", after: "  return items.reduce((sum, item) => sum + roundVat(tax.gross(item.amount)), 0)" },
    ],
  },
  {
    say: "Add a test for a two-item refund shipped to Germany.",
    narration: "Added a test for a two-item refund shipped to Germany. It passes.",
    tools: [["Write tests/refunds/partial.test.ts", true, 33], ["Run pnpm test refunds", true, 6400]],
    files: [
      { path: "tests/refunds/partial.test.ts", change: "created", added: 31, removed: 0,
        before: "", after: "test(\"two items to Germany\", () => {\n  expect(refundTotal(order, [shirt, mug])).toBe(4760)\n})" },
    ],
  },
];

/** The person changed this file in the copy after the agent's last edit (Take the wheel), so a rewind keeps it. */
const KEPT = "src/server/vat/rounding.ts";

interface Recorded { number: number; base: number; at: string; state: "current" | "abandoned"; expires?: string }

const lanes = new Map<string, { turns: Recorded[]; current: number }>();

function payload(thread: string) {
  const lane = lanes.get(thread)!;
  return {
    thread, current: lane.current,
    turns: lane.turns.map((turn) => {
      const files = TURNS[turn.number - 1]!.files;
      return {
        ...turn, files: files.map(({ path, change, added, removed }) => ({ path, change, added, removed })), filesChanged: files.length,
        added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), truncated: false,
      };
    }),
  };
}

const notify = (method: string, params: Record<string, unknown>) => void emit("engine://notification", { method, params });

function chain(lane: { turns: Recorded[] }, from: number): Set<number> {
  const numbers = new Set<number>();
  for (let n = from; n > 0;) {
    numbers.add(n);
    n = lane.turns.find((turn) => turn.number === n)?.base ?? 0;
  }
  return numbers;
}

/** The checkpoint commands, or undefined for any other command. */
export function previewTurns(command: string, args: Record<string, unknown>): unknown {
  const thread = String(args.thread);
  const lane = lanes.get(thread);
  switch (command) {
    case "thread_turns":
      return lane ? payload(thread) : { thread, turns: [], current: 0 };
    case "thread_turn_file_diff": {
      const file = TURNS[Number(args.turn) - 1]?.files.find((f) => f.path === args.path);
      if (!file) throw { reason: "fileNotInTurn", message: "That file isn't part of this turn's change." };
      if (file.diff) return { path: file.path, added: file.added, removed: file.removed, diff: `--- a/${file.path}\n+++ b/${file.path}\n${file.diff}` };
      const old = file.before ? file.before.split("\n").map((line) => "-" + line) : [];
      const now = (file.after ?? "").split("\n").map((line) => "+" + line);
      return { path: file.path, added: file.added, removed: file.removed,
        diff: `--- a/${file.path}\n+++ b/${file.path}\n@@ -1,${old.length} +1,${now.length} @@\n${[...old, ...now].join("\n")}\n` };
    }
    case "thread_rewind": {
      if (!lane) throw { reason: "checkpointsUnavailable", message: "This agent has no checkpoints to rewind to." };
      const target = Number(args.turn);
      const before = chain(lane, lane.current);
      const after = chain(lane, target);
      const moving = [...new Set([...before, ...after])].filter((n) => !(before.has(n) && after.has(n)))
        .flatMap((n) => TURNS[n - 1]!.files.map((f) => f.path));
      const paths = [...new Set(moving)].sort();
      const kept = paths.filter((path) => path === KEPT);
      const restored = paths.filter((path) => path !== KEPT);
      if (!args.preview) {
        lane.current = target;
        const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
        lane.turns = lane.turns.map((turn) => after.has(turn.number) ? { number: turn.number, base: turn.base, at: turn.at, state: "current" }
          : { ...turn, state: "abandoned", expires: turn.expires ?? expires });
        // As the engine does: the task's change now holds only the turns the lane descends from (and the kept file).
        const files = TURNS.filter((_, i) => after.has(i + 1)).flatMap((t) => t.files)
          .concat(TURNS.flatMap((t) => t.files).filter((f) => f.path === KEPT));
        const counts = { files: new Set(files.map((f) => f.path)).size, added: files.reduce((n, f) => n + f.added, 0),
          removed: files.reduce((n, f) => n + f.removed, 0) };
        setTimeout(() => {
          notify("thread.task", { thread, ...task("needsReview", { state: "readyForReview", ...counts }) });
          notify("thread.checkpoints", payload(thread));
        }, 10);
      }
      return { thread, turn: target, preview: !!args.preview, restored, kept, restoredCount: restored.length, keptCount: kept.length };
    }
    default:
      return undefined;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const task = (status: string, extra: Record<string, unknown> = {}) =>
  ({ task: "k", title: null, state: "executing", status, isDraft: false, files: 0, added: 0, removed: 0, ...extra });

/** Plays three turns on a lane: its first run's end, then two follow-ups, each ending with its checkpoint. */
export async function playTurns(store: Store, thread: string, rewind: string | null, diff: string | null) {
  const start = Date.now() - 34 * 60_000;
  lanes.set(thread, { turns: [], current: 0 });
  let files = 0, added = 0, removed = 0;
  for (const [index, turn] of TURNS.entries()) {
    if (turn.say) {
      await store.steer(thread, turn.say);
      notify("thread.task", { thread, ...task("applying", { files, added, removed }) });
    } else {
      await wait(150);
    }
    for (const [call, [line, succeeded, durationMs, did]] of turn.tools.entries()) {
      const id = `turn-${index}-${call}`;
      notify("thread.activity", { thread, at: Date.now(), kind: "tool", id, text: line });
      notify("thread.activity", { thread, at: Date.now(), kind: "toolFinished", id, succeeded, durationMs });
      if (did) notify("thread.activity", { thread, kind: "detail", id, ...did });
    }
    notify("thread.activity", { thread, at: Date.now(), kind: "narration", text: turn.narration });
    const lane = lanes.get(thread)!;
    lane.turns.push({ number: index + 1, base: lane.current, at: new Date(start + index * 11 * 60_000 + 6 * 60_000).toISOString(), state: "current" });
    lane.current = index + 1;
    files = new Set(TURNS.slice(0, index + 1).flatMap((t) => t.files.map((f) => f.path))).size;
    added += turn.files.reduce((n, f) => n + f.added, 0);
    removed += turn.files.reduce((n, f) => n + f.removed, 0);
    notify("thread.task", { thread, ...task("needsReview", { state: "readyForReview", files, added, removed }) });
    notify("thread.checkpoints", payload(thread));
    await wait(60);
  }
  if (diff === "turn") store.checkpoints.setScope(thread, "turn");
  if (rewind === "confirm" || rewind === "done") {
    await wait(80);
    await store.checkpoints.ask(thread, 1);
    if (rewind === "done") await store.checkpoints.confirm(thread);
  }
}
