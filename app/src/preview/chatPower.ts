// Development only: the chat's power features over any preview with a local lane, by address.
//   &chat=work     the followed lane's to-do list (three of five done), a subagent working and a background command
//                  (&background=1: the agent says how its commands go, one still running with its Stop, one stopped)
//   &chat=queue    three queued follow-ups (Send all now, drag and ⌥↑/⌥↓ to reorder); &chat=work,queue for both
//   &chat=mention  `@` typed in the composer: the lane’s files, a terminal’s output and the to-do list (&at=ref: `@Ref`)
//   &chat=quote    words selected in the agent's message: Quote in message over the composer
//   &chat=meter    the context and token figures open (&context=62|84|97: how full; without it, not reported;
//                  &tokens=none: an agent that reports no tokens). &chat=quiet: closed
//   &chat=comment  a diff comment sent to the agent: your words, then its line in a fenced block, in your own bubble
//   &slash=open|filtered|empty|args|shell   `/` command list in New request (`&page=new`) or a lane (&sq=query)
//   &page=search&q=refund   Search sessions, with matches from the window and from disk (more in sessionSearch.ts)
// Rust's answers are mocked here: `lane_files`, `slash_commands_list`, `slash_command_read`, `terminal_tabs`, `thread_usage` and `requests_search`.

import { commentGuidance } from "../model/diffComment.ts";
import type { Store } from "../store.ts";
import { previewSearchView } from "./sessionSearch.ts";

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const params = () => new URLSearchParams(location.search);
const chat = () => new Set((params().get("chat") ?? "").split(",").filter(Boolean));

async function until<T>(find: () => T | null | undefined, tries = 100): Promise<T | null> {
  for (let i = 0; i < tries; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}

const FILES = [
  "src/orders/RefundDialog.tsx", "src/orders/refunds.ts", "src/orders/RefundDialog.test.tsx", "src/orders/OrderRow.tsx",
  "src/api/refunds.ts", "src/api/payments.ts", "src/lib/money.ts", "src/lib/tax-rates.ts", "README.md", "package.json",
  "docs/refund policy.md", "src/components/Button.tsx",
];

const SCROLLBACK = [
  "\x1b[2m$\x1b[0m npm test -- refunds", "", " \x1b[32m✓\x1b[0m src/orders/refunds.test.ts (6 tests) 41ms",
  " \x1b[31m✗\x1b[0m src/orders/RefundDialog.test.tsx > shows the partial amount", "   Expected: \"$12.50\"", "   Received: \"$12.5\"",
  "", " Test Files  1 failed | 1 passed (2)", "      Tests  1 failed | 6 passed (7)", "",
].join("\r\n");

const SLASH_COMMANDS: Record<string, { id: string; name: string; description: string; argumentHint: string | null; source: "project" | "user"; kind: "command" | "skill"; body: string; hasShell?: boolean }[]> = {
  claudeCode: [
    { id: "00000000-0000-4000-a000-00000000c001", name: "frontend:audit", description: "Check components for tokens, contrast, and keyboard reach", argumentHint: "[path]", source: "project", kind: "command", body: "Audit $ARGUMENTS for UI token compliance, contrast, and keyboard navigation." },
    { id: "00000000-0000-4000-a000-00000000c002", name: "review", description: "Review staged changes for edge cases and missing tests", argumentHint: "[scope]", source: "project", kind: "command", body: "Review $ARGUMENTS carefully for edge cases, security boundaries, and missing tests." },
    { id: "00000000-0000-4000-a000-00000000c003", name: "release:notes", description: "Draft release notes from commits since the last tag", argumentHint: "[version]", source: "project", kind: "command", body: "Recent tags:\n!`git tag --sort=-creatordate | head -n 5`\n\nDraft release notes for $ARGUMENTS.", hasShell: true },
    { id: "00000000-0000-4000-a000-00000000c004", name: "design-tokens", description: "Verify UI spacing, surface tokens, and typography rules", argumentHint: null, source: "project", kind: "skill", body: "Verify that every component uses packages/ui tokens and follows the typography scale." },
    { id: "00000000-0000-4000-a000-00000000c005", name: "daily", description: "Summarize today’s commits and open pull requests", argumentHint: null, source: "user", kind: "command", body: "Summarize today’s commits and list open pull requests that need review." },
    { id: "00000000-0000-4000-a000-00000000c006", name: "explain-diff", description: "Walk through the branch diff file by file", argumentHint: "[branch]", source: "user", kind: "skill", body: "Walk through the changes on $ARGUMENTS file by file, noting any risks." },
  ],
  codex: [
    { id: "00000000-0000-4000-a000-00000000d001", name: "refactor-module", description: "Refactor a module while keeping public exports stable", argumentHint: "[path]", source: "project", kind: "skill", body: "Refactor $ARGUMENTS without breaking any public exports or existing tests." },
    { id: "00000000-0000-4000-a000-00000000d002", name: "pre-commit-check", description: "Check types, tests, and formatting before finishing", argumentHint: null, source: "user", kind: "skill", body: "Run typecheck and unit tests and summarize any remaining issues." },
  ],
  gemini: [
    { id: "00000000-0000-4000-a000-00000000e001", name: "git:summary", description: "Summarize recent commits in plain English", argumentHint: "[args]", source: "project", kind: "command", body: "Summarize {{args}} in plain English." },
    { id: "00000000-0000-4000-a000-00000000e002", name: "docs-sync", description: "Update documentation to match recent code changes", argumentHint: null, source: "project", kind: "skill", body: "Compare the changed files against docs/ and update any outdated sections." },
  ],
  opencode: [
    { id: "00000000-0000-4000-a000-00000000f001", name: "ship", description: "Check formatting, tests, and prepare changes", argumentHint: "[branch]", source: "project", kind: "command", body: "Verify tests and formatting for $ARGUMENTS." },
  ],
};

/** Rust's answers for the chat's features, or undefined for any other command. */
export function previewChatPower(command: string, a: Record<string, unknown>): unknown {
  if (command === "slash_commands_list") {
    if (params().get("slash") === "empty") return { items: [], truncated: false };
    const agent = String(a.agent ?? "claudeCode");
    const list = SLASH_COMMANDS[agent] ?? [];
    return {
      items: list.map(({ body: _b, hasShell: _s, ...item }) => item),
      truncated: false,
    };
  }
  if (command === "slash_command_read") {
    const id = String(a.id ?? "");
    for (const list of Object.values(SLASH_COMMANDS)) {
      const found = list.find((item) => item.id === id);
      if (found) return { id: found.id, body: found.body, hasShell: !!found.hasShell, truncated: false };
    }
    return null;
  }
  if (command === "lane_files") {
    const query = String(a.query ?? "").toLowerCase();
    const files = FILES.filter((path) => !query || path.toLowerCase().includes(query))
      .sort((x, y) => Number(!x.split("/").at(-1)!.toLowerCase().startsWith(query)) - Number(!y.split("/").at(-1)!.toLowerCase().startsWith(query)) || x.length - y.length);
    return { files, total: FILES.length, truncated: false };
  }
  if (command === "terminal_tabs" && chat().has("mention")) {
    return [{ id: "tab-1", title: "tests", state: "open", scrollback: SCROLLBACK }];
  }
  if (command === "thread_usage" && (chat().size || params().get("page") === "search")) {
    if (params().get("tokens") === "none") return { thread: a.thread, turns: 1, invocations: [{ step: "execute", startedAt: Date.now() - 60_000 }], costUSD: null, agent: "claude" };
    // &context=<percent>: how full the conversation is, as an agent that says it would; without it, not reported.
    const full = Number(params().get("context"));
    return {
      ...(full > 0 ? { context: { usedTokens: Math.round(2_000 * full), windowTokens: 200_000 } } : {}),
      thread: a.thread, turns: 2, activeMs: 312_000, costUSD: 0.84, agent: "claude",
      inputTokens: 18_240, outputTokens: 6_410, cacheReadTokens: 412_800, cacheWriteTokens: 31_200,
      invocations: [
        { step: "execute", startedAt: Date.now() - 400_000, durationMs: 180_000, model: "claude-sonnet", costUSD: 0.5, inputTokens: 10_100, outputTokens: 4_000, cacheReadTokens: 250_000, cacheWriteTokens: 20_000 },
        { step: "refine", startedAt: Date.now() - 120_000, durationMs: 132_000, model: "claude-sonnet", costUSD: 0.34, inputTokens: 8_140, outputTokens: 2_410, cacheReadTokens: 162_800, cacheWriteTokens: 11_200 },
      ],
    };
  }
  return undefined;
}

let seeded: Store | null = null;

/** `requests_search` for the preview: two earlier messages "on disk" in the window's lanes. */
export function previewDiskSearch(query: string): unknown {
  const store = seeded;
  if (!store || params().get("found") === "none") return { results: [], truncated: false };
  const words = query.toLowerCase();
  const results: unknown[] = [];
  for (const request of Object.values(store.get().requests)) {
    for (const lane of request.lanes.slice(0, 2)) {
      const earlier = [
        { kind: "agent", id: `${lane.threadId}:agent:early`, text: `Before the ${query} change, partial refunds rounded to whole cents in two places.` },
        { kind: "you", id: `${lane.threadId}:you:early`, text: `Keep the ${query} rules from last week's review.` },
      ];
      earlier.forEach((item, position) => {
        if (item.text.toLowerCase().includes(words)) results.push({ thread: lane.threadId, position, kind: item.kind, id: item.id, at: request.createdAt - 86_400_000, snippet: item.text });
      });
    }
  }
  return { results: results.slice(0, 4), truncated: false };
}

function followedThread(store: Store): string | null {
  const { view, requests, threads } = store.get();
  if (view.kind !== "thread") return null;
  const thread = requests[view.id]?.followed;
  return thread && threads[thread] && !threads[thread]!.cloud ? thread : null;
}

function type(field: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.setSelectionRange(text.length, text.length);
  field.dispatchEvent(new Event("select", { bubbles: true }));
}

export async function seedChatPower(store: Store) {
  seeded = store;
  const search = params();
  if (search.get("page") === "search") {
    await later(300);
    const { view, order } = store.get();
    store.show(previewSearchView(view.kind === "thread" ? view.id : order[0]));
    return;
  }
  const slashMode = search.get("slash");
  if (slashMode) {
    const isNew = search.get("page") === "new";
    const selector = isNew ? 'textarea[aria-label="Request"]' : 'textarea[aria-label="Message to the agent"]';
    if (!isNew) {
      await until(() => followedThread(store));
      await later(500);
    } else {
      await later(400);
    }
    const field = await until(() => document.querySelector<HTMLTextAreaElement>(selector));
    if (field) {
      field.focus();
      const typed = slashMode === "filtered"
        ? `/${search.get("sq") ?? "aud"}`
        : slashMode === "args"
          ? "/rev"
          : slashMode === "shell"
            ? "/release"
            : "/";
      type(field, typed);
      if (slashMode === "args" || slashMode === "shell") {
        await later(250);
        const option = await until(() => document.querySelector<HTMLElement>('[role="listbox"] [role="option"]'));
        if (option) option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        if (slashMode === "shell") {
          await later(200);
          const insertBtn = await until(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Insert"));
          insertBtn?.click();
        }
      }
    }
    return;
  }
  const wanted = chat();
  if (!wanted.size) return;
  const thread = await until(() => followedThread(store));
  if (!thread) return;
  // After the lane's own script has started it.
  await later(700);
  const at = Date.now();
  if (wanted.has("work") || wanted.has("mention")) {
    store.notification("thread.activity", { thread, kind: "tool", id: "todo-1", text: "Update its plan", at: at - 50_000 });
    store.notification("thread.activity", { thread, kind: "detail", id: "todo-1", at: at - 50_000, todos: [
      { text: "Read how refunds are totalled today", status: "completed" },
      { text: "Round partial refunds to the cent in refunds.ts", status: "completed" },
      { text: "Show the partial amount in RefundDialog", status: "completed" },
      { text: "Fix the failing RefundDialog test", status: "inProgress" },
      { text: "Run the refund tests again", status: "pending" },
    ] });
    store.notification("thread.activity", { thread, kind: "toolFinished", id: "todo-1", succeeded: true, durationMs: 4 });
  }
  if (wanted.has("work")) {
    store.notification("thread.activity", { thread, kind: "tool", id: "sub-1", text: "Use Task", at: at - 74_000 });
    store.notification("thread.activity", { thread, kind: "detail", id: "sub-1", at: at - 74_000, subagent: { name: "Explore", description: "Find every place that formats a refund amount" } });
    for (const [id, text, done] of [["sub-1-a", "Search src", true], ["sub-1-b", "Read src/orders/RefundDialog.tsx", true], ["sub-1-c", "Read src/server/refunds/partial.ts", false]] as const) {
      store.notification("thread.activity", { thread, kind: "tool", id, text, at: at - 60_000 });
      store.notification("thread.activity", { thread, kind: "subagentStep", id, subagentCall: "sub-1" });
      if (id === "sub-1-a") store.notification("thread.activity", { thread, kind: "detail", id, search: { pattern: "formatRefund" } });
      if (done) store.notification("thread.activity", { thread, kind: "toolFinished", id, succeeded: true, durationMs: 320 });
    }
    store.notification("thread.activity", { thread, kind: "tool", id: "sub-0", text: "Use Task", at: at - 200_000 });
    store.notification("thread.activity", { thread, kind: "detail", id: "sub-0", at: at - 200_000, subagent: { name: "general-purpose", description: "Check how tax-rates.ts rounds" } });
    store.notification("thread.activity", { thread, kind: "toolFinished", id: "sub-0", succeeded: true, durationMs: 41_300 });
    store.notification("thread.activity", { thread, kind: "subagentReport", id: "sub-0", text: "`tax-rates.ts` rounds **half up** to the cent, once per line." });
    store.notification("thread.activity", { thread, kind: "tool", id: "bg-1", text: "Run npm run dev", at: at - 120_000 });
    store.notification("thread.activity", { thread, kind: "detail", id: "bg-1", at: at - 120_000, background: { command: "npm run dev -- --port 5180" } });
    store.notification("thread.activity", { thread, kind: "toolFinished", id: "bg-1", succeeded: true, durationMs: 210 });
    // &background=1: the agent says how its commands go, so the one that runs has a Stop.
    if (params().has("background")) {
      store.notification("thread.activity", { thread, kind: "background", id: "bg-1", state: "running" });
      store.notification("thread.activity", { thread, kind: "detail", id: "bg-2", at: at - 90_000, background: { command: "npm test -- --watch refunds" } });
      store.notification("thread.activity", { thread, kind: "background", id: "bg-2", state: "running" });
      store.notification("thread.activity", { thread, kind: "background", id: "bg-2", state: "stopped" });
    }
  }
  if (wanted.has("queue")) {
    store.queue.add(thread, "Also keep the old rounding behind a flag for one release.");
    store.queue.add(thread, "Then run the refund tests once more and tell me which snapshots changed.");
    store.queue.add(thread, "Finally, write a short note for the changelog.");
  }
  if (wanted.has("mention")) {
    const field = await until(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to the agent"]'));
    if (field) { field.focus(); type(field, params().get("at") === "ref" ? "Look at @Ref" : "Look at @"); }
  }
  if (wanted.has("quote")) {
    const message = await until(() => [...document.querySelectorAll<HTMLElement>("li[data-quote] .md-talk")].at(-1));
    if (message) {
      const range = document.createRange();
      range.selectNodeContents(message);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    }
  }
  if (wanted.has("comment")) {
    const text = commentGuidance("Round this to the cent before it's shown, as refunds.ts does.",
      { path: "src/orders/RefundDialog.tsx", line: 42, side: "new", text: "  const shown = formatMoney(refund.total / 100);" });
    if (text) await store.steer(thread, text);
  }
  if (wanted.has("meter")) {
    const meter = await until(() => document.querySelector<HTMLElement>('summary:has(+ [aria-label="Context and tokens"], + [aria-label="Tokens this lane used"])'));
    meter?.click();
  }
}
