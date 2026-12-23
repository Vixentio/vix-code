// The palette's ranker. Pure and small: every word of the query has to appear in the text, as a substring or as letters
// in order. Substrings beat scattered letters, a word's start beats its middle, and earlier beats later.

export interface Match {
  score: number;
  /** Indices into the text of the matched characters, ascending. */
  indices: number[];
}

const isBoundary = (text: string, index: number) => index === 0 || /[\s\-_/.·:()[\]]/.test(text[index - 1]!);

function matchWord(word: string, text: string, lower: string): Match | null {
  const at = lower.indexOf(word);
  if (at >= 0) {
    // Prefer a later occurrence that starts a word ("test" in "VAT tests" over "attest").
    let best = at;
    for (let i = at; i >= 0; i = lower.indexOf(word, i + 1)) {
      if (isBoundary(text, i)) { best = i; break; }
    }
    const score = 100 + word.length * 4 + (isBoundary(text, best) ? 40 : 0) + (best === 0 ? 20 : 0) - Math.min(best, 40) * 0.5;
    return { score, indices: Array.from({ length: word.length }, (_, k) => best + k) };
  }
  const indices: number[] = [];
  let score = 0;
  let from = 0;
  for (const char of word) {
    const index = lower.indexOf(char, from);
    if (index < 0) return null;
    const previous = indices.at(-1);
    score += 1;
    if (previous !== undefined && index === previous + 1) score += 5;
    if (isBoundary(text, index)) score += 8;
    if (previous !== undefined) score -= Math.min(index - previous - 1, 10) * 0.5;
    indices.push(index);
    from = index + 1;
  }
  return { score, indices };
}

/** Scores `query` against `text`, or null when some word of the query isn't there. An empty query matches with 0. */
export function fuzzyMatch(query: string, text: string): Match | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, indices: [] };
  const lower = text.toLowerCase();
  let score = 0;
  const indices = new Set<number>();
  for (const word of words) {
    const match = matchWord(word, text, lower);
    if (!match) return null;
    score += match.score;
    for (const index of match.indices) indices.add(index);
  }
  return { score, indices: [...indices].sort((a, b) => a - b) };
}

/**
 * Scores an item by its label first and its other words second: each word of the query counts where it scores best,
 * and a word found only in the secondary text counts for less. Null when a word is in neither.
 */
export function rankText(query: string, label: string, secondary = ""): number | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let total = 0;
  for (const word of words) {
    const primary = fuzzyMatch(word, label)?.score;
    // Secondary words count only as whole substrings: scattered letters across a detail read as noise.
    const other = secondary && secondary.toLowerCase().includes(word) ? fuzzyMatch(word, secondary)?.score : undefined;
    const best = Math.max(primary ?? -Infinity, other === undefined ? -Infinity : other * 0.6);
    if (!Number.isFinite(best)) return null;
    total += best;
  }
  // A label that starts with the whole query reads as the answer.
  if (label.toLowerCase().startsWith(query.trim().toLowerCase())) total += 30;
  return total;
}
