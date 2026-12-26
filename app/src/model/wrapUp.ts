// What Vix Code says when a request's agents are all done: that they are, and what each one did in its own words. Pure.

import { parseMarkdown } from "./markdown.ts";
import { reviewable } from "./publication.ts";
import { racing } from "./race.ts";
import type { Request } from "./request.ts";

const LONGEST = 600;

export interface Part { lane: string; name: string; text: string }

/** The first thing an agent says in its last message: its opening paragraph, with the list right under it when it leads to one. */
export function opening(text: string): string {
  const parts = text.trim().split(/\n\s*\n/).map((part) => part.trim()).filter((part) => part && !/^#{1,6} .*$/.test(part) && !/^(-{3,}|\*{3,})$/.test(part));
  let first = parts[0] ?? "";
  if (first.endsWith(":") && parts[1] && parseMarkdown(parts[1])[0]?.kind === "list") first += "\n\n" + parts[1];
  if (first.length <= LONGEST) return first;
  const cut = first.slice(0, LONGEST);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), LONGEST / 2)).trimEnd() + "…";
}

/** Null while an agent works or waits, with a single agent (its own last message says it), and while a race is undecided. */
export function wrapUp(request: Request): Part[] | null {
  if (request.lanes.length < 2 || racing(request) || !reviewable(request)) return null;
  const parts = request.lanes.filter((lane) => !lane.leftOut).flatMap((lane) => {
    const said = lane.thread?.items.findLast((item) => item.kind === "agent" && item.text.trim());
    return said?.kind === "agent" ? [{ lane: lane.threadId, name: lane.name, text: opening(said.text) }] : [];
  });
  return parts.length > 1 ? parts : null;
}
