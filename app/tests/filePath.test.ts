import assert from "node:assert/strict";
import { test } from "node:test";

test("a path keeps its file name whole and lets its folder be cut", async () => {
  const { readFileSync } = await import("node:fs");
  const { registerHooks } = await import("node:module");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const ts = await import("typescript");
  const hooks = registerHooks({
    load(url, context, next) {
      if (!url.endsWith(".tsx")) return next(url, context);
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        fileName: url, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { shortCircuit: true, format: "module", source };
    },
  });
  try {
    const { FilePath, LineCounts } = await import("../src/ui/FilePath.tsx");
    const html = renderToStaticMarkup(createElement(FilePath, { path: "src/server/refunds/partial.ts" }));
    const [, nameClass, name, folderClass, folder] = /<span class="([^"]*)">([^<]*)<\/span><span class="([^"]*)">([^<]*)<\/span>/.exec(html)!;
    assert.equal(name, "partial.ts");
    assert.ok(nameClass!.split(" ").includes("shrink-0"), "the name doesn't give way");
    assert.equal(folder, "src/server/refunds");
    assert.ok(folderClass!.split(" ").includes("truncate") && !folderClass!.includes("shrink-0"), "the folder does");
    assert.ok(html.includes('title="src/server/refunds/partial.ts"'));
    assert.ok(!renderToStaticMarkup(createElement(FilePath, { path: "README.md" })).includes("text-xs"), "no folder, nothing after the name");
    assert.equal(renderToStaticMarkup(createElement(LineCounts, { added: null, removed: null })), "", "nothing recorded, nothing said");
    assert.ok(!renderToStaticMarkup(createElement(LineCounts, { added: 4, removed: 0 })).includes("−"));
  } finally { hooks.deregister(); }
});
