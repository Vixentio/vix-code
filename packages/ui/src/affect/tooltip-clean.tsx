// affectUI · tooltip-clean (free, MIT): https://www.affectui.com/r/tooltip-clean.json. License: LICENSE-affectui.md in this folder.
// Vixentio's changes: the CSS on a constructed stylesheet (AffectStyle, ./style.ts) for the app's CSP; the window it's
// drawn in (useWindow); the theme's own tokens; the button's own name is the label when none is given; keyboard focus
// shows it without motion; Escape closes it and is passed on; always centred, and no outside control.
"use client";

import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type Ref,
  type SyntheticEvent,
} from "react";

import { useWindow, type AppWindow } from "../window.ts";
import { AffectStyle } from "./style.ts";

/*
 * Tooltip (Clean). A small label in the opposite ink for one icon-only button: it shows on hover after a short wait
 * and at once under keyboard focus, and goes on Escape, when the pointer leaves, on blur and on a click. Once one is
 * open, its neighbours show at once, so you can run along a toolbar and read every name. It lives in the top layer, so
 * no pane's overflow cuts it, and flips to stay on screen.
 */

export type TooltipProps = {
  /** A few words; the child's own `aria-label` when left out. */
  content?: string;
  /** A keyboard shortcut shown after the label ("⌘K"). */
  shortcut?: string;
  /** Exactly one element that takes a ref and focus. */
  children: ReactElement;
  /** Where it shows; it flips to the other side when there is no room. */
  side?: Side;
};
type Side = "top" | "bottom" | "left" | "right";

/** How long the pointer rests on the button before it shows, and the gap between them. */
const DELAY = 500;
const GAP = 6;
/** A neighbour that opens within this many ms of the last one closing shows at once */
const SKIP = 300;
/** The pointer may cross the gap onto the label without it closing (so it can be read under a magnifier) */
const GRACE = 120;

/** Only one label at a time on the page – and the skip-delay window that makes neighbours show at once */
const group: { current: { close: () => void } | null; warmUntil: number } = { current: null, warmUntil: 0 };

export function Tooltip({ content, shortcut, children, side = "bottom" }: TooltipProps) {
  const win = useWindow();
  const uid = useId();
  const tipId = `${uid}-tip`;
  const keysId = `${uid}-keys`;
  const trigger = useRef<HTMLElement | null>(null);
  const tip = useRef<HTMLSpanElement | null>(null);
  const timer = useRef(0);
  // After a click or Escape it stays closed until the pointer leaves or the focus goes
  const blocked = useRef(false);
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const own = children.props as Record<string, unknown> & { ref?: Ref<HTMLElement> };
  const label = content ?? String(own["aria-label"] ?? "");

  const change = useRef<(v: boolean) => void>(() => {});
  change.current = (v: boolean) => {
    clearTimeout(timer.current);
    setOpen(v);
  };
  const me = useRef({ close: () => change.current(false) });

  const show = (now: boolean) => {
    clearTimeout(timer.current);
    const el = trigger.current;
    if (!label || blocked.current || !el || el.getAttribute("aria-expanded") === "true") return;
    // Under keyboard focus, or a neighbour is open or just closed: no wait and no fade
    const warm = (group.current && group.current !== me.current) || Date.now() < group.warmUntil;
    if (now || warm) {
      setInstant(true);
      change.current(true);
    } else {
      timer.current = window.setTimeout(() => {
        setInstant(false);
        change.current(true);
      }, DELAY);
    }
  };
  const hide = (later = false) => {
    clearTimeout(timer.current);
    if (later) timer.current = window.setTimeout(() => change.current(false), GRACE);
    else change.current(false);
  };

  // One at a time: opening this one closes the other; closing opens the skip-delay window
  useEffect(() => {
    if (!open) return;
    const self = me.current;
    if (group.current && group.current !== self) group.current.close();
    group.current = self;
    // When the label just repeats the trigger's own name, screen readers only get the shortcut from it
    const el = trigger.current;
    const name = (el?.getAttribute("aria-label") || el?.textContent || "").trim();
    setQuiet(label.trim() === name);
    return () => {
      if (group.current === self) {
        group.current = null;
        group.warmUntil = Date.now() + SKIP;
      }
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => clearTimeout(timer.current), []);

  // Into the top layer next to the trigger before paint; it follows on scroll and resize
  useLayoutEffect(() => {
    const el = tip.current;
    if (!open || !el) return;
    showLayer(el);
    const update = () => {
      const a = trigger.current;
      if (a) place(win, el, a, side);
    };
    update();
    win.addEventListener("resize", update);
    win.addEventListener("scroll", update, true);
    const ro = new win.ResizeObserver(update);
    ro.observe(el);
    return () => {
      win.removeEventListener("resize", update);
      win.removeEventListener("scroll", update, true);
      ro.disconnect();
      hideLayer(el);
    };
  }, [open, side, win]);

  // Escape closes it, and still does what it does without it (closing a find bar or a page)
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      blocked.current = true;
      change.current(false);
    };
    win.addEventListener("keydown", key, true);
    return () => win.removeEventListener("keydown", key, true);
  }, [open, win]);

  const call = (name: string, e: SyntheticEvent) => (own[name] as ((e: SyntheticEvent) => void) | undefined)?.(e);
  // The child's handler runs first; when it calls preventDefault, the tooltip leaves the event alone
  const wrap =
    <E extends SyntheticEvent>(name: string, mine: (e: E) => void) =>
    (e: E) => {
      call(name, e);
      if (!e.defaultPrevented) mine(e);
    };

  const describedBy = [own["aria-describedby"], open && (quiet ? (shortcut ? keysId : null) : tipId)].filter(Boolean).join(" ") || undefined;

  const trig = cloneElement(children as ReactElement<Record<string, unknown>>, {
    ref: (el: HTMLElement | null) => {
      trigger.current = el;
      const r = own.ref;
      if (typeof r === "function") r(el);
      else if (r) (r as { current: HTMLElement | null }).current = el;
    },
    "aria-describedby": describedBy,
    // Touch has no hover: a tap never opens it (the label must not live only in a tooltip)
    onPointerEnter: wrap("onPointerEnter", (e: ReactPointerEvent) => {
      if (e.pointerType !== "touch") show(false);
    }),
    onPointerLeave: wrap("onPointerLeave", (e: ReactPointerEvent) => {
      blocked.current = false;
      if (e.pointerType !== "touch") hide(true);
    }),
    onPointerDown: wrap("onPointerDown", () => {
      blocked.current = true;
      hide();
    }),
    onClick: wrap("onClick", () => {
      blocked.current = true;
      hide();
    }),
    // Keyboard focus shows it at once; a click's focus does not
    onFocus: wrap("onFocus", (e: ReactFocusEvent) => {
      let visible = true;
      try {
        visible = (e.currentTarget as HTMLElement).matches(":focus-visible");
      } catch {}
      if (visible) show(true);
    }),
    onBlur: wrap("onBlur", () => {
      blocked.current = false;
      hide();
    }),
  });

  return (
    <>
      {trig}
      {open && (
        <span
          ref={tip}
          id={tipId}
          role="tooltip"
          className="ui-tipc"
          popover="manual"
          data-side={side}
          data-instant={instant || undefined}
          // The pointer can rest on the label itself; leaving it closes it
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={() => hide(true)}
        >
          <AffectStyle id="ui-tooltip-clean" css={css} />
          <span className="ui-tipc__text" dir="auto">
            {label}
          </span>
          {shortcut && (
            <kbd className="ui-tipc__keys" id={keysId}>
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </>
  );
}

/* ---------- Helpers ---------- */

/** The top layer, so no overflow cuts it and no z-index fights it */
function showLayer(el: HTMLElement) {
  if ("showPopover" in el && !el.matches(":popover-open")) el.showPopover();
}
function hideLayer(el: HTMLElement) {
  if ("hidePopover" in el && el.isConnected && el.matches(":popover-open")) el.hidePopover();
}

/**
 * Puts the fixed label next to the button: on the preferred side, or the other one when that has more room (beside it
 * with no room either way: above or under it), pushed inside the window as a last resort.
 */
function place(win: AppWindow, el: HTMLElement, trigger: HTMLElement, side: Side) {
  const pad = 8;
  const r = trigger.getBoundingClientRect();
  const vw = win.document.documentElement.clientWidth || win.innerWidth;
  const vh = win.innerHeight;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const room = { bottom: vh - r.bottom - GAP - pad, top: r.top - GAP - pad, right: vw - r.right - GAP - pad, left: r.left - GAP - pad };
  const flip = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;
  let s = side;
  if (room[s] < (s === "top" || s === "bottom" ? h : w) && room[flip[s]] > room[s]) s = flip[s];
  if ((s === "left" || s === "right") && room[s] < w) s = room.top >= h || room.top >= room.bottom ? "top" : "bottom";
  let top: number;
  let left: number;
  if (s === "top" || s === "bottom") {
    top = s === "bottom" ? r.bottom + GAP : r.top - GAP - h;
    left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), vw - pad - w);
  } else {
    left = s === "right" ? r.right + GAP : r.left - GAP - w;
    top = Math.min(Math.max(pad, r.top + r.height / 2 - h / 2), Math.max(pad, vh - pad - h));
  }
  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(left)}px`;
  el.dataset.side = s;
}

/* ---------- Styles ---------- */

const css = /* css */ `
.ui-tipc {
  position: fixed;
  inset: auto;
  display: flex;
  align-items: baseline;
  gap: 6px;
  box-sizing: border-box;
  width: max-content;
  max-width: min(240px, calc(100vw - 16px));
  margin: 0;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: var(--vx-accent-fill);
  color: var(--vx-accent-label);
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  text-align: start;
  white-space: normal;
  overflow: visible;
  animation: ui-tipc-in 150ms ease-out both;
}
.ui-tipc::backdrop { display: none; }
.ui-tipc__text { min-width: 0; overflow-wrap: anywhere; }
/* The shortcut: quieter, never broken across lines, and no chip of its own. */
.ui-tipc .ui-tipc__keys {
  flex: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  box-shadow: none;
  font: inherit;
  color: inherit;
  opacity: 0.7;
  white-space: nowrap;
}

/* It drifts in 2px from the button's side. */
.ui-tipc[data-side="bottom"] { animation-name: ui-tipc-in-down; }
.ui-tipc[data-side="left"] { animation-name: ui-tipc-in-left; }
.ui-tipc[data-side="right"] { animation-name: ui-tipc-in-right; }
.ui-tipc[data-instant] { animation: none; }
@keyframes ui-tipc-in { from { opacity: 0; transform: translateY(2px); } }
@keyframes ui-tipc-in-down { from { opacity: 0; transform: translateY(-2px); } }
@keyframes ui-tipc-in-left { from { opacity: 0; transform: translateX(2px); } }
@keyframes ui-tipc-in-right { from { opacity: 0; transform: translateX(-2px); } }
@media (prefers-reduced-motion: reduce) {
  .ui-tipc { animation: none; }
}
`;
