// Pure state and keyboard logic for switching between Split and Grid views.
// Grid is only available when a request has two or more lanes; Cmd+G toggles and Escape returns to Split.

import { matchesShortcut } from "../shortcuts.ts";

export type WorkbenchView = "split" | "grid";

export interface SwitchKeyEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  /** True when keyboard focus is inside an editable field (input, textarea, contenteditable) or menu/dialog. */
  targetBlocksEscape?: boolean;
}

/** Grid view is shown only when a request has two or more lanes. */
export function canUseGrid(laneCount: number): boolean {
  return Number.isFinite(laneCount) && laneCount >= 2;
}

/** Clamps the active view back to Split whenever Grid is not available. */
export function effectiveView(view: WorkbenchView, available: boolean): WorkbenchView {
  return available ? view : "split";
}

/**
 * Decides the next view for a keydown event, or returns null when the key shouldn't switch views.
 * - Cmd+G (or Ctrl+G on non-macOS) toggles between Split and Grid when `available` is true.
 * - Escape returns to Split when currently in Grid (unless blocked by an open menu, dialog or text field).
 */
export function nextViewForKey(
  event: SwitchKeyEvent,
  view: WorkbenchView,
  available: boolean,
): WorkbenchView | null {
  if (event.defaultPrevented || event.isComposing) return null;

  if (event.key === "Escape") {
    if (view !== "grid" || event.targetBlocksEscape) return null;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
    return "split";
  }

  if (matchesShortcut(event, "grid")) {
    if (!available) return null;
    return view === "grid" ? "split" : "grid";
  }

  return null;
}
