// A sheet drawn over the scrim (Fork, Remove request, Restart engine) keeps the keyboard inside it while it's open and
// gives focus back to what had it when it closes, as a native <dialog> does.

import { useWindow } from "@vixentio/ui/window";
import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

// `summary`: a Menu's trigger (the agent picker in Fork) is a <details>' summary, which takes focus like a button.
const FOCUSABLE = "a[href], summary, button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Where Tab goes inside a sheet of `count` focusable controls when focus is at `index` (-1: on none of them): the next
 * one, or the previous with Shift, wrapping at either end. Null when there's nothing to focus.
 */
export function trapStep(count: number, index: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (index < 0) return shift ? count - 1 : 0;
  return shift ? (index - 1 + count) % count : (index + 1) % count;
}

/** Returns the sheet's Tab handler; focus goes back to the control that opened the sheet when it unmounts. */
export function useDialogFocus(sheet: RefObject<HTMLElement | null>) {
  const win = useWindow();
  const opener = useRef<Element | null>(null);
  if (opener.current === null) opener.current = win.document?.activeElement ?? null;
  useEffect(() => {
    const { document, HTMLElement } = win;
    const node = sheet.current;
    // A control marked autoFocus already took focus; otherwise the sheet's first one does.
    if (node && !node.contains(document.activeElement)) node.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    // The page behind the sheet takes no focus while it is open: a Tab that starts outside it (after a press on the
    // page behind) comes back into the sheet. Another sheet or the palette above this one keeps its own focus.
    const guard = (event: FocusEvent) => {
      const target = event.target;
      if (!node || !(target instanceof HTMLElement) || node.contains(target) || target.closest("[aria-modal='true']")) return;
      const inside = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].find((control) => control.tabIndex >= 0 && control.offsetParent !== null);
      inside?.focus();
    };
    document.addEventListener("focusin", guard);
    return () => {
      document.removeEventListener("focusin", guard);
      const back = opener.current;
      if (!(back instanceof HTMLElement) || !back.isConnected) return;
      // Opened from a menu, which has closed since: its trigger.
      const trigger = back.closest("details:not([open])")?.querySelector("summary");
      (trigger ?? back).focus();
    };
  }, [sheet, win]);
  return (event: KeyboardEvent) => {
    if (event.key !== "Tab" || !sheet.current) return;
    // Only what can take focus now: a closed menu's items are in the sheet but hidden or inert, and focusing one of
    // them does nothing, which kept Tab on the same control. A group's other radios (tabindex -1) are reached by arrows.
    const controls = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) =>
      node.tabIndex >= 0 && node.offsetParent !== null && !node.closest("[inert]")
      // Older WebKit (before Safari 17.4) has no checkVisibility: there, being laid out is the test.
      && (typeof node.checkVisibility !== "function" || node.checkVisibility({ visibilityProperty: true })));
    const next = trapStep(controls.length, controls.indexOf(win.document.activeElement as HTMLElement), event.shiftKey);
    event.preventDefault();
    if (next !== null) controls[next]!.focus();
  };
}
