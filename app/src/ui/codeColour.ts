// Code's colours for a diff: a hunk's old side and its new side are each coloured as one text, so a string or comment
// that spans lines keeps its colour, and a line takes its pieces by its number on its own side. Pure; the highlighter
// itself (highlight.ts) comes in its own chunk (Code.tsx).

import type { DiffLine } from "../model/diff.ts";
import type { Highlighted } from "./highlight.ts";

type Highlighter = Pick<typeof import("./highlight.ts"), "highlight" | "highlightedLines" | "highlights">;

/** One hunk's coloured lines, by their number on each side. */
export interface HunkColours { old: Map<number, Highlighted[]>; new: Map<number, Highlighted[]> }

/** Past this many characters in one diff the rest stays plain: colours never hold up a long diff. */
export const DIFF_COLOUR_LIMIT = 200_000;

/** The language a file's name says: its extension, or the whole name for one without ("Dockerfile"). */
export function codeLang(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return name.slice(name.lastIndexOf(".") + 1) || null;
}

/** Null when the language isn't one Vix Code colours, or both sides are too long for the highlighter. */
export function hunkColours(lines: readonly DiffLine[], lang: string | null, highlighter: Highlighter): HunkColours | null {
  const side = (which: "old" | "new") => {
    const mine = lines.filter((line) => line[which] !== null);
    const pieces = mine.length ? highlighter.highlight(mine.map((line) => line.text).join("\n"), lang) : null;
    const cut = pieces && highlighter.highlightedLines(pieces);
    return new Map(cut ? mine.map((line, at) => [line[which]!, cut[at] ?? [line.text]] as const) : []);
  };
  const found = { old: side("old"), new: side("new") };
  return found.old.size || found.new.size ? found : null;
}

/** A line's pieces: a removed line's from the old side, any other's from the new. */
export function lineColours(colours: HunkColours | null | undefined, line: DiffLine): Highlighted[] | undefined {
  if (!colours) return undefined;
  return line.kind === "removed" ? colours.old.get(line.old!) : colours.new.get(line.new!);
}

/** How many characters a hunk gives the highlighter, both sides together. */
export function colourCost(lines: readonly DiffLine[]): number {
  return lines.reduce((sum, line) => sum + (line.text.length + 1) * (line.kind === "context" ? 2 : 1), 0);
}
