// The thread tree's keys, as a tree's: Up and Down move between the rows on screen, Right opens a closed group and
// Left closes an open one (Enter and Space toggle a group natively, being its summary).

export type TreeMove = { focus: number } | { open: boolean } | null;

export function treeKey(key: string, at: { index: number; count: number; group: boolean; open: boolean }): TreeMove {
  if (at.index < 0 || at.count === 0) return null;
  if (key === "ArrowDown") return at.index + 1 < at.count ? { focus: at.index + 1 } : null;
  if (key === "ArrowUp") return at.index > 0 ? { focus: at.index - 1 } : null;
  if (key === "Home") return { focus: 0 };
  if (key === "End") return { focus: at.count - 1 };
  if (!at.group) return null;
  if (key === "ArrowRight" && !at.open) return { open: true };
  if (key === "ArrowLeft" && at.open) return { open: false };
  return null;
}

/** The keyboard's way to a row's menu: the Menu key, and Shift+F10 where there is none. */
export const isMenuKey = (event: { key: string; shiftKey: boolean }) => event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);

/** A row of the sidebar's tree as its keys see it: how deep it sits, whether it folds (null when it doesn't) and the
 * words it is found by when someone types its first letters. Only the rows on screen are listed, in reading order. */
export interface TreeRow {
  level: number;
  expanded: boolean | null;
  name: string;
}

/** What a key does to the tree: move focus to a row, open or close a row, or activate one (as a click would). */
export type TreeAction = { focus: number } | { expand: number; open: boolean } | { activate: number } | null;

/**
 * The tree's keys, as WAI-ARIA's tree pattern has them: Up and Down between the rows on screen, Home and End, Right
 * opens a closed row or enters an open one, Left closes an open row or goes to its parent, Enter and Space activate.
 * Letters are `typeAhead`'s.
 */
export function treeNavKey(key: string, rows: readonly TreeRow[], index: number): TreeAction {
  const row = rows[index];
  if (!row) return null;
  switch (key) {
    case "ArrowDown": return index + 1 < rows.length ? { focus: index + 1 } : null;
    case "ArrowUp": return index > 0 ? { focus: index - 1 } : null;
    case "Home": return index > 0 ? { focus: 0 } : null;
    case "End": return index < rows.length - 1 ? { focus: rows.length - 1 } : null;
    case "Enter":
    case " ": return { activate: index };
    case "ArrowRight":
      if (row.expanded === false) return { expand: index, open: true };
      if (row.expanded === true && (rows[index + 1]?.level ?? 0) > row.level) return { focus: index + 1 };
      return null;
    case "ArrowLeft": {
      if (row.expanded === true) return { expand: index, open: false };
      for (let i = index - 1; i >= 0; i--) if (rows[i]!.level < row.level) return { focus: i };
      return null;
    }
    default: return null;
  }
}

/** How long typed letters keep adding to one search. */
export const TYPE_AHEAD_MS = 700;

/**
 * Whether a key is a letter, digit or sign someone types (no ⌘, Ctrl or ⌥; Space only inside a search). A key a
 * shortcut claims (`claimed`: A to allow, D, J, K, G …) never STARTS a search, whatever the rows are called: with
 * focus in the tree, A must still answer the question, not jump to "New project…". It still continues a
 * search already under way ("da" finds "Dashboard").
 */
export function isTypedKey(
  event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }, searching: boolean, claimed?: ReadonlySet<string>,
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || [...event.key].length !== 1) return false;
  if (!searching && claimed?.has(event.key.toLowerCase())) return false;
  return event.key !== " " || searching;
}

/**
 * The row type-ahead moves to for `query` (what was typed so far, this key included), or null. A new search starts
 * from the row after `index`; a longer one keeps the current row while it still matches. Names compare without case.
 * Null means the tree leaves the key alone, so a single-key shortcut (J, K, G I) still works there.
 */
export function typeAhead(rows: readonly TreeRow[], index: number, query: string): number | null {
  const wanted = query.toLocaleLowerCase();
  if (!wanted.trim() || rows.length === 0) return null;
  const start = [...query].length > 1 ? Math.max(index, 0) : index + 1;
  for (let step = 0; step < rows.length; step++) {
    const at = (start + step) % rows.length;
    if (rows[at]!.name.trimStart().toLocaleLowerCase().startsWith(wanted)) return at;
  }
  return null;
}

/** A row's accessible name: its words in reading order (name, then state, then count), the empty ones left out. */
export function rowName(...parts: readonly (string | number | null | undefined | false)[]): string {
  return parts.filter((part) => part !== null && part !== undefined && part !== false && String(part).trim() !== "")
    .map((part) => String(part).trim()).join(", ");
}

/**
 * Type-ahead that also reaches the rows a project folds behind "n more": `rows` are the rows on screen and those
 * reachable rows (`shown: false`), in reading order, and `index` is the current row's place among them. A row on screen
 * wins; only when none matches does a folded one, and the tree then opens its fold and shows it. Null as `typeAhead`.
 */
export function typeAheadReach(rows: readonly (TreeRow & { shown: boolean })[], index: number, query: string): number | null {
  const onScreen = rows.flatMap((row, at) => (row.shown ? [at] : []));
  const hit = typeAhead(onScreen.map((at) => rows[at]!), onScreen.indexOf(index), query);
  if (hit !== null) return onScreen[hit]!;
  const reached = typeAhead(rows, index, query);
  return reached !== null && !rows[reached]!.shown ? reached : null;
}

/**
 * Whether the tree scrolls to the open row: only once the person has acted in the window (a key or the pointer), so
 * a launch, its restore and anything else that opens a row on its own never moves the tree off its top; and then only
 * when the row is out of view, wholly or in part.
 */
export function revealScrolls({ acted, row, view }:
  { acted: boolean; row: { top: number; bottom: number }; view: { top: number; bottom: number } }): boolean {
  return acted && (row.top < view.top || row.bottom > view.bottom);
}
