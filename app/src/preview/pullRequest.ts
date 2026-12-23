// Development only: a pull request's page (`?preview=tasks&open=pull`), with Rust's gh commands answered here.
//   &pr=failing (default)  a failing check, conflicts with main, changes requested, two open review threads
//   &pr=ready              everything green and approved: Merge is offered
//   &pr=behind|protected   GitHub accepts or refuses an update
//   &pr=draft              mark ready for review or convert back to draft
//   &pr=conflict           conflicts with main and nothing else; with &followup=working&merge=marked the agent is
//                          resolving them, with &followup=done&merge=done no marker is left
//   &pr=merged             merged, with Archive the request
//   &pr=long               a long description (headings, lists, a task list, code, a table, a picture, machine leftovers),
//                          twenty-five comments, bots and agents among the people, three checks failing out of fourteen
//   &pr=empty              no description, no comments, no reviewers, no checks
//   &pr=reader             everything green, but gh's person may only read: GitHub refuses a merge and a review request
//   &log=1                 the failing check's log open
//   &ship=…                Keep it moving (`SHIPS`): on, conflict, publishing, fix, ready, paused, question, and each stop:
//                          rounds, same, pushed, asked, unmapped, signedout, markers
//   &merge=ask             the merge sheet open (needs &pr=ready)
//   &queue=on|in           the base merges through a merge queue (best with &pr=ready); in: this one is in it, third;
//                          &merge=ask opens the sheet
//   &stack=…               pull requests that build on each other (best with &pr=ready), here and in Review: lower (one
//                          builds on this), upper (this builds on #127), merged (#127 was merged; the move is offered),
//                          moved (moved to main after a squash), closed, several, cycle, gone (the base was deleted),
//                          fork, others (someone else's), alone; &stack=refused with a move GitHub refuses
//   &press=next|move       "Start the next request on this one" or the move pressed
//   &deploys=ready|running|failed   deployments of the newest commit; &deploys=unread when GitHub doesn't say
//   &norequest=1           opened from a project's list: no request here published it
//   &gh=signedout          gh isn't signed in
//   &host=git.acme.test    the project is on a company's own GitHub (also in Tasks and Review)
// &open=review opens the published request's Review instead: the review comments on their diff lines.

import type { ConversationItem, PageCheck, PageCommit, PageMore, PullPage, ReviewThread } from "../model/pullPage.ts";
import type { Beside, PullStack } from "../model/pullStack.ts";
import type { Ship, ShipRound } from "../model/shipIt.ts";
import type { Store } from "../store.ts";

const params = () => new URLSearchParams(location.search);
const HEAD = "4f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const PREVIEW_CONFLICTS = ["src/refunds/amount.ts", "src/orders/totals.ts"];
export const PREVIEW_HOST = params().get("host") ?? "github.com";
export const PREVIEW_REPO = `https://${PREVIEW_HOST}/acme/web`;
export const PREVIEW_PULL = `${PREVIEW_REPO}/pull/128`;

/** `&merge=marked|done`: main merged into the lane's copy, as the engine's preflight says it. */
export function previewMerge() {
  const merge = params().get("merge");
  if (merge !== "marked" && merge !== "done") return undefined;
  return { branch: "main", commit: "b".repeat(40), conflicts: merge === "marked" ? [...PREVIEW_CONFLICTS] : [] };
}

let draft: boolean | undefined;
let updated = false;
let moved = false;
let queued: boolean | undefined;

const LOWER = "vixentio/refund-amounts-0009";
const OWN = "vixentio/partial-refunds-0001";

/** `&stack=…`: where #128 is among the pull requests that build on each other. */
function previewStack(url: string): PullStack {
  const word = params().get("stack") ?? "alone";
  const number = Number(url.split("/").at(-1));
  const beside = (n: number, title: string, change: Partial<Beside>): Beside => ({ number: n, url: `${PREVIEW_REPO}/pull/${n}`, title, state: "open", base: "main", head: LOWER, ...change });
  const lower = (change: Partial<Beside> = {}) => beside(127, "Keep refund amounts in cents", change);
  const upper = beside(131, "Keyboard focus on the date picker", { base: OWN, head: "vixentio/keyboard-focus-on-0003", state: "draft" });
  const stack: PullStack = { number, state: params().get("pr") === "merged" ? "merged" : params().get("pr") === "draft" ? "draft" : "open", base: "main", head: OWN,
    headSha: updated ? "b".repeat(40) : HEAD, defaultBranch: "main", fork: false, mine: true, baseGone: false, below: null, above: [], more: 0, started: null, carries: null };
  if (word === "moved" || moved) return { ...stack, started: lower({ state: "merged" }), carries: true };
  const onLower = { ...stack, base: LOWER };
  switch (word) {
    case "lower": return { ...stack, above: [upper] };
    case "several": return { ...stack, above: [upper, beside(132, "Refund notes in the audit log", { base: OWN, head: "vixentio/refund-notes-0010" })] };
    case "upper": return { ...onLower, below: lower() };
    case "merged": case "refused": return { ...onLower, below: lower({ state: "merged" }) };
    case "closed": return { ...onLower, below: lower({ state: "closed" }) };
    case "cycle": return { ...onLower, below: lower({ base: OWN }), above: [lower({ base: OWN })] };
    case "gone": return { ...onLower, baseGone: true };
    case "fork": return { ...stack, fork: true };
    case "others": return { ...stack, mine: false };
    default: return stack;
  }
}

const LONG_BODY = `<!-- Thanks for the pull request! Fill in every section below. -->
## Why

Support can only refund a whole order today. For EU orders with several items that means refunding everything and asking the customer to **buy the rest again**. Last month that happened 312 times.

## What changes

This lets support refund part of an order, by item or by amount, from the order page.

- **By item:** choose the lines and how many of each. Shipping stays out unless you tick it.
- **By amount:** enter any amount up to what is left on the order.
- VAT is refunded in proportion, per rate, and the credit note lists each rate.
  - Mixed baskets (food and books in Germany, for example) keep their rates apart.
  - Rounding is half to even on the total, not per line.
- Refunds over the order total are refused before anything reaches the payment provider.

### How the amount is worked out

\`\`\`ts
export function partialRefund(order: Order, picked: Line[]): Money {
  const net = sum(picked.map((line) => line.net * line.quantity));
  const vat = picked.map((line) => share(line.vat, line.quantity));
  return roundHalfEven(net + sum(vat));
}
\`\`\`

| Case | Before | Now |
| --- | --- | --- |
| One item of three | Whole order | That item and its VAT |
| €5 goodwill | Not possible | €5, VAT in proportion |
| Over the total | Failed at the provider | Refused on the page |

![The refund dialog with two lines chosen](https://github.com/user-attachments/assets/7f0c-refund-dialog.png)

## Still to do

- [x] Refund by item
- [x] Refund by amount
- [x] Credit note with one line per VAT rate
- [ ] Keyboard focus moves to the amount when the dialog opens
- [ ] Translate the two new messages

## How to try it

1. Open an EU order with at least two items on staging.
2. Press **Refund**, choose one item and one unit.
3. Check the credit note: it lists the item, its VAT rate and the amount.

> Finance asked for the old full refund to stay exactly as it is, so that path is untouched and its tests didn’t change.

<details><summary>Numbers from staging</summary>

240 refunds, no difference to finance’s own sheet.

</details>

Closes #97.

---

🤖 Generated with [Claude Code](https://claude.com/claude-code)

Co-Authored-By: Claude <noreply@anthropic.com>
<!-- pr-size: L -->`;

const said = (author: string, minutes: number, body: string): ConversationItem => ({ kind: "comment", author, at: ago(minutes), body });
const reviewed = (author: string, minutes: number, state: ConversationItem["state"], body: string): ConversationItem => ({ kind: "review", author, at: ago(minutes), state, body });

const LONG_TALK: ConversationItem[] = [
  said("vercel", 2870, "<!-- [vc]: #x -->\nThe latest updates on your projects.\n\n| Name | Status |\n| --- | --- |\n| web | Ready |"),
  said("codecov", 2868, "## Codecov report\n\nPatch coverage is **94.2%** with 6 lines missing."),
  said("grace", 2700, "Thanks for picking this up. Can we keep the old full-refund path untouched?"),
  said("ada", 2690, "Yes, it stays as it is. The new code only runs when you pick lines or type an amount."),
  said("grace", 2684, "Perfect."),
  said("mira", 1560, "I tried it on staging with a mixed basket: two books at 7% and a mug at 19%. The credit note had both rates. 🎉"),
  said("mira", 1558, "One thing: the dialog opens with the focus on **Cancel**. It should be on the amount."),
  said("ada", 1500, "Added to the list. I’ll do it here, it’s small."),
  reviewed("linus", 1460, "changesRequested", "Two things before this goes in: the rounding, and the \`amount\` check. Details on the lines."),
  said("ada", 1445, "On it."),
  said("claude", 1300, "Both are fixed in \`8c1d2e3\`:\n\n- The total is rounded half to even, once.\n- An amount above what is left is refused before the call."),
  said("linus", 1210, "The rounding looks right now. What happens when an order was refunded in part already?"),
  said("ada", 1200, "The amount left is read again on the server, so the second refund is held to it:\n\n\`\`\`ts\nconst left = order.total - order.refunded;\nif (amount > left) throw new RefundTooLarge(left);\n\`\`\`"),
  said("linus", 1190, "Good."),
  said("jonas-from-finance", 400, "Finance is happy with the numbers. Can the credit note say “Partial refund” in its title? Our export filters on it."),
  said("ada", 380, "It does now."),
  said("vercel", 220, "web: Ready"),
  said("codecov", 218, "Patch coverage is **96.8%**."),
  said("grace", 160, "Who writes the help article?"),
  said("mira", 150, "I will. Draft tomorrow."),
  said("grace", 145, "Thank you!"),
  reviewed("grace", 90, "approved", "The full refund is untouched, and support will love this."),
  said("linus", 40, "The API tests fail on the last commit, looks like the rounding test still expects the old value."),
  said("ada", 22, "Yes, I changed the rule but not the test. Fixing."),
  said("mira", 6, "While you’re there: the two new messages still need a German translation. I can send you the words."),
];

const LONG_THREADS: ReviewThread[] = [
  { path: "src/refunds/amount.ts", line: 42, side: "new", resolved: true, outdated: false,
    code: ["   const net = sum(picked.map((line) => line.net));", "-  return Math.round(net + vat);", "+  return roundHalfEven(net + vat);"], comments: [
      { id: 601, author: "linus", at: ago(1462), body: "Round half to even here, or a 0.005 refund turns into a cent." },
      { id: 602, author: "ada", at: ago(1440), body: "Good catch, I’ll ask the agent." }] },
  { path: "src/refunds/RefundDialog.tsx", line: 18, side: "new", resolved: false, outdated: false,
    code: ["   const [amount, setAmount] = useState(\"\");", "+  const submit = () => refund(order.id, Number(amount));"], comments: [
      { id: 603, author: "linus", at: ago(1461), body: "An \`amount\` above the order total should be refused before the API call." },
      { id: 604, author: "ada", at: ago(1190), body: "The server refuses it now. Do you want it in the dialog too?" },
      { id: 605, author: "linus", at: ago(38), body: "Yes please, the message comes too late otherwise." }] },
  { path: "src/refunds/creditNote/lines/vatRates.ts", line: 7, side: "new", resolved: false, outdated: false,
    code: ["+export const byRate = (lines: Line[]) => groupBy(lines, (line) => line.vatRate);"], comments: [
      { id: 606, author: "mira", at: ago(30), body: "Are the rates sorted anywhere? The credit note listed 19% before 7%." }] },
  { path: "src/refunds/legacy.ts", line: null, side: "old", resolved: true, outdated: true, comments: [
    { id: 607, author: "grace", at: ago(2650), body: "Is this still used?" }] },
];

const commit = (sha: string, minutes: number, title: string, ...authors: string[]): PageCommit =>
  ({ sha: sha.padEnd(40, "0"), title, at: ago(minutes), authors: authors.map((name) => (name === "Claude" ? { login: null, name } : { login: name, name: null })) });

/** Invented pictures: skin, hair, shirt and background. Someone here has none, so a page shows both. */
const PORTRAITS: Record<string, [string, string, string, string]> = {
  ada: ["#e8b48f", "#3b2a24", "#4f6bd8", "#cfe0f5"], linus: ["#f0c9a8", "#c98a3b", "#2f7d5b", "#f3e3c4"], grace: ["#8d5a3c", "#1d1715", "#d9643a", "#f6d5cc"],
};

function portrait(login: string): string | null {
  const look = PORTRAITS[login];
  const canvas = document.createElement("canvas");
  const draw = canvas.getContext("2d");
  if (!look || !draw) return null;
  canvas.width = canvas.height = 96;
  const [skin, hair, shirt, back] = look;
  const round = (color: string, x: number, y: number, r: number) => { draw.fillStyle = color; draw.beginPath(); draw.arc(x, y, r, 0, Math.PI * 2); draw.fill(); };
  draw.fillStyle = back;
  draw.fillRect(0, 0, 96, 96);
  round(hair, 48, 39, 23);
  round(shirt, 48, 98, 34);
  round(skin, 48, 45, 18);
  return canvas.toDataURL("image/png");
}

/** What GitHub says of the people, the size and the events, for each scene. */
function previewMore(scenario: string): PageMore {
  const long = scenario === "long";
  const files = [
    { path: "src/refunds/RefundDialog.tsx", change: "added" as const, added: 214, removed: 0 }, { path: "src/refunds/amount.ts", change: "modified" as const, added: 96, removed: 41 },
    { path: "src/refunds/amount.test.ts", change: "modified" as const, added: 88, removed: 6 }, { path: "src/refunds/creditNote/lines/vatRates.ts", change: "added" as const, added: 47, removed: 0 },
    { path: "src/refunds/legacy.ts", change: "removed" as const, added: 0, removed: 38 }, { path: "src/orders/totals.ts", change: "modified" as const, added: 12, removed: 9 }];
  const few = files.slice(1, 4);
  return {
    viewer: "ada", canMerge: scenario !== "reader", bots: long ? ["vercel", "codecov"] : [], pictures: Object.keys(PORTRAITS), createdAt: ago(long ? 2880 : 200),
    mergedAt: scenario === "merged" ? ago(14) : null, mergedBy: scenario === "merged" ? "linus" : null, closedAt: scenario === "merged" ? ago(14) : null,
    changes: long ? { count: 14, added: 482, removed: 131, files } : { count: few.length, added: 231, removed: 47, files: few },
    commits: long ? { count: 6, list: [
      commit("1f0e2d3", 2882, "Refund by item", "ada", "Claude"), commit("2a9b8c7", 2881, "Refund by amount", "ada", "Claude"), commit("3b8c7d6", 1700, "Credit note with one line per VAT rate", "ada"),
      commit("8c1d2e3", 1302, "Round half to even, refuse too much", "Claude"), commit("9d2e3f4", 390, "Title the credit note “Partial refund”", "ada"), commit("4f2a9c1", 50, "Sort the VAT rates", "ada")] }
      : { count: 2, list: [commit("1f0e2d3", 205, "Refund by item and by amount", "ada", "Claude"), commit("4f2a9c1", 70, "Refuse refunds over the total", "Claude")] },
  };
}

const check = (name: string, result: PageCheck["result"] = "passing", job: number | null = null): PageCheck => ({ name, result, url: null, job });

/** The scenes that say more, or less, than the usual page. */
function scene(scenario: string): Partial<PullPage> {
  switch (scenario) {
    case "long": return {
      title: "Let support refund part of an EU order, by item or by amount, with VAT in proportion", body: LONG_BODY, conversation: LONG_TALK, threads: LONG_THREADS,
      mergeable: "mergeable", mergeState: "blocked", review: "changesRequested", reviewers: ["priya", "payments"], conflictFiles: null,
      checks: [check("Refund API tests", "failing", 45), check("Browser tests / refund dialog", "failing", 46), check("Bundle size", "failing"), check("Preview deploy", "running"), check("Visual diff", "running"),
        ...["Type check", "Lint", "Unit tests", "Build", "Licences", "Links", "Migrations", "Storybook"].map((name) => check(name)), check("Release notes", "skipped")],
    };
    case "empty": return { title: "Fix typo", body: "", conversation: [], threads: [], reviewers: [], checks: [], review: "none" };
    default: return {};
  }
}

export function previewPullPage(url: string): PullPage {
  const scenario = params().get("pr") ?? "failing";
  if (params().get("gh") === "signedout") throw { reason: "ghSignedOut", message: "Sign in to GitHub with gh to see live status" };
  const behind = !updated && (scenario === "behind" || scenario === "protected");
  const isDraft = draft ?? scenario === "draft";
  const conflict = scenario === "conflict";
  const ready = scenario !== "failing" && !conflict;
  // In Review the diff shown is the chart lane's: the comments sit on its lines.
  const onDiff = params().get("open") === "review";
  const [first, second] = onDiff ? ["src/charts/RevenueChart.tsx", "src/charts/RevenueChart.tsx"] : ["src/refunds/amount.ts", "src/refunds/RefundDialog.tsx"];
  const number = Number(url.split("/").at(-1));
  return {
    url, number, title: "Partial refunds for EU orders", state: scenario === "merged" ? "merged" : isDraft ? "draft" : "open", author: "ada",
    body: "Lets support refund part of an order: choose items or enter an amount.\n\n- VAT is refunded in proportion\n- Refunds over the order total are refused\n\nCloses #97.",
    base: previewStack(url).base, defaultBranch: "main", head: OWN, headSha: updated ? "b".repeat(40) : HEAD,
    mergeable: ready ? "mergeable" : "conflicting", mergeState: behind ? "behind" : isDraft ? "draft" : ready ? "clean" : "dirty", review: ready || conflict ? "approved" : "changesRequested",
    checks: [
      { name: "Refund API tests", result: ready || conflict ? "passing" : "failing", url: `${PREVIEW_REPO}/actions/runs/123/job/45`, job: ready || conflict ? null : 45 },
      { name: "Type check", result: "passing", url: null, job: null },
      { name: "Lint", result: "passing", url: null, job: null },
      { name: "Preview deploy", result: "skipped", url: null, job: null },
    ],
    checksUnknown: false,
    conversation: [
      { kind: "comment", author: "grace", at: ago(180), body: "Thanks for picking this up. Can we keep the old full-refund path untouched?" },
      { kind: "review", author: "linus", at: ago(95), state: ready || conflict ? "approved" : "changesRequested",
        body: ready || conflict ? "Looks good now." : "Two things before this goes in: the rounding, and the `amount` check. Details on the lines." },
    ],
    threads: [
      { path: first, line: onDiff ? 5 : 42, side: "new", resolved: ready || conflict, outdated: false,
        code: ["   const net = sum(picked.map((line) => line.net));", "-  return Math.round(net + vat);", "+  return Math.round((net + vat) * 100) / 100;"], comments: [
        { id: 501, author: "linus", at: ago(95), body: "Round half to even here, or a 0.005 refund turns into a cent." },
        { id: 502, author: "ada", at: ago(60), body: "Good catch, I’ll ask the agent." },
      ] },
      { path: second, line: onDiff ? 10 : 18, side: "new", resolved: ready || conflict, outdated: false,
        code: ["+  const submit = () => refund(order.id, Number(amount));"], comments: [
        { id: 503, author: "linus", at: ago(94), body: "An `amount` above the order total should be refused before the API call." },
      ] },
      { path: "src/refunds/legacy.ts", line: null, side: "old", resolved: true, outdated: true, comments: [
        { id: 504, author: "grace", at: ago(170), body: "Is this still used?" },
      ] },
    ],
    reviewers: ready || conflict ? [] : ["grace"],
    methods: { squash: true, merge: true, rebase: false }, autoMergeAllowed: true, autoMerge: null,
    conflictFiles: ready ? null : PREVIEW_CONFLICTS,
    ...previewMore(scenario), ...scene(scenario),
  };
}

const LOG = `── Run npm test
> web@1.4.0 test
> vitest run src/refunds

 FAIL  src/refunds/amount.test.ts > partial refund > rounds half to even
AssertionError: expected 10.01 to be 10 // Object.is equality

- Expected
+ Received

- 10
+ 10.01

 ❯ src/refunds/amount.test.ts:31:22

 Test Files  1 failed | 6 passed (7)
      Tests  1 failed | 48 passed (49)
Error: Process completed with exit code 1.`;

/** `&deploys=…`: what GitHub reports deployed from the newest commit. */
function previewDeployments() {
  const word = params().get("deploys");
  if (word === "unread") throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." };
  const state = word === "running" ? "deploying" : word === "failed" ? "failed" : "ready";
  return { sha: updated ? "b".repeat(40) : HEAD, deployments: !word ? [] : [
    { id: 71, environment: "Preview", state, host: "web-git-partial-refunds-acme.example.com", at: ago(12) },
    { id: 70, environment: "Preview: storybook", state: "ready", host: "storybook-128.acme.example", at: ago(14) },
    { id: 69, environment: "Docs", state: "waiting", host: null, at: ago(14) },
  ] };
}

/** Rust's pull request commands, or undefined for any other. */
export function previewPullCommand(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "pull_request_change":
      if (args.action === "update") {
        if (params().get("pr") === "protected") throw { reason: "ghRefused", message: "GitHub couldn’t update the branch. It may be protected, you may need write access, or someone pushed a new commit. Refresh to check." };
        updated = true;
      } else draft = args.action === "draft";
      return null;
    case "thread_merge_base":
      return { state: "merged", branch: "main", commit: "b".repeat(40), unpublished: 0,
        conflicts: params().get("pr") === "conflict" ? [{ thread: (args.threads as string[])[0], files: PREVIEW_CONFLICTS }] : [] };
    case "pull_request_writers": return (args.logins as string[]).filter((login) => login !== "stranger");
    case "pull_request_picture": return portrait(String(args.login));
    case "pull_request_page": return previewPullPage(String(args.url));
    case "pull_request_stack": return previewStack(String(args.url));
    case "pull_request_queue": {
      const word = params().get("queue");
      return { on: !!word, queued: (queued ?? word === "in") ? { place: queued ? 4 : 3, state: queued ? "waiting" : "checking" } : null };
    }
    case "pull_request_queue_add": queued = true; return { place: 4, state: "waiting" };
    case "pull_request_queue_remove": queued = false; return null;
    case "pull_request_deployments": return previewDeployments();
    case "pull_request_open_deployment": return null;
    case "pull_request_retarget":
      if (params().get("stack") === "refused") throw { reason: "ghRefused", message: "GitHub didn’t move the pull request. You may need write access, or the branch may be gone. Refresh to check." };
      moved = true;
      return null;
    case "pull_request_check_log": return { text: LOG, truncated: true };
    case "pull_request_merge":
      if (params().get("pr") === "reader") throw { reason: "ghRefused", message: "GitHub refused the merge. You may need write access." };
      return { base: previewStack(String(args.url)).base, auto: !!args.auto };
    case "pull_request_request_reviewers":
      if (params().get("pr") === "reader") throw { reason: "ghRefused", message: "GitHub couldn’t ask for the review. Check the names, and that you may ask." };
      return null;
    case "pull_request_comment": case "pull_request_reply": case "pull_request_disable_auto_merge":
      return null;
    default: return undefined;
  }
}

const FIRST: ShipRound = { reason: "1 failing check, 2 open review comments", result: "Still open: conflicts with main", commit: "8c1d2e3f" + "0".repeat(32),
  files: [{ path: "src/refunds/amount.ts", from: null, change: "modified", added: 14, removed: 6 }, { path: "src/refunds/amount.test.ts", from: null, change: "modified", added: 22, removed: 0 }],
  turn: { thread: "", number: 2 } };
const MERGED: ShipRound = { reason: "conflicts with main", result: "Still open: 1 failing check", commit: "5b7a9d02" + "0".repeat(32),
  files: PREVIEW_CONFLICTS.map((path, index) => ({ path, from: null, change: "modified" as const, added: 9 - index * 4, removed: 3 })), turn: { thread: "", number: 3 } };
const LAST: ShipRound = { reason: "1 failing check", result: "Still open: 1 failing check", commit: "e41c0f7a" + "0".repeat(32),
  files: [{ path: "src/refunds/amount.ts", from: null, change: "modified", added: 3, removed: 3 }], turn: { thread: "", number: 4 } };
const now = (reason: string, result = "With the agent"): ShipRound => ({ reason, result });

/** `&ship=…`: what Keep it moving says, in the watcher's own words (model/shipIt.ts). */
const SHIPS: Record<string, Pick<Ship, "phase" | "words" | "history"> & Partial<Ship>> = {
  on: { phase: "working", words: "Round 2 of 3 sent to the agent: 1 failing check.", history: [FIRST, now("1 failing check")] },
  conflict: { phase: "working", words: "Round 2 of 3: the agent is resolving 2 files that conflict with main.", history: [FIRST, now("conflicts with main")] },
  publishing: { phase: "publishing", words: "Checking round 2 before publishing…", history: [FIRST, now("conflicts with main")] },
  fix: { phase: "waiting", words: "Round 1 is done. Publish it in Review to add the fix to the pull request.", history: [now("1 failing check")],
    settings: { publishRounds: false, mergeWhenReady: false, method: "squash" } },
  ready: { phase: "ready", words: "Ready to merge.", history: [FIRST, { ...MERGED, result: "Nothing left open" }] },
  paused: { phase: "paused", words: "Paused, continue? 1 of 3 rounds used.", history: [{ ...FIRST, result: "Pushed. Waiting for checks" }] },
  question: { phase: "waiting", words: "Waiting for your answer: Run npm install?", history: [now("1 failing check")] },
  rounds: { phase: "stopped", words: "Stopped after 3 rounds. Still open: 1 failing check.", history: [FIRST, MERGED, LAST] },
  same: { phase: "stopped", words: "Stopped: Refund API tests failed the same way twice.", history: [FIRST, LAST] },
  pushed: { phase: "stopped", words: "Stopped: someone else pushed to this branch. Review the new commit, then turn it on again.", history: [FIRST, now("1 failing check", "Not pushed")] },
  asked: { phase: "stopped", words: "Stopped: a comment from linus asks to stop.", history: [FIRST] },
  unmapped: { phase: "stopped", words: "Stopped: linus requested changes without pointing to a line. Read the review, then tell the agent what to change.", history: [FIRST] },
  signedout: { phase: "stopped", words: "Stopped: GitHub sign-in failed. Sign in with gh, then turn it on again.", history: [FIRST] },
  markers: { phase: "stopped", words: "Stopped: conflict markers are still in src/refunds/amount.ts.", history: [FIRST, now("conflicts with main", "Not pushed")] },
};

const click = (label: string) => setTimeout(() => {
  [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)?.click();
}, 1200);

function pressStack() {
  const press = params().get("press");
  if (press === "next") click("Start the next request on this one");
  if (press === "move") click(`Move from ${LOWER} to main`);
}

/** Opens the page, and the state the query names. */
export function seedPullPage(store: Store, request: string) {
  const search = params();
  store.show({ kind: "pull", url: PREVIEW_PULL, request: search.get("norequest") === "1" ? null : request });
  const ship = SHIPS[search.get("ship") ?? ""];
  if (ship) {
    const thread = store.get().requests[request]?.lanes[0]?.threadId ?? "";
    store.ships.show({
      url: PREVIEW_PULL, request, expectedHead: HEAD, settings: { publishRounds: true, mergeWhenReady: false, method: "squash" },
      steeredAt: null, misses: 0, checkedAt: Date.now(), ...ship,
      rounds: ship.history.length, history: ship.history.map((round) => (round.turn ? { ...round, turn: { ...round.turn, thread } } : round)),
    });
  }
  pressStack();
  if (search.get("pr") === "protected") click("Update branch");
  if (search.get("resolve") === "1") click("Resolve with the agent");
  if (search.get("log") === "1") click("Show log");
  if (search.get("merge") === "ask") click(search.get("queue") ? "Add to the merge queue" : "Merge");
}

/** A cloud run's pull request (`?preview=cloudreview&state=published&open=pull`): `&ship=1` turns Keep it moving on, and
 *  the real watcher says what it finds. `&rounds=1`: the server offers cloud rounds, and `&ship=rounds` turns them on. */
export async function seedCloudPull(store: Store, request: string) {
  const thread = store.get().requests[request]?.lanes[0]?.threadId;
  if (!thread) return;
  await store.followPullRequest(thread);
  const url = store.get().threads[thread]?.cloud?.pullRequest?.url;
  if (!url) return;
  store.show({ kind: "pull", url, request });
  const cloudRounds = params().get("ship") === "rounds";
  if (cloudRounds || params().get("ship") === "1") store.ships.start(url, request, { mergeWhenReady: false, method: "squash", cloudRounds }, HEAD);
}

/** The published request's Review, with GitHub's review comments on its diff lines (`&open=review`). */
export function seedPullReview(store: Store, request: string) {
  void store.review(request);
  pressStack();
}
