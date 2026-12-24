// Code as Vix Code draws it everywhere: coloured by highlight.ts, in the one code frame (packages/ui's code block). An
// agent's fenced code, a file's preview, a diff's lines and a changed file opened in the conversation all come here.
// The colours are code.css, on the theme's `--vx-syn-*`. Without a language it knows, code is plain.

import { CodeBlock as Frame, type CodeBlockLine } from "@vixentio/ui/affect/code-block-clean";
import { Fragment, memo, useEffect, useMemo, useState, type ReactNode } from "react";

import type { DiffHunk, DiffLine } from "../model/diff.ts";
import { colourCost, DIFF_COLOUR_LIMIT, hunkColours, lineColours, type HunkColours } from "./codeColour.ts";
import type { Highlighted } from "./highlight.ts";
import "./code.css";

type HighlightModule = typeof import("./highlight.ts");
let highlighter: HighlightModule | null = null;
let loading: Promise<HighlightModule> | null = null;

/** The highlighter, loaded on first use into its own chunk; null until it's there. */
export function useHighlighter(wanted: boolean): HighlightModule | null {
  const [module, setModule] = useState(highlighter);
  useEffect(() => {
    if (!wanted || module) return;
    let live = true;
    loading ??= import("./highlight.ts").then((loaded) => (highlighter = loaded));
    loading.then((loaded) => live && setModule(loaded), () => { loading = null; });
    return () => { live = false; };
  }, [wanted, module]);
  return module;
}

/** Coloured pieces. The same pieces are never drawn again, so moving through a long diff doesn't redraw its code. */
export const Pieces = memo(function Pieces({ pieces }: { pieces: Highlighted[] }) {
  return pieces.map((piece, index) => typeof piece === "string"
    ? <Fragment key={index}>{piece}</Fragment>
    : <span key={index} className={piece.classes.join(" ") || undefined}><Pieces pieces={piece.children} /></span>);
});

/** Every hunk's colours, kept while the diff they're for is. Keyed by the lines, which stay when a hunk is copied. */
const kept = new WeakMap<readonly DiffLine[], { lang: string; colours: HunkColours | null }>();
/** Characters coloured before the first paint, and in each step after it. */
const STEP = 20_000;

/** The colours of a diff's hunks: the first ones at once, a long diff's others in steps between frames, shown together
 *  when they're all there. */
export function useDiffColours(hunks: readonly DiffHunk[], lang: string | null): (hunk: DiffHunk) => HunkColours | null {
  const module = useHighlighter(!!lang && hunks.length > 0);
  const known = !!lang && !!module?.highlights(lang);
  const colour = (hunk: DiffHunk) => {
    const had = kept.get(hunk.lines);
    if (!known || had?.lang === lang) return;
    kept.set(hunk.lines, { lang: lang!, colours: hunkColours(hunk.lines, lang, module!) });
  };
  const rest = useMemo(() => {
    if (!known) return [];
    const later: DiffHunk[] = [];
    let spent = 0;
    for (const hunk of hunks) {
      spent += colourCost(hunk.lines);
      if (spent > DIFF_COLOUR_LIMIT) break;
      if (later.length || (spent > STEP && hunk !== hunks[0])) later.push(hunk);
      else colour(hunk);
    }
    return later.filter((hunk) => kept.get(hunk.lines)?.lang !== lang);
  }, [hunks, known, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, drawn] = useState(0);
  useEffect(() => {
    if (!rest.length) return;
    let next = 0;
    let timer = window.setTimeout(function step() {
      for (let spent = 0; next < rest.length && spent < STEP; next++) {
        spent += colourCost(rest[next]!.lines);
        colour(rest[next]!);
      }
      if (next < rest.length) timer = window.setTimeout(step, 0);
      else drawn((n) => n + 1);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [rest]); // eslint-disable-line react-hooks/exhaustive-deps
  return (hunk) => {
    const found = kept.get(hunk.lines);
    return found && found.lang === lang ? found.colours : null;
  };
}

/** A diff line's text, coloured when its hunk is. */
export function DiffText({ line, colours }: { line: DiffLine; colours: HunkColours | null }) {
  const pieces = lineColours(colours, line);
  return pieces ? <Pieces pieces={pieces} /> : line.text;
}

/** The languages agents write, by the name a person knows them by; any other label is shown as written. */
const NAMES: Record<string, string> = {
  ts: "TypeScript", typescript: "TypeScript", tsx: "TSX", js: "JavaScript", javascript: "JavaScript", jsx: "JSX", json: "JSON",
  bash: "Shell", sh: "Shell", zsh: "Shell", shell: "Shell", console: "Shell", py: "Python", python: "Python", swift: "Swift",
  rs: "Rust", rust: "Rust", go: "Go", css: "CSS", html: "HTML", xml: "XML", sql: "SQL", yml: "YAML", yaml: "YAML", toml: "TOML",
  md: "Markdown", markdown: "Markdown", diff: "Diff", patch: "Diff", mermaid: "Mermaid",
};

/** A patch written out as code: its added and removed lines washed as a diff's are, its heads quiet. */
function patchLines(value: string): CodeBlockLine[] {
  return value.replace(/\n$/, "").split("\n").map((line) => {
    const mark = /^\+(?!\+\+ )/.test(line) ? "added" : /^-(?!-- )/.test(line) ? "removed" : undefined;
    if (mark) return { number: null, mark, text: line.slice(1) };
    const head = /^(@@|diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line);
    return { number: null, text: head ? <span className="text-fg-tertiary">{line}</span> : line.startsWith(" ") ? line.slice(1) : line };
  });
}

/** A block of code with its language (or `title`: its file) and a copy button. `numbers`: a file, each line with its
 *  number and `lead` before it (the file view's authors). */
export function CodeBlock({ lang, value, highlight, title, label, numbers = false, wrap, lead, note, action, className }: {
  lang: string | null; value: string; highlight: boolean;
  title?: ReactNode; label?: string; numbers?: boolean; wrap?: boolean;
  lead?: (line: number) => ReactNode;
  /** A line under the code, and a button beside Copy (ui/Diagram.tsx). */
  note?: string; action?: ReactNode; className?: string;
}) {
  const module = useHighlighter(highlight && !!lang);
  const pieces = useMemo(() => module && highlight ? module.highlight(value, lang) : null, [module, highlight, value, lang]);
  const patch = !numbers && (lang === "diff" || lang === "patch");
  const lines = useMemo<CodeBlockLine[] | undefined>(() => {
    if (patch) return patchLines(value);
    if (!numbers) return undefined;
    const cut: Highlighted[][] = module && pieces ? module.highlightedLines(pieces) : value.split("\n").map((line) => [line]);
    // The newline a file ends with isn't one more line.
    if (value.endsWith("\n")) cut.pop();
    return cut.map((line, index) => ({ number: index + 1, text: <Pieces pieces={line} />, lead: lead?.(index + 1) }));
  }, [patch, numbers, module, pieces, value, lead]);
  const name = lang ? NAMES[lang.toLowerCase()] ?? lang : undefined;
  return (
    <Frame code={value} diff={patch} title={title ?? name} label={label ?? name} actions={action} note={note} lines={lines} wrap={wrap} className={className}>
      {pieces ? <Pieces pieces={pieces} /> : value}
    </Frame>
  );
}

/** A diff to read: its lines coloured, numbered and washed, a gap between hunks. `limit`: only the first so many lines. */
export function DiffBlock({ hunks, lang, title, label, limit = Infinity, wrap, className, bodyClassName }: {
  hunks: readonly DiffHunk[]; lang: string | null; title?: ReactNode; label: string; limit?: number; wrap?: boolean; className?: string; bodyClassName?: string;
}) {
  const colours = useDiffColours(hunks, lang);
  const lines: CodeBlockLine[] = [];
  for (const [index, hunk] of hunks.entries()) {
    if (lines.length >= limit) break;
    if (index > 0) lines.push({ number: null, text: <span className="text-fg-tertiary">⋯</span> });
    for (const line of hunk.lines.slice(0, Math.max(0, limit - lines.length))) {
      lines.push({
        number: line.kind === "removed" ? line.old : line.new, mark: line.kind === "context" ? undefined : line.kind,
        text: <DiffText line={line} colours={colours(hunk)} />,
      });
    }
  }
  return <Frame diff lines={lines} title={title} label={label} wrap={wrap} className={className} bodyClassName={bodyClassName} />;
}
