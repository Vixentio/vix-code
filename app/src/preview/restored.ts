// Development only: the window after a restart (`?preview=restored`). Rust's request store answers three saved requests
// and the engine's lanes, as `requests_restore` would: one whose agent the restart stopped (Resume), one waiting for
// review, one whose copy is gone from this Mac (&remove=1 opens Remove request's confirmation for it). &select=review
// or &select=gone opens that request instead of the stopped one; &held=1 gives the stopped one a held queue;
// &earlier=N gives it N earlier messages on disk, read back a page at a time as you scroll up (&earlier=fails: its
// read fails). Nothing here runs anything.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";
import { newThread, type ChatItem, type Thread } from "../model/thread.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";

const STOPPED = "5d1e7a40-0b8c-4c1a-9f3e-6a2b7c8d9e01";
const REVIEW = "5d1e7a40-0b8c-4c1a-9f3e-6a2b7c8d9e02";
const GONE = "5d1e7a40-0b8c-4c1a-9f3e-6a2b7c8d9e03";
const REQUESTS = { stopped: "8a2f0c11-3b4d-4e5f-8a6b-7c8d9e0f1a01", review: "8a2f0c11-3b4d-4e5f-8a6b-7c8d9e0f1a02", gone: "8a2f0c11-3b4d-4e5f-8a6b-7c8d9e0f1a03" };
// &published=2: two requests published earlier (their pull requests open), which fold behind the project's "n more".
const PUBLISHED = [
  { request: "8a2f0c11-3b4d-4e5f-8a6b-7c8d9e0f1a04", thread: "5d1e7a40-0b8c-4c1a-9f3e-6a2b7c8d9e04", title: "Empty state for the orders table", number: 412 },
  { request: "8a2f0c11-3b4d-4e5f-8a6b-7c8d9e0f1a05", thread: "5d1e7a40-0b8c-4c1a-9f3e-6a2b7c8d9e05", title: "Keyboard focus on the date picker", number: 409 },
];

const minutes = (n: number) => Date.now() - n * 60_000;
const earlierCount = () => {
  const word = new URLSearchParams(globalThis.location?.search ?? "").get("earlier");
  return word === "fails" ? 600 : Math.max(0, Math.min(50_000, Number(word) || 0));
};
const info = (task: string, state: string, status: string, title: string, files: number, added: number, removed: number) =>
  ({ task, title, state, status, attention: null, isDraft: false, failure: null, files, added, removed, model: "claude-sonnet-5-5", plan: null });

function saved(id: string, thread: string, instruction: string, at: number, items: ChatItem[], task: ReturnType<typeof info>): Request {
  const base: Thread = newThread(thread, "p-web", "acme-web", instruction, at);
  const lane: Lane = {
    id: "main", threadId: thread, name: "Claude", responsibility: "implement", writes: true, brief: instruction,
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
    thread: { ...base, task, updatedAt: at + 6 * 60_000, items: [...base.items, ...items], written: [] },
  };
  return { ...newRequest(id, "p-web", "acme-web", instruction, at), phase: "active", followed: thread, lanes: [lane] };
}

function fixture() {
  const stoppedTask = info("k1", "executing", "applying", "Partial refunds for EU orders", 3, 34, 6);
  const stopped = saved(REQUESTS.stopped, STOPPED,
    "Let support refund part of an EU order. Pick items or an amount, recompute VAT and email a credit note.", minutes(42), [
      { kind: "agent", id: `${STOPPED}:agent:1`, text: "I’ll add a partial refund endpoint beside the full one, then compute VAT per line from the shipping country." },
      { kind: "tool", id: "s1", summary: "Read src/server/refunds/full.ts", allowed: true, succeeded: true },
      { kind: "tool", id: "s2", summary: "Edit src/server/refunds/partial.ts", allowed: true, succeeded: true },
      { kind: "tool", id: "s3", summary: "Edit src/server/refunds/routes.ts", allowed: true, succeeded: true },
      { kind: "agent", id: `${STOPPED}:agent:5`, text: "The endpoint is in place. Next I’ll round each line’s VAT the way the invoices do." },
      { kind: "tool", id: "s4", summary: "Edit src/server/vat/rounding.ts", allowed: true },
    ], stoppedTask);
  const reviewTask = info("k2", "readyForReview", "needsReview", "Filter tests for the reports page", 1, 24, 0);
  const review = saved(REQUESTS.review, REVIEW, "Add tests for the filters on the reports page", minutes(95), [
    { kind: "agent", id: `${REVIEW}:agent:1`, text: "Added tests for the date and status filters. They pass." },
    { kind: "tool", id: "r1", summary: "Edit src/reports/filters.test.ts", allowed: true, succeeded: true },
    { kind: "tool", id: "r2", summary: "Run pnpm test reports", allowed: true, succeeded: true },
  ], reviewTask);
  const gone = saved(REQUESTS.gone, GONE, "Move the chart tests to vitest", minutes(60 * 26), [
    { kind: "agent", id: `${GONE}:agent:1`, text: "Moved the chart tests to vitest and removed the old jest config." },
  ], info("k3", "readyForReview", "needsReview", "Chart tests on vitest", 4, 52, 61));
  const lane = (thread: string, task: ReturnType<typeof info>, extra: Record<string, unknown> = {}) => ({
    status: "live", lane: { thread, project: { id: "p-web", name: "acme-web" }, task: task.task, agentName: "Claude", mode: "auto",
      createdAt: new Date(minutes(42)).toISOString(), state: task, stoppedByRestart: false, ...extra },
  });
  const count = Math.min(PUBLISHED.length, Number(new URLSearchParams(globalThis.location?.search ?? "").get("published") ?? 0) || 0);
  const published = PUBLISHED.slice(0, count).map(({ request, thread, title, number }, i) => {
    const task = info(`p${i}`, "complete", "complete", title, 2, 18, 4);
    const done = saved(request, thread, title, minutes(60 * (30 + i)), [
      { kind: "agent", id: `${thread}:agent:1`, text: "Done. The change is published." },
    ], task);
    return { ...done, publication: { status: "published", title, body: "", draft: false,
      pullRequest: { number, url: `https://github.com/acme/web/pull/${number}`, branch: `vixentio/published-${number}` } } } as Request;
  });
  // &tr=off|sent (teamReview.ts): the request waiting for review is Acme's, shared from this computer.
  if (["off", "sent", "rule"].includes(new URLSearchParams(globalThis.location?.search ?? "").get("tr") ?? "")) {
    review.localTeam = { share: "11111111-1111-4111-8111-111111111111", project: "p-web", teamTitle: "Acme", name: "acme-web", status: "shared" };
  }
  // &earlier=N: the stopped lane is a long run whose earlier messages are on disk (lane_history.rs).
  const earlier = earlierCount();
  if (earlier) stopped.lanes[0]!.thread = { ...stopped.lanes[0]!.thread!, earlier };
  // &held=1: the stopped lane had two follow-ups queued when Vix Code quit; they come back held.
  if (new URLSearchParams(globalThis.location?.search ?? "").get("held") === "1") {
    stopped.lanes[0]!.queued = { held: null, items: [
      { id: "q1", text: "Round each line’s VAT the way the invoices do, then add a test for a three-item order.", at: minutes(12) },
      { id: "q2", text: "Email the credit note with the refunded lines listed.", at: minutes(11) },
    ] };
  }
  return {
    saved: { version: 1, requests: [stopped, review, gone, ...published], layouts: {}, selected: REQUESTS.stopped },
    lanes: {
      ...Object.fromEntries(published.map((request, i) => [request.lanes[0]!.threadId,
        lane(request.lanes[0]!.threadId, info(`p${i}`, "complete", "complete", request.title, 2, 18, 4))])),
      [STOPPED]: lane(STOPPED, { ...stoppedTask, state: "interrupted", status: "needsReview" }, { stoppedByRestart: true }),
      [REVIEW]: lane(REVIEW, reviewTask),
      [GONE]: { status: "gone", missing: "copy" },
    },
    orphans: [],
    setAside: false,
    engine: true,
  };
}

const unified = (path: string, lines: string[]) => `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${lines.length} @@\n${lines.join("\n")}\n`;
const DIFFS: Record<string, { path: string; change: string; added: number; removed: number; diff: string }[]> = {
  [STOPPED]: [
    { path: "src/server/refunds/partial.ts", change: "created", added: 22, removed: 0,
      diff: unified("src/server/refunds/partial.ts", ["+export function refundTotal(order, items) {", "+  const tax = VatTable.forCountry(order.shippingCountry)", "+  return items.reduce((sum, item) => sum + tax.gross(item.amount), 0)", "+}"]) },
    { path: "src/server/refunds/routes.ts", change: "modified", added: 4, removed: 1,
      diff: unified("src/server/refunds/routes.ts", [" router.post(\"/refunds\", fullRefund)", "+router.post(\"/refunds/partial\", partialRefund)"]) },
    { path: "src/server/vat/rounding.ts", change: "modified", added: 8, removed: 5,
      diff: unified("src/server/vat/rounding.ts", ["-  return cents", "+  return Math.round(cents)"]) },
  ],
  [REVIEW]: [
    { path: "src/reports/filters.test.ts", change: "created", added: 24, removed: 0,
      diff: unified("src/reports/filters.test.ts", ["+test(\"filters by date\", () => {", "+  expect(filter(rows, { from: \"2026-12-01\" })).toHaveLength(3)", "+})"]) },
  ],
};

const notify = (method: string, params: Record<string, unknown>) => void emit("engine://notification", { method, params });

/** The restore commands for `?preview=restored`, or undefined for any other command. */
export function previewRestored(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "requests_restore":
      return fixture();
    case "requests_save":
      return undefined;
    case "thread_resume": {
      const thread = String(args.thread);
      setTimeout(() => {
        notify("thread.task", { thread, ...info("k1", "executing", "applying", "Partial refunds for EU orders", 3, 34, 6) });
        notify("thread.activity", { thread, kind: "narration", text: "Picking up where I stopped: rounding each line’s VAT." });
      }, 60);
      return { ok: true };
    }
    case "thread_archive":
      return { ok: true };
    case "requests_history": {
      // Rust's page: the items just before `before`, oldest first, and where the first one is.
      if (new URLSearchParams(location.search).get("earlier") === "fails") throw { reason: "historyUnavailable", message: "Vix Code couldn't read this lane's earlier messages." };
      const before = Math.min(Number(args.before) || 0, earlierCount());
      const from = Math.max(0, before - 200);
      const items: ChatItem[] = Array.from({ length: before - from }, (_, i) => from + i).map((n) => n % 3 === 2
        ? { kind: "tool", id: `early-${n}`, summary: `Read src/server/refunds/step${n}.ts`, allowed: true, succeeded: true }
        : { kind: "agent", id: `${STOPPED}:early:${n}`, text: `Earlier step ${n + 1}: checking how refunds round VAT on line ${n + 1}.` });
      return new Promise((resolve) => setTimeout(() => resolve({ items, from }), 250));
    }
    case "thread_diff":
    case "thread_file_diff": {
      const files = DIFFS[String(args.thread)];
      if (!files) throw { reason: "threadNotFound", message: "That thread isn't running here." };
      if (command === "thread_diff") return { thread: args.thread, files: files.map(({ diff: _, ...file }) => file), truncated: false };
      const file = files.find((f) => f.path === args.path) ?? files[0]!;
      return { path: file.path, diff: file.diff, added: file.added, removed: file.removed };
    }
    default:
      return undefined;
  }
}

export function seedRestored(store: Store) {
  const params = new URLSearchParams(location.search);
  const select = params.get("select");
  if (select === "review") store.show({ kind: "thread", id: REQUESTS.review });
  if (select === "review" && params.get("tr")) void store.review(REQUESTS.review);
  if (select === "gone" || params.get("remove") === "1") store.show({ kind: "thread", id: REQUESTS.gone });
  if (params.get("remove") === "1") store.askRemove(REQUESTS.gone);
}
