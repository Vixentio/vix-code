// Development only: AI review of a lane's change (engine `aiReviewV1`) over `?preview=review` (the followed writer's
// diff in Review) and `?preview=threads` (the working lane's Changes panel; preview/panel.ts's &file=1 opens its first
// file), answering `thread_review` and `thread_review_stop` as the engine would:
//   (no &ai)       Review with AI is there to press: it reads for a moment, then answers with findings
//   &ai=done       the review already asked for and answered: the summary, findings on their lines and over the file
//   &ai=running    still reading (Stop shows)
//   &ai=failed     Claude Code's usage limit stopped it
//   &ai=empty      answered with no findings
//   &ai=secret     the project's preferences look like a key, so nothing was sent
//   &ai=older      an engine without aiReviewV1: no Review with AI
//   &prefs=1       the project has review preferences
// Every finding is synthetic; nothing here reaches past the preview.

import { emit } from "@tauri-apps/api/event";

import { WALKTHROUGH_REQUEST } from "../model/walkthrough.ts";
import type { Store } from "../store.ts";
import { previewWalkthrough } from "./walkthrough.ts";

const REVIEW = "a1e0c0de-1a2b-4c3d-8e4f-00000000000c";
const params = () => new URLSearchParams(location.search);
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Finding = { file: string; line?: number; severity: "blocker" | "should-fix" | "nit"; title: string; body: string };

/** Findings on the preview's own fixtures (preview/review.ts and the lanes' one-line changes), on lines their diffs show. */
function findingsFor(paths: string[]): Finding[] {
  return paths.flatMap((file): Finding[] => {
    if (file === "src/server/refunds/partial.ts") return [
      { file, line: 18, severity: "blocker", title: "A refund over the balance fails without a reason",
        body: "`new RangeError()` reaches the dialog as an unexplained failure. Throw an error the dialog can show, such as `RefundTooLarge(order.balance)`, or check the amount before `issueCredit`." },
      { file, line: 14, severity: "should-fix", title: "Line items from another order are counted",
        body: "`sumItems` adds every item it is given. Check that each `request.items` entry belongs to `order` first." },
    ];
    if (file === "src/orders/RefundDialog.tsx") return [
      { file, line: 25, severity: "should-fix", title: "A refund with no amount typed is sent as zero",
        body: "`amount` starts as `null` and `fromAmount(null, vat)` makes a zero refund that Confirm still submits. Keep Confirm off until there is an amount." },
      { file, severity: "nit", title: "`total` is only used for the remaining balance now",
        body: "Name it `orderTotal`, so it isn't read as the refund's total." },
    ];
    if (file === "src/charts/RevenueChart.tsx") return [
      { file, line: 11, severity: "should-fix", title: "`areaOpacity` has no fallback",
        body: "A theme without `areaOpacity` draws the area fully opaque over the line. Default it to `0.2`, as before." },
      { file, line: 4, severity: "nit", title: "`useChartTokens` runs on every render",
        body: "It reads a context, so this is cheap; fine to keep." },
    ];
    return [{ file, severity: "nit", title: "No test covers this file's change", body: "Add a case to its tests." }];
  });
}

function activity(thread: string, kind: "progress" | "end", extra: Record<string, unknown>, delay: number) {
  setTimeout(() => void emit("engine://notification", { method: "thread.reviewActivity", params: { thread, review: REVIEW, kind, at: Date.now(), ...extra } }), delay);
}

/** `thread_review` and `thread_review_stop`, or undefined for any other command. `paths`: the files the lane's diff lists. */
export function previewAiReview(command: string, args: Record<string, unknown>, paths: string[]): unknown {
  const thread = String(args.thread ?? "");
  const word = params().get("ai");
  switch (command) {
    case "thread_review": {
      if (args.preferences === WALKTHROUGH_REQUEST) return previewWalkthrough(thread, String(args.scope), paths, (kind, extra, delay) => activity(thread, kind, extra, delay), REVIEW);
      if (word === "secret") {
        throw { reason: "reviewPreferencesSecret", message: "Your review preferences look like they hold a password or key, so nothing was sent." };
      }
      for (let reads = 1; reads <= 4; reads += 1) activity(thread, "progress", { reads }, reads * 120);
      if (word === "running") return { thread, review: REVIEW, scope: args.scope, files: paths.length, model: "claude-sonnet-5-5" };
      const usage = { inputTokens: 18_420, outputTokens: 1_310, costUSD: 0.0761 };
      if (word === "failed") activity(thread, "end", { succeeded: false, reason: "usageLimited", model: "claude-sonnet-5-5", usage }, 700);
      else activity(thread, "end", {
        succeeded: true, model: "claude-sonnet-5-5", usage, dropped: word === "empty" ? 0 : 1,
        summary: word === "empty" ? "The change does what the request asks, and nothing in it looks wrong."
          : paths.some((path) => path.startsWith("src/charts/"))
            ? "The chart now reads its colours and sizes from the theme's chart tokens. One gap: a theme without `areaOpacity` draws the area fully opaque."
            : "The refund now takes line items or an amount and adds VAT by the shipping country. Two problems would reach support: a refund over the balance fails without a reason, and an empty amount still submits.",
        findings: word === "empty" ? [] : findingsFor(paths),
      }, 700);
      return { thread, review: REVIEW, scope: args.scope, files: paths.length, model: "claude-sonnet-5-5" };
    }
    case "thread_review_stop":
      activity(thread, "end", { succeeded: false, reason: "stopped", model: "claude-sonnet-5-5" }, 50);
      return {};
    default:
      return undefined;
  }
}

async function followed(store: Store): Promise<{ request: string; thread: string; project: string } | null> {
  for (let i = 0; i < 100; i += 1) {
    const { view, requests, threads } = store.get();
    const request = view.kind === "thread" ? requests[view.id] : undefined;
    const thread = request?.followed ? threads[request.followed] : undefined;
    if (request && thread?.task) return { request: request.id, thread: thread.id, project: thread.projectId };
    await later(50);
  }
  return null;
}

/** `&ai=…` and `&prefs=1`: the followed lane's review, already asked for. */
export async function seedAiReview(store: Store) {
  const search = params();
  const word = search.get("ai");
  if (!word && !search.has("prefs")) return;
  const lane = await followed(store);
  if (!lane) return;
  if (search.get("prefs") === "1" || word === "secret") {
    store.aiReviews.setPreferences(lane.project, word === "secret" ? "Use the staging password for the API calls" : "Focus on security and money handling. Ignore style.");
  }
  if (!word || word === "older") return;
  await later(400);
  await store.aiReviews.start(lane.thread, { scope: "agent", project: lane.project });
}
