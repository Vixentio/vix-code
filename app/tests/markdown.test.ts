import assert from "node:assert/strict";
import { test } from "node:test";

import {
  firstLine, inlineText, MAX_BLOCK_DEPTH, parseInline, parseMarkdown, plainLine, safeHref, splitCodeSpans, splitFences, type Block, type Inline,
} from "../src/model/markdown.ts";

const text = (value: string): Inline => ({ kind: "text", value });
const para = (...children: Inline[]): Block => ({ kind: "paragraph", children });
/** Every raw mark the renderer must never leave on screen for well-formed Markdown. */
function words(blocks: Block[]): string {
  return blocks.map((block): string => {
    switch (block.kind) {
      case "heading":
      case "paragraph":
        return inlineText(block.children);
      case "code":
      case "math":
        return block.value;
      case "quote":
        return words(block.children);
      case "list":
        return block.items.map((item) => words(item.children)).join("\n");
      case "table":
        return [block.head, ...block.rows].map((row) => row.map(inlineText).join(" ")).join("\n");
      case "hr":
        return "";
    }
  }).join("\n");
}

test("the owner's example: bold shows bold, without its asterisks", () => {
  assert.deepEqual(parseMarkdown("**Nereye?**"), [para({ kind: "strong", children: [text("Nereye?")] })]);
});

test("inline constructs", () => {
  const cases: [string, Inline[]][] = [
    ["*it*", [{ kind: "em", children: [text("it")] }]],
    ["_it_", [{ kind: "em", children: [text("it")] }]],
    ["__b__", [{ kind: "strong", children: [text("b")] }]],
    ["***both***", [{ kind: "strong", children: [{ kind: "em", children: [text("both")] }] }]],
    ["~~gone~~", [{ kind: "del", children: [text("gone")] }]],
    ["`a*b*`", [{ kind: "code", value: "a*b*" }]],
    ["``a ` b``", [{ kind: "code", value: "a ` b" }]],
    ["**bold *and it***", [{ kind: "strong", children: [text("bold "), { kind: "em", children: [text("and it")] }] }]],
    ["a\nb", [text("a"), { kind: "break" }, text("b")]],
    ["\\*not\\*", [text("*not*")]],
  ];
  for (const [source, expected] of cases) assert.deepEqual(parseInline(source), expected, source);
});

test("marks that don't open stay text", () => {
  for (const source of ["snake_case_name", "2 * 3 * 4", "a ** b", "**open", "~one~", "`open", "** spaced **", "x__y__z"]) {
    assert.equal(inlineText(parseInline(source)), source, source);
    assert.ok(parseInline(source).every((node) => node.kind === "text"), source);
  }
});

test("HTML is text, never markup", () => {
  const source = "<script>alert(1)</script> <img src=x onerror=alert(1)> <b>bold</b>";
  assert.deepEqual(parseMarkdown(source), [para(text(source))]);
  assert.deepEqual(parseMarkdown("<div>\n  <p>hi</p>\n</div>"), [para(text("<div>"), { kind: "break" }, text("<p>hi</p>"), { kind: "break" }, text("</div>"))]);
});

test("links: only http, https and mailto become links", () => {
  assert.deepEqual(parseInline("[docs](https://react.dev/learn)"), [{ kind: "link", href: "https://react.dev/learn", children: [text("docs")] }]);
  assert.deepEqual(parseInline("[mail](mailto:a@example.test)"), [{ kind: "link", href: "mailto:a@example.test", children: [text("mail")] }]);
  assert.deepEqual(parseInline('[t](https://a.test/x "title")'), [{ kind: "link", href: "https://a.test/x", children: [text("t")] }]);
  for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<b>", "file:///etc/passwd", "vbscript:x", "tauri://localhost", "/relative", "#top", "ipc://x"]) {
    const nodes = parseInline(`[click](${href})`);
    assert.ok(nodes.every((node) => node.kind === "text"), href);
    assert.equal(inlineText(nodes), "click", href);
  }
  assert.equal(safeHref("https://"), null);
  assert.equal(safeHref("https://a.test/with space"), null);
});

test("bare and angle-bracket addresses become links, without the sentence's punctuation", () => {
  assert.deepEqual(parseInline("See https://example.test/a_(b)."), [
    text("See "), { kind: "link", href: "https://example.test/a_(b)", children: [text("https://example.test/a_(b)")] }, text("."),
  ]);
  assert.deepEqual(parseInline("<https://example.test>"), [{ kind: "link", href: "https://example.test", children: [text("https://example.test")] }]);
  assert.deepEqual(parseInline("(see http://x.test/y)"), [text("(see "), { kind: "link", href: "http://x.test/y", children: [text("http://x.test/y")] }, text(")")]);
  assert.ok(parseInline("javascript:alert(1)").every((node) => node.kind === "text"));
  assert.deepEqual(parseInline("<mailto:a@example.test>"), [{ kind: "link", href: "mailto:a@example.test", children: [text("a@example.test")] }]);
});

test("images are never loaded: their alt text and address only", () => {
  assert.deepEqual(parseInline("![the logo](https://example.test/logo.png)"), [{ kind: "image", alt: "the logo", src: "https://example.test/logo.png" }]);
  assert.deepEqual(parseInline("![x](javascript:alert(1))"), [{ kind: "image", alt: "x", src: "javascript:alert(1)" }]);
});

test("block constructs", () => {
  const blocks = parseMarkdown([
    "# Title", "", "One", "two", "", "---", "", "> quoted **b**", "> - in a quote", "",
    "```ts", "const a = 1;", "```", "", "~~~", "plain", "~~~",
  ].join("\n"));
  assert.deepEqual(blocks, [
    { kind: "heading", level: 1, children: [text("Title")] },
    para(text("One"), { kind: "break" }, text("two")),
    { kind: "hr" },
    { kind: "quote", children: [
      para(text("quoted "), { kind: "strong", children: [text("b")] }),
      { kind: "list", ordered: false, start: 0, tight: true, items: [{ task: null, children: [para(text("in a quote"))] }] },
    ] },
    { kind: "code", lang: "ts", value: "const a = 1;", closed: true },
    { kind: "code", lang: null, value: "plain", closed: true },
  ]);
  assert.deepEqual(parseMarkdown("###### six").map((block) => block.kind === "heading" && block.level), [6]);
  assert.deepEqual(parseMarkdown("#hashtag"), [para(text("#hashtag"))]);
});

test("nested lists, ordered starts and task boxes", () => {
  const [list] = parseMarkdown("1. one\n   - nested\n     - deeper\n2. two\n\n3) other");
  assert.ok(list?.kind === "list" && list.ordered && list.start === 1 && list.items.length === 2);
  const nested = list.items[0]!.children[1];
  assert.ok(nested?.kind === "list" && !nested.ordered);
  assert.ok(nested.items[0]!.children[1]?.kind === "list");
  assert.equal(parseMarkdown("1. one\n  - two spaces still nests")[0]!.kind === "list" &&
    (parseMarkdown("1. one\n  - two spaces still nests")[0] as Extract<Block, { kind: "list" }>).items[0]!.children[1]?.kind, "list");
  const [started] = parseMarkdown("4. four\n5. five");
  assert.ok(started?.kind === "list" && started.start === 4);
  const [tasks] = parseMarkdown("- [x] done\n- [ ] to do\n- [link](https://a.test)");
  assert.ok(tasks?.kind === "list");
  assert.deepEqual(tasks.items.map((item) => item.task), [true, false, null]);
  assert.equal(words(parseMarkdown("- [x] done")), "done");
  const [loose] = parseMarkdown("- a\n\n- b");
  assert.ok(loose?.kind === "list" && !loose.tight && loose.items.length === 2);
  // A line right after an item's text continues it.
  assert.equal(words(parseMarkdown("- first\ncontinued")), "first continued");
});

test("a list doesn't start from a year or a lone dash in a sentence", () => {
  assert.deepEqual(parseMarkdown("In\n2024. it shipped").map((block) => block.kind), ["paragraph"]);
  assert.deepEqual(parseMarkdown("-not a list").map((block) => block.kind), ["paragraph"]);
});

test("tables: alignment, escaped pipes, pipes in code, ragged rows", () => {
  const [table] = parseMarkdown("| a | b | c |\n|:--|:-:|--:|\n| 1 | `x|y` | a\\|b |\n| only |");
  assert.ok(table?.kind === "table");
  assert.deepEqual(table.align, ["left", "center", "right"]);
  assert.deepEqual(table.rows.map((row) => row.map(inlineText)), [["1", "x|y", "a|b"], ["only", "", ""]]);
  // No leading pipe is fine; a header without its delimiter row is a paragraph.
  assert.equal(parseMarkdown("a | b\n--|--\n1 | 2")[0]!.kind, "table");
  assert.equal(parseMarkdown("| a | b |\nnot a delimiter")[0]!.kind, "paragraph");
  // Column counts that differ aren't a table.
  assert.equal(parseMarkdown("| a | b |\n|---|")[0]!.kind, "paragraph");
});

test("well-formed Markdown leaves no raw marks on screen", () => {
  const source = [
    "## Plan", "", "**Bold**, *it*, ~~old~~ and `code`.", "", "- [x] **done** item", "  1. nested *one*", "",
    "> **Note:** quoted", "", "| **h** | `c` |", "|---|---|", "| *x* | ~~y~~ |",
  ].join("\n");
  const shown = words(parseMarkdown(source));
  assert.doesNotMatch(shown, /\*|`|~~|\||^#/m);
});

test("malformed Markdown degrades to text", () => {
  for (const source of ["**", "[", "](", "[a](", "![", "| |", "```", "> ", "- ", "1.", "<", "~~~~", "***", "[a]((b)", "\\"]) {
    const blocks = parseMarkdown(source);
    assert.ok(Array.isArray(blocks), source);
  }
  assert.deepEqual(parseMarkdown("[a](b"), [para(text("[a](b"))]);
  assert.deepEqual(parseMarkdown("**a *b"), [para(text("**a *b"))]);
});

test("an unclosed fence runs to the end and says so", () => {
  assert.deepEqual(parseMarkdown("text\n```python\nprint(1)\n"), [
    para(text("text")), { kind: "code", lang: "python", value: "print(1)\n", closed: false },
  ]);
  // A language label that isn't a plain word is dropped, not shown.
  assert.deepEqual(parseMarkdown("```<script>\nx\n```"), [{ kind: "code", lang: null, value: "x", closed: true }]);
});

test("streaming: a span opened at the end renders as if closed, and a bare opener shows nothing", () => {
  assert.deepEqual(parseMarkdown("Going **somewhere", { streaming: true }), [para(text("Going "), { kind: "strong", children: [text("somewhere")] })]);
  assert.deepEqual(parseMarkdown("Going **", { streaming: true }), [para(text("Going "))]);
  assert.deepEqual(parseMarkdown("Run `npm te", { streaming: true }), [para(text("Run "), { kind: "code", value: "npm te" })]);
  assert.deepEqual(parseMarkdown("- one\n- two *it", { streaming: true }).length, 1);
  // Earlier lines are parsed as usual, so they don't change as tokens arrive.
  assert.deepEqual(parseMarkdown("a **b\nc", { streaming: true }), [para(text("a **b"), { kind: "break" }, text("c"))]);
  // A finished message is the same either way.
  const done = "Done: **all** of it.\n\n```ts\nx\n```";
  assert.deepEqual(parseMarkdown(done, { streaming: true }), parseMarkdown(done));
  // Each prefix of a message parses, and the open fence stays a code block as it grows.
  const message = "## Steps\n\n1. Read **the** file\n2. Edit it\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |";
  for (let end = 1; end <= message.length; end += 1) parseMarkdown(message.slice(0, end), { streaming: true });
  assert.equal(parseMarkdown("```ts\nconst a", { streaming: true })[0]!.kind, "code");
});

test("nesting is bounded", () => {
  const quotes = parseMarkdown("> ".repeat(500) + "deep");
  let depth = 0;
  let block: Block | undefined = quotes[0];
  while (block?.kind === "quote") {
    depth += 1;
    block = block.children[0];
  }
  assert.ok(depth <= MAX_BLOCK_DEPTH + 1);
  assert.equal(block?.kind, "paragraph");
  const lists = Array.from({ length: 400 }, (_, i) => " ".repeat(i * 2) + "- x").join("\n");
  assert.ok(parseMarkdown(lists).length >= 1);
  assert.ok(parseInline("*".repeat(10) + "a" + "*".repeat(10)).length >= 1);
  const emphasis = "**a ".repeat(200) + "b" + " a**".repeat(200);
  assert.ok(inlineText(parseInline(emphasis)).includes("b"));
});

test("a 200 KB message parses quickly", () => {
  const unit = "Some **bold** with `code`, _it_, [a link](https://a.test) and | a pipe.\n- item *x*\n\n";
  const message = unit.repeat(Math.ceil(200_000 / unit.length));
  const adversarial = "*a ".repeat(40_000) + "_b ".repeat(30_000) + "`".repeat(3) + "x` ".repeat(20_000);
  const brackets = "[".repeat(100_000) + "]" + "[`".repeat(50_000) + "](https://a.test)";
  for (const source of [message, adversarial, brackets, "|".repeat(50_000) + "\n" + "-|".repeat(25_000), "> - ".repeat(50_000)]) {
    // The best of three: a busy computer slows one run, slow code slows them all.
    const times: number[] = [];
    while (times.length < 3 && !(times.at(-1)! < 500)) {
      const started = performance.now();
      parseMarkdown(source);
      times.push(performance.now() - started);
    }
    assert.ok(Math.min(...times) < 500, `took ${times.map(Math.round).join(", ")} ms`);
  }
});

test("a one-line summary of an agent's message keeps inline marks and drops block marks", () => {
  assert.equal(firstLine("## **Nereye?**\nmore"), "**Nereye?**");
  assert.equal(firstLine("\n- [x] `done` item"), "`done` item");
  assert.equal(firstLine("```ts\nconst a = 1\n```"), "`const a = 1`");
  assert.equal(firstLine("> quoted"), "quoted");
  assert.equal(plainLine("1. **Nereye?** gidelim"), "Nereye? gidelim");
  assert.equal(plainLine(""), "");
});

test("a person's own words keep their text and only their closed code fences become code", () => {
  // A diff comment as it is sent: the words, the anchor line, the line in a fence.
  const comment = "Rename this\n\nAbout `src/a.ts` line 4 (new side):\n```\nconst total = sum(lines);\n```";
  assert.deepEqual(splitFences(comment), [
    { kind: "text", text: "Rename this\n\nAbout `src/a.ts` line 4 (new side):" },
    { kind: "code", lang: null, value: "const total = sum(lines);" },
  ]);
  // A language word, a longer fence holding a shorter one, tildes, and words after it.
  assert.deepEqual(splitFences("Look:\n````ts\nconst x = 1;\n```\n````\nThanks"), [
    { kind: "text", text: "Look:" },
    { kind: "code", lang: "ts", value: "const x = 1;\n```" },
    { kind: "text", text: "Thanks" },
  ]);
  assert.deepEqual(splitFences("~~~\na\n~~~"), [{ kind: "code", lang: null, value: "a" }]);
  // Nothing else is read as Markdown: headings, lists and stars stay as typed.
  assert.deepEqual(splitFences("# not a heading\n* not a list *"), [{ kind: "text", text: "# not a heading\n* not a list *" }]);
  // A fence that never closes, or one indented four spaces, stays as typed.
  assert.deepEqual(splitFences("```\nhalf"), [{ kind: "text", text: "```\nhalf" }]);
  assert.deepEqual(splitFences("    ```\n    x\n    ```"), [{ kind: "text", text: "    ```\n    x\n    ```" }]);
  // Inline triple backticks aren't a fence.
  assert.deepEqual(splitFences("use ```x``` here"), [{ kind: "text", text: "use ```x``` here" }]);
  assert.deepEqual(splitFences(""), []);
  // An empty block keeps its place.
  assert.deepEqual(splitFences("```\n```"), [{ kind: "code", lang: null, value: "" }]);
});

test("math: \\( \\), $ $ and $$ $$, and never money or shell variables", () => {
  const math = (source: string) => parseInline(source).flatMap((node) => (node.kind === "math" ? [node.value] : []));
  assert.deepEqual(math("Energy is \\(E = mc^2\\), and $a_1 + b$ too."), ["E = mc^2", "a_1 + b"]);
  assert.deepEqual(math("So $x$, ($y$) and $$z^2$$."), ["x", "y", "z^2"]);
  for (const words of ["It costs $5 and then $10.", "US$5 or US$6", "Set $HOME/$PATH first", "$HOME and $PATH", "between $5/$ and $7", "`$a$`", "a $ b $ c", "$a\nb$", "\\(never closed", "\\$x$", "\\$5"]) {
    assert.deepEqual(math(words), [], words);
  }
  assert.equal(inlineText(parseInline("It costs $5 and then $10.")), "It costs $5 and then $10.");
  assert.equal(inlineText(parseInline("a \\(b\\) c")), "a b c");
  assert.deepEqual(math(`$${"x+".repeat(1500)}y$`), []);
});

test("math on its own lines is a block, and one that doesn't close stays text", () => {
  assert.deepEqual(parseMarkdown("Before\n$$\na = b\n+ c\n$$\nAfter").map((block) => block.kind), ["paragraph", "math", "paragraph"]);
  assert.deepEqual(parseMarkdown("\\[ x^2 \\]"), [{ kind: "math", value: "x^2" }]);
  assert.deepEqual(parseMarkdown("$$x$$"), [{ kind: "math", value: "x" }]);
  assert.deepEqual(parseMarkdown("$$x$$ is x").map((block) => block.kind), ["paragraph"]);
  assert.deepEqual(parseMarkdown("$$\na = b").map((block) => block.kind), ["paragraph"]);
  // Many openers that never close don't make it slow.
  const start = performance.now();
  parseMarkdown("$$ a\n".repeat(20_000).replace(/\$\$ a\n$/, "$$ a"));
  parseMarkdown("\\[ a\n".repeat(20_000));
  parseInline("\\(a ".repeat(50_000));
  assert.ok(performance.now() - start < 3000);
});

test("a person's closed code spans show as code, and every other mark stays as typed", () => {
  assert.deepEqual(splitCodeSpans("Fix `src/App.jsx`, *now*"), [
    { code: false, text: "Fix " }, { code: true, text: "src/App.jsx" }, { code: false, text: ", *now*" },
  ]);
  for (const text of ["an open ` mark", "use ```x``` here", "over `two\nlines`", "``"]) {
    assert.deepEqual(splitCodeSpans(text), [{ code: false, text }]);
  }
});
