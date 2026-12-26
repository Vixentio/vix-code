import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** What waits on the person stands right above the message box: on its edge, or by itself where there is none. */
export const docked = (attached: boolean, entering = false) =>
  `relative mx-2.5 border border-edge bg-surface-raised outline-none ${attached ? "rounded-t-card border-b-0" : "mb-[18px] rounded-card shadow-object"} ${entering ? "animate-vx-enter" : ""}`;

/** Which of the things that wait this is, and the way to the next one. */
export interface Place { at: number; count: number; onNext: () => void }
export function PlaceLine({ at, count, onNext, className = "" }: Place & { className?: string }) {
  if (count < 2) return null;
  return (
    <p className={`flex items-center gap-1 text-xs text-fg-secondary ${className}`}>
      <span role="status" className="tabular-nums">{at + 1} of {count}</span>
      <button type="button" onClick={onNext} className="flex h-6 items-center gap-0.5 rounded-control px-1.5 hover:bg-hover hover:text-fg">Next<ChevronRight size={12} aria-hidden /></button>
    </p>
  );
}

/** The place right above the message box: one thing that waits, and how many do. */
export function Dock({ label, attached, entering = false, children, ...place }: Place & {
  label: string; attached: boolean; entering?: boolean; children: ReactNode;
}) {
  return (
    <section id="pending-question" tabIndex={-1} aria-label={label}
      className={`${docked(attached, entering)} max-h-[min(50vh,420px)] overflow-y-auto py-3 pr-3 pl-3.5`}>
      <PlaceLine {...place} className="mb-2" />
      {children}
    </section>
  );
}
