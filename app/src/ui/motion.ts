// When something animates in (design § 9): only what arrives while a view is open, never what was there when it
// opened, so opening a request is still, and a new row, question or plan moves in once. The classes are packages/ui's
// `animate-vx-enter` and `animate-vx-fade`, both off under Reduce Motion. Moving between lanes, or between Split and
// Grid, never animates: those are navigation, usually from the keyboard (J, K, ⌘G), and § 9 keeps navigation still.

import { useWindow, type AppWindow } from "@vixentio/ui/window";
import { useEffect, useRef } from "react";

/** Whether `key` arrived after the view opened: keys seen before the first commit were already there, and so are keys
 *  that came while the window couldn't be seen (`visible` false). WebKit doesn't advance animations in a hidden page
 *  (a window behind others, minimised or on another Space), so a row moving in then stayed at its first frame,
 *  opacity 0, until the window showed again: blank in every picture of the window, a lane's final answer included. */
export function arrivedAfterOpen(seenAtOpen: Set<string>, opened: boolean, key: string, visible = true): boolean {
  if (!opened || !visible) {
    seenAtOpen.add(key);
    return false;
  }
  return !seenAtOpen.has(key);
}

/** Whether the page of the window it's drawn in can be seen now. */
const pageVisible = (win: AppWindow) => win.document === undefined || win.document.visibilityState !== "hidden";

/** For a list: call the answer with each row's key while rendering; true for rows that arrived after the list opened. */
export function useArrivals(): (key: string) => boolean {
  const win = useWindow();
  const seen = useRef(new Set<string>());
  const opened = useRef(false);
  useEffect(() => { opened.current = true; }, []);
  return (key) => arrivedAfterOpen(seen.current, opened.current, key, pageVisible(win));
}

/** For one block (the plan, a question): true when it shows now but didn't when the view opened. One that appeared
 *  while the window couldn't be seen counts as there at open, as a row does (`arrivedAfterOpen`). */
export function useAppeared(present: boolean): boolean {
  const win = useWindow();
  const atOpen = useRef(present);
  if (present && !atOpen.current && !pageVisible(win)) atOpen.current = true;
  return present && !atOpen.current;
}
