import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useWindow, windowOf } from "./window.ts";
import { FLOAT } from "./Menu.tsx";
import { selectKey, typeAhead } from "./selectKeys.ts";

// The app's own select: a quiet filled button (28 px, or 24 in a row of metadata) with the choice and a chevron, or a
// toolbar picker's own face, and a raised list under it, or over it when the window has no room below. The list is
// drawn on the page's body, fixed to the window, so a scrolling pane, a dialog or a transform around it never clips or
// moves it. It closes when focus leaves, on Escape (which isn't passed on, so a dialog stays open) and when anything
// around it scrolls. Focus stays on the button; the list follows it with aria-activedescendant. Keys are `selectKey`'s.

export interface SelectOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** The words type-ahead matches, when the label isn't plain text. */
  text?: string;
  /** A heading the option sits under (one heading for a run of options with the same group); its options are indented
   *  under it. Options without one sit at the list's own edge. */
  group?: string;
}

/** Runs of options with the same group (none, or a heading's), in order, each option with its index in the list. */
function segments<T extends string | number>(options: readonly SelectOption<T>[]) {
  const runs: { group: string | undefined; items: { option: SelectOption<T>; index: number }[] }[] = [];
  options.forEach((option, index) => {
    const last = runs[runs.length - 1];
    if (last && last.group === option.group) last.items.push({ option, index });
    else runs.push({ group: option.group, items: [{ option, index }] });
  });
  return runs;
}

/** The filled button's own look, for a menu that stands beside Selects in a form. */
export const SELECT_TRIGGER = "inline-flex items-center gap-1.5 rounded-control bg-fill pr-1.5 pl-2 text-[13px] whitespace-nowrap text-fg enabled:hover:bg-fill-hover enabled:active:bg-fill-hover disabled:opacity-50 aria-expanded:bg-fill-hover";

/**
 * Brings `el` into view inside the nearest ancestor that really scrolls (overflow-y auto or scroll), and nothing else:
 * `scrollIntoView` also shifts ancestors that only clip (`overflow: hidden`, a truncating row), which have no scroll
 * bar to bring them back.
 */
function revealInScroller(el: HTMLElement) {
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const overflow = windowOf(el).getComputedStyle(parent).overflowY;
    if ((overflow !== "auto" && overflow !== "scroll") || parent.scrollHeight <= parent.clientHeight) continue;
    const box = el.getBoundingClientRect();
    const view = parent.getBoundingClientRect();
    if (box.top < view.top) parent.scrollTop -= Math.ceil(view.top - box.top) + 8;
    else if (box.bottom > view.bottom) parent.scrollTop += Math.ceil(box.bottom - view.bottom) + 8;
    return;
  }
}

export function Select<T extends string | number>({
  value, options: all, onChange, label, id: givenID, disabled = false, size = "md", mono = false, className = "", width = "min-w-32",
  trigger, triggerClassName, title, find,
}: {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** The accessible name (the visible label beside it, or what the choice is). */
  label: string;
  /** For a <label htmlFor> beside it. */
  id?: string;
  disabled?: boolean;
  size?: "md" | "sm";
  mono?: boolean;
  className?: string;
  /** The list's width class; at least the button's. */
  width?: string;
  /** A toolbar picker's own face (an icon, the choice, its chevron) in place of the quiet filled button's. */
  trigger?: ReactNode;
  /** With `trigger`: the button's classes (PICKER, PICKER_SM and the like) in place of the filled button's. */
  triggerClassName?: string;
  title?: string;
  /** For a long list: a search field over it, by this name ("Find a model"). What's typed narrows the options instead of
   *  jumping to one. */
  find?: string;
}) {
  const id = useId();
  const win = useWindow();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; minWidth: number; maxHeight: number } | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const wordsOf = (o: SelectOption<T>) => o.text ?? (typeof o.label === "string" || typeof o.label === "number" ? String(o.label) : String(o.value));
  const asked = query.toLowerCase().split(/\s+/).filter(Boolean);
  const options = asked.length ? all.filter((o) => { const text = `${o.group ?? ""} ${wordsOf(o)}`.toLowerCase(); return asked.every((word) => text.includes(word)); }) : all;
  const selected = options.findIndex((o) => o.value === value);
  const words = options.map(wordsOf);

  function show(at: number) {
    // A button partly scrolled out of its sheet or pane comes into view first, so the list is placed against what
    // the person sees and never runs off the window's edge. It opens a frame later, once that scroll has been
    // dispatched (a scroll that moves the button closes an open list).
    const before = button.current?.getBoundingClientRect().top;
    if (button.current) revealInScroller(button.current);
    if (button.current && button.current.getBoundingClientRect().top !== before) {
      win.requestAnimationFrame(() => openAt(at));
      return;
    }
    openAt(at);
  }
  function openAt(at: number) {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    const below = win.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const room = Math.min(288, Math.max(below, above));
    setPlace(below >= Math.min(200, options.length * 32 + 8) || below >= above
      ? { left: rect.left, top: rect.bottom + 4, minWidth: rect.width, maxHeight: Math.max(96, Math.min(288, below)) }
      : { left: rect.left, bottom: win.innerHeight - rect.top + 4, minWidth: rect.width, maxHeight: Math.max(96, room) });
    setActive(at);
    setOpen(true);
    // WebKit doesn't focus a button that was clicked: without focus the keys would go to the page's shortcuts, and
    // nothing would blur to close the list.
    button.current?.focus({ preventScroll: true });
  }
  function close() {
    setOpen(false);
    setActive(-1);
    setQuery("");
  }
  function choose(index: number) {
    const typing = search.current?.contains(win.document.activeElement);
    close();
    if (typing) button.current?.focus({ preventScroll: true });
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  }

  // The list's place is measured, so it's set on the element rather than written as a class.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !place || !el) return;
    el.style.top = place.top === undefined ? "" : `${place.top}px`;
    el.style.bottom = place.bottom === undefined ? "" : `${place.bottom}px`;
    el.style.minWidth = `${place.minWidth}px`;
    el.style.maxHeight = `${place.maxHeight}px`;
    // A list wider than its button moves left as far as it must to stay in the window.
    el.style.maxWidth = `${win.innerWidth - 16}px`;
    el.style.left = `${Math.max(8, Math.min(place.left, win.innerWidth - 8 - el.offsetWidth))}px`;
  }, [open, place, win]);

  useLayoutEffect(() => { if (open && place) search.current?.focus({ preventScroll: true }); }, [open, place]);

  // On opening, the checked option sits in the middle of a long list (an hour shows the hours either side of it, not
  // the list's top with the choice at its bottom edge); after that, moving keeps the active option in view.
  const centred = useRef(false);
  useLayoutEffect(() => {
    if (!open) { centred.current = false; return; }
    if (active < 0 || !place) return;
    const el = list.current;
    const item = el?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!el || !item) return;
    if (!centred.current) {
      centred.current = true;
      el.scrollTop = Math.max(0, item.offsetTop - (el.clientHeight - item.offsetHeight) / 2);
    } else item.scrollIntoView({ block: "nearest" });
  }, [open, active, place]);

  useEffect(() => {
    if (!open) return;
    // Only a scroll that moves the button closes it: output streaming in another pane, or the list's own scroll,
    // leaves it open.
    const onScroll = (event: Event) => {
      const moved = event.target;
      if (moved instanceof win.Node && button.current && moved.contains(button.current)) close();
    };
    // A press anywhere but the button and the list closes it (a blur alone isn't enough: see `show`).
    const onPress = (event: PointerEvent) => {
      const at = event.target;
      if (at instanceof win.Node && (button.current?.contains(at) || panel.current?.contains(at))) return;
      close();
    };
    win.addEventListener("scroll", onScroll, true);
    win.addEventListener("resize", close);
    win.document.addEventListener("pointerdown", onPress, true);
    return () => {
      win.removeEventListener("scroll", onScroll, true);
      win.removeEventListener("resize", close);
      win.document.removeEventListener("pointerdown", onPress, true);
    };
  }, [open, win]);

  const optionID = (index: number) => `${id}-option-${index}`;
  /** Moves, chooses or closes; a key the list has no use for is left alone. */
  function listKey(event: KeyboardEvent<HTMLElement>) {
    const move = selectKey(event.key, { open, active, selected, count: options.length, altKey: event.altKey });
    if (!move) return;
    if ("close" in move) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        button.current?.focus({ preventScroll: true });
      }
      close();
      return;
    }
    event.preventDefault();
    if ("open" in move) show(move.open);
    else if ("active" in move) setActive(move.active);
    else choose(move.choose);
  }
  /** Focus that goes from the button to the search field, or back, keeps the list open. */
  const left = (event: FocusEvent<HTMLElement>) => {
    const to = event.relatedTarget;
    if (find && to instanceof win.Node && (button.current?.contains(to) || panel.current?.contains(to))) return;
    close();
  };
  return (
    <>
      <button ref={button} id={givenID} type="button" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined} aria-activedescendant={open && active >= 0 ? optionID(active) : undefined}
        disabled={disabled} title={title}
        className={triggerClassName !== undefined ? `${triggerClassName} ${className}` : `${SELECT_TRIGGER} ${size === "sm" ? "h-6" : "h-7"} ${mono ? "font-mono" : ""} ${className}`}
        onClick={() => (open ? close() : show(selected >= 0 ? selected : 0))}
        onBlur={left}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey) return;
          if (find && event.key.length === 1 && event.key !== " ") {
            event.preventDefault();
            if (!open) show(0);
            setQuery(event.key);
            setActive(0);
            return;
          }
          if (event.key.length === 1 && event.key !== " " || (event.key === " " && typed.current.text && Date.now() - typed.current.at < 600)) {
            const now = Date.now();
            const text = now - typed.current.at < 600 ? typed.current.text + event.key : event.key;
            typed.current = { text, at: now };
            const from = open && active >= 0 ? active : selected;
            const hit = typeAhead(text, words, from);
            event.preventDefault();
            if (hit < 0) return;
            const option = options[hit];
            if (open) setActive(hit);
            else if (option && option.value !== value) onChange(option.value);
            return;
          }
          listKey(event);
        }}>
        {trigger ?? <>
          <span className="min-w-0 truncate">{all.find((o) => o.value === value)?.label ?? ""}</span>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0 text-fg-tertiary" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
          </svg>
        </>}
      </button>
      {open && place && createPortal(
        <div ref={panel} className={`fixed z-50 flex flex-col ${width} ${FLOAT} text-[13px] text-fg`}>
        {find && (
          <input ref={search} type="search" role="combobox" aria-label={find} placeholder={find} value={query} spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
            aria-expanded aria-controls={`${id}-list`} aria-activedescendant={active >= 0 ? optionID(active) : undefined}
            onChange={(event) => { setQuery(event.target.value); setActive(0); }} onBlur={left}
            onKeyDown={(event) => {
              // The field keeps its own text keys, and an input method its Return.
              if (event.metaKey || event.ctrlKey || event.nativeEvent.isComposing || ["Home", "End", " "].includes(event.key)) return;
              listKey(event);
            }}
            className="mx-1 mt-1 h-7 shrink-0 rounded-control bg-fill px-2 text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
        )}
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label={label} tabIndex={-1}
          onMouseDown={(event) => event.preventDefault() /* its scrollbar and padding never take focus from the button */}
          className="relative min-h-0 overflow-y-auto overscroll-contain p-1">
          {find && !options.length && <li role="presentation" className="px-2 py-1.5 text-xs text-fg-secondary">Nothing matches.</li>}
          {segments(options).map(({ group, items }, run) => {
            // Options in no group after a group's keep a little room from it, so they don't read as its last ones.
            const after = group === undefined && run > 0;
            const rows = items.map(({ option, index }, at) => (
              <li key={String(option.value)} id={optionID(index)} data-index={index} role="option" aria-selected={index === selected}
                className={`flex min-h-8 cursor-default items-center gap-2 rounded-row py-1 pr-2 ${group === undefined ? "pl-2" : "pl-5"} ${after && at === 0 ? "mt-1" : ""} ${index === active ? "bg-hover" : ""} ${mono ? "font-mono" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => index !== active && setActive(index)}
                onClick={() => choose(index)}>
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <svg aria-hidden="true" viewBox="0 0 16 16" className={`size-3.5 shrink-0 text-fg-secondary ${index === selected ? "" : "invisible"}`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3.5 8.5 3 3 6-7" />
                </svg>
              </li>
            ));
            if (group === undefined) return rows;
            // A heading over its options, as a listbox's group: the heading names it for a reader.
            const heading = `${id}-group-${run}`;
            return (
              <li key={`group-${run}`} role="group" aria-labelledby={heading} className={run > 0 ? "mt-1" : ""}>
                <div id={heading} role="presentation" className="flex min-h-7 items-center px-2 text-xs font-medium text-fg-tertiary">{group}</div>
                <ul role="none">{rows}</ul>
              </li>
            );
          })}
        </ul>
        </div>,
        win.document.body,
      )}
    </>
  );
}
