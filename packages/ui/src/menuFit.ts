// Where a menu goes when something around it would cut it off. A menu sits beside its trigger by its classes (Menu.tsx),
// inside whatever pane it's in, and a pane that clips or scrolls cuts off what runs past its edge. One that would be cut
// is drawn above the page instead (the browser's top layer, which nothing clips), as near its own place as the window
// allows; one that fits isn't touched.

import { windowOf } from "./window.ts";

export interface Box { left: number; top: number; right: number; bottom: number }

/** What's kept clear at the window's edge, and between a menu and its trigger. */
const EDGE = 4;

const inside = (box: Box, room: Box) => box.left >= room.left - 0.5 && box.top >= room.top - 0.5 && box.right <= room.right + 0.5 && box.bottom <= room.bottom + 0.5;

/** The place of a menu that is cut off where it is (`own`), or null when it's whole there. `room` is what its panes leave
 *  of the window. It keeps its own place when only a pane cut it; past the window's top or bottom it goes to the
 *  trigger's other side when that has the room, else it moves in as far as it must and scrolls past the window's height. */
export function menuFit(own: Box, trigger: Box, room: Box, window: { width: number; height: number }): { left: number; top: number; maxHeight: number } | null {
  if (inside(own, room)) return null;
  const width = own.right - own.left;
  const maxHeight = window.height - 2 * EDGE;
  const height = Math.min(own.bottom - own.top, maxHeight);
  const fits = (top: number) => top >= EDGE && top + height <= window.height - EDGE;
  const other = own.top >= trigger.bottom ? trigger.top - EDGE - height : trigger.bottom + EDGE;
  const top = fits(own.top) ? own.top : fits(other) ? other : Math.max(EDGE, Math.min(own.top, window.height - EDGE - height));
  return { left: Math.max(EDGE, Math.min(own.left, window.width - EDGE - width)), top, maxHeight };
}

/** What the panes around `el` leave of the window: each ancestor that clips or scrolls cuts its own box out of it. */
function roomAround(el: HTMLElement): Box {
  const win = windowOf(el);
  const room = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
  for (let parent = el.parentElement; parent && parent !== el.ownerDocument.body; parent = parent.parentElement) {
    const style = win.getComputedStyle(parent);
    const box = parent.getBoundingClientRect();
    if (style.overflowX !== "visible") { room.left = Math.max(room.left, box.left); room.right = Math.min(room.right, box.right); }
    if (style.overflowY !== "visible") { room.top = Math.max(room.top, box.top); room.bottom = Math.min(room.bottom, box.bottom); }
    if (style.position === "fixed") break; // Nothing further out clips it.
  }
  return room;
}

const PLACED = ["position", "left", "top", "right", "bottom", "margin", "max-height", "overflow-y"];

/** Puts an open menu's panel where it isn't cut off, now and as its content, the window or a pane around it changes.
 *  Returns what puts it back, for when it closes. */
export function keepMenuWhole(panel: HTMLElement, trigger: HTMLElement): () => void {
  const win = windowOf(panel);
  const back = () => {
    if (!panel.hasAttribute("popover")) return;
    panel.removeAttribute("popover"); // Leaves the top layer too.
    for (const name of PLACED) panel.style.removeProperty(name);
  };
  const place = () => {
    const scrolled = panel.scrollTop;
    back();
    const fit = menuFit(panel.getBoundingClientRect(), trigger.getBoundingClientRect(), roomAround(panel), { width: win.innerWidth, height: win.innerHeight });
    if (!fit || !panel.showPopover) return;
    const tallest = win.getComputedStyle(panel).maxHeight;
    const set = (name: string, value: string) => panel.style.setProperty(name, value, "important");
    set("position", "fixed");
    set("left", `${fit.left}px`);
    set("top", `${fit.top}px`);
    set("right", "auto");
    set("bottom", "auto");
    set("margin", "0");
    set("max-height", tallest === "none" ? `${fit.maxHeight}px` : `min(${tallest}, ${fit.maxHeight}px)`);
    set("overflow-y", "auto");
    panel.setAttribute("popover", "manual");
    panel.showPopover();
    panel.scrollTop = scrolled;
  };
  place();
  const resized = new win.ResizeObserver(place);
  resized.observe(panel);
  // A scroll inside the menu isn't one around it.
  const moved = (event: Event) => { if (!panel.contains(event.target as Node | null)) place(); };
  win.addEventListener("resize", place);
  win.addEventListener("scroll", moved, true);
  return () => {
    resized.disconnect();
    win.removeEventListener("resize", place);
    win.removeEventListener("scroll", moved, true);
    back();
  };
}
