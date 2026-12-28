// Words of an agent's or Vix Code's, as Markdown. Every message in a conversation is drawn by this one component, while it is
// written and after. Pieces a provider sends are shown as they come, at an even pace. A message that comes whole is shown in a
// moment, from its beginning: that is only how it is drawn, not how it was written.

import { Markdown, type CodeAction } from "../Markdown.tsx";
import { useReveal } from "./reveal.ts";

export interface WordsProps {
  /** Which message this is: the item's own id, or what writes it (a lane, a planner's run, a question). */
  id: string;
  /** Its exact words. */
  text: string;
  /** The provider is still writing it: more is coming, and a mark opened at its end isn't shown raw. */
  writing?: boolean;
  /** It came while this view was open. Without it the words are there at once. */
  fresh?: boolean;
  /** Addresses to show short, and what a closed code block offers (Markdown.tsx). */
  known?: readonly string[];
  action?: CodeAction;
  className?: string;
}

export function Words({ id, text, writing = false, fresh = false, known, action, className = "selectable md-talk" }: WordsProps) {
  const { area, shown, busy, enters } = useReveal<HTMLDivElement>({ id, text, writing, fresh });
  return <Markdown ref={area} busy={busy && !writing} className={enters ? `${className} animate-vx-fade` : className} text={shown} streaming={writing || busy} known={known} action={action} />;
}
