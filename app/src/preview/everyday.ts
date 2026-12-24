// Development only: the small things people use every hour, over any preview with a project, by address.
// &everyday=history   what was sent before in this project: the composer's Earlier messages list, open
//                     (&q=… types words into it); &everyday=recall presses ↑ in the empty box
// &everyday=overlap   another lane and a teammate's run change a file the open lane changes (?preview=threads, or
//                     ?preview=teamthread for a teammate's run)
// &everyday=todo      drafts in To do (?preview=tasks&tab=board)
// &everyday=disk      Settings › Workspaces › Disk (?preview=workspaces); &sheet=1 opens the clean-up
// &everyday=running   dev servers and commands of two lanes, the status bar's list open (?preview=threads)
// &everyday=markup    a pasted picture marked up: a box, an arrow, words and a covered area (?preview=threads);
//                     &done=1 presses Done, so the composer holds the marked copy
// &everyday=replies   an agent's reply with diagrams and math, one diagram that can't be drawn and one that tries to
//                     link, script and load (?preview=threads); &part=2 for the second half
// &everyday=writing   an agent's reply as it's written, word by word (?preview=threads); &hold=1 stops before its end
// &everyday=name      New request with a name and its branch; &menu=1 opens the Project menu with "No project (scratch)"
// &everyday=scratch   New request in the scratch project
// &everyday=pictures  a changed picture in the diff, before and now; &file=new, &file=pdf, &file=video or
//                     &file=html (&refused=1 for a page that can't open),
//                     &wide=1 in Review
// Nothing here reaches past the preview.

import type { Store } from "../store.ts";
import { pasteScreenshot } from "./attachments.ts";

const search = () => new URLSearchParams(location.search);
const word = () => search().get("everyday");
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(find: () => T | null | undefined, tries = 100): Promise<T | null> {
  for (let i = 0; i < tries; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}

/** Types into a field as a person does, so React hears it. */
function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

const SENT = [
  "Bump the date library and fix what breaks",
  "The CSV export drops the last row when a filter is on. Find out why, then add a test for it.",
  "Rename OrderRow to OrderLine everywhere",
  "Make the revenue chart use the theme's chart tokens",
  "Add a rate limit to the export endpoint: 30 a minute for each team, with the 429 headers we already send",
  "Fix the login redirect for people who open a deep link",
];

/** Commands these screens answer, or undefined for any other. */
export function previewEveryday(command: string, args: Record<string, unknown>): unknown {
  const body = (args.body ?? {}) as Record<string, unknown>;
  if (word() === "overlap" && command === "backend_call" && body.action === "runSnapshot") {
    return { runs: [{ overlaps: [{
      run: "aaaa0000-bbbb-4aaa-8aaa-000000000001", work: "dddd0000-aaaa-4aaa-8aaa-000000000000", workTitle: "Show a tooltip on the revenue chart",
      personName: "Jun Ortiz", hostKind: "mac", kinds: ["files"], files: 2, paths: ["src/charts/RevenueChart.tsx", "src/theme/tokens.ts"],
    }] }] };
  }
  if (word() === "disk") {
    const order = diskThreads.indexOf(String(args.thread));
    if (command === "workspace_disk") {
      return { bytes: [1_840e6, 612e6, 2_310e6, 96e6][order] ?? 40e6, more: false, holds: ["nothing", "nothing", "unsaved", "nothing"][order] ?? "nothing", open: false, free: 23_400e6 };
    }
    if (command === "workspace_clean") return null;
  }
  if (word() === "pictures") {
    const files = [
      { path: "public/og-card.png", change: "modified" }, { path: "public/icons/refund.png", change: "created" }, { path: "docs/invoice.pdf", change: "modified" },
      { path: "public/refund-demo.webm", change: "modified" }, { path: "docs/refund-report.html", change: "modified" },
    ].map((file) => ({ ...file, added: null, removed: null }));
    if (command === "thread_diff") return { thread: args.thread, files, truncated: false };
    if (command === "thread_file_diff" && args.path === "docs/refund-report.html") return { path: args.path, added: 2, removed: 1, diff: REPORT };
    if (command === "thread_file_diff") return { path: args.path, reason: "binary", added: 0, removed: 0 };
    if (command === "file_preview_open") {
      if (search().has("refused")) throw { reason: "filePreviewFailed", message: "Vix Code couldn’t open the preview window." };
      return null;
    }
    if (command === "thread_file_sides") {
      const drawn = (now: boolean) => { const data = card(now); return { size: Math.round(data.length * 0.75), data }; };
      if (args.path === files[2]!.path) return { type: "application/pdf", base: "main", before: { size: 9_400_000, reason: "tooLarge" }, now: { size: 48_200, data: "JVBERi0=" } };
      const film = (data: string) => ({ size: Math.round(data.length * 0.75), data });
      if (args.path === files[3]!.path) return { type: "video/webm", base: "main", before: film(FILM_BEFORE), now: film(FILM_NOW) };
      return { type: "image/png", base: "main", before: args.path === files[0]!.path ? drawn(false) : null, now: drawn(true) };
    }
  }
  if (word() === "running") {
    const [one, two] = runningThreads;
    if (command === "running_list") {
      return one && two ? [
        { lane: one, tab: "7ab00000-0000-4000-8000-000000000001", title: "Storybook", process: "node", ports: [6006], ours: true },
        { lane: two, tab: "7ab00000-0000-4000-8000-000000000002", title: "zsh", process: "vitest", ports: [], ours: true },
        { lane: two, tab: null, title: null, process: "python3", ports: [8000], ours: false },
      ].filter((row) => !runningStopped.has(row.tab ?? "")) : [];
    }
    if (command === "running_stop") { runningStopped.add(String(args.tab)); return null; }
    if (command === "running_open") return null;
  }
  if (command === "projects_scratch") return { id: "77777777-7777-4777-8777-00000000005c", name: "Scratch", root: "/Users/you/Library/Application Support/ai.vixentio.code/Scratch/production/Scratch" };
  return undefined;
}

const REPORT = `diff --git a/docs/refund-report.html b/docs/refund-report.html
--- a/docs/refund-report.html
+++ b/docs/refund-report.html
@@ -4,7 +4,8 @@
   <link rel="stylesheet" href="report.css">
 </head>
 <body>
-  <h1>Refunds</h1>
+  <h1>Refunds, item by item</h1>
+  <p>Each refund names the items it covers.</p>
   <table id="refunds"></table>
   <script src="report.js"></script>
 </body>
`;

/** Six still seconds of a made-up screen recording, the old layout and the new (made with ffmpeg). */
const FILM_BEFORE = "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";
const FILM_NOW = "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";

/** A made-up share card, drawn here: the old layout or the new. */
function card(now: boolean): string {
  const canvas = document.createElement("canvas");
  canvas.width = 640; canvas.height = 336;
  const draw = canvas.getContext("2d")!;
  draw.fillStyle = now ? "rgb(22 28 45)" : "rgb(236 238 242)";
  draw.fillRect(0, 0, 640, 336);
  draw.fillStyle = now ? "rgb(255 255 255)" : "rgb(40 44 52)";
  draw.font = "600 44px sans-serif";
  draw.fillText(now ? "Refunds, item by item" : "Refunds", 44, now ? 110 : 80);
  draw.fillStyle = now ? "rgb(96 150 255)" : "rgb(150 156 168)";
  for (const [i, height] of [70, 120, 96, 150].entries()) draw.fillRect(44 + i * 70, 300 - height, 48, height);
  return canvas.toDataURL("image/png").split(",")[1]!;
}

let runningThreads: string[] = [];
const runningStopped = new Set<string>();
let diskThreads: string[] = [];

export async function seedEveryday(store: Store) {
  const scene = word();
  if (!scene) return;
  if (scene === "todo") {
    for (const todo of store.get().todos) store.todo.remove(todo.id);
    const [web, api] = store.get().projects;
    if (web) store.todo.add(web.id, "Show the plan's renewal date on the billing page");
    if (api) store.todo.add(api.id, "Return 422 instead of 500 when an import has no header row.\nAdd the case to the import tests.");
    if (web) store.todo.add(web.id, "Remember the last filter on Orders");
    return;
  }
  if (scene === "name" || scene === "scratch") {
    store.show({ kind: "new" });
    if (scene === "scratch") return store.pickScratch();
    const name = await until(() => document.querySelector<HTMLInputElement>("input[aria-label^='Request name']"));
    const box = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Request']");
    if (!name || !box) return;
    type(name, "Coupon totals");
    type(box, "The checkout total is wrong when two coupons apply. Show each coupon on its own line.");
    if (search().has("menu")) document.querySelector<HTMLElement>("button[aria-label='Project'], [aria-label='Project'] button")?.click();
    return;
  }
  if (scene === "replies") {
    const id = Object.values(store.get().threads).find((thread) => thread.instruction.startsWith("Make the revenue"))?.id;
    if (!id) return;
    const parts = [
      ["The refund goes through three services. Here's the path a request takes:", "", "```mermaid", "flowchart LR", "  A[Order page] --> B{Whole order?}",
        "  B -- yes --> C[Refund total]", "  B -- no --> D[Refund lines]", "  C --> E[(Ledger)]", "  D --> E", "```", "",
        "The amount for one line is \\(a = p \\cdot q \\cdot (1 + v)\\), where $v$ is the VAT rate, so a $20 item stays $20 before VAT. Over all lines:", "",
        "$$\nR = \\sum_{i=1}^{n} p_i q_i (1 + v_i) - \\frac{d}{1 + \\bar{v}}\n$$", "", "Here \\(\\frac{a}{\\) can't be drawn, so it stays as written."],
      ["```mermaid", "sequenceDiagram", "  participant S as Support", "  participant A as API", "  S->>A: Refund line 2", "  A-->>S: Credit note CN-104", "```", "",
        "```mermaid", "flowchart LR", "  X[\"<img src=https://example.test/x.png> <script>alert(1)</script>\"] --> Y[Click]", "  click Y href \"https://example.test\"", "```", "",
        "```mermaid", "flowchart LR", "  A --", "```"],
    ];
    store.notification("thread.activity", { thread: id, kind: "narration", text: parts[search().get("part") === "2" ? 1 : 0]!.join("\n").replaceAll("\\n", "\n") });
    return;
  }
  if (scene === "writing") {
    const thread = Object.values(store.get().threads).find((each) => each.instruction.startsWith("Make the revenue"))?.id;
    if (!thread) return;
    const words = "The chart read its colours from two places, so dark mode only changed half of them.\n\n- **Tokens**: `src/theme/tokens.ts` has five chart colours now, each with a dark value.\n- **Chart**: every series asks the theme, so it follows a switch at once.\n\n```ts\nconst fill = token(`chart.${index + 1}`);\n```\n\nI checked both themes, and the legend matches the bars in each.".split(/(?<= )/);
    // `&hold`: stops before the last words, for a picture.
    const shown = search().has("hold") ? words.length - 6 : words.length;
    for (let i = 1; i <= shown; i += 1) {
      store.notification("thread.writing", { thread, text: words.slice(0, i).join("") });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    if (!search().has("hold")) store.notification("thread.activity", { thread, kind: "narration", text: words.join("") });
    return;
  }
  if (scene === "markup") {
    const field = await until(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Message to the agent']"));
    if (!field) return;
    await pasteScreenshot(field);
    (await until(() => document.querySelector<HTMLButtonElement>("button[aria-label^='Mark up']")))?.click();
    const canvas = await until(() => { const found = document.querySelector<HTMLCanvasElement>("[role='dialog'] canvas"); return found && found.width > 400 ? found : null; });
    if (!canvas) return;
    const tool = (name: string) => document.querySelector<HTMLButtonElement>(`[data-tool='${name}']`)?.click();
    const at = (kind: string, x: number, y: number) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: rect.left + (x / 640) * rect.width, clientY: rect.top + (y / 400) * rect.height }));
    };
    const drag = async (name: string, x1: number, y1: number, x2: number, y2: number) => {
      tool(name); await later(60);
      at("pointerdown", x1, y1); await later(60);
      at("pointermove", x2, y2); await later(60);
      at("pointerup", x2, y2); await later(60);
    };
    await drag("blur", 76, 156, 510, 202);
    await drag("box", 70, 270, 230, 326);
    await drag("arrow", 380, 250, 244, 292);
    tool("text"); await later(60);
    at("pointerdown", 392, 236);
    const words = await until(() => document.querySelector<HTMLInputElement>("input[aria-label='Words on the picture']"));
    if (words) { type(words, "Match the header blue"); await later(60); words.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); }
    await later(100);
    if (search().has("done")) [...document.querySelectorAll<HTMLButtonElement>("[role='dialog'] button")].find((button) => button.textContent === "Done")?.click();
    else tool("blur");
    return;
  }
  if (scene === "running") {
    const requests = await until(() => {
      const copied = Object.values(store.get().requests).filter((request) => request.lanes.some((lane) => lane.thread && !lane.thread.cloud && !lane.gone));
      return copied.length >= 2 ? copied : null;
    });
    runningThreads = (requests ?? []).map((request) => request.lanes[0]!.threadId);
    const [first] = runningThreads;
    if (first) {
      const inspection = { file: { sha256: "0", include: [], devCommand: "npm run dev" }, trusted: true };
      store.environment.configure(first, inspection);
      store.notification("environment.state", { thread: first, state: "running", port: 41_070, preview: "http://header.localhost:7777" });
    }
    await store.running.load();
    (await until(() => document.querySelector<HTMLButtonElement>("footer button[aria-haspopup='dialog'][aria-expanded='false'][title*='dev servers']")))?.click();
    return;
  }
  if (scene === "disk") {
    const [project] = store.get().projects;
    if (!project) return;
    const ids: string[] = [];
    for (const words of ["Keep the header’s height when the menu opens", "Fix the footer links", "Move the filters into the address", "Sign-in error copy"]) {
      ids.push(await store.startThread(project, words, "auto"));
    }
    await later(600);
    diskThreads = ids.map((id) => store.get().requests[id]!.lanes[0]!.threadId);
    for (const id of ids.slice(0, 3)) await store.workspaces.archive(id, "keep");
    store.show({ kind: "settings", section: "workspaces" });
    if (search().has("sheet")) { await until(() => Object.keys(store.get().disk.copies).length === 4 || null); store.disk.ask(); }
    return;
  }
  if (scene === "pictures") {
    const threads = await until(() => { const all = Object.values(store.get().threads).filter((thread) => thread.task && !thread.cloud); return all.length ? all : null; }, 200);
    const thread = threads?.find((one) => ["needsReview", "complete"].includes(one.task!.status)) ?? threads?.[0];
    if (!thread) return;
    store.show({ kind: "thread", id: thread.id });
    const file = { new: "public/icons/refund.png", pdf: "docs/invoice.pdf", video: "public/refund-demo.webm", html: "docs/refund-report.html" }[search().get("file") ?? ""] ?? "public/og-card.png";
    if (search().has("wide")) {
      (await until(() => [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Review"), 200))?.click();
      await later(600);
    }
    // The list is drawn again as its counts arrive; choose the file until its diff is open.
    for (let i = 0; i < 20 && !document.querySelector(`figure :is([alt^="${file}"], [aria-label^="${file}"])`); i += 1) {
      (await until(() => document.querySelector<HTMLElement>(`[data-path="${file}"]`) ?? [...document.querySelectorAll("button")].find((button) => button.textContent?.includes(file.split("/").at(-1)!)), 40))?.click();
      await later(300);
      const page = [...document.querySelectorAll("button")].find((button) => button.textContent === "Preview page");
      if (!page) continue;
      if (search().has("refused")) page.click();
      break;
    }
    return;
  }
  if (scene === "overlap") {
    const working = await until(() => {
      const threads = Object.values(store.get().threads).filter((thread) => thread.task && !["needsReview", "complete"].includes(thread.task.status));
      return threads.length >= (search().get("preview") === "teamthread" ? 1 : 2) ? threads : null;
    }, 200);
    for (const thread of working ?? []) {
      store.notification("thread.filesWritten", { thread: thread.id, paths: ["src/charts/RevenueChart.tsx", "src/theme/tokens.ts"] });
    }
    await later(800);
    void store.loadWork();
    return;
  }
  if (scene === "history" || scene === "recall") {
    for (const project of store.get().projects) {
      store.prompts.forget(project.id);
      for (const text of SENT) store.prompts.remember(project.id, text);
    }
    const field = await until(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Message to the agent'], textarea[aria-label='Request']"));
    field?.focus();
    if (scene === "recall") {
      field?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
      return;
    }
    (await until(() => document.querySelector<HTMLButtonElement>("button[aria-label='Earlier messages']")
      ?? [...document.querySelectorAll<HTMLButtonElement>("[role='menuitem']")].find((each) => each.textContent?.includes("Earlier messages"))))?.click();
    const box = await until(() => document.querySelector<HTMLInputElement>("input[aria-label='Search earlier messages']"));
    const query = search().get("q");
    if (box && query) type(box, query);
  }
}
