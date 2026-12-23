// Go to anything by name: the palette's ranking for things a person opens (requests, lanes, bots, routines, projects,
// Settings sections). Pure and small. A name that starts with the query beats one with a word that starts with it,
// which beats one that only contains it; within a tier the most recent comes first; each kind keeps at most a few.

/** 0: the name starts with the query; 1: a word of the name does; 2: the name (or its other words) contains it. */
export type MatchTier = 0 | 1 | 2;

const fold = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

/** Word starts: after a space, a separator or a lower-to-upper case change ("refundDialog" has "dialog"). */
function wordStarts(name: string): number[] {
  const starts = [0];
  for (let i = 1; i < name.length; i += 1) {
    const before = name[i - 1]!;
    const here = name[i]!;
    if (/[\s\-_/.·:()[\]#@,]/u.test(before) && !/[\s\-_/.·:()[\]#@,]/u.test(here)) starts.push(i);
    else if (/\p{Ll}/u.test(before) && /\p{Lu}/u.test(here)) starts.push(i);
  }
  return starts;
}

/** How `name` matches `query`, or null. Case and width don't matter; an empty query matches nothing. */
export function matchTier(query: string, name: string, other = ""): MatchTier | null {
  const q = fold(query.trim());
  if (!q) return null;
  const lower = fold(name);
  if (lower.startsWith(q)) return 0;
  // Folding keeps lengths for the scripts we see in names; compare word starts on the folded text.
  if (wordStarts(name).some((start) => lower.startsWith(q, start))) return 1;
  if (lower.includes(q) || (other && fold(other).includes(q))) return 2;
  return null;
}

export interface GoToEntry {
  /** What it is: a request, a lane, a bot… Each kind keeps at most `perKind` entries. */
  kind: string;
  name: string;
  /** Words the ranker also looks in (only as "contains"). */
  other?: string;
  /** When it last changed or ran, ms; newer first within a tier. */
  recent?: number;
}

export const GO_TO_PER_KIND = 8;

/**
 * The entries that match, best first: tier, then most recent, then their given order. At most `perKind` of each kind.
 * An empty query finds nothing (the palette then shows its commands only).
 */
export function rankGoTo<T extends GoToEntry>(entries: readonly T[], query: string, perKind = GO_TO_PER_KIND): T[] {
  const scored = entries.flatMap((entry, index) => {
    const tier = matchTier(query, entry.name, entry.other);
    return tier === null ? [] : [{ entry, index, tier }];
  });
  scored.sort((a, b) => a.tier - b.tier || (b.entry.recent ?? 0) - (a.entry.recent ?? 0) || a.index - b.index);
  const counts = new Map<string, number>();
  return scored.flatMap(({ entry }) => {
    const count = counts.get(entry.kind) ?? 0;
    if (count >= perKind) return [];
    counts.set(entry.kind, count + 1);
    return [entry];
  });
}
