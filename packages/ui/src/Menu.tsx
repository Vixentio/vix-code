import { useEffect, useLayoutEffect, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { keepMenuWhole } from "./menuFit.ts";
import { useWindow } from "./window.ts";

// One menu and popover for the whole app: a native <details> whose summary is the trigger (it opens with the
// keyboard and shows the focus ring), closed when focus leaves it, or on Escape, which hands focus back to the
// trigger and isn't passed on (so closing a menu never also leaves the Grid). Items close it before they act. One its pane
// would cut off is drawn above the page (menuFit.ts).

type Place = "below-left" | "below-right" | "above-left" | "above-right";

const PLACE: Record<Place, string> = {
  "below-left": "top-full left-0 mt-1",
  "below-right": "top-full right-0 mt-1",
  "above-left": "bottom-full left-0 mb-1",
  "above-right": "bottom-full right-0 mb-1",
};

/** A square trigger for an icon-only menu (⋯): 28 px, or 24 px inside a row of metadata. */
export const ICON_TRIGGER = "flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg";
export const ICON_TRIGGER_SM = "flex size-6 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg";
/** A picker's trigger in a toolbar (Run on, the agent, the model, the mode): text and a chevron, 28 px or 24 px. */
export const PICKER = "relative flex h-7 items-center gap-1.5 rounded-control px-1.5 whitespace-nowrap hover:bg-hover";
export const PICKER_SM = "relative flex h-6 items-center gap-1 rounded-control px-1.5 whitespace-nowrap hover:bg-hover";

/** What floats beside its trigger (a menu, a select's list): the raised surface and the object's edge, 10 px corners
 *  around 6 px rows inside 4 px of padding. */
export const FLOAT = "rounded-panel border border-edge bg-surface-raised shadow-raised";
/** A menu's shortcut is muted mono at the row's right, not a key cap (the window's caps are split.css's). */
const SHORTCUT = "[&_kbd]:border-transparent! [&_kbd]:px-0! [&_kbd]:font-mono! [&_kbd]:text-fg-tertiary!";

export function closeMenu(from: Element | null) {
  from?.closest("details")?.removeAttribute("open");
}

export function Menu({
  trigger, label, triggerClassName = PICKER, place = "below-left", width = "w-56", role = "menu", panelLabel,
  popover = false, className = "", panelClassName = "", children,
}: {
  trigger: ReactNode;
  /** The trigger's accessible name when it shows only an icon or faces. */
  label?: string;
  triggerClassName?: string;
  place?: Place;
  width?: string;
  role?: "menu";
  panelLabel?: string;
  /** A popover holds text and a few actions rather than a list of commands: more padding, no menu role. */
  popover?: boolean;
  className?: string;
  panelClassName?: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const undo = useRef<(() => void) | null>(null);
  useEffect(() => () => undo.current?.(), []);
  return (
    <details className={`relative ${className}`}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return; // One inside it.
        undo.current?.();
        const trigger = event.currentTarget.querySelector("summary");
        undo.current = event.currentTarget.open && panel.current && trigger ? keepMenuWhole(panel.current, trigger) : null;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
      <summary aria-label={label} className={triggerClassName}>{trigger}</summary>
      {/* macOS doesn't focus a pressed button: a field here would lose the focus, and the panel close under the press. */}
      <div ref={panel} role={popover ? undefined : role} aria-label={panelLabel}
        onMouseDown={(event) => { if ((event.target as Element).closest("button")) event.preventDefault(); }}
        className={`absolute z-20 ${PLACE[place]} ${width} ${FLOAT} text-[13px] text-fg ${popover ? "p-3" : `p-1 ${SHORTCUT}`} ${panelClassName}`}>
        {children}
      </div>
    </details>
  );
}

/** A right click's menu: the same rows, at the pointer and inside the window. It takes the keyboard (the arrows move, Escape
 *  closes) and gives it back; choosing, clicking elsewhere or scrolling closes it. */
export function ContextMenu({ at, label, onClose, children }: { at: { x: number; y: number }; label: string; onClose: () => void; children: ReactNode }) {
  const win = useWindow();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu) return;
    menu.style.left = `${Math.max(4, Math.min(at.x, win.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(at.y, win.innerHeight - menu.offsetHeight - 4))}px`;
  }, [at.x, at.y, win]);
  useEffect(() => {
    const back = opener.current = win.document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const away = (event: Event) => { if (!box.current?.contains(event.target as Node | null)) close.current(); };
    const leave = () => close.current();
    win.addEventListener("pointerdown", away, true);
    win.addEventListener("wheel", away, { capture: true, passive: true });
    win.addEventListener("blur", leave);
    const menu = box.current;
    return () => {
      win.removeEventListener("pointerdown", away, true);
      win.removeEventListener("wheel", away, { capture: true });
      win.removeEventListener("blur", leave);
      const now = win.document.activeElement;
      if (back?.isConnected && (!now || now === win.document.body || menu?.contains(now))) back.focus({ preventScroll: true });
    };
  }, [win]);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Its keys are its own: a tree or a strip around it hears none of them.
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); onClose(); return; }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const now = items.indexOf(win.document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? now + 1 : event.key === "ArrowUp" ? now - 1 + items.length : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (next === null || !items.length) return;
    event.preventDefault();
    items[next % items.length]?.focus();
  }
  return createPortal(
    <div ref={box} role="menu" aria-label={label} onKeyDown={onKeyDown}
      // Given back before the item acts: a sheet it opens gives the focus back to the row, not to an item that's gone.
      onClickCapture={(event) => { if ((event.target as Element).closest("button")) opener.current?.focus({ preventScroll: true }); }}
      onClick={(event) => { event.stopPropagation(); onClose(); }}
      onContextMenu={(event) => event.preventDefault()}
      className={`fixed z-50 w-60 p-1 ${FLOAT} text-[13px] text-fg ${SHORTCUT}`}>
      {children}
    </div>,
    win.document.body,
  );
}

/** A row in a menu: 32 px, an optional icon, the words, and a trailing shortcut or check. */
export function MenuItem({ className = "", role = "menuitem", onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" role={role} {...props}
      className={`flex min-h-8 w-full items-center gap-2.5 rounded-row px-2 py-1 text-left outline-offset-[-2px] hover:bg-hover focus-visible:bg-hover disabled:text-fg-tertiary disabled:hover:bg-transparent ${className}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        closeMenu(event.currentTarget);
        onClick?.(event);
      }} />
  );
}
