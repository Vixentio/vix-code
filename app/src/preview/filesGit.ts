// &panel=git&hook=fails|ask|private   a commit a hook refused: with its files, already asked (New request), or with a private file
// ?preview=threads&panel=tree|files|edit|git|private|binary|large|markdown|image|pdf|stale
import { laneView } from "../terminal/laneView.ts";
import type { Store } from "../store.ts";

const source = `import { cents } from "./money";

export interface Refund {
  order: string;
  paid: number;
  returned: number;
}

export function remaining(order: Refund) {
  const balance = order.paid - order.returned;
  return cents(Math.max(0, balance));
}

export function canRefund(order: Refund) {
  return remaining(order) > 0;
}
`;
const files: Record<string, string> = {
  "refund.ts": source,
  "src/server/refunds/validation/PartialRefundAmountForm.tsx": source,
  "CLAUDE.md": "# acme-web\n\n- Run `npm test` before opening a pull request.\n- Keep UI copy in plain English with sentence case.\n- Use design tokens from `@vixentio/ui` only.\n",
  "README.md": "# Refunds\n\nUse **remaining** to check the balance before a refund.\n\n- Check the order\n- Apply the adjustment\n- Email a receipt",
  "money.ts": "export const cents = (n: number) => Math.round(n);",
  "tests/refund.test.ts": "expect(remaining(order)).toBe(0);",
  "docs/returns.md": "## Returns\nA receipt is required.",
  "example.key": "Example for the preview",
  "archive.bin": "",
  "receipt.png": "",
  "returns.pdf": "",
  "large.log": "",
};
const changes: Record<string, string> = { "refund.ts": " M", "tests/refund.test.ts": "??", "README.md": "M ",
  ...(globalThis.location?.search.includes("hook=private") ? { "example.key": " M" } : {}) };
let branch = "refunds/partial";
let version = 1;
export function previewFiles(command: string, args: Record<string, unknown>) {
  const a = args.action as { kind: string; ignored: boolean; path: string; reveal: boolean; text: string; paths: string[]; name: string };
  if (command === "file_panel") {
    if (a.kind === "list") return [...Object.keys(files), ...(a.ignored ? ["dist/bundle.js"] : [])];
    if (a.kind === "changes") return changes;
    if (a.path.endsWith(".key") && !a.reveal) return { kind: "hidden" };
    if (a.path === "archive.bin") return { kind: "binary" };
    if (a.path === "receipt.png" || a.path === "returns.pdf") {
      const canvas = document.createElement("canvas");
      canvas.width = 520; canvas.height = 670;
      const ctx = canvas.getContext("2d")!;
      const theme = getComputedStyle(document.body);
      ctx.fillStyle = theme.getPropertyValue("--vx-surface-raised");
      ctx.fillRect(0, 0, 520, 670);
      ctx.fillStyle = theme.getPropertyValue("--vx-text-primary");
      ctx.font = "32px sans-serif";
      ctx.fillText("Refund receipt", 40, 74);
      ctx.font = "20px monospace";
      ctx.fillText("Order        NW-218", 40, 160);
      ctx.fillText("Paid         $120.00", 40, 212);
      ctx.fillText("Returned      $35.00", 40, 264);
      const src = canvas.toDataURL();
      return a.path === "receipt.png" ? { kind: "image", src } : { kind: "pdf", pages: [src], data: "" };
    }
    if (a.kind === "readOptional") {
      if (!Object.hasOwn(files, a.path)) return { kind: "missing" };
      return { kind: "text", version: String(version), text: files[a.path]! };
    }
    if (a.kind === "create") {
      if (Object.hasOwn(files, a.path)) {
        throw { reason: "changedSince", message: "This file already exists on disk. Reload it before editing." };
      }
      files[a.path] = a.text;
      version++;
      return { kind: "text", version: String(version), text: files[a.path]! };
    }
    if (a.kind === "save" && new URLSearchParams(location.search).get("panel") === "stale") {
      throw { reason: "changedSince", message: "This file changed on disk. Your edit is still here. Copy it before reloading." };
    }
    if (a.path === "large.log") return { kind: "large" };
    if (a.kind === "save") { files[a.path] = a.text; version++; }
    return { kind: "text", version: String(version), text: files[a.path] ?? source };
  }
  if (a.kind === "diff") return `diff --git a/${a.path} b/${a.path}
@@ -8,4 +8,5 @@
 export function remaining(order: Refund) {
-  return cents(order.paid);
+  const balance = order.paid - order.returned;
+  return cents(Math.max(0, balance));
 }`;
  if (a.kind === "switch") branch = a.name;
  if (a.kind === "commit" && new URLSearchParams(location.search).has("hook")) {
    throw { reason: "commitFailed", message: "Git couldn’t commit these files. Nothing was committed.", lines: [
      "eslint --max-warnings 0 refund.ts", "", "refund.ts", "  9:10  error  'balance' is never reassigned. Use 'const' instead  prefer-const", "", "✖ 1 problem (1 error, 0 warnings)", "husky - pre-commit hook exited with code 1"].filter(Boolean) };
  }
  if (a.kind === "commit") for (const path of a.paths) delete changes[path];
  // `&remote=none`: a project without an origin.
  const remote = new URLSearchParams(location.search).get("remote") !== "none";
  return { changes, protected: new URLSearchParams(location.search).get("hook") === "private" ? ["example.key"] : [], branch, branches: ["main", "refunds/partial", "vixentio/partial-refunds-for-eu-orders-by-line-item-73ad6a2f"], upstream: remote ? "origin/" + branch : null, ahead: remote ? 2 : 0, behind: remote ? 1 : 0, unborn: false, remote };
}

export async function seedFiles(store: Store) {
  const panel = new URLSearchParams(location.search).get("panel") ?? "";
  const names: Record<string, string> = { image: "receipt.png", pdf: "returns.pdf", stale: "refund.ts", files: "refund.ts", edit: "refund.ts", private: "example.key", binary: "archive.bin", large: "large.log", markdown: "README.md" };
  if (!Object.hasOwn(names, panel) && panel !== "tree" && panel !== "git") return;
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 75));
    const { view, requests } = store.get();
    const id = view.kind === "thread" && requests[view.id]?.followed;
    if (!id) continue;
    if (panel === "edit" || panel === "stale") {
      laneView.editFile(id, "refund.ts");
      for (let j = 0; j < 50; j++) {
        await new Promise(resolve => setTimeout(resolve, 80));
        const { EditorView } = await import("@codemirror/view");
        const root = document.querySelector("[data-code-editor]")?.shadowRoot;
        const editor = root?.querySelector<HTMLElement>(".cm-content");
        const view = editor && EditorView.findFromDOM(editor);
        if (!view) continue;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source.replace("balance", "available").replace("0, balance", "0, available") } });
        view.focus();
        await new Promise(resolve => setTimeout(resolve, 80));
        if (panel === "stale") [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Save")?.click();
        return;
      }
      return;
    }
    laneView.setTab(id, panel === "git" ? "Git" : "Files");
    if (panel === "tree") return;
    for (let j = 0; j < 50; j++) {
      await new Promise(resolve => setTimeout(resolve, 80));
      const row = document.querySelector<HTMLButtonElement>(panel === "git" ? 'button[title="refund.ts"]' : `[data-row="${names[panel]}"]`);
      if (row) {
        if (panel === "git") document.querySelector<HTMLInputElement>('input[aria-label="Include refund.ts"]')?.click();
        const hook = new URLSearchParams(location.search).get("hook");
        if (!hook) { row.click(); return; }
        const press = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => !b.disabled && b.textContent?.trim().startsWith(label))?.click();
        if (hook === "private") document.querySelector<HTMLInputElement>('input[aria-label="Include example.key"]')?.click();
        const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit message"]')!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Refund what is left");
        box.dispatchEvent(new Event("input", { bubbles: true }));
        setTimeout(() => press("Commit"), 200);
        if (hook === "ask") setTimeout(() => press("Ask an agent"), 600);
        else setTimeout(() => document.querySelector('[role="alert"]')?.scrollIntoView({ block: "end" }), 1_200);
        return;
      }
    }
    return;
  }
}
