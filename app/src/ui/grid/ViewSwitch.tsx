import { useWindow, windowOf } from "@vixentio/ui/window";
import { SegmentedControl, type SegmentOption } from "@vixentio/ui/affect/segmented-control-clean";
import { Columns2, LayoutGrid } from "lucide-react";
import { useEffect } from "react";

import { nextViewForKey, type WorkbenchView } from "./switchLogic.ts";
import "./grid.css";

export interface ViewSwitchProps {
  view: WorkbenchView;
  onChange: (view: WorkbenchView) => void;
  /** Shown only when a request has two or more lanes. */
  available: boolean;
  className?: string;
}

const OPTIONS: SegmentOption<WorkbenchView>[] = [
  { value: "split", label: "Split", icon: <Columns2 size={13} /> },
  { value: "grid", label: "Grid", icon: <LayoutGrid size={13} /> },
];

/** Small Split | Grid switch for the plan header. Hidden when fewer than two lanes exist. */
export function ViewSwitch({ view, onChange, available, className = "" }: ViewSwitchProps) {
  if (!available) return null;
  return (
    <div className={`vix-view-switch inline-flex items-center ${className}`} title="Switch view (Cmd+G)">
      <SegmentedControl<WorkbenchView>
        aria-label="Layout view"
        variant="tray"
        size="sm"
        value={view}
        onChange={onChange}
        options={OPTIONS}
      />
    </div>
  );
}

function targetBlocksEscape(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!(element instanceof windowOf(element).HTMLElement)) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(element.closest('[role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], dialog[open]'));
}

/**
 * Keyboard shortcut hook for Split | Grid switching:
 * - Cmd+G (or Ctrl+G) toggles between Split and Grid when `available` is true.
 * - Escape returns to Split from Grid.
 * - Automatically returns to Split if `available` becomes false while in Grid.
 */
export function useViewSwitch({
  view,
  onChange,
  available,
}: {
  view: WorkbenchView;
  onChange: (view: WorkbenchView) => void;
  available: boolean;
}) {
  const win = useWindow();
  useEffect(() => {
    if (!available && view === "grid") {
      onChange("split");
    }
  }, [available, view, onChange]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const next = nextViewForKey(
        {
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          targetBlocksEscape: targetBlocksEscape(event.target),
        },
        view,
        available,
      );
      if (next && next !== view) {
        event.preventDefault();
        onChange(next);
      }
    };
    win.addEventListener("keydown", onKeyDown);
    return () => win.removeEventListener("keydown", onKeyDown);
  }, [view, onChange, available, win]);
}
