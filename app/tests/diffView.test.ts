import assert from "node:assert/strict";
import { test } from "node:test";

import { segmentStep } from "../../packages/ui/src/segmentedKeys.ts";
import { diffScopes, parseUnifiedDiff } from "../src/model/diff.ts";
import { commentGuidance, lineAnchor } from "../src/model/diffComment.ts";

test("the keyboard can move from Whole request to the base, wrap to This turn and return", () => {
  const options = diffScopes(true, true, "trunk");
  const step = (value: string, key: string) => {
    const index = options.findIndex(option => option.value === value);
    const next = segmentStep(options.map(() => false), index, key);
    return next === null ? null : options[next]?.label;
  };
  assert.equal(step("whole", "ArrowRight"), "Against trunk");
  assert.equal(step("base", "ArrowRight"), "This turn");
  assert.equal(step("turn", "ArrowLeft"), "Against trunk");
  assert.equal(step("agent", "End"), "Against trunk");
});

test("the line action on a new file uses the worktree line number and words", () => {
  const path = "docs/refunds.md";
  const [hunk] = parseUnifiedDiff("diff --git a/docs/refunds.md b/docs/refunds.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/refunds.md\n@@ -0,0 +1,2 @@\n+# Refunds\n+Pick an amount.\n");
  const anchor = lineAnchor(path, hunk!.lines[1]!)!;
  assert.equal(commentGuidance("Mention the limit.", anchor), "Mention the limit.\n\nAbout `docs/refunds.md` line 2 (new side):\n```\nPick an amount.\n```");
});

test("the rendered scope row gives the selected scope one tab stop and omits local scopes in cloud review", async () => {
  // Node strips types but not JSX. Compile the actual components for this test and supply a fixed store snapshot.
  const { readFileSync } = await import("node:fs");
  const { registerHooks } = await import("node:module");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const ts = await import("typescript");
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
      if (url.endsWith("/ui/useStore.ts")) {
        const state = { requests: {}, threads: {}, aiReviews: {}, engine: { state: "ready" }, checkpoints: { lane: { scope: "base" } }, diffComments: {} };
        return { shortCircuit: true, format: "module", source: `export const useStore = () => [${JSON.stringify(state)}, {}]` };
      }
      if (!url.endsWith(".tsx")) return next(url, context);
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        fileName: url,
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { shortCircuit: true, format: "module", source };
    },
  });
  try {
    const { DiffPanel } = await import("../src/ui/DiffPanel.tsx");
    const { newThread } = await import("../src/model/thread.ts");
    const thread = newThread("lane", "project", "Project", "Review", 1);
    const whole = { lane: thread.id, whole: false, onWhole() {} };
    function check(props: Parameters<typeof DiffPanel>[0], count: number, selected?: string) {
      const html = renderToStaticMarkup(createElement(DiffPanel, props));
      const buttons = [...html.matchAll(/<button[^>]+role="radio"[^>]*>(.*?)<\/button>/g)];
      assert.equal(buttons.length, count);
      if (!selected) return;
      const stops = buttons.filter(button => /tabindex="0"/i.test(button[0]));
      assert.equal(stops.length, 1);
      assert.match(stops[0]![0], /aria-checked="true"/);
      assert.equal(stops[0]![1]!.replace(/<[^>]+>/g, ""), selected);
    }
    check({ thread, whole }, 4, "Against base");
    check({ thread }, 3, "Against base");
    check({ requestId: "r", integration: { files: [], truncated: false }, whole: { ...whole, whole: true } }, 4, "Whole request");
    check({ cloud: { files: [], hidden: 0 } }, 0);
    const { DiffLines } = await import("../src/ui/DiffLines.tsx");
    const hunks = parseUnifiedDiff("@@ -2,4 +2,4 @@\n one\n two\n three\n-old\n+<script>unsafe()</script>\n")
      .map((hunk, index) => ({ ...hunk, index }));
    // GitHub's review comments sit under their lines in both layouts, as Markdown text, never as HTML.
    const remarks = {
      "new:5:a.ts": [{ author: "mira", body: "Prefer <b>escaping</b> here", resolved: false }],
      "old:5:a.ts": [{ author: null, body: "Was this needed?", resolved: true }],
    };
    for (const split of [true, false]) {
      const rows = renderToStaticMarkup(createElement(DiffLines, {
        hunks, path: "a.ts", remarks, drafts: [], split, ignoreSpace: false, add() {}, revert() {},
      }));
      assert.match(rows, /Show more/);
      assert.match(rows, /Revert hunk/);
      assert.match(rows, /&lt;script&gt;/);
      assert.equal(rows.includes("grid-cols-2"), split);
      assert.equal((rows.match(/data-change=/g) ?? []).length, 1);
      assert.match(rows, /mira<\/span> on GitHub/);
      assert.match(rows, /Someone<\/span> on GitHub · resolved/);
      assert.ok(!rows.includes("<b>escaping</b>"));
      // The new side's remark comes after the removed line, the old side's after its own line, in both layouts.
      assert.ok(rows.indexOf("Was this needed?") < rows.indexOf("Prefer"));
    }
  } finally {
    hooks.deregister();
  }
});
