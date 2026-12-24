// affectUI · skeleton-clean (free, MIT): https://www.affectui.com/r/skeleton-clean.json. License: LICENSE-affectui.md in this folder.
// Vixentio's changes: the CSS on a constructed stylesheet (AffectStyle, ./style.ts) for the app's CSP; sizes by class
// instead of inline styles; the theme's own tokens; the shape breathes by opacity instead of a sheen; its words are in
// the page, not only a label.
"use client";

import type { ReactNode } from "react";

import { AffectStyle } from "./style.ts";

/*
 * Skeleton (Clean). A grey shape that stands in for text or a picture while the data loads, every one in step. Loading
 * wraps the skeletons of one area, tells screen readers what loads and fades them in a beat late, so a fast load never
 * flashes them.
 */

/** Give it the size of what it replaces, by class ("h-3 w-40"). */
export function Skeleton({ className }: { className: string }) {
  return <span className={`ui-sklc ${className}`} aria-hidden="true" />;
}

/** `label`: what loads, in words ("Loading the pull request…"). `className`: the real layout's, so nothing moves when the
 *  data lands. */
export function Loading({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={["ui-sklc-loading", className].filter(Boolean).join(" ")} role="status" aria-busy="true">
      <AffectStyle id="ui-skeleton-clean" css={css} />
      <span className="ui-sklc__words">{label}</span>
      {children}
    </div>
  );
}

const css = /* css */ `
.ui-sklc { display: block; flex: none; max-width: 100%; border-radius: 4px; background: var(--vx-selection); animation: ui-sklc-breathe 1.6s ease-in-out infinite; }
@keyframes ui-sklc-breathe { 50% { opacity: 0.5; } }
.ui-sklc__words { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* A load under 150ms never shows the skeletons at all */
.ui-sklc-loading { position: relative; animation: ui-sklc-in 200ms ease-out 150ms both; }
@keyframes ui-sklc-in { from { opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  .ui-sklc, .ui-sklc-loading { animation: none; }
}
`;
