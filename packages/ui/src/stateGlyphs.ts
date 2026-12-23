// A state's own small shape (10 px), so a row's state is never colour alone: a ring while it works, a filled dot when
// it's ready for review, a question when it asks, a cross when it failed, two bars when it's paused, a dash while it
// waits, a dashed ring for a draft and a small square once it ended (finished or stopped). Each is drawn in a token
// that stands at 3:1 on the tree (app/tests/tokens.test.ts measures them); the word is always in the row's name too.

import type { Tone } from "./StatusDot.tsx";

export type GlyphKind = Tone | "paused";

/** The `--vx-*` token each shape is drawn in. */
export const GLYPH_TOKEN: Record<GlyphKind, "vx-accent-text" | "vx-success" | "vx-warning" | "vx-danger" | "vx-text-secondary" | "vx-text-tertiary"> = {
  running: "vx-accent-text",
  review: "vx-success",
  "needs-you": "vx-warning",
  failed: "vx-danger",
  paused: "vx-text-secondary",
  waiting: "vx-text-tertiary",
  draft: "vx-text-tertiary",
  done: "vx-text-tertiary",
};

/** The shape each state draws, by name, so two states never share one. */
export const GLYPH_SHAPE: Record<GlyphKind, "ring" | "dot" | "question" | "cross" | "bars" | "dash" | "dashed-ring" | "square"> = {
  running: "ring",
  review: "dot",
  "needs-you": "question",
  failed: "cross",
  paused: "bars",
  waiting: "dash",
  draft: "dashed-ring",
  done: "square",
};
