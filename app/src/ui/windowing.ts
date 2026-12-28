// Which rows of a long list are in the DOM (a lane's events after a day of work): the rows near the viewport, the
// newest few, and any the list must always keep. The rest are folded into gaps of their (measured or estimated)
// height, so the scroll area keeps its size and the scroll bar its place. Pure: the component measures, this decides.

/** A run of rows in the DOM, or a gap standing in for rows that aren't. `from` and `to` are row indexes, `to` excluded. */
export type Part = { kind: "rows"; from: number; to: number } | { kind: "gap"; from: number; to: number; height: number };

export interface WindowInput {
  /** Each row's height in pixels, measured or estimated; its length is the number of rows. */
  heights: readonly number[];
  /** The viewport's top and bottom, in pixels from the list's own top (they may lie outside the list). */
  top: number;
  bottom: number;
  /** How far beyond the viewport, above and below, rows stay in the DOM. */
  overscan: number;
  /** The newest rows always stay (what a following reader sees, and what arrives next). */
  tail: number;
  /** Rows that always stay, wherever they are (an open question, a panel in use). */
  keep?: readonly number[];
  /** Below this many rows every row is drawn, as one run (a short list needs no window). */
  from?: number;
}

/** The first and last row (inclusive) that the span `[top, bottom]` touches, or null when the list is empty. */
export function rowsBetween(heights: readonly number[], top: number, bottom: number): [number, number] | null {
  const count = heights.length;
  if (count === 0) return null;
  let first = -1;
  let last = count - 1;
  let y = 0;
  for (let index = 0; index < count; index += 1) {
    const end = y + Math.max(0, heights[index]!);
    if (first < 0 && end > top) first = index;
    if (y > bottom) { last = Math.max(first, index - 1); break; }
    y = end;
  }
  if (first < 0) first = count - 1; // the span is below the list: its last row is nearest
  return [first, Math.max(first, last)];
}

/** The list as runs of rows to draw and gaps to stand in for the rest, in order, covering every row once. */
export function windowParts({ heights, top, bottom, overscan, tail, keep = [], from: whole = 0 }: WindowInput): Part[] {
  const count = heights.length;
  if (count === 0) return [];
  if (count < whole) return [{ kind: "rows", from: 0, to: count }];
  const shown = new Uint8Array(count);
  const near = rowsBetween(heights, top - overscan, bottom + overscan);
  if (near) for (let index = near[0]; index <= near[1]; index += 1) shown[index] = 1;
  for (let index = Math.max(0, count - tail); index < count; index += 1) shown[index] = 1;
  for (const index of keep) if (index >= 0 && index < count) shown[index] = 1;
  const parts: Part[] = [];
  let from = 0;
  while (from < count) {
    const drawn = shown[from] === 1;
    let to = from;
    let height = 0;
    while (to < count && (shown[to] === 1) === drawn) { height += Math.max(0, heights[to]!); to += 1; }
    parts.push(drawn ? { kind: "rows", from, to } : { kind: "gap", from, to, height });
    from = to;
  }
  return parts;
}

/** Whether every row from `first` to `last` (inclusive) is drawn: if so, a scroll needs no new window. */
export function drawsAll(parts: readonly Part[], first: number, last: number): boolean {
  for (const part of parts) {
    if (part.kind === "gap" && part.from <= last && part.to > first) return false;
  }
  return parts.length > 0 && parts[parts.length - 1]!.to > last;
}

/** The rows the parts draw that aren't in `seen` (the rows found in the DOM): a row that draws nothing is 0 px high. */
export function emptyRows(parts: readonly Part[], seen: ReadonlySet<number>): number[] {
  const empty: number[] = [];
  for (const part of parts) {
    if (part.kind !== "rows") continue;
    for (let index = part.from; index < part.to; index += 1) if (!seen.has(index)) empty.push(index);
  }
  return empty;
}

/**
 * A row's height: what was measured for its key, else the middle of what was measured, else `fallback`. The middle,
 * not the average: the rows measured first are the newest (a run's long closing message among them), and an average
 * pulled up by a few tall rows made a long lane look twice its length until the reader scrolled through it.
 */
export function estimatedHeights(keys: readonly string[], measured: ReadonlyMap<string, number>, fallback: number): number[] {
  // Rows that drew nothing (0 px) say nothing about how tall a row is.
  const known = [...measured.values()].filter((height) => height > 0).sort((a, b) => a - b);
  const middle = known.length >> 1;
  const estimate = !known.length ? fallback : known.length % 2 ? known[middle]! : (known[middle - 1]! + known[middle]!) / 2;
  return keys.map((key) => measured.get(key) ?? estimate);
}

/** Row keys with every repeat made its own (`a`, `a#2`): two rows must never share a measurement. */
export function distinctKeys(keys: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return keys.map((key) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? key : `${key}#${n}`;
  });
}

/**
 * How far to move the scroll so a reader's row is back where it was, in whole pixels: nothing under one pixel (some
 * engines keep the scroll position as an integer, and cut a fraction to a whole pixel every time).
 */
export function scrollCorrection(delta: number): number {
  return Math.abs(delta) < 1 ? 0 : Math.round(delta);
}

/**
 * Whether a stream keeps following its newest row after a scroll. At the very end it does. A move up, by however
 * little, leaves the end (a trackpad moves a pixel or two per event, and while an agent streams the stream is pinned
 * back many times a second: a rule that waits for the reader to be 24 px away never lets them leave). A move down
 * that lands near the end follows again. While find holds the stream it never follows. `follow`: whether the stream is
 * kept at its end at all now; while it isn't, one read from the top was never at it. `grew`: how much taller the stream's
 * area is than when `lastTop` was taken.
 */
export function followsAfterScroll(scroll: { fromEnd: number; top: number; lastTop: number; held: boolean; following?: boolean; follow?: boolean; grew?: number }): boolean {
  if (scroll.held) return false;
  // A reader above the end gets there by going down. Content that shrank under them (a turn that folded) leaves them at the end
  // too, and they didn't ask for what comes next.
  if (scroll.fromEnd < 1) return scroll.following !== false || scroll.top > scroll.lastTop;
  // A taller area (the message box is one line again once its message is sent) moves its rows up by itself, and an agent
  // can write in that same moment.
  const { grew = 0 } = scroll;
  if (scroll.top < scroll.lastTop) return grew > 0 && scroll.lastTop - scroll.top <= grew + 1 && !!scroll.following && scroll.follow !== false;
  // Only a move up leaves the end. A following stream found far from it without one is being resized: the window's edge
  // is dragged, and its rows wrapped again after the scroll this event is about.
  if (scroll.following && scroll.follow !== false) return true;
  // An event that moved nothing (the list put the reader's row back, or made room for the find bar) decides nothing:
  // a reader a few pixels above the end isn't taken back to it.
  if (scroll.top === scroll.lastTop && scroll.following !== undefined) return scroll.following;
  return scroll.fromEnd < 24;
}

/** What a reader is at: the rows in view and how far under the area's top each begins, and before them the last one above. */
export interface Reading<Row> { above: Row | null; rows: { row: Row; offset: number }[] }

export function rowsRead<Row>(rows: Iterable<Row>, boxOf: (row: Row) => { top: number; bottom: number }, area: { top: number; bottom: number }): Reading<Row> {
  const read: Reading<Row> = { above: null, rows: [] };
  for (const row of rows) {
    const { top, bottom } = boxOf(row);
    if (bottom <= top) continue; // it draws nothing now
    if (top >= area.bottom) break;
    if (bottom > area.top) read.rows.push({ row, offset: top - area.top });
    else if (!read.rows.length) read.above = row;
  }
  return read;
}

/** Where the reader's place goes back to: the first of their rows that is still there, where it was. When all they saw went
 *  under a line above it (a turn that folded), that line, `under` the area's top; null: nothing folded. */
export function placeOf<Row>({ above, rows }: Reading<Row>, isThere: (row: Row) => boolean, under: number | null): { row: Row; offset: number } | null {
  return rows.find(({ row }) => isThere(row)) ?? (under !== null && rows.length && above && isThere(above) ? { row: above, offset: under } : null);
}
