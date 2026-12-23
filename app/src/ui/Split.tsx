import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@vixentio/ui/affect/resizable-clean";
import type { ReactNode } from "react";
import { useState } from "react";

type Props = {
  direction: "horizontal" | "vertical";
  label: string;
  children: [ReactNode, ReactNode];
  /** A layout with its own remembered proportion (Grid's narrower thread); defaults to the direction. */
  name?: string;
  /** The first pane's share, in percent, before the person drags; and the least each pane keeps. */
  initialSize?: number;
  minSizes?: [number, number];
};

export function Split({ direction, label, children, name, initialSize, minSizes }: Props) {
  const key = "vix.split." + (name ?? direction);
  const vertical = direction === "vertical";
  const [minFirst, minSecond] = minSizes ?? (vertical ? [25, 25] : [36, 36]);
  const [initial] = useState(() => {
    try {
      const size = Number(localStorage.getItem(key));
      if (size >= minFirst && size <= 100 - minSecond) return size;
    } catch {
      // Storage may be unavailable in the webview.
    }
    return initialSize ?? (vertical ? 56 : 50);
  });

  return (
    <ResizablePanelGroup direction={direction} onLayout={([size]) => {
      try {
        localStorage.setItem(key, String(size));
      } catch {
        // Resizing still works without persistence.
      }
    }}>
      <ResizablePanel defaultSize={initial} minSize={minFirst}>{children[0]}</ResizablePanel>
      <ResizableHandle withHandle aria-label={label} />
      <ResizablePanel defaultSize={100 - initial} minSize={minSecond}>{children[1]}</ResizablePanel>
    </ResizablePanelGroup>
  );
}
