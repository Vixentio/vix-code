import { createElement, type HTMLAttributes, type ReactNode } from "react";

import { StatusDot, type Tone } from "./StatusDot.tsx";

// The few boxes in a row-based app: something that asks the person (a question, a plan, a trust prompt, a teammate's
// ask, a rewind to confirm). One surface, one padding; everything else stays a row.
export const CARD = "rounded-panel border border-hairline bg-surface-raised p-4";

// An object on a surface, without padding of its own (the design day's language, 2026-12-19): a card in the sidebar, a
// message bubble, a one-line worker card, the composer. 12 px corners, an edge one step above the hairline, the raised
// surface. `OBJECT_QUIET` is the same shape on the surface it sits on (a card that isn't chosen).
export const OBJECT = "rounded-card border border-edge bg-surface-raised";
export const OBJECT_QUIET = "rounded-card border border-transparent";

type Tag = "div" | "li" | "article";

export function Card({ as = "div", className = "", ...props }: HTMLAttributes<HTMLElement> & { as?: Tag }) {
  return createElement(as, { ...props, className: `${CARD} ${className}` });
}

/** A card's first line: its state as a dot and a word, then what it's about ("Needs you · VAT tests"). */
export function CardState({ tone = "needs-you", word = "Needs you", context, className = "" }: {
  tone?: Tone;
  word?: string;
  context?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 items-center gap-1.5 text-xs ${className}`}>
      <StatusDot tone={tone} word={word} className="shrink-0" />
      {context && <span className="min-w-0 truncate text-fg-secondary">· {context}</span>}
    </div>
  );
}
