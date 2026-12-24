// A state's own small shape (14 px), so a row's state is never colour alone. Most are the Cube (the app's mark): one face
// filled in turn while it works, all three when it's ready for review, yellow when it needs the person, a dashed outline
// while it waits. A cross when it failed, two bars when it's paused, a dashed ring for a draft and a small square once it
// ended. Each is drawn in a token that stands at 3:1 on the tree (app/tests/tokens.test.ts measures them); the word is
// always in the row's name too.

import type { Tone } from "./StatusDot.tsx";

export type GlyphKind = Tone | "paused";

/** The `--vx-*` token each shape's outline is drawn in. */
export const GLYPH_TOKEN: Record<GlyphKind, "vx-text-primary" | "vx-danger" | "vx-text-secondary" | "vx-text-tertiary"> = {
  running: "vx-text-primary",
  review: "vx-text-primary",
  "needs-you": "vx-text-primary",
  failed: "vx-danger",
  paused: "vx-text-secondary",
  waiting: "vx-text-tertiary",
  draft: "vx-text-tertiary",
  done: "vx-text-tertiary",
};

/** The shape each state draws, by name, so two states never share one. */
export const GLYPH_SHAPE: Record<GlyphKind, "cube-working" | "cube-solid" | "cube-signal" | "cube-dashed" | "cross" | "bars" | "dashed-ring" | "square"> = {
  running: "cube-working",
  review: "cube-solid",
  "needs-you": "cube-signal",
  failed: "cross",
  paused: "bars",
  waiting: "cube-dashed",
  draft: "dashed-ring",
  done: "square",
};
