import { GLYPH_SHAPE, GLYPH_TOKEN, type GlyphKind } from "./stateGlyphs.ts";

const INK: Record<(typeof GLYPH_TOKEN)[GlyphKind], string> = {
  "vx-text-primary": "text-fg",
  "vx-danger": "text-danger",
  "vx-text-secondary": "text-fg-secondary",
  "vx-text-tertiary": "text-fg-tertiary",
};

/** The Cube's faces: top, right, left. */
const FACES = ["M7 1 12.2 4 7 7 1.8 4Z", "M12.2 4V10L7 13V7Z", "M7 7V13L1.8 10V4Z"];
const CUBE = {
  "cube-working": "vx-cube-working",
  // The gap between a solid cube's faces is the surface showing through.
  "cube-solid": "[&_path]:scale-[0.93] [&_path]:origin-center [&_path]:[transform-box:fill-box] [&_path]:fill-current [&_path]:stroke-none",
  "cube-signal": "[&_path]:fill-signal",
  "cube-dashed": "[&_path]:[stroke-dasharray:1.4_1.4]",
} as const;

/** A state's shape (stateGlyphs.ts), 14 px, for the eye only: the row's name says the state in words. */
export function StateGlyph({ kind, className = "" }: { kind: GlyphKind; className?: string }) {
  const shape = GLYPH_SHAPE[kind];
  return (
    <svg aria-hidden viewBox="0 0 14 14" data-state={kind}
      className={`size-3.5 shrink-0 ${INK[GLYPH_TOKEN[kind]]} ${shape in CUBE ? CUBE[shape as keyof typeof CUBE] : ""} ${className}`}
      fill="none" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round" strokeLinejoin="round">
      {shape in CUBE && FACES.map((d) => <path key={d} d={d} />)}
      {shape === "cross" && <path d="M4 4l6 6M10 4l-6 6" strokeWidth="1.6" />}
      {shape === "bars" && <path d="M5 4v6M9 4v6" strokeWidth="1.8" />}
      {shape === "dashed-ring" && <circle cx="7" cy="7" r="4.2" strokeWidth="1.2" strokeDasharray="1.8 1.5" />}
      {shape === "square" && <rect x="4.5" y="4.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" />}
    </svg>
  );
}
