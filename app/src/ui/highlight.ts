// Syntax highlighting for code blocks in agents' Markdown (Markdown.tsx loads this module on first use, so the main
// chunk doesn't carry it). lowlight (MIT) runs highlight.js (BSD-3-Clause) grammars and returns a tree, not HTML; the
// tree is copied here into spans that carry only highlight.js's own class names, and markdown.css colours them from
// the theme's tokens. No inline styles (the window's CSP drops them), no HTML, and no language guessing.
// It loads and runs under a frozen Object.prototype (app/tests/highlight.test.ts checks it).

import { createLowlight } from "lowlight";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

/** A highlighted piece: text, or a span with highlight.js's classes around more pieces. */
export type Highlighted = string | { classes: string[]; children: Highlighted[] };

/** Code longer than this is shown unhighlighted, so a huge block can't hold the window. */
export const MAX_HIGHLIGHT_LENGTH = 20_000;

const lowlight = createLowlight({ bash, css, diff, go, ini, javascript, json, markdown, python, rust, shell, sql, swift, typescript, xml, yaml });
// The grammars' own aliases cover ts, tsx, js, jsx, sh, zsh, py, rs, html, svg, yml, toml, md and patch.
lowlight.registerAlias({ shell: ["console", "shell-session"], json: ["jsonc", "json5"] });

/** Whether a code block's language label is one Vix Code highlights. */
export function highlights(lang: string | null): boolean {
  return !!lang && lowlight.registered(lang);
}

/** The code's pieces, or null when its language isn't one Vix Code highlights or it is too long. */
export function highlight(code: string, lang: string | null): Highlighted[] | null {
  if (!lang || code.length > MAX_HIGHLIGHT_LENGTH || !lowlight.registered(lang)) return null;
  try {
    return copy(lowlight.highlight(lang, code).children);
  } catch {
    return null;
  }
}

/** The same pieces cut at line ends, a span that crosses one opened again on the next line. */
export function highlightedLines(pieces: readonly Highlighted[]): Highlighted[][] {
  const lines: Highlighted[][] = [[]];
  for (const piece of pieces) {
    const cut: Highlighted[][] = typeof piece === "string" ? piece.split("\n").map((text) => (text ? [text] : []))
      : highlightedLines(piece.children).map((children) => (children.length ? [{ classes: piece.classes, children }] : []));
    lines.at(-1)!.push(...cut[0]!);
    lines.push(...cut.slice(1));
  }
  return lines;
}

type HastChild = ReturnType<typeof lowlight.highlight>["children"][number];

/** `tag`: inside a tag, where highlight.js calls a JSX value in braces a string; it's code. */
function copy(children: readonly HastChild[], tag = false): Highlighted[] {
  const out: Highlighted[] = [];
  for (const child of children) {
    if (child.type === "text") out.push(child.value);
    else if (child.type === "element") {
      const names = child.properties?.className;
      const classes = (Array.isArray(names) ? names : []).filter((name): name is string =>
        typeof name === "string" && /^hljs-[a-z_]+$|^[a-z]+_$/.test(name));
      const inner = copy(child.children as HastChild[], tag || classes.includes("hljs-tag"));
      if (tag && classes[0] === "hljs-string" && typeof inner[0] === "string" && inner[0].startsWith("{")) out.push(...inner);
      else out.push({ classes, children: inner });
    }
  }
  return out;
}
