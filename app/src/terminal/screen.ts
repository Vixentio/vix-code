// Where the terminals are on the page: the shortcut shows one, moves to one that is there, or goes back from it, and a
// new shell opens at about the size it will have. The only place that looks for a terminal's element.

import { extraWindows, frontWindow } from "@vixentio/ui/window";

import { comfortStore } from "../comfortStore.ts";
import { openingGeometry } from "./geometry.ts";

/** The attribute a terminal's box carries: its lane, or its project terminal. */
export const TERMINAL_OF = "data-terminal-of";
export const FONT_SIZE = 12;
export const LINE_HEIGHT = 1.4;

export function currentTerminalFontSize(): number {
  return comfortStore.get().settings.codeSize;
}

/** Its box, in whichever window it's shown (one at a time). */
function boxOf(owner: string): HTMLElement | null {
  for (const { document } of [globalThis, ...extraWindows]) {
    const box = document?.querySelector<HTMLElement>(`[${TERMINAL_OF}="${CSS.escape(owner)}"]`);
    if (box) return box;
  }
  return null;
}

export const terminalScreen = {
  /** "focused": the keys go to it; "shown": it's on screen; null: it isn't. */
  state(owner: string): "focused" | "shown" | null {
    const box = boxOf(owner);
    if (!box) return null;
    return box.contains(box.ownerDocument.activeElement) ? "focused" : "shown";
  },
  focus(owner: string) {
    boxOf(owner)?.querySelector<HTMLElement>(".xterm-helper-textarea")?.focus();
  },
  /** The size a project terminal opens at, before its own is measured: the work area. */
  opening() {
    const main = frontWindow().document?.querySelector("main");
    return openingGeometry({ width: main?.clientWidth ?? 900, height: (main?.clientHeight ?? 640) - 40 }, currentTerminalFontSize(), LINE_HEIGHT);
  },
};
