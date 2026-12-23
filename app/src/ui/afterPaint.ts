import { frontWindow, useWindow } from "@vixentio/ui/window";
import { useEffect, useState } from "react";

/** Give the current frame a chance to paint before starting work. An effect can return the cancellation directly. */
export function afterPaint(run: () => void, frames: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame"> = frontWindow()) {
  let handle = frames.requestAnimationFrame(() => { handle = frames.requestAnimationFrame(run); });
  return () => frames.cancelAnimationFrame(handle);
}

/** A long list can draw what a window shows first and the rest after that paint. */
export function usePainted(): boolean {
  const win = useWindow();
  const [painted, setPainted] = useState(false);
  useEffect(() => afterPaint(() => setPainted(true), win), [win]);
  return painted;
}
