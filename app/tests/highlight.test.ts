import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { highlight, highlights, MAX_HIGHLIGHT_LENGTH, type Highlighted } from "../src/ui/highlight.ts";

const module = fileURLToPath(new URL("../src/ui/highlight.ts", import.meta.url));

/** Every class the pieces carry, and their text joined back. */
function walk(pieces: Highlighted[], classes = new Set<string>()): { text: string; classes: Set<string> } {
  let text = "";
  for (const piece of pieces) {
    if (typeof piece === "string") text += piece;
    else {
      piece.classes.forEach((name) => classes.add(name));
      text += walk(piece.children, classes).text;
    }
  }
  return { text, classes };
}

test("the highlighter loads and runs under a frozen Object.prototype, as in Vix Code's window", () => {
  // A fresh process, frozen before the module (lowlight, highlight.js and every grammar) is first evaluated.
  const script = `Object.freeze(Object.prototype);
    try {
      const m = await import(${JSON.stringify(new URL(`file://${module}`).href)});
      const samples = [["tsx", "const a = <div className='x'>{1}</div>;"], ["python", "def f(x):\\n  return 'a'"],
        ["rust", "fn main() {}"], ["toml", "[a]\\nb = 1"], ["html", "<a href='x'>y</a>"], ["diff", "+a\\n-b"],
        ["sh", "echo $HOME"], ["sql", "select 1"], ["yaml", "a: 1"], ["swift", "let a = 1"], ["go", "package main"],
        ["css", "a { color: red }"], ["json", "{\\"a\\": 1}"], ["markdown", "# a"], ["js", "x => x"]];
      for (const [lang, code] of samples) if (!m.highlight(code, lang)) throw new Error("no highlight for " + lang);
      console.log("ok");
    } catch (error) { console.log(String(error)); }`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }).trim();
  assert.equal(out.split("\n").at(-1), "ok");
});

test("the languages agents write, by their usual names", () => {
  const names = ["ts", "typescript", "tsx", "js", "javascript", "jsx", "json", "bash", "sh", "shell", "zsh", "console", "python", "py",
    "rust", "rs", "swift", "go", "golang", "html", "xml", "svg", "css", "sql", "yaml", "yml", "toml", "ini", "diff", "patch", "markdown", "md"];
  for (const name of names) assert.ok(highlights(name), name);
  for (const name of [null, "", "brainfuck", "cobol", "constructor", "__proto__", "toString"]) assert.equal(highlights(name), false, String(name));
});

test("pieces carry only highlight.js's class names and give back exactly the code", () => {
  const code = "import { a } from \"b\";\n// note\nexport function f(x: number): string { return `${x}` + 1; }\n<script>alert(1)</script>";
  const pieces = highlight(code, "ts");
  assert.ok(pieces);
  const { text, classes } = walk(pieces);
  assert.equal(text, code);
  assert.ok(classes.has("hljs-keyword") && classes.has("hljs-string") && classes.has("hljs-comment"));
  for (const name of classes) assert.match(name, /^hljs-[a-z_]+$|^[a-z]+_$/);
});

test("unknown languages and very long code stay plain", () => {
  assert.equal(highlight("x", null), null);
  assert.equal(highlight("x", "nope"), null);
  assert.equal(highlight("a".repeat(MAX_HIGHLIGHT_LENGTH + 1), "ts"), null);
  const started = performance.now();
  assert.ok(highlight("const a = 1;\n".repeat(Math.floor(MAX_HIGHLIGHT_LENGTH / 13)), "ts"));
  assert.ok(performance.now() - started < 1000);
});
