// Development only: one long agent message that uses every Markdown construct (`?preview=markdown`), plus a question
// card whose prose is Markdown, to look at ui/Markdown.tsx in both themes. Nothing here runs anything.

import type { Store } from "../store.ts";

const task = (status: string, extra: Record<string, unknown> = {}) =>
  ({ task: "k", title: "Partial refunds", state: "executing", status, isDraft: false, files: 0, added: 0, removed: 0, ...extra });

export const MARKDOWN_SAMPLE = [
  "**Nereye?** I looked at where partial refunds should live. Short answer: *next to* the full refund, in `src/server/refunds/`. ~~A new service~~ isn't needed.",
  "",
  "# What I found",
  "",
  "The refund route calls `refundTotal(order)` and returns the whole amount. Two things are missing:",
  "",
  "1. A way to pick **items** or an **amount**",
  "   - items come from `order.lines`",
  "   - an amount is checked against the order's total",
  "     - never above it",
  "2. VAT per line, from the shipping country",
  "3. A credit note email",
  "",
  "## Checklist",
  "",
  "- [x] Read the refund routes",
  "- [x] Read the VAT table",
  "- [ ] Write the partial refund",
  "- [ ] Add tests for Germany and France",
  "",
  "### The change",
  "",
  "```ts",
  "export function refundTotal(order: Order, items: Line[]): number {",
  "  const tax = VatTable.forCountry(order.shippingCountry); // rounded per line, like the invoices",
  "  return items.reduce((sum, item) => sum + roundVat(tax.gross(item.amount)), 0);",
  "}",
  "```",
  "",
  "And the test, in Python for the billing worker:",
  "",
  "```python",
  "def test_two_items_to_germany():",
  "    assert refund_total(order, [shirt, mug]) == 4760  # cents",
  "```",
  "",
  "```diff",
  "-router.post(\"/refunds\", fullRefund)",
  "+router.post(\"/refunds\", fullRefund)",
  "+router.post(\"/refunds/partial\", partialRefund)",
  "```",
  "",
  "```sh",
  "pnpm test refunds --filter \"partial refunds shipped to Germany with VAT rounded per line before the total is summed\"",
  "```",
  "",
  "> **Note:** full refunds keep working as they do today.",
  "> The old route is untouched.",
  "",
  "| Country | VAT | Rounding | Example refund (2 items) |",
  "|:--|--:|:-:|--:|",
  "| Germany | 19 % | per line | `47.60` |",
  "| France | 20 % | per line | `48.00` |",
  "| Netherlands | 21 % | per line | `48.40` |",
  "",
  "---",
  "",
  "See [the VAT rules](https://taxation-customs.ec.europa.eu/vat-rates_en) or https://example.test/refunds/partial. Questions go to <mailto:billing@example.test>.",
  "A [script link](javascript:alert(1)) stays text, and so does <b>HTML</b>. The diagram ![refund flow](https://example.test/flow.png) isn't loaded.",
].join("\n");

export async function seedMarkdown(store: Store, project: Parameters<Store["startThread"]>[0]) {
  const id = await store.startThread(project, "Let support refund part of an EU order. Where should it live?", "alwaysAsk");
  store.notification("thread.task", { thread: id, ...task("applying") });
  store.notification("thread.activity", { thread: id, kind: "narration", text: MARKDOWN_SAMPLE });
  store.notification("thread.question", {
    thread: id, question: "q1", summary: "Claude Code wants to run `pnpm add -D vitest`",
    reason: "**Always Ask** asks before every command that changes the project. See `package.json`.", offersAlwaysAllow: true,
  });
  store.notification("thread.task", { thread: id, ...task("applying", { state: "awaitingPermission", attention: "permission" }) });
  store.show({ kind: "thread", id });
}
