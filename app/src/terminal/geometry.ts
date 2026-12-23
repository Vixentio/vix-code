// The terminal's size in columns and rows, worked out the way xterm's fit addon does, so the size the shell is told
// is the size xterm draws: the box less the `.xterm` padding (terminal.css) and the scrollbar xterm keeps clear on
// the right. Pure, so the arithmetic is tested without a DOM.

/** `.vix-terminal .xterm` padding in terminal.css; keep the two in step. */
export const TERMINAL_PADDING = { top: 4, right: 0, bottom: 0, left: 24 } as const;
/** xterm's own vertical scrollbar width (`ViewportConstants.DEFAULT_SCROLL_BAR_WIDTH`), reserved by the fit addon. */
export const SCROLLBAR_WIDTH = 14;
/** The pane's header above the terminal box (h-8) and the box's top hairline. */
export const TERMINAL_CHROME_HEIGHT = 32 + 1;

/** xterm's limits that the fit addon keeps (at least 2 columns and 1 row), and the bounds the core accepts. */
const MIN_COLS = 2;
const MIN_ROWS = 1;
const MAX_COLS = 500;
const MAX_ROWS = 300;

export interface Box { width: number; height: number }
export interface Cell { width: number; height: number }

/** Columns and rows that fit a box of `width` × `height` CSS pixels with cells of `cell`, or null before xterm has
 * measured a cell. */
export function fitGeometry(box: Box, cell: Cell, padding = TERMINAL_PADDING, scrollbar = SCROLLBAR_WIDTH) {
  if (!(cell.width > 0) || !(cell.height > 0)) return null;
  const width = Math.max(0, Math.floor(box.width)) - padding.left - padding.right - scrollbar;
  const height = Math.floor(box.height) - padding.top - padding.bottom;
  return {
    cols: Math.min(MAX_COLS, Math.max(MIN_COLS, Math.floor(width / cell.width))),
    rows: Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.floor(height / cell.height))),
  };
}

/** A cell's size for Geist Mono before xterm measures one: its advance is 0.6 em; the row is the font's line box
 * (about 1.2 em) times xterm's line height. Only used for the size the shell first opens with; the measured size
 * replaces it as soon as xterm draws. */
export function estimatedCell(fontSize: number, lineHeight: number): Cell {
  return { width: fontSize * 0.6, height: Math.floor(fontSize * 1.2 * lineHeight) };
}

/** The size the shell opens with, from the whole pane (header included) before the terminal box exists. */
export function openingGeometry(pane: Box, fontSize: number, lineHeight: number) {
  const box = { width: pane.width, height: Math.max(0, pane.height - TERMINAL_CHROME_HEIGHT) };
  return fitGeometry(box, estimatedCell(fontSize, lineHeight)) ?? { cols: 80, rows: 24 };
}
