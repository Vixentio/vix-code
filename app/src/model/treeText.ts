// How the tree fits words into its rows (one rule for every row kind). The tree is a fixed width, so a row's second line
// has a known budget in characters at 12 px:
// - an outcome or status word never truncates: a run's time gives way first (the day without its clock), then goes
//   (the row's tooltip keeps it);
// - a status line that doesn't fit is cut at a word boundary, never inside a word and never after a small joining word
//   ("on", "to"), and ends in an ellipsis; the row's tooltip, and the row itself when it has keyboard focus, show it whole;
// - counts sit apart from the words and never take their room.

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

/** A run's row: its time and its outcome word. The word always shows whole; the time shortens, then goes. */
export function runLine(when: string, word: string, budget: number, shortDay?: string): { when: string | null; word: string } {
  const fits = (w: string) => [...w].length + 1 + [...word].length <= budget;
  if (fits(when)) return { when, word };
  // "Yesterday 09:02", "Mon 09:02", "Dec 12 09:02": the day says enough beside an older run, and its short name ("Thu")
  // when even "Yesterday" doesn't fit.
  const day = when.replace(/\s*\d{1,2}:\d{2}(\s*[AP]M)?$/i, "");
  if (day && day !== when && fits(day)) return { when: day, word };
  if (shortDay && day !== when && fits(shortDay)) return { when: shortDay, word };
  return { when: null, word };
}

/** A row's name (13 px) in the room its second line (12 px) has. `lineBudget`'s advance is a careful one for 12 px
 * (the measured average is nearer 5.5 px), so the same count holds for a name; CSS still cuts what a wide name overflows. */
export const nameBudget = (lineBudget: number) => Math.max(8, lineBudget);

/** The characters a tree row's 12 px second line holds: the row's width less its indent, what leads the words (a face
 * or mark and its gap; a dot and its gap) and what trails them (a count), at Geist's average 12 px advance. */
export function lineBudget(indent: number, lead = 32, trailing = 0): number {
  const ROW = 232; // a row's width inside the tree at its narrowest (256 px less its padding)
  const EDGE = 8; // the row's right padding
  return Math.max(8, Math.floor((ROW - indent - lead - EDGE - trailing) / 6.1));
}

/** How long ago, as a row's right end says it (11 px mono): "now", "49m", "3h", "2d". */
export function shortAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** A model's label as a row's right end says it in mono ("Opus 5.5" is "opus-5.5"); null when there is none. */
export function modelWord(label: string | null | undefined): string | null {
  const words = label?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  return words.length ? words.join("-") : null;
}

/** An agent row's right end (mono): its model and its age, in `room` characters shared with its name. The age always
 *  stays (it is short); the model shows only while the name beside it keeps its room, so a name is never cut for it. */
export function laneMeta(name: string, model: string | null, age: string | null, room: number): string | null {
  const withModel = [model, age].filter(Boolean).join(" ");
  if (model && [...name].length + 1 + withModel.length <= room) return withModel;
  return age;
}
