import type { Store } from "../store.ts";

// The review preview drives the same local thread events, preflight and per-file reads as the app.
export const reviewChanges = [
  {
    path: "src/server/refunds/partial.ts",
    result: "The refund endpoint accepts line items or an amount and uses the shipping country for VAT.",
    hunk: `@@ -12,5 +12,11 @@
 export function refund(order: Order, request: Refund) {
-  return issueCredit(order, order.total)
+  const amount = request.items
+    ? sumItems(request.items, order)
+    : request.amount ?? order.total
+  const rates = VatTable.forCountry(order.shippingCountry)
+  const vat = calculateVat(amount, rates)
+  if (amount > order.balance) throw new RangeError()
+  return issueCredit(order, amount, vat)
 }

 export function issueCredit(`,
  },
  {
    path: "src/orders/RefundDialog.tsx",
    result: "The dialog shows the total, VAT and remaining balance before support confirms the refund.",
    hunk: `@@ -14,13 +14,31 @@
 export function RefundDialog({ order, onClose }: Props) {
   const total = order.total
-  const [refund, setRefund] = useState(total)
+  const [mode, setMode] = useState<Mode>("items")
+  const [amount, setAmount] = useState<Money | null>(null)
+  const [items, select] = useSelection(order.items)
+  const vat = useMemo(
+    () => VatTable.forCountry(order.shipping.country),
+    [order.shipping.country],
+  )
+  const refund = mode === "items"
+    ? partialTotal(items, vat)
+    : fromAmount(amount, vat)

   async function submit() {
     await createRefund(order.id, {
-      amount: refund,
+      items: mode === "items" ? items : undefined,
+      amount: mode === "amount" ? amount : undefined,
     })
     onClose()
   }

-  return <FullRefund total={total} onConfirm={submit} />
+  return (
+    <Dialog onConfirm={submit}>
+      <RefundMode value={mode} onChange={setMode} />
+      {mode === "items"
+        ? <Items selection={items} onChange={select} />
+        : <Amount value={amount} onChange={setAmount} />}
+      <Summary refund={refund} remaining={total - refund.total} />
+    </Dialog>
+  )
 }`,
  },
  {
    path: "tests/refunds.test.ts",
    result: "Added coverage for VAT rounding and full refunds on EU orders.",
    hunk: `@@ -8,3 +8,12 @@
 describe("EU orders", () => {
   const order = fixture("fr")
+
+  test("rounds VAT per line", () => {
+    const result = refund(order, { items: [1, 2] })
+    expect(result.vat).toEqual(333)
+  })
+
+  test("refunds the full amount by default", () => {
+    expect(refund(order, {}).total).toEqual(order.total)
+  })
 })`,
  },
].map(({ path, result, hunk }) => ({
  file: {
    path, change: "modified",
    added: hunk.match(/^\+/gm)?.length ?? 0,
    removed: hunk.match(/^-/gm)?.length ?? 0,
  },
  result,
  diff: `--- a/${path}\n+++ b/${path}\n${hunk}\n`,
}));

const reviewHunk = `@@ -64,5 +82,6 @@
 function remaining(order: Order) {
   const limit = order.balance
-  return limit
+  const pending = order.pendingRefund
+  return limit - pending
 }
 // Refund totals
`;

export const toolChanges = reviewChanges.map((change, index) => index === 1 ? {
  ...change,
  file: { ...change.file, added: change.file.added + 2, removed: change.file.removed + 1 },
  diff: change.diff + reviewHunk,
} : change);

/** `&comments=1`: the person's own comments from the round before, one on a line that moved, one resolved, one whose
 * line changed, and one on a file the lane no longer changes (model/diffNotes.ts). */
export function seedComments(store: Store, thread: string) {
  const [, { file: { path } }] = reviewChanges as [unknown, typeof reviewChanges[number]];
  const on = (line: number, text: string, words: string, more: object = {}) => ({ anchor: { path, side: "new" as const, line, text, ...more }, words });
  store.commented(thread, [
    on(18, "  const vat = useMemo(", "Does this run again when the address changes?"),
    on(17, "  const [items, select] = useSelection(order.items)", "Start with every item selected."),
    on(22, "  const refund = partialTotal(items, vat)", "Round once, at the end, or the **VAT** is off by a cent."),
    on(4, "export const refundLabel = \"Refund\"", "Say what is refunded here.", { path: "src/orders/labels.ts" }),
  ]);
  store.resolveDiffComment(thread, store.get().diffComments[thread]!.at(-3)!.id, true);
}
