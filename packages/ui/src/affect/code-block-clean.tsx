// affectUI · code-block-clean (free, MIT): https://www.affectui.com/r/code-block-clean.json. License: LICENSE-affectui.md in this folder.
// Vixentio's changes: the CSS on a constructed stylesheet (AffectStyle, ./style.ts) for the app's CSP; the theme's own
// tokens; the app's colours (its lines come in already drawn) instead of the item's colouriser; added and removed lines;
// numbers drawn by CSS, one element a line, so a long file stays light; the window it's drawn in, not the main one.
"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useWindow } from "../window.ts";
import { AffectStyle } from "./style.ts";

/*
 * Code Block (Clean). Code on a faint panel with a hairline: a header with the file name (or the language) and a copy
 * button that turns into a check for a moment. Optional line numbers that stay beside their line, marked lines, wrapping
 * instead of scrolling, and a max height after which the code scrolls inside.
 */

export type CodeBlockLine = {
  number: number | null;
  text: ReactNode;
  /** An added or removed line: a wash over the whole row, its sign beside the number, and the word for screen readers. */
  mark?: "added" | "removed";
  /** What stands between the number and the code (who wrote the line). */
  lead?: ReactNode;
};

export type CodeBlockProps = {
  /** Copied exactly as given; without it there's no copy button. */
  code?: string;
  /** Shown in the header: a file's name, or the language. Without it, a copy button or `actions` there's no header. */
  title?: ReactNode;
  /** The same in words, for screen readers: the code region's name. */
  label?: string;
  /** Beside Copy. */
  actions?: ReactNode;
  /** The code line by line, each with its number; or `children`, drawn as one text. */
  lines?: readonly CodeBlockLine[];
  children?: ReactNode;
  /** A diff: a column for the signs, on the page's own surface. */
  diff?: boolean;
  /** Long lines wrap instead of scrolling sideways. */
  wrap?: boolean;
  /** A line under the code. */
  note?: ReactNode;
  className?: string;
  /** On the part that scrolls, for its height. */
  bodyClassName?: string;
};

export function CodeBlock({ code, title, label, actions, lines, children, diff, wrap, note, className, bodyClassName }: CodeBlockProps) {
  const win = useWindow();
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [copied, setCopied] = useState(false);

  // A scrolling block is reachable by Tab, so keyboard users can scroll it with the arrow keys
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new win.ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [win, wrap]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const copy = () => void win.navigator.clipboard?.writeText(code ?? "").then(() => setCopied(true), () => undefined);
  const last = lines?.reduce((most, line) => Math.max(most, line.number ?? 0), 0);
  // 0: lines without numbers, whose signs still have their column
  const digits = lines && (last ? Math.min(6, Math.max(2, String(last).length)) : 0);

  return (
    <figure className={["ui-codec", className].filter(Boolean).join(" ")} data-wrap={wrap || undefined} data-diff={diff || undefined} data-digits={digits}>
      <AffectStyle id="ui-code-block-clean" css={css} />
      {(title || actions || code !== undefined) && (
        <figcaption className="ui-codec__head">
          <span className="ui-codec__label">{title}</span>
          {actions}
          {code !== undefined && (
            <button type="button" className="ui-codec__copy" data-copied={copied || undefined}
              aria-label={copied ? "Copied" : "Copy code"} title={copied ? "Copied" : "Copy code"} onClick={copy}>
              <svg className="ui-codec__copy-icon" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8.5" height="8.5" rx="2" />
                <path d="M10.5 3.75v-.25A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h.25" />
              </svg>
              <svg className="ui-codec__copy-done" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.4 6.6 11.3 12.5 4.9" />
              </svg>
            </button>
          )}
        </figcaption>
      )}
      {/* Screen readers hear the copy – the button's new name alone isn't announced */}
      {code !== undefined && <span className="ui-codec__sr" role="status">{copied ? "Copied" : ""}</span>}
      <div ref={scroller} className={["ui-codec__scroll", bodyClassName].filter(Boolean).join(" ")} tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? "region" : undefined} aria-label={scrolls ? `${label || "Code"}, code` : undefined}>
        <pre className="ui-codec__pre" dir="ltr">
          <code className="ui-codec__code">{lines ? <Lines lines={lines} /> : children}</code>
        </pre>
      </div>
      {note && <p className="ui-codec__note">{note}</p>}
    </figure>
  );
}

const Lines = memo(function Lines({ lines }: { lines: readonly CodeBlockLine[] }) {
  return lines.map((line, i) => (
    <span key={i} className="ui-codec__line" data-n={line.number ?? undefined} data-mark={line.mark}>
      {line.lead ? <span className="ui-codec__led">{line.lead}<span>{line.text}{"\n"}</span></span> : <>{line.text}{"\n"}</>}
    </span>
  ));
});

/* ---------- Styles ---------- */

const css = /* css */ `
.ui-codec {
  --ui-codec-gutter: 0px;
  --ui-codec-sign: 0px;
  box-sizing: border-box;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  border: 1px solid var(--vx-hairline);
  border-radius: var(--radius-card, 8px);
  background: var(--vx-surface-chrome);
  color: var(--vx-text-primary);
}
.ui-codec[data-diff] { --ui-codec-sign: 16px; background: var(--vx-surface-content); }

/* Header: the name on the left, copy on the right */
.ui-codec__head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 4px 0 12px;
  border-bottom: 1px solid var(--vx-hairline);
  user-select: none;
  -webkit-user-select: none;
}
.ui-codec__label { display: flex; flex: 1; align-items: center; gap: 8px; min-width: 0; overflow: hidden; font-size: 12px; line-height: 16px; color: var(--vx-text-secondary); white-space: nowrap; }
.ui-codec__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* Copy: a quiet ghost button; the copy glyph turns into a check */
.ui-codec__copy {
  position: relative;
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-control, 6px);
  color: var(--vx-text-tertiary);
}
.ui-codec__copy svg {
  position: absolute;
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: opacity 160ms ease-out, transform 160ms ease-out;
}
.ui-codec__copy-done { opacity: 0; transform: scale(0.7); }
.ui-codec__copy:is([data-copied], :hover) { color: var(--vx-text-primary); }
.ui-codec__copy:hover { background: var(--vx-hover-wash); }
.ui-codec__copy[data-copied] .ui-codec__copy-icon { opacity: 0; transform: scale(0.7); }
.ui-codec__copy[data-copied] .ui-codec__copy-done { opacity: 1; transform: none; }

/* The code: scrolls sideways (or wraps) and, past its height, down – never wider than its container */
.ui-codec__scroll { flex: 1 1 auto; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior-x: contain; scrollbar-width: thin; }
.ui-codec__scroll:focus-visible { outline: 2px solid var(--vx-focus); outline-offset: -2px; }
.ui-codec__pre {
  margin: 0;
  padding: 8px 0;
  font-family: var(--font-mono);
  font-size: var(--vx-code-size, 12px);
  line-height: 1.667;
  tab-size: 4;
  text-align: left;
  white-space: pre;
  overflow-wrap: normal;
}
.ui-codec[data-diff] .ui-codec__pre { padding: 4px 0; }
.ui-codec__code { display: block; box-sizing: border-box; width: max-content; min-width: 100%; padding: 0 12px; font: inherit; }
.ui-codec[data-digits] .ui-codec__code { padding: 0; }
.ui-codec[data-wrap] .ui-codec__code { width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }

/* Line numbers: beside their line's first row, never selected or copied with it */
.ui-codec[data-digits] { --ui-codec-gutter: calc(2ch + 26px); }
.ui-codec[data-digits="0"] { --ui-codec-gutter: 12px; }
.ui-codec[data-digits="3"] { --ui-codec-gutter: calc(3ch + 26px); }
.ui-codec[data-digits="4"] { --ui-codec-gutter: calc(4ch + 26px); }
.ui-codec[data-digits="5"] { --ui-codec-gutter: calc(5ch + 26px); }
.ui-codec[data-digits="6"] { --ui-codec-gutter: calc(6ch + 26px); }
.ui-codec__line { position: relative; display: block; padding: 0 14px 0 calc(var(--ui-codec-gutter) + var(--ui-codec-sign)); }
.ui-codec__line::before {
  content: attr(data-n);
  content: attr(data-n) / "";
  position: absolute;
  left: 0;
  box-sizing: border-box;
  width: var(--ui-codec-gutter);
  padding-right: 12px;
  color: var(--vx-syn-line);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.ui-codec__led { display: flex; }
.ui-codec__led > :last-child { flex: 1; min-width: 0; }

/* Marked lines: the wash, the number and the sign say the same */
.ui-codec__line[data-mark="added"] { background: var(--vx-success-wash); }
.ui-codec__line[data-mark="removed"] { background: var(--vx-danger-wash); }
.ui-codec__line[data-mark="added"]::before, .ui-codec__line[data-mark="added"]::after { color: var(--vx-success); }
.ui-codec__line[data-mark="removed"]::before, .ui-codec__line[data-mark="removed"]::after { color: var(--vx-danger); }
.ui-codec__line[data-mark]::after { position: absolute; top: 0; left: var(--ui-codec-gutter); }
.ui-codec__line[data-mark="added"]::after { content: "+"; content: "+" / "Added line"; }
.ui-codec__line[data-mark="removed"]::after { content: "−"; content: "−" / "Removed line"; }

.ui-codec__note { margin: 0; padding: 6px 12px; border-top: 1px solid var(--vx-hairline); font-size: 12px; line-height: 16px; color: var(--vx-text-secondary); }

@media (prefers-reduced-motion: reduce) {
  .ui-codec__copy svg { transition: none; }
}
`;
