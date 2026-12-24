import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@vixentio/ui/affect/resizable-clean";
import type { ReactNode } from "react";
import { useId, useMemo } from "react";

type Props = {
  direction: "horizontal" | "vertical";
  label: string;
  /** The second may come and go: the first keeps its place in the page (its scroll, its focus) as it does. */
  children: [ReactNode, ReactNode];
  /** A layout with its own remembered proportion; defaults to the direction. */
  name?: string;
  /** The first pane's share, in percent, before the person drags; and the least each pane keeps. */
  initialSize?: number;
  minSizes?: [number, number];
};

export function Split({ direction, label, children, name, initialSize, minSizes }: Props) {
  const key = "vix.split." + (name ?? direction);
  const vertical = direction === "vertical";
  const [minFirst, minSecond] = minSizes ?? (vertical ? [25, 25] : [36, 36]);
  const id = useId();
  const both = !!children[1];
  const initial = useMemo(() => {
    try {
      const size = Number(localStorage.getItem(key));
      if (size >= minFirst && size <= 100 - minSecond) return size;
    } catch {
      // Storage may be unavailable in the webview.
    }
    return initialSize ?? (vertical ? 56 : 50);
  }, [both, key]);

  return (
    <ResizablePanelGroup direction={direction} onLayout={([size]) => {
      try {
        localStorage.setItem(key, String(size));
      } catch {
        // Resizing still works without persistence.
      }
    }}>
      {/* Alone it has all the room; under another name beside the second, so it takes its remembered share again. */}
      <ResizablePanel id={both ? id : `${id}-alone`} defaultSize={both ? initial : 100} minSize={minFirst}>{children[0]}</ResizablePanel>
      {both && <ResizableHandle withHandle aria-label={label} />}
      {both && <ResizablePanel defaultSize={100 - initial} minSize={minSecond}>{children[1]}</ResizablePanel>}
    </ResizablePanelGroup>
  );
}
