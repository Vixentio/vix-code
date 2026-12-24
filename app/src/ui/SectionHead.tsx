import { ICON_TRIGGER_SM } from "@vixentio/ui";
import type { ComponentProps, ReactNode } from "react";

import { Chevron } from "./Tree.tsx";

// The sidebar's labels (Bots, Goals, each project): a quiet 12 px name over its rows, in the rows' own ink column.

/** The space over a label, and the label's own row. */
export const SECTION = "mt-4";
export const SECTION_HEAD = "min-h-[26px]! gap-1! pr-1! text-xs text-fg-tertiary";

type Fold = { open: boolean; set: (open: boolean) => void };

/** Its fold shows on hover (and always while folded) and turns it; the keyboard folds with ← and →. */
export function HeadFold({ fold, title, group = "" }: { fold: Fold; title?: string; group?: "" | "folder" }) {
  const quiet = group ? "opacity-0 group-hover/folder:opacity-100" : "opacity-0 group-hover:opacity-100";
  return (
    <span title={title} className={`flex shrink-0 rounded-sm hover:text-fg ${fold.open ? quiet : ""}`}
      onClick={(event) => { event.stopPropagation(); fold.set(!fold.open); }}>
      <Chevron open={fold.open} size={12} />
    </span>
  );
}

/** A label's button, for the pointer: the keyboard's way is the command palette's (⌘K), so the tree keeps one tab stop. */
export function HeadButton({ onClick, children, ...props }: Omit<ComponentProps<"button">, "onClick"> & { onClick: () => void; "data-new-terminal"?: string }) {
  return (
    <button {...props} type="button" tabIndex={-1} aria-hidden className={`${ICON_TRIGGER_SM} text-fg-tertiary`}
      onClick={(event) => { event.stopPropagation(); onClick(); }}>{children}</button>
  );
}

/** How much waits on the person, in the one colour that means that; its row's name says it in words. */
export function NeedsCount({ count }: { count: number }) {
  if (!count) return null;
  return <span aria-hidden className="ml-auto h-4 min-w-4 shrink-0 rounded-full bg-signal px-[5px] text-center text-[11px] leading-4 font-semibold text-on-signal tabular-nums">{count > 99 ? "99+" : count}</span>;
}

/** A section's label with its fold and, at the right, a "+". `note` stands before the "+" (a folded Bots section's
 *  count of what waits); the item's name says it in words. */
export function SectionHead({ label, fold, action, note }: {
  label: string; fold: Fold; action?: { label: string; run: () => void; icon: ReactNode }; note?: ReactNode;
}) {
  return <>
    <span className="min-w-0 truncate">{label}</span>
    <HeadFold fold={fold} />
    <span className="flex-1" />
    {note}
    {action && <HeadButton title={action.label} onClick={action.run}>{action.icon}</HeadButton>}
  </>;
}
