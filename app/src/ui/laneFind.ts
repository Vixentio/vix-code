// Find in a lane's ⌘F, as the palette and the shortcut run it (run.ts): the find bars mounted on screen register
// here (FindBar.tsx). No DOM work of its own beyond asking where focus is.

import { frontWindow, windowOf } from "@vixentio/ui/window";

// Which pane answers ⌘F: the one holding focus, else a lane's output (in Split a single-agent request shows its thread
// and its lane side by side), else the thread.
/** A search to open with (Search all chats): its words and, when known, the row to start at (its key). */
export type FindSearch = { query: string; key?: string };
export type Opener = { open: (search?: FindSearch) => void; scope: () => Element | null; lane: boolean };
export const openers = new Set<Opener>();
export const laneFind = {
  /** Opens the find bar of the pane on screen; false when there is none (⌘F is then left alone). */
  open(search?: FindSearch): boolean {
    const all = [...openers];
    const focused = frontWindow().document?.activeElement;
    const front = all.filter((o) => windowOf(o.scope()) === frontWindow());
    const chosen = all.find((o) => focused && o.scope()?.contains(focused)) ?? front.find((o) => o.lane) ?? front[0];
    chosen?.open(search);
    return !!chosen;
  },
};
