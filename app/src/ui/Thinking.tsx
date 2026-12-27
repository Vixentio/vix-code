// The line that says an agent is at work on the person's words: a small moving dot figure and what it is doing. It shows only
// while that is so, and its label is the caller's, who knows (thinkingKind.ts).

import { useWindow } from "@vixentio/ui/window";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MODE_FRAMES, paintFrame, resolvePreset, type OrbState } from "thinking-orbs/engine";

import { useArrivals } from "./motion.ts";
import type { ThinkingKind } from "./thinkingKind.ts";

const SIZE = 20;
const FIGURE: Record<ThinkingKind, OrbState> = { thinking: "breathing", exploring: "searching", planning: "shaping", working: "working" };

/** thinking-orbs' figure for `kind`. Its own React component asks the main window whether it can be seen, and for its frames;
 *  this one asks the window it is drawn in (packages/ui/src/window.ts). A page that can't be seen gets no frames, and one
 *  scrolled away asks for none. */
function Orb({ kind }: { kind: ThinkingKind }) {
  const win = useWindow();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ink = canvas.getContext("2d");
    if (!ink) return;
    const { mode, speed, opts } = resolvePreset(FIGURE[kind], SIZE);
    const scale = Math.min(2, win.devicePixelRatio || 1);
    canvas.width = canvas.height = SIZE * scale;
    ink.scale(scale, scale);
    const draw = (seconds: number) => {
      ink.clearRect(0, 0, SIZE, SIZE);
      paintFrame(ink, MODE_FRAMES[mode](SIZE, seconds * speed, opts), false);
    };
    const calm = win.matchMedia("(prefers-reduced-motion: reduce)");
    draw(calm.matches ? 0.6 : win.performance.now() / 1000);
    let frame = 0;
    let shown = false;
    const step = (now: number) => { draw(now / 1000); frame = win.requestAnimationFrame(step); };
    const move = () => {
      win.cancelAnimationFrame(frame);
      if (shown && !calm.matches) frame = win.requestAnimationFrame(step);
    };
    const watch = new win.IntersectionObserver(([entry]) => { shown = !!entry?.isIntersecting; move(); });
    watch.observe(canvas);
    calm.addEventListener("change", move);
    return () => { win.cancelAnimationFrame(frame); watch.disconnect(); calm.removeEventListener("change", move); };
  }, [kind, win]);
  // Drawn in black: the dark theme turns it over.
  return <canvas ref={ref} aria-hidden className="size-5 shrink-0 dark:invert" />;
}

/** `trailing`: what stands right after its words (a quiet Cancel). */
export function Thinking({ label, kind = "thinking", trailing }: { label: string; kind?: ThinkingKind; trailing?: ReactNode }) {
  const arrived = useArrivals();
  const [said, setSaid] = useState<{ now: string; before: string | null }>({ now: label, before: null });
  if (said.now !== label) setSaid({ now: label, before: said.now });
  const enters = arrived(label);
  return (
    <div className="talk-words flex items-center gap-2 text-fg-secondary">
      <Orb kind={kind} />
      <span role="status" className="grid whitespace-nowrap select-none *:[grid-area:1/1]">
        {enters && said.before && <span key={`left ${said.before}`} aria-hidden className="animate-vx-leave motion-reduce:hidden">{said.before}</span>}
        <span key={label} className={enters ? "animate-vx-enter" : undefined}>{label}</span>
      </span>
      {trailing}
    </div>
  );
}
