// Whether a single agent's right panel (its Changes, Activity, Terminal and Raw) is shown beside its conversation. One
// switch for the window, remembered between launches; the panel's own control hides it and the conversation's strip
// shows it again. Asking for one of its views (⌘\, the palette, Terminal) shows it. Pure: no React.

import { laneView } from "../terminal/laneView.ts";

export const PANEL_KEY = "vix.panel.hidden";
const listeners = new Set<() => void>();

/** The rule: shown by default; hidden only by the person's own hide. */
export function panelHiddenFrom(stored: string | null): boolean {
  return stored === "1";
}

function stored(): boolean {
  try {
    return panelHiddenFrom(globalThis.localStorage?.getItem(PANEL_KEY) ?? null);
  } catch {
    // Storage may be unavailable in the webview: the default, shown.
    return false;
  }
}

let hidden = stored();

export const rightPanel = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  hidden: () => hidden,
  set(next: boolean) {
    if (next === hidden) return;
    hidden = next;
    try {
      globalThis.localStorage?.setItem(PANEL_KEY, next ? "1" : "0");
    } catch {
      // Hiding still works without persistence.
    }
    for (const listener of listeners) listener();
  },
  toggle() {
    rightPanel.set(!hidden);
  },
};

laneView.onAsk(() => rightPanel.set(false));
