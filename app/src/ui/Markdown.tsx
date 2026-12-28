// Agents' and the planner's words as Markdown (model/markdown.ts parses; this renders the tree node by node). Never
// HTML: no dangerouslySetInnerHTML, no inline styles (markdown.css styles every node from the theme's tokens).
// Links don't navigate: the window has no general opener (Rust opens only a checked pull request address), so a link
// shows its label, its address and a copy action. Images aren't loaded: their alt text and address show as text.
// The person's own words, tool rows, paths, diffs and terminal output stay plain text and never come here; only a
// closed fenced code block in the person's own message is shown as a code block (OwnWords, model/markdown.ts
// `splitFences`), its text in a <code> element like an agent's.

import { useWindow } from "@vixentio/ui/window";
import { Check, Copy, ImageOff, Square, SquareCheck } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";

import { inlineText, parseInline, parseMarkdown, shortAddress, splitCodeSpans, splitFences, type Block, type Inline } from "../model/markdown.ts";
import { CodeBlock } from "./Code.tsx";
import { Diagram } from "./Diagram.tsx";
import { MathText } from "./MathText.tsx";
import "./markdown.css";

/** Code blocks after this many in one message are shown unhighlighted. */
const HIGHLIGHTED_BLOCKS = 24;
/** Diagrams after this many in one message are shown as their source. */
const DRAWN_DIAGRAMS = 12;
/** An image's address is shown up to this long (a data address can be very long). */
const SHOWN_ADDRESS = 200;

/** Puts words on the clipboard and says whether it took them: it can refuse, or not be there at all. */
export const putOnClipboard = (clipboard: Pick<Clipboard, "writeText"> | undefined, text: string): Promise<"copied" | "refused"> =>
  (clipboard?.writeText(text) ?? Promise.reject()).then(() => "copied", () => "refused");

export function useCopy(text: string) {
  const win = useWindow();
  const [said, setSaid] = useState<"copied" | "refused" | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const copy = () => {
    void putOnClipboard(win.navigator.clipboard, text).then((word) => {
      setSaid(word);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaid(null), word === "copied" ? 1500 : 4000);
    });
  };
  return { copied: said === "copied", refused: said === "refused", copy };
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

/** What a closed code block offers beside Copy (ui/RunInTerminal.tsx). */
export type CodeAction = (lang: string | null, value: string) => ReactNode;

/** A code block. One still being written is coloured anew as a whole each time, so the longer it is, the longer it waits
 *  for the next time; closed, it is there at once. */
function Code({ block, highlight, open, action }: { block: Extract<Block, { kind: "code" }>; highlight: boolean; open: boolean; action: ReactNode }) {
  const win = useWindow();
  const [drawn, setDrawn] = useState(block.value);
  const last = useRef(0);
  const waits = open && drawn !== block.value && block.value.startsWith(drawn);
  if (!waits && drawn !== block.value) setDrawn(block.value);
  useEffect(() => {
    if (!waits) return;
    const timer = win.setTimeout(() => { last.current = win.performance.now(); setDrawn(block.value); }, Math.max(0, last.current + block.value.length / 100 - win.performance.now()));
    return () => win.clearTimeout(timer);
  }, [waits, block.value, win]);
  return <CodeBlock lang={block.lang} value={waits ? drawn : block.value} highlight={highlight} action={action} />;
}

const HEADINGS = { 1: "h3", 2: "h4", 3: "h5", 4: "h6", 5: "h6", 6: "h6" } as const;

function renderBlocks(blocks: Block[], key: string, codeBlocks: { count: number; diagrams: number; streaming: boolean; action?: CodeAction }, known?: ReadonlySet<string>): ReactNode[] {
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
        return <Code key={at} block={block} highlight={codeBlocks.count++ < HIGHLIGHTED_BLOCKS} open={codeBlocks.streaming && !block.closed}
          action={block.closed && codeBlocks.action?.(block.lang, block.value)} />;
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
 * opened at its end shows as if closed instead of as raw marks. `known`: addresses to show short (`shortAddress`). `busy`:
 * more of a whole message is about to be drawn, so a screen reader waits for it.
 */
export function Markdown({ text, streaming = false, known, action, className = "", ref, busy = false }: {
  text: string; streaming?: boolean; known?: readonly string[]; action?: CodeAction; className?: string; ref?: Ref<HTMLDivElement>; busy?: boolean;
}) {
  const blocks = useMemo(() => parseMarkdown(text, { streaming }), [text, streaming]);
  return <div ref={ref} aria-busy={busy || undefined} className={`md ${className}`}>{renderBlocks(blocks, "b", { count: 0, diagrams: 0, streaming, action }, known && new Set(known))}</div>;
}

/**
 * A line of an agent's words (a card's sentence, a plan's task): inline Markdown only. `compact`: a one-line summary,
 * where a link shows only its label (the address on hover) and line breaks are spaces.
 */
export function InlineMarkdown({ text, compact = false, className = "" }: { text: string; compact?: boolean; className?: string }) {
  const nodes = useMemo(() => parseInline(compact ? text.replace(/\s*\n\s*/g, " ") : text), [text, compact]);
  return <span className={`md-inline ${className}`}>{renderInline(nodes, "i", compact)}</span>;
}
