import { useEffect, useRef, type ReactNode } from "react";

import { ALL_ON, Cube } from "./Cube.tsx";

/** The faint, oversized mark behind the first screens, as in the repository's picture. The lanes near the pointer read a
 *  little stronger. The light follows by itself (no React state) and rests when the pointer does. */
export function Watermark({ assemble = false }: { assemble?: boolean }) {
  const light = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = light.current;
    const area = node?.closest<HTMLElement>("[data-onboarding]");
    const win = node?.ownerDocument.defaultView;
    if (!node || !area || !win || win.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0, x = 0.5, y = 0.35, toX = x, toY = y;
    const step = () => {
      x += (toX - x) * 0.12;
      y += (toY - y) * 0.12;
      node.style.setProperty("--lx", `${(x * 100).toFixed(2)}%`);
      node.style.setProperty("--ly", `${(y * 100).toFixed(2)}%`);
      frame = Math.abs(toX - x) + Math.abs(toY - y) > 0.001 ? win.requestAnimationFrame(step) : 0;
    };
    const move = (event: PointerEvent) => {
      const box = node.getBoundingClientRect();
      toX = (event.clientX - box.left) / box.width;
      toY = (event.clientY - box.top) / box.height;
      node.dataset.lit = "";
      if (!frame) frame = win.requestAnimationFrame(step);
    };
    const leave = () => { delete node.dataset.lit; };
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerleave", leave);
    return () => {
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerleave", leave);
      win.cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <>
      <Cube on={ALL_ON} assemble={assemble} className="ob-watermark" />
      <div ref={light} className="ob-light"><Cube on={ALL_ON} assemble={assemble} className="ob-watermark-lit" /></div>
    </>
  );
}

/** A full window on the app's surface with the mark behind it: sign-in, and the installer. */
export function Backdrop({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div data-onboarding className={`ob-root ${className}`}>
      <div className="ob-camera" data-at="signIn"><Watermark /></div>
      {children}
    </div>
  );
}
