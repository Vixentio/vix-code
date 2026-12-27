// Find in a lane (⌘F): a small bar at the top right of an agent's page, or of the conversation of a single-agent
// request. It searches the model (findInLane), not the page, because a long lane draws only the rows near the reader;
// going to a match asks the list to draw that row (FIND_REVEAL), opens a fold the match is in, and paints the
// matches in place with the CSS Custom Highlight API, so rows aren't re-rendered to show them. Only drawn rows with a
// match are touched. The next match is Enter, ↓ or F3, the previous ⇧Enter, ↑ or ⇧F3.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow } from "@vixentio/ui/window";
import { CaseSensitive, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { currentAfter, findCount, findInLane, findQuery, laneRows, occurrences, rowKey, type FindMatch, type LaneRow } from "../model/findInLane.ts";
import type { ChatItem } from "../model/thread.ts";
import { FIND_RELEASE, FIND_REVEAL } from "./EventWindow.tsx";
import { openers, type Opener } from "./laneFind.ts";
import "./find.css";

const PAUSE_MS = 150;

// Development preview only (`?preview=longstream&find=refund`): opens the lane's bar with a query.
const previewFind = import.meta.env?.DEV ? new URLSearchParams(location.search).get("find") : null;

type Registry = { set(name: string, value: unknown): void; delete(name: string): void };
type HighlightClass = new (...ranges: Range[]) => { priority: number };
const registry = (): { highlights: Registry; Highlight: HighlightClass } | null => {
  // WebKit (the app's engine on macOS) has the API but paints a mark on the wrong line of a windowed list (seen in
  // the real window: a correct range in one row, the paint three rows below). There a matched row is washed whole
  // and the current one outlined, as where the API is missing.
  if (typeof navigator !== "undefined" && /Apple/.test(navigator.vendor ?? "")) return null;
  const highlights = (globalThis.CSS as unknown as { highlights?: Registry } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightClass }).Highlight;
  return highlights && Highlight ? { highlights, Highlight } : null;
};

// Text a reader can't see now: a row's name and time, icons, a folded tool card's or group's body (inert while
// closed) and a closed <details> beyond its summary.
const UNSEEN = "time,[aria-hidden='true'],[data-find-skip],[inert],details:not([open]) > :not(summary)";

/** The places `query` occurs in the words a drawn row shows now, as DOM ranges. */
function rowRanges(row: HTMLElement, query: string, matchCase: boolean): Range[] {
  const nodes: Text[] = [];
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest(UNSEEN)
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const starts: number[] = [];
  let text = "";
  for (const node of nodes) { starts.push(text.length); text += node.data; }
  // A match's end stays in the text it ends in (`closing`), not at the start of the next piece of text: a range that
  // reaches across elements to the next text's first character is painted in the wrong place by WebKit.
  const at = (offset: number, closing = false): [Text, number] => {
    let index = 0;
    while (index + 1 < nodes.length && (closing ? starts[index + 1]! < offset : starts[index + 1]! <= offset)) index += 1;
    return [nodes[index]!, offset - starts[index]!];
  };
  return occurrences(text, query, matchCase).map(([start, end]) => {
    const range = row.ownerDocument.createRange();
    range.setStart(...at(start));
    const [node, offset] = at(end, true);
    range.setEnd(node, Math.min(offset, node.length));
    return range;
  });
}

// The page's highlights are one registry for every bar: the bar that painted them last owns them, and only it takes
// them away (in Split a single-agent request has two bars, the thread's and the lane's; a closed one leaves the open
// one's marks alone).
type Owner = { readonly bar: true };
let owner: Owner | null = null;

/** The elements matching `selector` in this bar's own pane, not in a pane inside it. */
function inPane(scope: Element, selector: string): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(selector)].filter((el) => el.closest("[data-find-scope]") === scope);
}

function clearMarks(scope: Element, me: Owner) {
  if (owner === me) {
    registry()?.highlights.delete("vx-find");
    registry()?.highlights.delete("vx-find-current");
    owner = null;
  }
  for (const el of inPane(scope, "[data-find-row],[data-find-current]")) {
    el.removeAttribute("data-find-row");
    el.removeAttribute("data-find-current");
  }
}

/** Paints the matches of the drawn rows; returns the current match's range or row, to scroll to. */
function paint(scope: Element, me: Owner, matches: readonly FindMatch[], current: number, query: string, matchCase: boolean): Range | HTMLElement | null {
  clearMarks(scope, me);
  const ordinal = new Map<string, number>();
  const counts = new Map<string, number>();
  matches.forEach((match, index) => {
    if (index === current) ordinal.set(match.key, counts.get(match.key) ?? 0);
    counts.set(match.key, (counts.get(match.key) ?? 0) + 1);
  });
  const api = registry();
  const all: Range[] = [];
  const now: Range[] = [];
  let target: Range | HTMLElement | null = null;
  const currentKey = matches[current]?.key;
  for (const row of inPane(scope, "[data-key]")) {
    const key = row.dataset.key!;
    if (!counts.has(key)) continue;
    const ranges = api ? rowRanges(row, query, matchCase) : [];
    if (!ranges.length) row.setAttribute("data-find-row", "");
    all.push(...ranges);
    if (key === currentKey) {
      row.setAttribute("data-find-current", "");
      const range = ranges[Math.min(ordinal.get(key) ?? 0, ranges.length - 1)];
      if (range) now.push(range);
      target = range ?? row;
    }
  }
  if (api) {
    api.highlights.set("vx-find", new api.Highlight(...all));
    const strong = new api.Highlight(...now);
    strong.priority = 1;
    api.highlights.set("vx-find-current", strong);
    owner = me;
  }
  return target;
}

const NONE: FindMatch[] = [];

/** The find bar of one pane. `rows`: the pane's conversation as its list draws it (laneRows). */
export function FindBar({ rows, lane }: { rows: readonly LaneRow[]; lane: boolean }) {
  const win = useWindow();
  const frame = () => new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
  const [open, setOpen] = useState(() => !!previewFind && lane);
  const [text, setText] = useState(lane ? previewFind ?? "" : "");
  const [query, setQuery] = useState(lane ? previewFind ?? "" : "");
  const [matchCase, setMatchCase] = useState(false);
  const [current, setCurrent] = useState(0);
  // A person's move (typing, next, previous): the list goes to the current match. New events never move it.
  const [jump, setJump] = useState(() => (previewFind && lane ? 1 : 0));
  const bar = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const me = useRef<Owner>({ bar: true }).current;

  // Closed or empty: the same empty list every time, so new events don't run a closed bar's effects.
  const matches = useMemo(() => open && findQuery(query) ? findInLane(rows, query, { matchCase }) : NONE, [open, rows, query, matchCase]);
  const order = useMemo(() => new Map(rows.map((row, index) => [rowKey(row), index])), [rows]);
  const previous = useRef<{ matches: readonly FindMatch[]; current: number; query: string; matchCase: boolean }>({ matches, current, query, matchCase });
  const shown = matches.length ? Math.min(current, matches.length - 1) : 0;
  // Matches changed: a new search starts at its first match; the same search over new events stays where it was.
  if (previous.current.matches !== matches) {
    const next = currentAfter(previous.current, { matches, query, matchCase }, order);
    previous.current = { matches, current: next, query, matchCase };
    if (next !== current) setCurrent(next);
  } else previous.current.current = shown;

  // Opened from Search all chats: the match in the row it named becomes the current one, once the matches are in.
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    const key = wanted.current;
    if (!key || !matches.length) return;
    wanted.current = null;
    const at = matches.findIndex((match) => match.key === key);
    if (at > 0) { setCurrent(at); setJump((n) => n + 1); }
  }, [matches]);

  // ⌘F: open here, or move to the field when already open.
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const opener: Opener = {
      lane,
      scope: () => anchor.current?.closest("[data-find-scope]") ?? null,
      open: (search) => {
        if (!open) returnTo.current = win.document.activeElement as HTMLElement | null;
        setOpen(true);
        if (search) {
          wanted.current = search.key ?? null;
          setText(search.query);
          setQuery(search.query);
          setCurrent(0);
          setJump((n) => n + 1);
        }
        win.requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
      },
    };
    openers.add(opener);
    return () => { openers.delete(opener); };
  }, [open, lane, win]);

  // Typing searches after a short pause.
  useEffect(() => {
    if (text === query) return;
    const timer = setTimeout(() => { setQuery(text); setCurrent(0); setJump((n) => n + 1); }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, query]);

  const scope = () => anchor.current?.closest("[data-find-scope]") ?? null;
  const area = () => scope()?.querySelector<HTMLElement>("[data-stream-area]") ?? null;
  const live = useRef({ matches, shown, query, matchCase });
  live.current = { matches, shown, query, matchCase };

  // While open, the bar holds its stream (FIND_REVEAL); whenever it stops being open, by any path (closed, or the
  // bar unmounted while its stream stays, as when a single-agent request gains a second lane), it lets go and takes
  // its marks away, so the stream follows the newest again.
  useEffect(() => {
    if (!open) return;
    const root = scope();
    const scroller = area();
    return () => {
      if (root) clearMarks(root, me);
      scroller?.dispatchEvent(new CustomEvent(FIND_RELEASE));
    };
  }, [open]);

  // Paint the drawn rows' matches, and again whenever the list draws other rows (a scroll) or its rows change.
  useEffect(() => {
    const root = scope();
    if (!root) return;
    // A closed bar touches nothing (its marks went when it closed); an open one with no query clears its own.
    if (!open) return;
    if (!findQuery(query)) { clearMarks(root, me); return; }
    paint(root, me, matches, shown, query, matchCase);
    const scroller = area();
    let pending = 0;
    const repaint = () => {
      if (pending) return;
      pending = win.requestAnimationFrame(() => {
        pending = 0;
        const { matches: m, shown: s, query: q, matchCase: c } = live.current;
        paint(root, me, m, s, q, c);
      });
    };
    scroller?.addEventListener("scroll", repaint, { passive: true });
    const watch = new win.MutationObserver(repaint);
    const list = scroller?.querySelector("ol");
    if (list) watch.observe(list, { childList: true });
    return () => { scroller?.removeEventListener("scroll", repaint); watch.disconnect(); if (pending) win.cancelAnimationFrame(pending); };
  }, [open, matches, shown, query, matchCase, win]);

  // Go to the current match: draw its row, open a fold it is in, then bring it to the middle of the stream.
  useEffect(() => {
    if (!jump || !open) return;
    const match = matches[shown];
    const scroller = area();
    const root = scope();
    if (!match || !scroller || !root) return;
    let gone = false;
    scroller.dispatchEvent(new CustomEvent(FIND_REVEAL, { detail: match.key }));
    void (async () => {
      await frame();
      await frame();
      if (gone) return;
      const row = root.querySelector<HTMLElement>(`[data-key="${CSS.escape(match.key)}"]`);
      // A long message shows its first lines (LongMessage.tsx): a match further down is in the page, but can't be seen.
      const long = row?.querySelector<HTMLElement>("[data-long-message][aria-expanded='false']");
      if (long) {
        long.click();
        await frame();
        await frame();
        if (gone) return;
      }
      // The match is in a fold (a group of reads, a tool's detail): open the outermost closed one, then look again.
      for (let depth = 0; row && depth < 3 && !rowRanges(row, query, matchCase).length; depth += 1) {
        const fold = [...row.querySelectorAll<HTMLElement>("details:not([open]),[aria-expanded='false']")]
          .find((el) => !el.parentElement?.closest("[inert],details:not([open])"));
        if (!fold) break;
        if (fold instanceof win.HTMLDetailsElement) fold.open = true;
        else fold.click();
        await frame();
        await frame();
        if (gone) return;
      }
      // Bring it to the middle, then look again a few times: the rows that get drawn around it are measured only
      // now, and their real heights move it (by several rows in a long lane).
      for (let pass = 0; pass < 5; pass += 1) {
        const target = paint(root, me, matches, shown, query, matchCase);
        const at = target ?? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(match.key)}"]`);
        const box = at?.getBoundingClientRect();
        if (!box) return;
        const view = scroller.getBoundingClientRect();
        const off = Math.round(box.top + box.height / 2 - (view.top + view.height / 2));
        if (pass > 0 && Math.abs(off) < 8) break;
        scroller.scrollTop += off;
        await frame();
        await frame();
        if (gone) return;
      }
    })();
    return () => { gone = true; };
    // Only a person's move goes to a match; new matches from new events keep the reader where they are.
  }, [jump, open]);

  const close = () => {
    setOpen(false);
    const back = returnTo.current;
    returnTo.current = null;
    if (back?.isConnected) back.focus();
  };
  const step = (by: number) => {
    if (!matches.length) return;
    // A query still waiting for its pause is searched now.
    if (text !== query) { setQuery(text); setCurrent(0); setJump((n) => n + 1); return; }
    setCurrent((shown + by + matches.length) % matches.length);
    setJump((n) => n + 1);
  };

  // A hidden mark in the pane, so a closed bar still knows which pane it belongs to.
  if (!open) return <span ref={anchor} hidden />;
  const count = findCount(query, matches.length, shown);
  return (
    <search ref={bar} aria-label="Find in the conversation"
      className="absolute top-2 right-4 z-10 flex items-center gap-0.5 rounded-panel border border-edge bg-surface-raised py-1 pr-1 pl-2.5 shadow-raised"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
        else if (event.key === "F3") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
      }}>
      <span ref={anchor} hidden />
      <Search size={14} className="shrink-0 text-fg-tertiary" aria-hidden />
      <input ref={input} type="search" value={text} aria-label="Find in the conversation" placeholder="Find in the conversation"
        title="Finds in the conversation. Diffs have their own tab." spellCheck={false} autoComplete="off"
        className="h-7 w-48 bg-transparent px-2 text-[13px] text-fg outline-none placeholder:text-fg-tertiary"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
          else if (event.key === "ArrowDown") { event.preventDefault(); step(1); }
          else if (event.key === "ArrowUp") { event.preventDefault(); step(-1); }
        }} />
      <span role="status" aria-live="polite" className="min-w-16 pr-2 text-right font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-hairline" />
      <Tooltip><button type="button" aria-pressed={matchCase} aria-label="Match case"
        className="inline-flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg aria-pressed:bg-selection aria-pressed:text-fg"
        onClick={() => { setMatchCase((on) => !on); setJump((n) => n + 1); }}>
        <CaseSensitive size={16} aria-hidden />
      </button></Tooltip>
      <Tooltip shortcut="⇧↩ or ⇧F3"><button type="button" aria-label="Previous match" disabled={!matches.length}
        className="inline-flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-50"
        onClick={() => step(-1)}>
        <ChevronUp size={16} aria-hidden />
      </button></Tooltip>
      <Tooltip shortcut="↩ or F3"><button type="button" aria-label="Next match" disabled={!matches.length}
        className="inline-flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-50"
        onClick={() => step(1)}>
        <ChevronDown size={16} aria-hidden />
      </button></Tooltip>
      <Tooltip content="Close" shortcut="Esc"><button type="button" aria-label="Close find"
        className="inline-flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg"
        onClick={close}>
        <X size={14} aria-hidden />
      </button></Tooltip>
    </search>
  );
}

/** The `data-key` of the person's words that begin an exchange, from 0: the request's own first. */
const exchangeID = (index: number, part: number | "plan" | "end" = 0) => (index ? `:exchange:${index}` : ":request") + (part ? `:${part}` : "");
/** A row of an exchange: what was said before its agents began (from 0), Vix Code's words on the plan, and its last ones. */
export const exchangeRow = (index: number, part: number | "plan" | "end" = 0): string => rowKey({ kind: "you", id: exchangeID(index, part) });

/** What find reads of an exchange. */
export interface FoundIn { said: string[]; plan: string; items: ChatItem[]; end: string }

/** The find bar over one agent's own events (`items`), or over the conversation (`exchanges`): what was said, then what the
 *  list shows of an agent that answers alone, then Vix Code's last words (ThreadView). */
export function LaneFindBar({ items, exchanges }: { items?: ChatItem[]; exchanges?: FoundIn[] }) {
  const rows = useMemo(() => items ? laneRows(items, true) : (exchanges ?? []).flatMap(({ said, plan, items, end }, index): LaneRow[] => {
    const row = (text: string, part: number | "plan" | "end"): LaneRow[] => (text ? [{ kind: "you", id: exchangeID(index, part), text }] : []);
    return [...said.flatMap(row), ...row(plan, "plan"), ...laneRows(items, true), ...row(end, "end")];
  }), [items, exchanges]);
  return <FindBar rows={rows} lane />;
}
