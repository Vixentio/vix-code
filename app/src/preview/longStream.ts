// Development only: one lane with a very long history (`?preview=longstream&items=N`, N up to 20,000, 500 by default),
// to measure how the stream holds up over a day of agent work. The mix is what a run looks like: the agent's words in
// Markdown (some with lists and code blocks), tool rows with summaries and durations (reads, searches, edits, commands,
// one denied now and then), the diff's counts growing, and a few questions asked and answered.
//   &live=1      then appends 20 events a second for 30 seconds, as a live run would
//   &view=thread shows the request's thread alone (the default follows the lane: thread and lane side by side)
// `window.__longstream` lets a measuring script append one event at a time and read how many the lane has.

import type { Store } from "../store.ts";

type Project = Parameters<Store["startThread"]>[0];
type Event = [method: string, params: Record<string, unknown>];

const FILES = ["src/server/refunds/partial.ts", "src/server/refunds/routes.ts", "src/billing/vat.ts", "src/billing/vat.test.ts",
  "src/emails/creditNote.tsx", "src/ui/orders/RefundSheet.tsx", "src/ui/orders/RefundSheet.test.tsx", "src/db/migrations/0042_refund_lines.sql"];

const WORDS = [
  "I read how the refund route picks the amount. It calls `refundTotal(order)` and returns the **whole** order, so a partial refund needs its own path next to it.",
  "The VAT table rounds **per line**, like the invoices do. I'll keep that, so a refund of two items matches what the customer was charged:\n\n- items come from `order.lines`\n- an amount is checked against the order's total\n- never above what's left to refund",
  "Here's the change to the total:\n\n```ts\nexport function refundTotal(order: Order, items: Line[]): number {\n  const tax = VatTable.forCountry(order.shippingCountry);\n  return items.reduce((sum, item) => sum + roundVat(tax.gross(item.amount)), 0);\n}\n```\n\nThe full refund keeps calling it with every line.",
  "Tests pass for Germany and France. The Netherlands case fails by one cent: `48.39` against `48.40`. I'll look at the rounding of the shipping line.",
  "1. Added `partialRefund` beside `fullRefund`\n2. Wrote the credit note email\n3. Next: the sheet in the orders page, then its tests\n\n> Full refunds work as they did.",
];

/** The events of step `i`: deterministic, so every run of a measurement sees the same lane. */
export function longStreamEvents(i: number, at: number): Event[] {
  const id = `t${i}`;
  const file = FILES[i % FILES.length]!;
  const tool = (text: string, succeeded = true, denied = false): Event[] => [
    ["thread.activity", { kind: "tool", id, text, at }],
    ...(denied ? [["thread.activity", { kind: "toolDecided", id, allowed: false, text: "Agents never write git outside Publish." }] as Event] : []),
    ["thread.activity", { kind: "toolFinished", id, succeeded, durationMs: 40 + (i * 37) % 2400 }],
  ];
  if (i % 97 === 50) {
    const question = `q${i}`;
    return [
      ["thread.question", { question, summary: "Claude Code wants to run `pnpm add -D vitest`", reason: "Always Ask asks before every command that changes the project.", offersAlwaysAllow: true, at }],
      ["thread.questionResolved", { question }],
    ];
  }
  switch (i % 10) {
    case 0: case 4: case 7: return [["thread.activity", { kind: "narration", text: WORDS[(i / 10 | 0) % WORDS.length]! + (i % 4 === 0 ? "" : ` (step ${i})`), at }]];
    case 1: case 2: return tool(`Read ${file}`);
    case 3: return tool(`Search "refundTotal" in src`);
    case 5: case 8: return tool(`Edit ${file}`);
    case 6: return tool("Run pnpm test refunds", i % 30 !== 6);
    default: return i % 41 === 9 ? tool("Run git stash", false, true) : tool("Run pnpm typecheck");
  }
}

function task(step: number) {
  return { task: "k", title: "Partial refunds for EU orders", state: "executing", status: "applying", isDraft: false,
    files: Math.min(FILES.length, 1 + (step / 200 | 0)), added: 12 + step * 3, removed: step };
}

export async function seedLongStream(store: Store, project: Project) {
  const search = new URLSearchParams(location.search);
  const count = Math.max(1, Math.min(20_000, Number(search.get("items")) || 500));
  const id = await store.startThread(project, "Let support refund part of an EU order. Pick items or an amount, recompute VAT and email a credit note.", "auto");
  const send = ([method, params]: Event) => store.notification(method, { thread: id, ...params });
  const items = () => store.get().threads[id]?.items.length ?? 0;
  const start = Date.now() - count * 4_000;
  let step = 0;
  const appendOne = () => {
    for (const event of longStreamEvents(step, start + step * 4_000)) send(event);
    if (step % 25 === 0) send(["thread.task", task(step)]);
    step += 1;
  };
  performance.mark("longstream-seed-start");
  send(["thread.task", task(0)]);
  // The thread opens with the person's words as its first item; the lane's events come after it.
  while (items() < count + 1) appendOne();
  store.show({ kind: "thread", id });
  if (search.get("view") !== "thread") store.follow(id, id);
  performance.mark("longstream-seeded");
  // After the commit, the next frame is the lane's first paint.
  requestAnimationFrame(() => requestAnimationFrame(() => performance.mark("longstream-painted")));
  const live = search.get("live") === "1";
  const done = new Promise<void>((resolve) => {
    if (!live) return resolve();
    const timer = setInterval(appendOne, 50);
    setTimeout(() => { clearInterval(timer); resolve(); }, 30_000);
  });
  Object.assign(window, { __longstream: { appendOne, items, done, thread: id } });
}
