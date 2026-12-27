import { StateGlyph } from "@vixentio/ui";
import { User } from "lucide-react";
import type { ReactNode } from "react";

import { clockTime, selfFaceName } from "./selectors.ts";
import { useStoreValue } from "./useStore.ts";

/** How wide a conversation gets: all the room it has, until a line would be too long to read back from (a very large
 *  screen with nothing beside it). The box under it is as wide. */
export const TALK_WIDE = "mx-auto w-full max-w-[1240px]";
/** A conversation's column: the voices' marks in its left margin, every line of words level. */
export const TALK = `${TALK_WIDE} pl-7 leading-5 wrap-anywhere`;
/** Under it, its message box: the same edges. */
export const TALK_FOOT = "shrink-0 px-6 pb-[18px] @4xl:px-10";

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

/** The person's own mark: their picture, else their initial. */
export function OwnFace({ size = "small", name }: { size?: "small" | "large"; name?: string | null }) {
  const account = useStoreValue((state) => state.account), team = useStoreValue((state) => state.team), profile = useStoreValue((state) => state.profile);
  const { image } = profile.picture;
  const shown = profile.name ?? name ?? selfFaceName(account, team?.members);
  if (image) return <img src={image} alt="" draggable={false} className={`rounded-full object-cover ${size === "large" ? "size-12" : "size-4"}`} />;
  if (size === "small") return <Initial name={shown} />;
  return (
    <span className="grid size-12 place-items-center rounded-full bg-fg text-lg leading-none font-semibold text-surface-content uppercase">
      {shown ? [...shown][0] : <User size={20} />}
    </span>
  );
}

function Initial({ name }: { name: string | null }) {
  return (
    <span className="grid size-4 place-items-center rounded-full bg-fg text-[9px] leading-none font-bold text-surface-content uppercase">
      {name ? [...name][0] : <User size={10} strokeWidth={2.5} />}
    </span>
  );
}
