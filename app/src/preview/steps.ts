// Development only: one agent's page with every kind of step (`?preview=refused&mode=auto`, its first task): reads, an edit,
// commands with the agent's own words for them, one that failed, an app's tool, and an answer at the end.

type Step = [number, string, Record<string, unknown>];

export function plainSteps(done: (status: string, extra?: Record<string, unknown>) => Record<string, unknown>): Step[] {
  const at = Date.now();
  let delay = 0;
  const steps: Step[] = [[0, "thread.task", done("applying")]];
  const push = (kind: string, params: Record<string, unknown>) => { steps.push([delay += 12, "thread.activity", { kind, at: at + delay * 60, ...params }]); };
  let id = 0;
  const call = (text: string, detail?: Record<string, unknown>, succeeded = true, output?: Record<string, unknown>) => {
    const tool = `s${++id}`;
    push("tool", { id: tool, text });
    if (detail) push("detail", { id: tool, ...detail });
    if (output) push("detail", { id: tool, output });
    push("toolFinished", { id: tool, succeeded, durationMs: 900 + id * 310 });
  };
  push("narration", { text: "I’ll start with how a full refund works today, so partial ones can share it." });
  call("Read src/server/refunds/routes.ts");
  call("Read src/server/vat/VatTable.ts");
  call("Search src/server", { search: { pattern: "refundTotal(" } });
  call("Use mcp__supabase__query_logs");
  push("narration", { text: "Full refunds sum the whole order in one place. I’ll give that function the picked lines instead, and keep the old call working." });
  call("Edit src/server/refunds/partial.ts", { files: [{ path: "src/server/refunds/partial.ts", change: "modified", added: 14, removed: 3,
    diff: "@@ -8,4 +8,6 @@\n export function refundTotal(order: Order, lines = order.lines) {\n-  return sum(order.lines);\n+  const rate = VatTable.forCountry(order.shippingCountry);\n+  return sum(lines.map((line) => rate.of(line.amount)));\n }\n" }] });
  call("Run pnpm vitest run refunds --reporter=dot", { purpose: "Run the refund tests" }, false,
    { exitCode: 1, text: " FAIL  tests/refunds.test.ts > rounds each line\nAssertionError: expected 48.39 to be 48.40\n\n Tests  1 failed | 11 passed (12)" });
  call("Edit src/server/refunds/partial.ts");
  call("Run pnpm vitest run refunds --reporter=dot", { purpose: "Run the refund tests again" }, true, { exitCode: 0, text: " Tests  12 passed (12)" });
  call("Run pnpm tsc --noEmit");
  call("Run git diff --stat", undefined, true, { exitCode: 0, text: " src/server/refunds/partial.ts | 17 +++++++++++---" });
  push("narration", { text: "Support can now refund single items or an amount, and VAT is worked out per line. One test was off by a cent because the total was rounded once at the end; it now rounds each line, like the invoices do.\n\nAll 12 refund tests pass, and full refunds behave as before." });
  steps.push([delay + 12, "thread.task", done("needsReview", { files: 1, added: 14, removed: 3 })]);
  return steps;
}
