// An extra window's top row moves that window. Tauri's own script would move the main window (it acts for the page that
// draws), so this hears the press first. Which presses count is Tauri's rule (`data-tauri-drag-region`, drag.js).

import type { AppWindow } from "@vixentio/ui/window";

const ATTRIBUTE = "data-tauri-drag-region";
const TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY"]);
const ROLES = new Set(["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"]);

type Part = Pick<Element, "tagName" | "getAttribute" | "hasAttribute">;

const clickable = (element: Part) => TAGS.has(element.tagName)
  || (element.hasAttribute("contenteditable") && element.getAttribute("contenteditable") !== "false")
  || (element.hasAttribute("tabindex") && element.getAttribute("tabindex") !== "-1")
  || ROLES.has(element.getAttribute("role") ?? "");

/** Whether a press on `path[0]` (its parents after it) moves the window. */
export function drags(path: readonly Part[]): boolean {
  for (const element of path) {
    const region = element.getAttribute(ATTRIBUTE);
    if (region === null && clickable(element)) return false;
    if (region === null) continue;
    if (region === "false") return false;
    if (region === "deep") return true;
    if (region === "" || region === "true") return element === path[0];
  }
  return false;
}

export function onDrag(win: AppWindow, act: (action: "move" | "zoom") => void) {
  const region = (event: MouseEvent) => event.button === 0
    && drags(event.composedPath().filter((each): each is Element => each instanceof win.Element));
  let at: { x: number; y: number } | null = null;
  // Before Tauri's listener, which sits on the document.
  win.addEventListener("mousedown", (event) => {
    at = null;
    if (!region(event)) return;
    event.stopImmediatePropagation();
    // A double click zooms when it's let go where it was pressed, as the system does.
    if (event.detail === 2) at = { x: event.clientX, y: event.clientY };
    else if (event.detail === 1) {
      event.preventDefault();
      act("move");
    }
  }, true);
  win.addEventListener("mouseup", (event) => {
    if (event.detail !== 2 || !region(event)) return;
    event.stopImmediatePropagation();
    if (at && at.x === event.clientX && at.y === event.clientY) act("zoom");
  }, true);
}
