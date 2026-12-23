import { GLYPH_SHAPE, GLYPH_TOKEN, type GlyphKind } from "./stateGlyphs.ts";

const INK: Record<(typeof GLYPH_TOKEN)[GlyphKind], string> = {
  "vx-accent-text": "text-accent",
  "vx-success": "text-success",
  "vx-warning": "text-warning",
  "vx-danger": "text-danger",
  "vx-text-secondary": "text-fg-secondary",
  "vx-text-tertiary": "text-fg-tertiary",
};

/** A state's shape (stateGlyphs.ts), 10 px, for the eye only: the row's name says the state in words. */
export function StateGlyph({ kind, className = "" }: { kind: GlyphKind; className?: string }) {
  const shape = GLYPH_SHAPE[kind];
  return (
    <svg aria-hidden viewBox="0 0 10 10" data-state={kind}
      className={`size-2.5 shrink-0 ${INK[GLYPH_TOKEN[kind]]} ${kind === "running" ? "animate-vx-pulse" : ""} ${className}`}
      fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      {shape === "ring" && <circle cx="5" cy="5" r="3.4" strokeWidth="1.6" />}
      {shape === "dot" && <circle cx="5" cy="5" r="3.6" fill="currentColor" stroke="none" />}
      {shape === "question" && <>
        <path d="M3.2 3.5a1.8 1.8 0 1 1 2.7 1.6c-.6.3-.9.7-.9 1.3v.2" strokeWidth="1.5" />
        <circle cx="5" cy="8.7" r=".85" fill="currentColor" stroke="none" />
      </>}
      {shape === "cross" && <path d="M2.6 2.6l4.8 4.8M7.4 2.6 2.6 7.4" strokeWidth="1.6" />}
      {shape === "bars" && <>
        <rect x="2.4" y="2" width="1.9" height="6" rx=".6" fill="currentColor" stroke="none" />
        <rect x="5.7" y="2" width="1.9" height="6" rx=".6" fill="currentColor" stroke="none" />
      </>}
      {shape === "dash" && <path d="M2.2 5h5.6" strokeWidth="1.6" />}
      {shape === "dashed-ring" && <circle cx="5" cy="5" r="3.4" strokeWidth="1.2" strokeDasharray="1.8 1.4" />}
      {shape === "square" && <rect x="2.6" y="2.6" width="4.8" height="4.8" rx="1" fill="currentColor" stroke="none" />}
    </svg>
  );
}
