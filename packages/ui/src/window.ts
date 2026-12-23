// The window a component is drawn in. Vix Code draws its extra windows from the main window's page (docs/architecture.md
// › More than one window), so the global `window` and `document` are always the main window's. A component asks here
// for its own: its size, its focus, its frames (the main window's stop while it's hidden) and its `Node` and
// `HTMLElement`, which are not the main window's either.

import { createContext, use } from "react";

export type AppWindow = Window & typeof globalThis;

/** An extra window's own `window`, around what is drawn in it. Null in the main window. */
export const WindowContext = createContext<AppWindow | null>(null);

/** The window this component is drawn in. */
export function useWindow(): AppWindow {
  return use(WindowContext) ?? (globalThis as unknown as AppWindow);
}

/** The window an element is in. */
export function windowOf(node: Node | null | undefined): AppWindow {
  return (node?.ownerDocument?.defaultView as AppWindow | null | undefined) ?? (globalThis as unknown as AppWindow);
}

/** The extra windows open now. */
export const extraWindows = new Set<AppWindow>();

/** The window that has the keyboard, for code that isn't drawn anywhere: an extra window in front, else the main one. */
export function frontWindow(): AppWindow {
  for (const each of extraWindows) if (!each.closed && each.document.hasFocus()) return each;
  return globalThis as unknown as AppWindow;
}
