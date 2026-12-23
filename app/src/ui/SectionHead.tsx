import type { ReactNode } from "react";

import { Chevron } from "./Tree.tsx";

/** A section's head row in the sidebar (Bots, Projects): a quiet 12 px label, then at the right a "+".
 *  Its fold shows on hover (and always while folded) and turns it; the keyboard folds with ← and →. `note` sits at the
 *  right before the "+" (a folded Bots section's "needs you"); the item's name says it in words. */
export const SECTION_HEAD = "min-h-7! gap-1! pl-2! pr-1! text-xs font-medium text-fg-tertiary";

export function SectionHead({ label, fold, action, note }: {
  label: string; fold: { open: boolean; set: (open: boolean) => void }; action?: { label: string; run: () => void; icon: ReactNode };
  note?: ReactNode;
}) {
  return <>
    <span className="min-w-0 truncate">{label}</span>
    <span className={`flex rounded-sm hover:text-fg ${fold.open ? "opacity-0 group-hover:opacity-100" : ""}`}
      onClick={(event) => { event.stopPropagation(); fold.set(!fold.open); }}>
      <Chevron open={fold.open} size={12} />
    </span>
    {note && <span aria-hidden className="ml-auto flex shrink-0 items-center pr-1">{note}</span>}
    {/* For the pointer: the keyboard's way is the command palette's (⌘K), so the tree keeps one tab stop. */}
    {action && (
      <button type="button" tabIndex={-1} aria-hidden aria-label={action.label} title={action.label}
        className={`${note ? "" : "ml-auto "}flex size-6 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg`}
        onClick={(event) => { event.stopPropagation(); action.run(); }}>
        {action.icon}
      </button>
    )}
  </>;
}
