import { StateGlyph } from "@vixentio/ui";
import { User } from "lucide-react";
import type { ReactNode } from "react";

import { clockTime, selfFaceName } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** A conversation's column: a reading width, the voices' marks in its left margin, every line of words level. */
export const TALK = "mx-auto w-full max-w-[644px] pl-7 leading-5 wrap-anywhere";

/** Whose words follow: a small mark in the margin and a name. The person's initial, or the solid Cube of Vix Code (or
 *  of an agent, by its work's name). Never an agent program's logo: which program works is said where the agent is. */
export function Voice({ you = false, person = false, name, at, title, children }: {
  you?: boolean;
  /** A teammate's words: their initial, as the person's own have theirs. */
  person?: boolean;
  name?: string; at?: number; title?: string;
  /** Small words after the name (who can see it, that it came from a team). */
  children?: ReactNode;
}) {
  return (
    <div className="voice relative mb-[3px] flex min-h-5 min-w-0 items-center gap-2 text-xs text-fg-secondary" data-find-skip="" title={title}>
      <span aria-hidden className="absolute top-0.5 -left-7 grid size-4 place-items-center">
        {you ? <OwnFace /> : person ? <Initial name={name ?? null} /> : <StateGlyph kind="review" />}
      </span>
      <strong className="truncate text-[13px] font-semibold text-fg">{name ?? (you ? "You" : "Vix Code")}</strong>
      {at !== undefined && <time className="sr-only" dateTime={new Date(at).toISOString()}>{clockTime(at, Date.now())}</time>}
      {children}
    </div>
  );
}

function OwnFace() {
  const [{ account, team }] = useStore();
  return <Initial name={selfFaceName(account, team?.members)} />;
}

function Initial({ name }: { name: string | null }) {
  return (
    <span className="grid size-4 place-items-center rounded-full bg-fg text-[9px] leading-none font-bold text-surface-content uppercase">
      {name ? [...name][0] : <User size={10} strokeWidth={2.5} />}
    </span>
  );
}
