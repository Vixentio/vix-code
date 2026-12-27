// A long list of events, drawn in a window: after a day of agent work a lane holds thousands of rows, and drawing
// them all makes every new event, every scroll and the first paint slow. Only the rows near the viewport, the newest
// rows and the rows a list must keep are in the DOM; the rest are gaps of their measured (or estimated) height, so
// the scroll bar keeps its size and place. The list stays a list: each drawn row says its position and the list's size.
// Reading on, scrolling back and following the newest work as before (Stream keeps the end in view while following;
// a reader scrolled back keeps the row they read in place while rows above are measured). The page's own find sees
// only the drawn rows, so the app has its own (FindBar.tsx): it asks for a row with `FIND_REVEAL`, which draws it.

import { useWindow, windowOf } from "@vixentio/ui/window";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { drawsAll, emptyRows, estimatedHeights, rowsBetween, scrollCorrection, windowParts, distinctKeys } from "./windowing.ts";

/** The stream's scroll area and whether it follows the newest, from `Stream` (Events.tsx). */
export const StreamArea = createContext<{
  area: RefObject<HTMLDivElement | null>; following: RefObject<boolean>;
  /** Brings the end into view if the stream follows the newest (not while find holds it or the reader scrolled back). */
  pin: () => void;
  /** Says the list just moved the scroll itself, so the next scroll event isn't read as the reader moving. */
  settled?: () => void;
} | null>(null);

/**
 * Find's request on the stream's scroll area (Stream, Events.tsx): `detail` is a row's key. The list draws that row
 * from then on, wherever it is, so it can be scrolled to; the stream stops following the newest until `FIND_RELEASE`.
 */
export const FIND_REVEAL = "vx-find-reveal";
export const FIND_RELEASE = "vx-find-release";
/** The reader opened or closed something in the stream: what is under it moves, so no list puts a row back where it was. */
export const STREAM_TURNED = "vx-stream-turned";

/** Below this many rows a list is drawn whole. */
export const WINDOW_FROM = 150;
const OVERSCAN = 1200;
const TAIL = 30;
const FALLBACK_HEIGHT = 56;

type View = { top: number; bottom: number };

const marginTop = (el: HTMLElement) => parseFloat(windowOf(el).getComputedStyle(el).marginTop) || 0;

/** `keys`: every row's stable key, in order; `draw(i)`: row `i`, an `<li>` carrying `data-key` (only drawn rows are made). */
export function EventWindow({ keys, draw, keep = [] }: { keys: string[]; draw: (index: number) => ReactNode; keep?: number[] }) {
  const stream = useContext(StreamArea);
  const win = useWindow();
  const start = useRef<HTMLLIElement>(null);
  const end = useRef<HTMLLIElement>(null);
  const measured = useRef(new Map<string, number>());
  // What a reader scrolled back is looking at: a drawn row's key and its distance from the area's top.
  const anchor = useRef<{ key: string; offset: number } | null>(null);
  const [view, setView] = useState<View>({ top: 0, bottom: 1000 });
  const [, remeasured] = useState(0);
  const passes = useRef(0);
  const later = useRef(0);
  useEffect(() => () => { if (later.current) win.cancelAnimationFrame(later.current); }, [win]);
  // The row find last asked for: drawn like a kept row, so going to a match brings it into the DOM.
  const [revealed, setRevealed] = useState<string | null>(null);
  const latestKeys = useRef(keys);
  latestKeys.current = keys;
  useEffect(() => {
    const area = stream?.area.current;
    if (!area) return;
    const reveal = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (typeof key === "string" && latestKeys.current.includes(key)) setRevealed(key);
    };
    // Find closed: the row it found is drawn only when the window would draw it.
    const release = () => setRevealed(null);
    const turned = () => { anchor.current = null; };
    area.addEventListener(FIND_REVEAL, reveal);
    area.addEventListener(FIND_RELEASE, release);
    area.addEventListener(STREAM_TURNED, turned);
    return () => { area.removeEventListener(FIND_REVEAL, reveal); area.removeEventListener(FIND_RELEASE, release); area.removeEventListener(STREAM_TURNED, turned); };
  }, [stream]);
  const revealedIndex = revealed === null ? -1 : keys.indexOf(revealed);
  // The row a reader scrolled back is reading stays drawn wherever it moves, so rows that come in above it (a long
  // lane's earlier messages read back from disk, EarlierItems.tsx) can't push it out of the window before the layout
  // effect below puts it back where the reader saw it.
  const anchorIndex = anchor.current && stream && !stream.following.current ? keys.indexOf(anchor.current.key) : -1;
  const kept = [...keep, ...(revealedIndex >= 0 ? [revealedIndex] : []), ...(anchorIndex >= 0 ? [anchorIndex] : [])];


  // Where the viewport is, in the list's own coordinates (the list may start below other rows of the stream).
  const viewOf = (): View | null => {
    const area = stream?.area.current;
    const first = start.current;
    if (!area || !first) return null;
    const listTop = first.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop;
    return { top: area.scrollTop - listTop, bottom: area.scrollTop - listTop + area.clientHeight };
  };

  // A short list draws every row, through this same component: crossing the threshold changes no element's type, so
  // no row is mounted again (an opened tool card stays open, a reader keeps their place). A short list's scroll doesn't
  // move the window, so when it grows into one, the window starts where the reader is now (read from the rows drawn).
  const whole = useRef(true);
  const crossing = whole.current && keys.length >= WINDOW_FROM;
  const at = crossing ? viewOf() ?? view : view;
  // Measurements go by a row's own id: two rows that share a key would overwrite each other's height forever.
  const ids = distinctKeys(keys);
  const heights = estimatedHeights(ids, measured.current, FALLBACK_HEIGHT);
  const parts = windowParts({ heights, top: at.top, bottom: at.bottom, overscan: OVERSCAN, tail: TAIL, keep: kept, from: WINDOW_FROM });
  const remember = () => {
    const area = stream?.area.current;
    if (!area) return;
    const areaTop = area.getBoundingClientRect().top;
    for (let el = start.current?.nextElementSibling; el && el !== end.current; el = el.nextElementSibling) {
      const key = (el as HTMLElement).dataset.key;
      const rect = el.getBoundingClientRect();
      // A row whose key follows the rows under it (a turn's work line is keyed by its first row) can't hold a place:
      // the row after it does.
      // One below what the reader sees holds nothing: another list of the stream is what they read.
      if (key && rect.top >= areaTop + area.clientHeight) break;
      if (key && rect.bottom > areaTop && !(el as HTMLElement).hasAttribute("data-no-anchor")) { anchor.current = { key, offset: rect.top - areaTop }; return; }
    }
    anchor.current = null;
  };

  useLayoutEffect(() => {
    const area = stream?.area.current;
    // A reader scrolled back keeps their row where it was, whatever was measured or drawn above it.
    if (area && anchor.current && !stream.following.current) {
      const el = area.querySelector<HTMLElement>(`[data-key="${CSS.escape(anchor.current.key)}"]`);
      // Whole pixels only: WebKit keeps `scrollTop` as an integer, so a correction of a fraction of a pixel (a gap's
      // estimate moving as rows are measured) would be cut to a whole one each time and walk the reader away.
      const drift = el ? scrollCorrection(el.getBoundingClientRect().top - area.getBoundingClientRect().top - anchor.current.offset) : 0;
      if (drift) { area.scrollTop += drift; stream.settled?.(); }
    }
    // Measure the drawn rows: each row's pitch runs from the start of its top margin to the start of the next row's,
    // the same whether a row or a gap follows it (a gap has no margin of its own to collapse with). A row without a key of its own is the row
    // after the last keyed one. A drawn row that put nothing in the DOM (a turn's divider without its turn) is 0 px
    // high, not the estimate: no blank space, a true scroll bar.
    let changed = false;
    let cursor = -1;
    const seen = new Set<number>();
    let index: Map<string, number> | null = null;
    const indexOf = (key: string) => {
      if (keys[cursor + 1] === key) return cursor + 1;
      index ??= new Map(keys.map((k, i) => [k, i]));
      return index.get(key) ?? cursor + 1;
    };
    let el = start.current?.nextElementSibling as HTMLElement | null;
    while (el && el !== end.current) {
      const next = el.nextElementSibling as HTMLElement | null;
      const key = el.dataset.key;
      if (key === undefined && el.dataset.gap !== undefined) { cursor = Number(el.dataset.gap); el = next; continue; }
      cursor = key !== undefined ? indexOf(key) : cursor + 1;
      seen.add(cursor);
      const rowKey = ids[cursor];
      if (rowKey !== undefined && next) {
        const height = (next.offsetTop - marginTop(next)) - (el.offsetTop - marginTop(el));
        if (Math.abs((measured.current.get(rowKey) ?? -1) - height) > 1) { measured.current.set(rowKey, height); changed = true; }
        // Only a list some of which isn't drawn has to say where its rows are in it.
        if (keys.length > WINDOW_FROM) {
          el.setAttribute("aria-posinset", String(cursor + 1));
          el.setAttribute("aria-setsize", String(keys.length));
        }
      }
      el = next;
    }
    for (const empty of emptyRows(parts, seen)) {
      const rowKey = ids[empty]!;
      if (measured.current.get(rowKey) !== 0) { measured.current.set(rowKey, 0); changed = true; }
    }
    // Rows measured for the first time change the estimates, which can bring more rows into the window: that settles
    // in a few passes. Past that, the next pass waits for a frame: whatever keeps a height changing, React never sees
    // an endless run of updates (which takes the whole window down).
    if (changed) {
      if (passes.current < 6) { passes.current += 1; remeasured((n) => n + 1); }
      else if (!later.current) later.current = win.requestAnimationFrame(() => { later.current = 0; passes.current = 0; remeasured((n) => n + 1); });
    } else { passes.current = 0; remember(); }
    if (crossing && at !== view) setView(at);
    whole.current = keys.length < WINDOW_FROM;
    // Following: the gaps above the newest rows may have changed height (a remeasure renders only this list, not the
    // stream), so the end is brought into view again.
    stream?.pin();
  });

  // Follow the scroll: a new window only when the viewport reaches rows that aren't drawn.
  const latest = useRef(parts);
  latest.current = parts;
  const heightsNow = useRef(heights);
  heightsNow.current = heights;
  useEffect(() => {
    const area = stream?.area.current;
    if (!area) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = viewOf();
      if (!next) return;
      const near = rowsBetween(heightsNow.current, next.top, next.bottom);
      if (near && drawsAll(latest.current, near[0], near[1])) return;
      setView(next);
    };
    // The anchor follows the reader at once, so a row arriving before the next frame doesn't pull them back.
    const onScroll = () => { remember(); if (!frame) frame = win.requestAnimationFrame(update); };
    update();
    area.addEventListener("scroll", onScroll, { passive: true });
    return () => { area.removeEventListener("scroll", onScroll); if (frame) win.cancelAnimationFrame(frame); };
  }, [stream, win]);

  return (
    <>
      <li ref={start} aria-hidden="true" className="h-0" data-gap={-1} />
      {/* One flat list of keyed children: a gap appearing before a run of rows doesn't move them into another array. */}
      {parts.flatMap((part): ReactNode[] => part.kind === "gap"
        ? [<li key={`gap:${part.from}`} aria-hidden="true" data-gap={part.to - 1} ref={(el) => { if (el) el.style.height = `${part.height}px`; }} />]
        : Array.from({ length: part.to - part.from }, (_, i) => draw(part.from + i)))}
      <li ref={end} aria-hidden="true" className="h-0" />
    </>
  );
}
