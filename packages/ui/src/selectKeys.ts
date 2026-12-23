// The keys of the app's select (a button that opens a list of choices, the select-only combobox of the WAI-ARIA
// practices). Closed: Down, Up, Enter, Space and Alt+Down open it on the chosen option; a letter opens it on the next
// option whose words start with what was typed. Open: Up and Down move, Home and End go to the ends, letters jump,
// Enter and Space choose and close, Escape and Tab close without choosing.

export type SelectMove =
  | { open: number }
  | { active: number }
  | { choose: number }
  | { close: true }
  | null;

export function selectKey(key: string, at: { open: boolean; active: number; selected: number; count: number; altKey?: boolean }): SelectMove {
  const { open, active, selected, count } = at;
  if (count === 0) return null;
  const from = selected >= 0 && selected < count ? selected : 0;
  if (!open) {
    switch (key) {
      case "ArrowDown": case "ArrowUp": case "Enter": case " ": return { open: from };
      case "Home": return { open: 0 };
      case "End": return { open: count - 1 };
      default: return null;
    }
  }
  const here = active >= 0 && active < count ? active : from;
  switch (key) {
    case "ArrowDown": return at.altKey ? null : { active: Math.min(count - 1, here + 1) };
    case "ArrowUp": return at.altKey ? { choose: here } : { active: Math.max(0, here - 1) };
    case "Home": return { active: 0 };
    case "End": return { active: count - 1 };
    case "PageDown": return { active: Math.min(count - 1, here + 10) };
    case "PageUp": return { active: Math.max(0, here - 10) };
    case "Enter": case " ": return { choose: here };
    case "Escape": case "Tab": return { close: true };
    default: return null;
  }
}

/** Type-ahead: the next option after `from` (wrapping) whose words start with `typed`; one repeated letter cycles. */
export function typeAhead(typed: string, words: readonly string[], from: number): number {
  const query = typed.toLowerCase();
  if (!query || words.length === 0) return -1;
  const cycling = query.length > 1 && [...query].every((c) => c === query[0]);
  const needle = cycling ? query.charAt(0) : query;
  const start = cycling || query.length === 1 ? from + 1 : Math.max(0, from);
  for (let step = 0; step < words.length; step += 1) {
    const index = (((start + step) % words.length) + words.length) % words.length;
    if ((words[index] ?? "").trim().toLowerCase().startsWith(needle)) return index;
  }
  return -1;
}
