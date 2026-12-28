// The scroll area of a conversation: what grows in it, who is following its end, and where a reader is.

import { useWindow } from "@vixentio/ui/window";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";

import { FIND_RELEASE, FIND_REVEAL, STREAM_TURNED, StreamArea } from "../EventWindow.tsx";
import { followsAfterScroll, placeOf, rowsRead, scrollCorrection, type Reading } from "../windowing.ts";

/** Where a reader left each conversation, while the app runs. One read to its end has none: it opens at its end. */
const places = new Map<string, Reading<string>>();
/** A row that takes the place of what the reader saw stands this far under the top, clear of its fade. */
const UNDER = 24;

/** What a reader has in view by its rows' keys, which outlast the rows. */
const keysOf = (reading: Reading<HTMLElement> | null): Reading<string> => ({
  above: reading?.above?.dataset.key ?? null, rows: (reading?.rows ?? []).flatMap(({ row, offset }) => (row.dataset.key ? [{ row: row.dataset.key, offset }] : [])),
});

/** What a reader saw of a message while it was written, in the whole message that took its place: the same words at the same
 *  place in it. */
function wholeOf(area: HTMLElement, row: HTMLElement): HTMLElement | undefined {
  if (row.isConnected || !row.closest("[data-writing]") || !row.parentElement) return undefined;
  const at = [...row.parentElement.children].indexOf(row);
  return [...area.querySelectorAll(".md")].map((message) => message.children[at] as HTMLElement | undefined).findLast((each) => each?.textContent === row.textContent);
}

/** Keep following new messages only while the reader is at the end. `end`: when it changes, the person wrote what begins
 *  something new, and the end comes into view wherever they were reading. `place`: what this is the conversation of: a reader
 *  who comes back to it is where they left it. */
export function Stream({ children, follow = true, end, place }: { children: ReactNode; follow?: boolean; end?: number; place?: string }) {
  const area = useRef<HTMLDivElement>(null);
  // The rows they left, until they move.
  const back = useRef(place === undefined ? null : places.get(place) ?? null);
  const following = useRef(!back.current);
  // While find shows a match, the reader stays at it: new events don't pull them to the end (FindBar.tsx).
  const held = useRef(false);
  const followProp = useRef(follow);
  followProp.current = follow;
  const win = useWindow();
  const content = useRef<HTMLDivElement>(null);
  // Around the content, as tall as it was last. WebKit lays out what is in a size container (`@container`) in two goes, and
  // what came in with this change isn't there in the first: a long message that takes the place of its own words on the way
  // would leave the area short for that moment, and its scroll at the end of what is left.
  const holder = useRef<HTMLDivElement>(null);
  // Where the stream was at its last scroll: a move up from there leaves the end (`followsAfterScroll`).
  const lastTop = useRef(0);
  // How tall its area was then.
  const room = useRef(0);
  // What a reader above the end has in view, what begins there first; and how tall the content was then.
  const reading = useRef<Reading<HTMLElement> | null>(null);
  const tall = useRef(0);
  const scroll = useMemo(() => {
    const pinned = () => followProp.current && following.current && !held.current;
    const remember = () => {
      const node = area.current;
      if (!node || pinned()) { reading.current = null; return; }
      const { above, rows: seen } = rowsRead(node.querySelectorAll<HTMLElement>("[data-key], .message, .md > *"), (each) => each.getBoundingClientRect(), node.getBoundingClientRect());
      // A row whose key follows the rows under it (a turn's work line) can't hold a place: the row after it does.
      const rows = seen.filter(({ row }) => !row.hasAttribute("data-no-anchor"));
      reading.current = { above, rows: [...rows.filter(({ offset }) => offset >= 0), ...rows.filter(({ offset }) => offset < 0).reverse()] };
      tall.current = node.scrollHeight;
    };
    const hold = () => {
      if (holder.current && content.current) holder.current.style.minHeight = `${Math.floor(content.current.getBoundingClientRect().height)}px`;
    };
    const move = (node: HTMLElement, to: { row: HTMLElement; offset: number }) => {
      node.scrollTop += scrollCorrection(to.row.getBoundingClientRect().top - node.getBoundingClientRect().top - to.offset);
      lastTop.current = node.scrollTop;
    };
    return {
      area, following,
      reads: () => (back.current ?? keysOf(reading.current)).rows.map(({ row }) => row),
      // Keep the end in view, only while following (never while find holds the stream or the reader scrolled back).
      pin: () => {
        const node = area.current;
        if (!node || !pinned()) return;
        hold();
        node.scrollTop = node.scrollHeight;
        // Its scroll event comes a frame later, when the content may have grown again (the window is being resized): it isn't
        // the reader moving either.
        lastTop.current = node.scrollTop;
        room.current = node.clientHeight;
      },
      settled: () => {
        // Something in it moved the scroll (a long message folded): that isn't the reader moving.
        if (area.current) lastTop.current = area.current.scrollTop;
        remember();
      },
      remember,
      /** What is in the stream took another height: its end stays in view, or what the reader has there does. */
      keep: () => {
        const node = area.current;
        if (!node) return;
        if (pinned()) { scroll.pin(); return; }
        hold();
        const rowOf = (key: string) => node.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
        const left = back.current && placeOf(back.current, (key) => !!rowOf(key), UNDER);
        // Somebody scrolled it in this same moment: there it stays. Only at the end it can be the shorter content that did.
        const moved = node.scrollTop !== lastTop.current && node.scrollHeight - node.clientHeight - node.scrollTop >= 1;
        const read = !moved && reading.current ? { ...reading.current, rows: reading.current.rows.map(({ row, offset }) => ({ row: wholeOf(node, row) ?? row, offset })) } : null;
        const to = left ? { row: rowOf(left.row)!, offset: left.offset } : read && placeOf(read, (row) => row.isConnected, node.scrollHeight < tall.current ? UNDER : null);
        // What they left is nowhere any more: the end, as for a conversation they never left.
        if (back.current && !left) { back.current = null; following.current = true; scroll.pin(); return; }
        if (to) move(node, to);
        remember();
      },
      /** The reader went on from where they came back to. */
      moved: () => { back.current = null; },
    };
  }, []);
  const begun = useRef(end);
  useLayoutEffect(() => {
    if (begun.current !== end) { following.current = true; scroll.moved(); }
    begun.current = end;
    scroll.pin();
  });
  useLayoutEffect(() => {
    if (back.current) scroll.keep();
    return () => {
      if (place === undefined) return;
      const left = back.current ?? keysOf(reading.current);
      if (left.rows.length) places.set(place, left);
      else places.delete(place);
    };
  }, [scroll, place]);
  // Rows that grow or go after they're drawn (code highlighted late, a tool card opened, a turn that folds, a window measured)
  // don't render the stream: its content's size changing re-pins it, or puts what a reader has in view back. A newer WebKit's own
  // scroll anchoring is off here: both at once throw them elsewhere.
  useEffect(() => {
    const node = content.current;
    if (!node || typeof win.ResizeObserver === "undefined") return;
    const watch = new win.ResizeObserver(() => scroll.keep());
    watch.observe(node);
    return () => watch.disconnect();
  }, [scroll, win]);
  // The find bar's room (find.css) changes the area's top padding when the bar opens or closes. In the same frame, a
  // stream read back from its end moves by that much, so the row the reader is on stays put; a following one keeps
  // its end in view.
  useEffect(() => {
    const node = area.current;
    if (!node || typeof win.ResizeObserver === "undefined") return;
    const padding = () => parseFloat(win.getComputedStyle(node).paddingTop) || 0;
    let last = padding();
    const watch = new win.ResizeObserver(() => {
      const now = padding();
      const moved = now - last;
      last = now;
      // The area itself changed size (the composer grew, the window shrank): a following stream keeps its end in view.
      if (!moved) { scroll.pin(); return; }
      if (following.current && followProp.current && !held.current) scroll.pin();
      else {
        node.scrollTop += moved;
        scroll.settled();
      }
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [scroll, win]);
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    const hold = () => { held.current = true; following.current = false; scroll.moved(); };
    const release = () => { held.current = false; };
    const turned = () => { reading.current = null; };
    node.addEventListener(STREAM_TURNED, turned);
    node.addEventListener(FIND_REVEAL, hold);
    node.addEventListener(FIND_RELEASE, release);
    return () => { node.removeEventListener(STREAM_TURNED, turned); node.removeEventListener(FIND_REVEAL, hold); node.removeEventListener(FIND_RELEASE, release); };
  }, [scroll]);
  return (
    <div className="relative min-h-0 flex-1 overflow-auto [overflow-anchor:none] px-6 @4xl:px-10 [mask-image:linear-gradient(to_bottom,transparent,black_20px)]" ref={area} data-stream-area="" onClickCapture={({ target }) => {
      // What opens or closes under the reader's hand moves what is under it: nothing goes back for that.
      reading.current = null;
      // The line they pressed stays where it is: the end is followed again only when it is still in view after that.
      const node = area.current, turns = following.current && !!(target as Element).closest("[aria-expanded]:not([aria-haspopup])");
      if (turns) following.current = false;
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
        if (turns && node && !held.current && node.scrollHeight - node.clientHeight - node.scrollTop < 1) following.current = true;
        scroll.remember();
      }));
    }} onScroll={({ currentTarget: area }) => {
      const top = area.scrollTop;
      following.current = followsAfterScroll({ fromEnd: area.scrollHeight - area.clientHeight - top, top, lastTop: lastTop.current, held: held.current, following: following.current, follow: followProp.current, grew: area.clientHeight - room.current });
      // The stream's own move comes back here a frame later, when a window that is being resized has other lines again: what
      // the reader has in view is what it was before those.
      const theirs = top !== lastTop.current;
      lastTop.current = top;
      room.current = area.clientHeight;
      if (theirs) { scroll.moved(); scroll.remember(); }
    }}>
      <div ref={holder}><div ref={content}><StreamArea value={scroll}>{children}</StreamArea></div></div>
    </div>
  );
}
