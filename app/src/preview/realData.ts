// Development only: the window with the data people really have (`?preview=realdata`), restored as `requests_restore`
// would after a restart. Eight projects, the first with a 40-character name and twelve requests: a 140-character title
// on an 80-character branch with a 30-character model id, a 300-character unbroken word in the person's bubble and in
// the agent's answer, and thirty tool rows in one turn (one with a 200-character path); the Diff tab and Review list
// forty files.
//   &rows=N        keeps the first N tool rows, so the words show above them
//   &select=failed opens the request whose start failed; =gone the one whose copy left this Mac; =ask one asking to
//                  run a command on the long path, its reason holding the 300-character word
//   &review=1      opens Review on the webhook request (ready for review, forty files)
//   &needs=25      adds 25 requests waiting for review and opens Needs you
//   &open=projects Settings › Projects with the eight projects; &open=new New request among them
// Nothing here runs anything.

import type { Store } from "../store.ts";
import { newThread, type ChatItem, type Thread } from "../model/thread.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";

export const LONG_PROJECT = "northwind-customer-billing-and-invoicing"; // 40
export const LONG_TITLE =
  "Let finance export each invoice, credit note and refund of a quarter as one signed archive, grouped by customer, with VAT totals per country"; // 140
export const LONG_BRANCH = "feature/quarterly-invoice-archive-export-with-signed-manifests-and-vat-totals-v2"; // 80
export const LONG_MODEL = "claude-sonnet-5-5-20261201-exp"; // 30
export const LONG_LANE = "Signed archive manifest writer and its verification commands"; // 60
export const LONG_WORD = "QuarterlyInvoiceArchiveManifestEntry".repeat(9).slice(0, 300); // 300, no break
export const LONG_PATH =
  "packages/billing/src/exports/quarterly/archive/manifest/signing/providers/hardware-security-module/adapters/" +
  "northwind-hsm-v2-beta/internal/generated/protocol/QuarterlyInvoiceArchiveManifestSignerV2.ts"; // 200

const PROJECTS = [
  { id: "p-long", name: LONG_PROJECT, root: `/Users/ada/code/${LONG_PROJECT}` },
  { id: "p-web", name: "acme-web", root: "/Users/ada/code/acme-web" },
  { id: "p-api", name: "acme-api", root: "/Users/ada/code/acme-api" },
  { id: "p-mobile", name: "acme-mobile", root: "/Users/ada/code/acme-mobile" },
  { id: "p-docs", name: "docs-site", root: "/Users/ada/code/docs-site" },
  { id: "p-ds", name: "design-system", root: "/Users/ada/code/design-system" },
  { id: "p-infra", name: "infra", root: "/Users/ada/code/infra" },
  { id: "p-data", name: "data-pipelines", root: "/Users/ada/code/data-pipelines" },
];

const id = (prefix: string, n: number) => `${prefix}-0b8c-4c1a-9f3e-${String(n).padStart(12, "0")}`;
const minutes = (n: number) => Date.now() - n * 60_000;

type Info = { task: string; title: string; state: string; status: string; attention: null; isDraft: false;
  failure: { code: string; message: string } | null; files: number; added: number; removed: number; model: string; plan: null };
const info = (task: string, state: string, status: string, title: string, files: number, added: number, removed: number,
  failure: Info["failure"] = null, model = "claude-sonnet-5-5"): Info =>
  ({ task, title, state, status, attention: null, isDraft: false, failure, files, added, removed, model, plan: null });

/** The twelve requests of the long project, newest first: [title, state, status, minutes ago]. */
const OTHERS: [string, string, string, number][] = [
  ["Retry failed webhook deliveries with backoff and show the last error on the delivery row", "readyForReview", "needsReview", 14],
  ["Fix rounding", "complete", "complete", 38],
  ["Add a dark theme to the customer portal's invoice page without changing the printed PDF", "executing", "applying", 52],
  ["Upgrade the PDF renderer", "readyForReview", "needsReview", 70],
  ["Explain why the March VAT report differs from the ledger by 0.02", "complete", "complete", 130],
  ["Rename customer_ref to customerReference across the API, the SDK and the fixtures", "interrupted", "needsReview", 200],
  ["Tests for the credit note email", "complete", "complete", 320],
  ["Speed up the customer search: it takes four seconds on accounts with ten thousand invoices", "readyForReview", "needsReview", 60 * 9],
  ["Remove the unused Stripe v1 client", "complete", "complete", 60 * 26],
];
const FAILED = id("5d1e7a40", 90);
const GONE = id("5d1e7a40", 91);
const LONG = id("5d1e7a40", 1);

function saved(request: string, thread: string, project: { id: string; name: string }, instruction: string, at: number,
  items: ChatItem[], task: Info, extra: Partial<Thread> = {}, lane: Partial<Lane> = {}): Request {
  const base: Thread = newThread(thread, project.id, project.name, instruction, at);
  const main: Lane = {
    id: "main", threadId: thread, name: "Claude", responsibility: "implement", writes: true, brief: instruction,
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, ...lane,
    thread: { ...base, task, updatedAt: at + 6 * 60_000, items: [...base.items, ...items.map((item, i) => ({ at: at + (i + 1) * 4_000, ...item }))], written: [], ...extra },
  };
  return { ...newRequest(request, project.id, project.name, instruction, at), title: task.title, phase: "active", followed: thread, lanes: [main] };
}

/** Thirty steps of one turn, as an agent that reads its way through a large module does; the 200-character path among them. */
function thirtyTools(): ChatItem[] {
  const verbs = ["Read", "Read", "Search", "Read", "Edit"];
  const files = ["src/exports/quarterly/index.ts", "src/exports/quarterly/archive.ts", "“signManifest” in packages/billing",
    "src/vat/countries.ts", "src/exports/quarterly/manifest.ts"];
  const rows: ChatItem[] = Array.from({ length: 28 }, (_, i) => ({
    kind: "tool", id: `t${i}`, summary: `${verbs[i % 5]} ${files[i % 5]}`, allowed: true, succeeded: true, durationMs: 200 + i * 37,
  }));
  rows.splice(6, 0, { kind: "tool", id: "tlong", summary: `Edit ${LONG_PATH}`, allowed: true, succeeded: true, durationMs: 1400 });
  rows.push({ kind: "tool", id: "trun", summary: `Run pnpm vitest run ${LONG_PATH}`, allowed: true });
  return rows;
}

function fixture() {
  const long = PROJECTS[0]!;
  const longTask = info("k1", "executing", "applying", LONG_TITLE, 40, 1260, 214, null, LONG_MODEL);
  const first = saved(id("8a2f0c11", 1), LONG, long, LONG_TITLE, minutes(6), [
    { kind: "agent", id: `${LONG}:agent:1`, text: "I’ll write the archive per customer and sign one manifest for the quarter." },
    { kind: "turn", id: `${LONG}:turn:1`, thread: LONG, number: 1 },
    { kind: "you", id: `${LONG}:you:1`, text: `Also keep the manifest entry type named exactly ${LONG_WORD} so the auditors' tool can read it.` },
    { kind: "agent", id: `${LONG}:agent:2`, text: `I’ll keep \`${LONG_WORD}\` as the entry type and write the manifest beside the archive. ${LONG_WORD}` },
    ...thirtyTools().slice(0, Number(new URLSearchParams(location.search).get("rows") ?? 30)),
  ], longTask, { branch: LONG_BRANCH }, { model: LONG_MODEL });
  const others = OTHERS.map(([title, state, status, ago], i) => {
    const thread = id("5d1e7a40", 10 + i);
    const done = state !== "executing";
    return saved(id("8a2f0c11", 10 + i), thread, long, title, minutes(ago), [
      { kind: "agent", id: `${thread}:agent:1`, text: done ? "Done. The tests pass." : "Working through the invoice page’s styles." },
      { kind: "tool", id: `${thread}:t1`, summary: "Read src/portal/InvoicePage.tsx", allowed: true, succeeded: true },
    ], info(`k${10 + i}`, state, status, title, i + 1, 12 * (i + 1), 3 * i), { branch: i % 3 ? "main" : LONG_BRANCH });
  });
  const failed = saved(id("8a2f0c11", 90), FAILED, long, "Move the invoice numbering to a per-country sequence", minutes(3), [
    { kind: "notice", id: "n1", tone: "failed", text: `Claude Code couldn't start: the folder ${LONG_PATH.split("/").slice(0, 6).join("/")} isn't readable.` },
  ], info("k90", "failed", "failed", "Move the invoice numbering to a per-country sequence", 0, 0, 0,
    { code: "agentFailed", message: "Claude Code couldn't start in this folder." }), { branch: "main" });
  const gone = saved(id("8a2f0c11", 91), GONE, long, "Move the archive tests to vitest", minutes(60 * 30), [
    { kind: "agent", id: `${GONE}:agent:1`, text: "Moved the archive tests to vitest." },
  ], info("k91", "readyForReview", "needsReview", "Move the archive tests to vitest", 4, 52, 61), {}, { gone: "copy" });
  // &select=ask: an agent asks to run a command on the 200-character path, with a 300-character word in its reason.
  const ASK = id("5d1e7a40", 92);
  const ask = saved(id("8a2f0c11", 92), ASK, long, "Run the archive tests on the signer", minutes(9), [
    { kind: "agent", id: `${ASK}:agent:1`, text: "The signer has its own tests; I’ll run them before changing it." },
  ], { ...info("k92", "awaitingPermission", "applying", "Run the archive tests on the signer", 0, 0, 0), attention: "permission" } as unknown as Info,
  { branch: LONG_BRANCH });
  // One request in each other project, so all eight show in the tree with something in them.
  const elsewhere = PROJECTS.slice(1).map((project, i) => {
    const thread = id("5d1e7a40", 50 + i);
    return saved(id("8a2f0c11", 50 + i), thread, project, `Tidy the ${project.name} README`, minutes(60 * (2 + i)), [
      { kind: "agent", id: `${thread}:agent:1`, text: "Done." },
    ], info(`k${50 + i}`, "complete", "complete", `Tidy the ${project.name} README`, 1, 4, 2), { branch: "main" });
  });
  // &needs=N: N more requests in acme-web, each finished and waiting for review, so Needs you lists that many.
  const needs = Math.min(40, Number(new URLSearchParams(location.search).get("needs") ?? 0) || 0);
  const waiting = Array.from({ length: needs }, (_, i) => {
    const thread = id("5d1e7a40", 200 + i);
    const title = i === 0 ? LONG_TITLE : `${OTHERS[i % OTHERS.length]![0]} (${i + 1})`;
    return saved(id("8a2f0c11", 200 + i), thread, PROJECTS[1]!, title, minutes(20 + i * 17), [
      { kind: "agent", id: `${thread}:agent:1`, text: "Done. It waits for your review." },
    ], info(`k${200 + i}`, "readyForReview", "needsReview", title, 1 + (i % 4), 6 * (i + 1), i), { branch: "main" });
  });
  const requests = [first, failed, ask, ...others, gone, ...elsewhere, ...waiting];
  const live = (request: Request) => {
    const lane = request.lanes[0]!;
    const thread = lane.thread!;
    if (lane.gone) return [lane.threadId, { status: "gone", missing: "copy" }];
    return [lane.threadId, { status: "live", lane: { thread: lane.threadId, project: { id: request.projectId, name: request.projectName },
      task: thread.task!.task, agentName: "Claude", mode: "auto", createdAt: new Date(request.createdAt).toISOString(),
      state: thread.task, stoppedByRestart: thread.task!.state === "interrupted", branch: thread.branch,
      ...(lane.threadId === ASK ? { question: { id: "q1", summary: `Claude Code wants to run \`pnpm vitest run ${LONG_PATH}\``,
        reason: `Always Ask asks before every command. It names ${LONG_WORD}.`, offersAlwaysAllow: true } } : {}) } }];
  };
  const select = new URLSearchParams(location.search).get("select");
  const selected = select === "failed" ? failed.id : select === "gone" ? gone.id : select === "ask" ? ask.id : first.id;
  return {
    saved: { version: 1, requests, layouts: {}, selected },
    lanes: Object.fromEntries(requests.map(live)),
    orphans: [], setAside: false, engine: true,
  };
}

/** Forty files, the first on the 200-character path. */
function fortyFiles() {
  const dirs = ["src/exports/quarterly", "src/vat", "src/customers", "tests/exports", "packages/billing/src"];
  return Array.from({ length: 40 }, (_, i) => {
    const path = i === 0 ? LONG_PATH : `${dirs[i % 5]}/${["archive", "manifest", "totals", "country", "signer"][i % 5]}${i}.ts`;
    const added = 8 + ((i * 7) % 40);
    const removed = (i * 3) % 11;
    const lines = Array.from({ length: 4 }, (_, n) => `+export const ${["entry", "total", "rate", "sign"][n]}${i} = ${LONG_WORD.slice(0, 60)}${n}`);
    return { path, change: i % 6 ? "modified" : "created", added, removed,
      diff: `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${lines.length} @@\n${lines.join("\n")}\n` };
  });
}

/** The commands `?preview=realdata` answers, or undefined for any other. */
export function previewRealData(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "requests_restore":
      return fixture();
    case "requests_save":
    case "thread_archive":
      return command === "thread_archive" ? { ok: true } : undefined;
    case "projects_list":
      return PROJECTS;
    case "thread_diff":
    case "thread_file_diff":
    case "thread_request_diff": {
      const files = fortyFiles();
      if (command !== "thread_file_diff") return { thread: args.thread, files: files.map(({ diff: _, ...file }) => file), truncated: false };
      const file = files.find((f) => f.path === args.path) ?? files[0]!;
      return { path: file.path, diff: file.diff, added: file.added, removed: file.removed };
    }
    default:
      return undefined;
  }
}

export async function seedRealData(store: Store) {
  const open = new URLSearchParams(location.search).get("open");
  if (open === "projects") {
    // `&measure=1`: from New request to Settings › Projects (eight folders, one group), timed to its first paint on
    // <html data-paint-ms>, as preview/pages.ts times Tasks and Automations.
    if (new URLSearchParams(location.search).get("measure") !== "1") { store.show({ kind: "settings", section: "projects" }); return; }
    store.show({ kind: "new" });
    setTimeout(() => {
      const start = performance.now();
      store.show({ kind: "settings", section: "projects" });
      requestAnimationFrame(() => setTimeout(() => { document.documentElement.dataset.paintMs = (performance.now() - start).toFixed(1); }, 0));
    }, 1500);
    return;
  }
  if (open === "new") { store.show({ kind: "new" }); return; }
  if (new URLSearchParams(location.search).get("select") === "ask") {
    // The question as the engine sends it while the agent waits.
    await new Promise((resolve) => setTimeout(resolve, 300));
    store.notification("thread.question", { thread: id("5d1e7a40", 92), question: "q1",
      summary: `Claude Code wants to run \`pnpm vitest run ${LONG_PATH}\``,
      reason: `Always Ask asks before every command. It names ${LONG_WORD}.`, offersAlwaysAllow: true });
    return;
  }
  if (new URLSearchParams(location.search).has("needs")) {
    store.show({ kind: "asks" });
    return;
  }
  if (new URLSearchParams(location.search).get("review") === "1") {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await store.review(id("8a2f0c11", 10));
  }
}
