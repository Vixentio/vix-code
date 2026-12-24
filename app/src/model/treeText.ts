// How a list's words are cut where a width in characters is known: at a word boundary, never inside a word and never after
// a small joining word ("on", "to"), with an ellipsis. Tooltips and names keep the whole.

const JOINERS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "in", "into", "is", "its", "of", "on", "or", "per", "than", "that",
  "the", "their", "to", "via", "was", "with", "your",
]);

/** `text` as it fits in `budget` characters: whole, or cut at a word boundary with an ellipsis. */
export function clipAtWord(text: string, budget: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const whole = words.join(" ");
  if ([...whole].length <= budget) return whole;
  const kept: string[] = [];
  let length = 0;
  for (const word of words) {
    const next = length + (kept.length ? 1 : 0) + [...word].length;
    if (next + 1 > budget) break; // room for the ellipsis
    kept.push(word);
    length = next;
  }
  // A trailing joining word goes, unless too little would be left to say anything ("Add tests for the…" stays; it
  // doesn't become "Add tests…").
  const width = (list: readonly string[]) => [...list.join(" ")].length;
  while (kept.length > 1 && JOINERS.has((kept[kept.length - 1] ?? "").toLowerCase().replace(/[^a-z]/g, ""))) {
    let rest = kept.length - 1;
    while (rest > 1 && JOINERS.has((kept[rest - 1] ?? "").toLowerCase().replace(/[^a-z]/g, ""))) rest--;
    if (width(kept.slice(0, rest)) < budget * 0.6) break;
    kept.length = rest;
  }
  if (!kept.length) return [...(words[0] ?? "")].slice(0, Math.max(1, budget - 1)).join("") + "…";
  return kept.join(" ").replace(/[,:;·-]+$/, "") + "…";
}

/** How long ago, as a row's right end says it (11 px mono): "now", "49m", "3h", "2d". */
export function shortAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
