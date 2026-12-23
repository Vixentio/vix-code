// Development only: a walkthrough of the change (model/walkthrough.ts) over `?preview=review` (the whole request's
// three files) and `?preview=race` (Claude's lane), answered as the engine's read-only review run would:
//   &walk=ask          the walkthrough's page before anyone asked
//   &walk=open         written: its first step
//   &walk=unexplained  written, with most of the change in no step and one step left out
//   &walk=stale        written, then the change moved on
//   &walk=running      still reading (Stop shows)
//   &walk=failed       Claude Code's usage limit stopped it
//   &walk=markdown     written, and opened to copy as Markdown
//   &walk=lines        written, and back on Files: each line shows its step
// &scope=agent keeps the followed lane's own change. Every step is synthetic; nothing here reaches past the preview.

import type { Store } from "../store.ts";

const word = () => new URLSearchParams(location.search).get("walk");
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type Step = { file: string; title: string; body: string };

const PARTIAL = "src/server/refunds/partial.ts", DIALOG = "src/orders/RefundDialog.tsx", TESTS = "tests/refunds.test.ts";
const STEPS: Step[] = [
  { file: PARTIAL, title: "1. Refund line items or an amount", body: "+13-15 -13 The request asks for partial refunds. The endpoint used to give back the whole order total; it now adds up the chosen items, or takes the amount, and falls back to the total when neither is sent." },
  { file: PARTIAL, title: "2. Work out VAT by the shipping country", body: "+16-17 +19 A partial refund needs its own share of VAT, so the credit is issued with the VAT for the refunded amount." },
  { file: DIALOG, title: "2. Work out VAT by the shipping country", body: "+18-21 The dialog reads the same table, so support sees the figure the server will use." },
  { file: DIALOG, title: "3. Let support choose items or an amount", body: "+16-17 +22-24 -16 +28-29 -19 The dialog keeps which way support is refunding, and sends only that one to the server." },
  { file: DIALOG, title: "4. Show the refund before it is confirmed", body: "+33-41 -23 The summary shows the refund and what is left on the order, so nobody confirms a number they haven’t seen." },
  { file: TESTS, title: "5. Cover rounding and full refunds", body: "+10-16 Two cases the request names: VAT rounded per line, and an order refunded whole when no items are chosen." },
  { file: "src/checkout/PayButton.tsx", title: "1. Bring Pay back after a decline", body: "+13-14 -13 The button was disabled for every status but idle. It is now disabled only while a payment is on its way, so a declined card can be tried again." },
];

/** The engine's answer to `thread_review` when a walkthrough was asked for. */
export function previewWalkthrough(thread: string, scope: string, paths: string[], activity: (kind: "progress" | "end", extra: Record<string, unknown>, delay: number) => void, review: string) {
  const model = "claude-sonnet-5-5", usage = { inputTokens: 21_300, outputTokens: 1_940, costUSD: 0.0934 };
  for (let reads = 1; reads <= 5; reads += 1) activity("progress", { reads }, reads * 100);
  const race = new URLSearchParams(location.search).get("preview") === "race";
  const mine = STEPS.filter((step) => race ? step.file.startsWith("src/checkout/") : scope === "whole" ? !step.file.startsWith("src/checkout/") : paths.includes(step.file));
  const steps = word() === "unexplained" ? [...mine.slice(0, 2), { file: PARTIAL, title: "3. Refuse a refund over the balance", body: "+418-420 The balance is checked before any credit is issued." }] : mine;
  if (word() === "failed") activity("end", { succeeded: false, reason: "usageLimited", model, usage }, 700);
  else if (word() !== "running") activity("end", { succeeded: true, model, usage, dropped: 0, findings: steps.map((step) => ({ ...step, severity: "nit" })) }, 700);
  return { thread, review, scope, files: paths.length, model };
}

let moved = false;
/** A file's diff, as it reads once the change moved on (&walk=stale). */
export const walkedDiff = (diff: string) => moved ? diff.replace("throw new RangeError()", "throw new RefundTooLarge(order.balance)") : diff;

const press = async (text: string, selector = "button, [role=radio], [role=tab]") => {
  for (let tries = 0; tries < 40; tries += 1) {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent?.trim() === text && !(element as HTMLButtonElement).disabled);
    if (found) { found.click(); return; }
    await later(100);
  }
};

/** Opens the walkthrough as `&walk=…` asks, pressing what a person would. */
export async function seedWalkthrough(store: Store) {
  const state = word();
  if (!state) return;
  const params = new URLSearchParams(location.search);
  const race = params.get("preview") === "race";
  if (!race && params.get("scope") !== "agent") await press("Whole request");
  await press("Walkthrough");
  if (state === "ask") return;
  await press("Explain this change");
  if (state === "running" || state === "failed") return;
  while (!Object.values(store.get().walkthroughs).some((run) => run.written)) await later(100);
  if (state === "open") {
    await later(300);
    document.querySelector<HTMLElement>('[data-entry="1"]')?.click();
  }
  if (state === "markdown") await press("Copy as Markdown");
  if (state === "lines") await press("Files");
  if (state === "stale") {
    moved = true;
    const request = Object.values(store.get().requests).find((each) => each.lanes.length > 1);
    if (request) store.notification("thread.filesWritten", { thread: request.lanes[0]!.threadId, paths: [PARTIAL] });
  }
}
