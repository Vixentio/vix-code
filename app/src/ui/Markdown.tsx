// Agents' and the planner's words as Markdown (model/markdown.ts parses; this renders the tree node by node). Never
// HTML: no dangerouslySetInnerHTML, no inline styles (markdown.css styles every node from the theme's tokens).
// Links don't navigate: the window has no general opener (Rust opens only a checked pull request address), so a link
// shows its label, its address and a copy action. Images aren't loaded: their alt text and address show as text.
// The person's own words, tool rows, paths, diffs and terminal output stay plain text and never come here; only a
// closed fenced code block in the person's own message is shown as a code block (OwnWords, model/markdown.ts
// `splitFences`), its text in a <code> element like an agent's.

import { useWindow } from "@vixentio/ui/window";
import { Check, Copy, ImageOff, Square, SquareCheck } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { inlineText, parseInline, parseMarkdown, shortAddress, splitCodeSpans, splitFences, type Block, type Inline } from "../model/markdown.ts";
import { Diagram } from "./Diagram.tsx";
import type { Highlighted } from "./highlight.ts";
import { MathText } from "./MathText.tsx";
import "./markdown.css";

/** Code blocks after this many in one message are shown unhighlighted. */
const HIGHLIGHTED_BLOCKS = 24;
/** Diagrams after this many in one message are shown as their source. */
const DRAWN_DIAGRAMS = 12;
/** An image's address is shown up to this long (a data address can be very long). */
const SHOWN_ADDRESS = 200;

type HighlightModule = typeof import("./highlight.ts");
let highlighter: HighlightModule | null = null;
let loading: Promise<HighlightModule> | null = null;

/** The highlighter, loaded on first use into its own chunk; null until it's there. */
function useHighlighter(wanted: boolean): HighlightModule | null {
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

export function useCopy(text: string) {
  const win = useWindow();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const copy = () => {
    void win.navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };
  return { copied, copy };
}

function CopyAddress({ href }: { href: string }) {
  const { copied, copy } = useCopy(href);
  return (
    <button type="button" className="md-copy-address" onClick={copy} title={copied ? "Copied" : "Copy address"}
      aria-label={copied ? "Address copied" : `Copy address ${href}`}>
      {copied ? <Check aria-hidden size={12} /> : <Copy aria-hidden size={12} />}
    </button>
  );
}

/** `known`: addresses shown short when they stand bare in the text, by their host; everything else is shown whole. */
function renderInline(nodes: Inline[], key: string, compact = false, known?: ReadonlySet<string>): ReactNode[] {
  return nodes.map((node, index) => {
    const at = `${key}.${index}`;
    switch (node.kind) {
      case "text":
        return <Fragment key={at}>{node.value}</Fragment>;
      case "break":
        return <br key={at} />;
      case "code":
        return <code key={at} className="md-code">{node.value}</code>;
      case "math":
        return <MathText key={at} tex={node.value} />;
      case "strong":
        return <strong key={at}>{renderInline(node.children, at, compact, known)}</strong>;
      case "em":
        return <em key={at}>{renderInline(node.children, at, compact, known)}</em>;
      case "del":
        return <del key={at}>{renderInline(node.children, at, compact, known)}</del>;
      case "link": {
        const label = inlineText(node.children);
        const address = node.href.replace(/^mailto:/i, "");
        const short = known && shortAddress(node.href, label, known);
        // A one-line summary has no room for the address and its button: the label, with the address on hover.
        if (compact) return <span key={at} className="md-link-label" title={node.href}>{renderInline(node.children, at, true)}</span>;
        return (
          <span key={at} className="md-link" title={node.href}>
            <span className="md-link-label">{short || renderInline(node.children, at)}</span>
            {label !== node.href && label !== address && <span className="md-address"> {node.href}</span>}
            <CopyAddress href={node.href} />
          </span>
        );
      }
      case "image": {
        const src = node.src.length > SHOWN_ADDRESS ? node.src.slice(0, SHOWN_ADDRESS) + "…" : node.src;
        return (
          <span key={at} className="md-image">
            <ImageOff aria-hidden size={12} className="md-image-icon" />
            {node.alt || "Image"}{src && <span className="md-address"> {src}</span>}
          </span>
        );
      }
    }
  });
}

function Pieces({ pieces }: { pieces: Highlighted[] }) {
  return pieces.map((piece, index) => typeof piece === "string"
    ? <Fragment key={index}>{piece}</Fragment>
    : <span key={index} className={piece.classes.join(" ") || undefined}><Pieces pieces={piece.children} /></span>);
}

export function CodeBlock({ lang, value, highlight, note, action }: {
  lang: string | null; value: string; highlight: boolean;
  /** A line under the code, and a button beside Copy (ui/Diagram.tsx). */
  note?: string; action?: ReactNode;
}) {
  const module = useHighlighter(highlight && !!lang);
  const pieces = useMemo(() => module && highlight ? module.highlight(value, lang) : null, [module, highlight, value, lang]);
  const { copied, copy } = useCopy(value);
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span className="md-lang">{lang ?? ""}</span>
        <span className="flex">
          {action}
          <button type="button" className="md-copy" onClick={copy} aria-label={copied ? "Code copied" : "Copy code"}>
            {copied ? <Check aria-hidden size={12} /> : <Copy aria-hidden size={12} />}
            <span aria-hidden>{copied ? "Copied" : "Copy"}</span>
          </button>
        </span>
      </div>
      <pre><code>{pieces ? <Pieces pieces={pieces} /> : value}</code></pre>
      {note && <p className="md-note">{note}</p>}
    </div>
  );
}

/** Code by line, each with its number and `lead` before it (the file view's authors). */
export function CodeLines({ lang, value, lead }: { lang: string | null; value: string; lead: (line: number) => ReactNode }) {
  const module = useHighlighter(!!lang);
  const lines = useMemo(() => {
    const pieces = module?.highlight(value, lang);
    const cut: Highlighted[][] = module && pieces ? module.highlightedLines(pieces) : value.split("\n").map((line) => [line]);
    return value.endsWith("\n") ? cut.slice(0, -1) : cut;
  }, [module, value, lang]);
  return (
    <pre><code>{lines.map((line, index) => (
      <span key={index} className="flex min-h-[1.5em]">
        <span aria-hidden className="w-8 shrink-0 select-none pr-1 text-right text-fg-tertiary">{index + 1}</span>
        {lead(index + 1)}
        <span className="min-w-0 flex-1"><Pieces pieces={line} />{"\n"}</span>
      </span>
    ))}</code></pre>
  );
}

const HEADINGS = { 1: "h3", 2: "h4", 3: "h5", 4: "h6", 5: "h6", 6: "h6" } as const;

function renderBlocks(blocks: Block[], key: string, codeBlocks: { count: number; diagrams: number }, known?: ReadonlySet<string>): ReactNode[] {
  return blocks.map((block, index) => {
    const at = `${key}.${index}`;
    switch (block.kind) {
      case "heading": {
        const Tag = HEADINGS[block.level];
        return <Tag key={at} className={`md-h${block.level}`}>{renderInline(block.children, at, false, known)}</Tag>;
      }
      case "paragraph":
        return <p key={at}>{renderInline(block.children, at, false, known)}</p>;
      case "math":
        return <MathText key={at} tex={block.value} block />;
      case "code":
        // Drawn only once its fence has closed: half a diagram isn't one.
        if (block.lang === "mermaid" && block.closed && codeBlocks.diagrams++ < DRAWN_DIAGRAMS) {
          return <Diagram key={at} source={block.value} code={(props) => <CodeBlock lang="mermaid" value={block.value} highlight={false} {...props} />} />;
        }
        return <CodeBlock key={at} lang={block.lang} value={block.value} highlight={codeBlocks.count++ < HIGHLIGHTED_BLOCKS} />;
      case "quote":
        return <blockquote key={at}>{renderBlocks(block.children, at, codeBlocks, known)}</blockquote>;
      case "hr":
        return <hr key={at} />;
      case "list": {
        const items = block.items.map((item, itemIndex) => (
          <li key={`${at}.${itemIndex}`} className={item.task === null ? undefined : "md-task"}>
            {item.task !== null && (item.task
              ? <SquareCheck role="img" aria-label="Done" size={14} className="md-box" />
              : <Square role="img" aria-label="Not done" size={14} className="md-box" />)}
            {renderBlocks(item.children, `${at}.${itemIndex}`, codeBlocks, known)}
          </li>
        ));
        const spacing = block.tight ? "md-tight" : "md-loose";
        return block.ordered
          ? <ol key={at} start={block.start === 1 ? undefined : block.start} className={spacing}>{items}</ol>
          : <ul key={at} className={spacing}>{items}</ul>;
      }
      case "table": {
        const align = (column: number) => block.align[column] ? `md-${block.align[column]}` : undefined;
        return (
          <div key={at} className="md-table" role="region" aria-label="Table" tabIndex={0}>
            <table>
              <thead>
                <tr>{block.head.map((cell, column) => <th key={column} className={align(column)}>{renderInline(cell, `${at}.h${column}`, false, known)}</th>)}</tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>{row.map((cell, column) => <td key={column} className={align(column)}>{renderInline(cell, `${at}.${rowIndex}.${column}`, false, known)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
    }
  });
}

/** The person's own message: their words exactly as typed (plain text), and each closed fenced code block shown as the
 *  agents' code blocks are, with its copy action, and closed `code` spans as code. Nothing else is read as Markdown. */
export function OwnWords({ text }: { text: string }) {
  const pieces = useMemo(() => splitFences(text), [text]);
  let blocks = 0;
  return pieces.map((piece, index) => piece.kind === "text"
    ? <Fragment key={index}>{splitCodeSpans(piece.text).map((part, at) => part.code
      ? <code key={at} className="font-mono text-[0.9em]">{part.text}</code> : <Fragment key={at}>{part.text}</Fragment>)}</Fragment>
    : <div key={index} className="md my-1.5 whitespace-normal first:mt-0 last:mb-0">
      <CodeBlock lang={piece.lang} value={piece.value} highlight={blocks++ < HIGHLIGHTED_BLOCKS} />
    </div>);
}

/**
 * An agent's or the planner's words, rendered from Markdown. `streaming`: the message is still arriving, so a span
 * opened at its end shows as if closed instead of as raw marks. `known`: addresses to show short (`shortAddress`).
 */
export function Markdown({ text, streaming = false, known, className = "" }: { text: string; streaming?: boolean; known?: readonly string[]; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text, { streaming }), [text, streaming]);
  return <div className={`md ${className}`}>{renderBlocks(blocks, "b", { count: 0, diagrams: 0 }, known && new Set(known))}</div>;
}

/**
 * A line of an agent's words (a card's sentence, a plan's task): inline Markdown only. `compact`: a one-line summary,
 * where a link shows only its label (the address on hover) and line breaks are spaces.
 */
export function InlineMarkdown({ text, compact = false, className = "" }: { text: string; compact?: boolean; className?: string }) {
  const nodes = useMemo(() => parseInline(compact ? text.replace(/\s*\n\s*/g, " ") : text), [text, compact]);
  return <span className={`md-inline ${className}`}>{renderInline(nodes, "i", compact)}</span>;
}
