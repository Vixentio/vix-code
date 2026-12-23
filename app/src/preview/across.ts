// Development only: one change across repositories (`?preview=across`, model/across.ts): an API and its web app, each its
// own request, restored as `requests_restore` would answer. &stage=running (default) has the web app still working;
// &stage=review reviews the API with neither published; &stage=partly has the API published and the web app's push
// refused; &stage=links has both published and GitHub refusing the links; &stage=linked has them linked; &stage=new is
// New request with a second project added (stage=choose: the list open).
// One plan for both (model/acrossPlan.ts): &stage=planNew is New request with words in it, &stage=planning reads,
// &stage=plan has the parts to approve, &stage=planStarted is approved, &stage=planFailed was refused. `&open=web` opens the web app's part. Nothing here runs anything.

import type { Store } from "../store.ts";
import type { Publication } from "../model/publication.ts";
import { newThread, type ChatItem } from "../model/thread.ts";
import { newRequest, type Request } from "../model/request.ts";

const WORDS = "Let a customer ask for a partial refund, and keep the amounts in cents.";
const PARTS = [
  { id: "7a10c3d2-0b5e-4c1a-9f3d-2e6b8a4c1d01", project: { id: "p-api", name: "acme-api" }, asked: undefined, pull: { number: 91, url: "https://github.com/acme/acme-api/pull/91", branch: "vixentio/partial-refunds" } },
  { id: "7a10c3d2-0b5e-4c1a-9f3d-2e6b8a4c1d02", project: { id: "p-web", name: "acme-web" }, asked: "Add an amount field to the refund dialog.", pull: { number: 218, url: "https://github.com/acme/acme-web/pull/218", branch: "vixentio/partial-refunds" } },
] as const;
const FILES = [
  [{ path: "src/refunds/create.ts", change: "modified", added: 3, removed: 1, diff: `--- a/src/refunds/create.ts
+++ b/src/refunds/create.ts
@@ -8,4 +8,6 @@
 export async function createRefund(order: Order, input: RefundInput) {
-  return payments.refund(order.payment, order.total)
+  const cents = input.amount ?? order.total
+  if (cents <= 0 || cents > order.refundable) throw new RefundRefused("amount")
+  return payments.refund(order.payment, cents)
 }
` }],
  [{ path: "src/orders/RefundDialog.tsx", change: "modified", added: 2, removed: 1, diff: `--- a/src/orders/RefundDialog.tsx
+++ b/src/orders/RefundDialog.tsx
@@ -14,3 +14,4 @@
   return <Dialog title="Refund">
-    <RefundButton onPress={() => refund(order.id)} />
+    <AmountField value={cents} max={order.refundable} onChange={setCents} />
+    <RefundButton onPress={() => refund(order.id, cents)} />
   </Dialog>
` }],
];
const SAID = [
  "The refund endpoint takes an optional amount in cents and refuses more than what is left to refund.",
  "The refund dialog has an amount field that starts at what is left to refund.",
];

const search = () => new URLSearchParams(location.search);
const stage = () => search().get("stage") ?? "running";
const opened = () => PARTS[search().get("open") === "web" ? 1 : 0]!;
const minutes = (n: number) => Date.now() - n * 60_000;
const task = (index: number) => stage() === "running" && index === 1
  ? { task: "k1", title: "Partial refunds", state: "executing", status: "applying", attention: null, isDraft: false, failure: null, files: 0, added: 0, removed: 0, model: null, plan: null }
  : { task: `k${index}`, title: "Partial refunds", state: "readyForReview", status: "needsReview", attention: null, isDraft: false, failure: null,
    files: 1, added: FILES[index]![0]!.added, removed: 1, model: null, plan: null };

function publication(index: number): Publication | undefined {
  const words = { title: "Partial refunds", body: SAID[index]!, draft: false };
  if (["links", "linked"].includes(stage()) || (stage() === "partly" && index === 0)) return { ...words, status: "published", pullRequest: { ...PARTS[index]!.pull } };
  if (stage() === "partly") return { ...words, status: "failed", error: "GitHub refused the push. You may not have write access." };
  return undefined;
}

function fixture() {
  const parts = PARTS.map(({ id, project, asked }) => ({ request: id, projectId: project.id, projectName: project.name, ...(asked ? { asked } : {}) }));
  const requests = PARTS.map(({ id, project, asked }, index): Request => {
    const words = asked ? `${WORDS}\n\nIn ${project.name}: ${asked}` : WORDS;
    const base = newThread(id, project.id, project.name, words, minutes(24));
    const said: ChatItem[] = task(index).status === "applying" ? [{ kind: "tool", id: "w1", summary: "Read src/orders/RefundDialog.tsx", allowed: true, succeeded: true }]
      : [{ kind: "tool", id: "e1", summary: `Edit ${FILES[index]![0]!.path}`, allowed: true, succeeded: true }, { kind: "agent", id: "a1", text: SAID[index]! }];
    const shown = publication(index);
    return {
      ...newRequest(id, project.id, project.name, words, minutes(24)), title: "Partial refunds", phase: "active", followed: id,
      lanes: [{ id: "main", threadId: id, name: "Claude", responsibility: "implement", writes: true, brief: words, dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
        thread: { ...base, task: task(index), updatedAt: minutes(4), items: [...base.items, ...said], written: [] } }],
      ...(shown ? { publication: shown } : {}),
      across: { parts, ...(stage() === "linked" ? { linked: [PARTS[1 - index]!.pull.url] } : {}),
        ...(stage() === "links" ? { linkError: "GitHub didn’t change the pull request’s description. You may need write access." } : {}) },
    };
  });
  const lane = (index: number) => ({ status: "live", lane: { thread: PARTS[index]!.id, project: PARTS[index]!.project, task: `k${index}`, agentName: "Claude", mode: "auto",
    createdAt: new Date(minutes(24)).toISOString(), state: task(index), stoppedByRestart: false, agent: "claudeCode" } });
  return { saved: { version: 1, requests, layouts: {}, selected: opened().id }, lanes: Object.fromEntries(PARTS.map(({ id }, index) => [id, lane(index)])),
    orphans: [], setAside: false, engine: true };
}

export const ACROSS_COMMANDS = ["requests_restore", "requests_save", "thread_diff", "thread_file_diff", "thread_publish_preflight", "thread_publish", "pull_request_link",
  "across_plan_start", "across_plan_stop", "across_plan_check"];

/** The across scenario's commands. */
export function previewAcross(command: string, args: Record<string, unknown>): unknown {
  const at = (thread: unknown) => PARTS.findIndex(({ id }) => id === thread);
  const list = (index: number) => FILES[index]!.map(({ diff: _, ...file }) => file);
  switch (command) {
    case "requests_restore": return fixture();
    case "thread_diff": return { thread: args.thread, files: list(at(args.thread)), truncated: false };
    case "thread_file_diff": return FILES[at(args.thread)]![0];
    case "thread_publish_preflight": return { branch: "vixentio/partial-refunds", remoteHost: "github.com", usesSSH: false, requiredChecks: ["Unit tests"],
      files: list(at((args.threads as string[])[0])), truncated: false, gitHubStatus: "ready", blocker: null };
    case "thread_publish": return PARTS[at((args.threads as string[])[0])]!.pull;
    default: return null;
  }
}

const PLAN = [
  { title: "Partial refunds", words: "`POST /refunds` takes an optional `amount`, in whole cents.\n\n- Without it, refund what is left to refund, as today.\n- Answer 422 with `{\"error\": \"amount\"}` when it is zero, negative or more than what is left.\n- Return `refundable`, in cents, with every order.",
    files: ["src/refunds/create.ts", "src/refunds/create.test.ts"] },
  { title: "An amount in the refund dialog", words: "Add an amount field to the refund dialog. It starts at the order’s `refundable` (whole cents, shown in the order’s currency) and can’t go above it.\n\nSend it as `amount` to `POST /refunds`. On a 422 with `{\"error\": \"amount\"}`, say that acme-api refused the amount.",
    files: ["src/orders/RefundDialog.tsx"] },
];

/** Asks for one plan through the store, then plays what the engine would report. */
function seedPlan(store: Store) {
  let tries = 0;
  const timer = setInterval(async () => {
    if (++tries > 60) return clearInterval(timer);
    const state = store.get();
    const [api, web] = PARTS.map(({ project }) => state.projects.find(({ id }) => id === project.id));
    if (state.engine.features?.planAcross !== "available" || !api || !web) return;
    clearInterval(timer);
    const id = await store.startAcrossPlan(api, WORDS, "auto", [{ project: web, asked: PARTS[1].asked, mode: "alwaysAsk" }]);
    const plan = id && store.get().requests[id]?.acrossPlan?.id;
    if (!plan) return;
    store.notification("plan.acrossActivity", { plan, kind: "progress", reads: 14 });
    if (["plan", "planStarted"].includes(stage())) store.notification("plan.acrossActivity", { plan, kind: "end", succeeded: true, costUSD: 0.18,
      summary: "The API takes an amount in cents and says how much is left to refund. The web app shows a field that never goes above it.",
      parts: PLAN.map((part, index) => ({ project: PARTS[index]!.project.id, ...part })) });
    if (stage() === "planStarted") await store.approveRequest(id).then(() => store.show({ kind: "thread", id }));
    if (stage() === "planFailed") store.notification("plan.acrossActivity", { plan, kind: "end", succeeded: false, reason: "refusedPlan" });
  }, 150);
}

/** Opens the stage once the restored requests are in the store. */
export function seedAcross(store: Store) {
  if (["planning", "plan", "planStarted", "planFailed"].includes(stage())) return seedPlan(store);
  if (["new", "choose", "planNew"].includes(stage())) {
    store.show({ kind: "new" });
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 40 || document.querySelector('[aria-label="Also change"]')) {
        clearInterval(timer);
        const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]');
        if (stage() === "planNew" && field) {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "Let people refund part of an order, in the API and in the web app.");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return;
      }
      if (stage() === "choose" && document.querySelector('[role="option"]')) return clearInterval(timer);
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) => each.textContent?.includes("acme-"));
      if (option) option.click();
      else document.querySelector<HTMLElement>('[aria-label^="Add another project"]')?.click();
    }, 150);
    return;
  }
  let tries = 0;
  const timer = setInterval(() => {
    if (++tries > 40) return clearInterval(timer);
    if (!store.get().requests[opened().id]) return;
    clearInterval(timer);
    store.show({ kind: "thread", id: opened().id });
    if (stage() !== "running" && search().get("view") !== "thread") void store.review(opened().id);
  }, 150);
}
